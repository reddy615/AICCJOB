const mongoose = require('mongoose');
const { randomUUID } = require('crypto');
const Match = require('../models/Match');
const Ball = require('../models/Ball');
const { lockOverPredictions, scoreCompletedOver } = require('./predictionScoringService');
const AppError = require('../utils/AppError');
const { findInnings, createNextInnings } = require('./inningsService');
const { simulateDelivery } = require('../utils/cricketSimulator');
const { scoreDelivery } = require('./scoringService');
const { formatOvers, getExtraBreakdown } = require('../utils/cricketScoring');
const { publishCommittedBall, publishMatchEvent } = require('./socketService');
const { scheduleCommentary } = require('./commentaryService');
const {
  acquireSimulationLock,
  releaseSimulationLock
} = require('../config/redis');

const activeLocks = new Map();
const runningLoops = new Map();

function withMatchLock(matchId, operation) {
  const previous = activeLocks.get(matchId) || Promise.resolve();
  const current = previous.catch(() => {}).then(operation);
  activeLocks.set(matchId, current);
  return current.finally(() => {
    if (activeLocks.get(matchId) === current) activeLocks.delete(matchId);
  });
}

function addSession(query, session) {
  return query.session(session);
}

async function persistDelivery(matchId) {
  const session = await mongoose.startSession();
  let committedBall;
  let committedEvents = [];
  try {
    await session.withTransaction(async () => {
      committedEvents = [];
      const match = await addSession(Match.findOne({ matchId }), session);
      if (!match) throw new AppError('Match not found', 404);
      if (match.status !== 'live') throw new AppError('Match is not live', 409);

      const innings = await findInnings(
        matchId, match.cycleNumber, match.currentInnings, session
      );
      if (!innings || innings.status !== 'live') {
        throw new AppError('Current live innings not found', 409);
      }

      const outcome = simulateDelivery(innings);
      const score = scoreDelivery(innings, outcome, match.totalOvers);
      const extraBreakdown = getExtraBreakdown(outcome);
      const overNumber = Math.floor(innings.legalBalls / 6);
      const overScope = {
        matchId,
        cycleNumber: match.cycleNumber,
        inningsNumber: innings.inningsNumber,
        overNumber
      };
      const priorOverDelivery = await Ball.exists(overScope).session(session);
      const sequenceMatch = await Match.findOneAndUpdate(
        { matchId },
        { $inc: { lastSeq: 1 } },
        { new: true, session }
      );
      if (!sequenceMatch) throw new AppError('Match not found', 404);

      const ballData = {
        matchId,
        inningsId: innings._id,
        inningsNumber: innings.inningsNumber,
        cycleNumber: innings.cycleNumber,
        seq: sequenceMatch.lastSeq,
        overNumber,
        ballInOver: (innings.legalBalls % 6) + 1,
        batter: outcome.batter,
        bowler: outcome.bowler,
        runs: outcome.runs,
        batsmanRuns: outcome.batsmanRuns,
        extras: outcome.extras,
        ...extraBreakdown,
        penaltyRuns: outcome.penaltyRuns,
        completedRuns: outcome.completedRuns,
        extraType: outcome.extraType,
        isLegal: outcome.isLegal,
        isWicket: outcome.isWicket,
        scorecard: {
          runs: score.totalRuns,
          wickets: score.wickets,
          overs: formatOvers(score.legalBalls),
          runRate: score.runRate
        },
        wicketType: outcome.wicketType,
        dismissedPlayer: outcome.dismissedPlayer,
        commentary: outcome.commentary
      };
      [committedBall] = await Ball.create([ballData], { session });

      Object.assign(innings, {
        totalRuns: score.totalRuns,
        wickets: score.wickets,
        legalBalls: score.legalBalls,
        totalBalls: score.totalBalls,
        wides: score.wides,
        noBalls: score.noBalls,
        byes: score.byes,
        legByes: score.legByes,
        penaltyRuns: score.penaltyRuns,
        extras: score.extras,
        runRate: score.runRate,
        status: score.status,
        onStrike: score.onStrike,
        offStrike: score.offStrike,
        nextBatterIndex: score.nextBatterIndex,
        currentBowler: score.currentBowler
      });
      await innings.save({ session });

      match.lastSeq = sequenceMatch.lastSeq;
      if (score.inningsComplete) await createNextInnings(match, session);
      await match.save({ session });

      if (!priorOverDelivery) {
        await lockOverPredictions(overScope, session);
        committedEvents.push({
          eventName: 'prediction_locked',
          payload: {
            matchId,
            inningsNumber: innings.inningsNumber,
            overNumber
          }
        });
      }

      const overComplete = score.inningsComplete ||
        (outcome.isLegal && score.legalBalls > 0 && score.legalBalls % 6 === 0);
      if (overComplete) {
        const { actualRuns } = await scoreCompletedOver(overScope, session);
        committedEvents.push({
          eventName: 'prediction_scored',
          payload: { matchId, inningsNumber: innings.inningsNumber, overNumber, actualRuns }
        });
        committedEvents.push({
          eventName: 'leaderboard_updated',
          payload: { matchId }
        });
      }
    }, {
      readPreference: 'primary',
      readConcern: { level: 'snapshot' },
      writeConcern: { w: 'majority' }
    });
  } finally {
    await session.endSession();
  }
  try {
    await publishCommittedBall(committedBall);
  } catch (error) {
    console.error(
      `Committed ball broadcast failed for ${matchId} sequence ${committedBall.seq}:`,
      error
    );
  }
  try {
    scheduleCommentary(committedBall);
  } catch (error) {
    console.error(
      `Commentary scheduling failed for ${matchId} sequence ${committedBall.seq}:`,
      error
    );
  }
  for (const event of committedEvents) {
    try {
      await publishMatchEvent(event.eventName, event.payload);
    } catch (error) {
      console.error(
        `Committed prediction event ${event.eventName} failed for ${matchId}:`,
        error
      );
    }
  }
  return committedBall;
}

async function simulateOneDelivery(matchId) {
  const ownership = await acquireSimulationLock(matchId, randomUUID(), 30000);
  if (!ownership.acquired) {
    throw new AppError('Another application instance owns this match simulation', 409);
  }
  try {
    return await withMatchLock(matchId, () => persistDelivery(matchId));
  } finally {
    if (ownership.redis) {
      await releaseSimulationLock(matchId, ownership.token).catch((error) => {
        console.warn(JSON.stringify({
          event: 'simulation_lock_release_failed',
          matchId,
          errorName: error?.name || 'Error'
        }));
      });
    }
  }
}

function getSimulationInterval() {
  return Number(process.env.SIMULATION_INTERVAL_MS) || 2500;
}

function startSimulation(matchId = 'demo', intervalMs = getSimulationInterval()) {
  if (runningLoops.has(matchId)) return false;
  if (!Number.isInteger(intervalMs) || intervalMs < 1 || intervalMs > 3000) {
    throw new RangeError('Simulation interval must be between 1 and 3000 milliseconds');
  }

  const loop = { active: true, timer: null, inFlight: null, failures: 0 };
  runningLoops.set(matchId, loop);

  const schedule = (delay) => {
    if (!loop.active) return;
    loop.timer = setTimeout(async () => {
      if (!loop.active) return;
      const startedAt = Date.now();
      loop.inFlight = simulateOneDelivery(matchId);
      let nextDelay;
      try {
        await loop.inFlight;
        loop.failures = 0;
      } catch (error) {
        loop.failures += 1;
        nextDelay = Math.min(intervalMs * (2 ** Math.min(loop.failures, 4)), 30000);
        console.error(`Demo simulation failed for ${matchId}:`, error);
      } finally {
        loop.inFlight = null;
        if (loop.active) {
          schedule(nextDelay ?? Math.max(0, intervalMs - (Date.now() - startedAt)));
        }
      }
    }, delay);
  };

  schedule(0);
  return true;
}

async function stopSimulation(matchId = 'demo') {
  const loop = runningLoops.get(matchId);
  if (!loop) return false;
  loop.active = false;
  if (loop.timer) clearTimeout(loop.timer);
  if (loop.inFlight) await loop.inFlight.catch(() => {});
  if (runningLoops.get(matchId) === loop) runningLoops.delete(matchId);
  return true;
}

function isSimulationRunning(matchId = 'demo') {
  return runningLoops.has(matchId);
}

module.exports = {
  simulateOneDelivery,
  startSimulation,
  stopSimulation,
  isSimulationRunning,
  withMatchLock
};
