const mongoose = require('mongoose');
const { randomUUID } = require('crypto');
const Match = require('../models/Match');
const Ball = require('../models/Ball');
const SimulatorFence = require('../models/SimulatorFence');
const { lockOverPredictions, scoreCompletedOver } = require('./predictionScoringService');
const AppError = require('../utils/AppError');
const { safeErrorDiagnostics } = require('../utils/safeErrorDiagnostics');
const { findInnings, createNextInnings } = require('./inningsService');
const { simulateDelivery } = require('../utils/cricketSimulator');
const { scoreDelivery } = require('./scoringService');
const { formatOvers, getExtraBreakdown } = require('../utils/cricketScoring');
const { publishCommittedBall, publishMatchEvent } = require('./socketService');
const { scheduleCommentary } = require('./commentaryService');
const {
  acquireSimulationLock,
  renewSimulationLock,
  releaseSimulationLock
} = require('../config/redis');

const activeLocks = new Map();
const runningLoops = new Map();
const SIMULATION_LEASE_TTL_MS = 120000;
const SIMULATION_LEASE_RENEW_INTERVAL_MS = 30000;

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

async function allocateSimulatorFence(matchId, token) {
  await SimulatorFence.init();
  const match = await Match.findOne({ matchId })
    .select('simulatorFenceGeneration')
    .lean();
  if (!match) throw new AppError('Match not found', 404);
  const legacyGeneration = match.simulatorFenceGeneration ?? 0;
  if (!Number.isSafeInteger(legacyGeneration) || legacyGeneration < 0) {
    throw new Error(`Stored simulator fencing generation is invalid for ${matchId}`);
  }

  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      await SimulatorFence.updateOne(
        { matchId },
        {
          $max: { generation: legacyGeneration },
          $setOnInsert: { matchId, ownerToken: null, deliverySerial: 0 }
        },
        {
          upsert: true,
          writeConcern: { w: 'majority', j: true }
        }
      );
      break;
    } catch (error) {
      if (error.code !== 11000 || attempt === 2) throw error;
    }
  }

  let lastAllocationError;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const fence = await SimulatorFence.findOneAndUpdate(
        { matchId, generation: { $lt: Number.MAX_SAFE_INTEGER } },
        {
          $inc: { generation: 1 },
          $set: { ownerToken: token }
        },
        {
          upsert: false,
          returnDocument: 'after',
          writeConcern: { w: 'majority', j: true }
        }
      );
      if (!fence) {
        throw new Error(`Simulator fencing generation is exhausted for ${matchId}`);
      }
      if (!Number.isSafeInteger(fence.generation) || fence.ownerToken !== token) {
        throw new Error(`Simulator fencing generation allocation was invalid for ${matchId}`);
      }
      return fence.generation;
    } catch (error) {
      lastAllocationError = error;
      if (error.code !== 11000 || attempt === 2) throw error;
      const existing = await SimulatorFence.findOne({ matchId })
        .select('generation')
        .lean();
      if (existing?.generation >= Number.MAX_SAFE_INTEGER) {
        throw new Error(`Simulator fencing generation is exhausted for ${matchId}`);
      }
    }
  }
  throw lastAllocationError;
}

async function persistDelivery(matchId, ownership, verifyOwnership = async () => true) {
  if (!Number.isSafeInteger(ownership?.fencingGeneration) ||
      ownership.fencingGeneration < 1 || typeof ownership.token !== 'string') {
    throw new AppError('A valid MongoDB simulator fencing token is required', 409);
  }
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
      const currentFence = await addSession(
        SimulatorFence.findOneAndUpdate(
          {
            matchId,
            generation: ownership.fencingGeneration,
            ownerToken: ownership.token
          },
          { $inc: { deliverySerial: 1 } },
          { returnDocument: 'after' }
        ),
        session
      );
      if (!currentFence) {
        throw new AppError('Simulation fencing token is stale', 409);
      }

      const matchFilter = { matchId, status: 'live' };
      matchFilter.$or = [
        { simulatorFenceGeneration: { $lt: ownership.fencingGeneration } },
        { simulatorFenceGeneration: { $exists: false } },
        {
          simulatorFenceGeneration: ownership.fencingGeneration,
          simulatorFenceOwner: ownership.token
        }
      ];
      const sequenceMatch = await Match.findOneAndUpdate(
        matchFilter,
        {
          $inc: { lastSeq: 1 },
          $set: {
            simulatorFenceGeneration: ownership.fencingGeneration,
            simulatorFenceOwner: ownership.token
          }
        },
        { returnDocument: 'after', session }
      );
      if (!sequenceMatch) {
        throw new AppError('Simulation fencing token is stale or match is no longer live', 409);
      }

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

      if (score.inningsComplete) await createNextInnings(sequenceMatch, session);
      await sequenceMatch.save({ session });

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
      if (!await verifyOwnership()) {
        throw new AppError('Redis simulation ownership lease was lost', 409);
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
    console.error(JSON.stringify(safeErrorDiagnostics(error, {
      event: 'committed_ball_broadcast_failed',
      matchId,
      sequence: committedBall.seq
    })));
  }
  try {
    scheduleCommentary(committedBall);
  } catch (error) {
    console.error(JSON.stringify(safeErrorDiagnostics(error, {
      event: 'commentary_scheduling_failed',
      matchId,
      sequence: committedBall.seq
    })));
  }
  for (const event of committedEvents) {
    try {
      await publishMatchEvent(event.eventName, event.payload);
    } catch (error) {
      console.error(JSON.stringify(safeErrorDiagnostics(error, {
        event: 'committed_prediction_event_failed',
        matchId,
        sequence: committedBall.seq,
        predictionEvent: event.eventName
      })));
    }
  }
  return committedBall;
}

async function simulateOneDelivery(matchId) {
  const token = randomUUID();
  const lock = await acquireSimulationLock(matchId, token, SIMULATION_LEASE_TTL_MS);
  if (!lock.acquired) {
    if (lock.reason === 'redis_unavailable' || lock.reason === 'redis_unconfigured') {
      throw new AppError('Match simulation ownership is temporarily unavailable', 503);
    }
    throw new AppError('Another application instance owns this match simulation', 409);
  }
  let ownership = lock;
  let leaseRenewTimer = null;
  let leaseValid = lock.redis;
  let renewalInFlight = null;
  const verifyOwnership = async () => {
    if (!lock.redis) return true;
    if (!leaseValid) return false;
    if (renewalInFlight) return renewalInFlight;
    renewalInFlight = renewSimulationLock(
      matchId,
      token,
      SIMULATION_LEASE_TTL_MS
    ).then((renewed) => {
      if (!renewed) leaseValid = false;
      return leaseValid;
    }).catch((error) => {
      leaseValid = false;
      throw error;
    }).finally(() => {
      renewalInFlight = null;
    });
    return renewalInFlight;
  };
  try {
    if (lock.redis) {
      if (!await verifyOwnership()) {
        throw new AppError('Redis simulation ownership lease was lost', 409);
      }
      leaseRenewTimer = setInterval(() => {
        void verifyOwnership().catch(() => {
          leaseValid = false;
        });
      }, SIMULATION_LEASE_RENEW_INTERVAL_MS);
      leaseRenewTimer.unref?.();
    }
    if (!await verifyOwnership()) {
      throw new AppError('Redis simulation ownership lease was lost', 409);
    }
    return await withMatchLock(
      matchId,
      async () => {
        if (!await verifyOwnership()) {
          throw new AppError('Redis simulation ownership lease was lost', 409);
        }
        ownership = {
          ...lock,
          fencingGeneration: await allocateSimulatorFence(matchId, token)
        };
        if (!await verifyOwnership()) {
          throw new AppError('Redis simulation ownership lease was lost', 409);
        }
        return persistDelivery(matchId, ownership, verifyOwnership);
      }
    );
  } finally {
    if (leaseRenewTimer) clearInterval(leaseRenewTimer);
    if (lock.redis) {
      await releaseSimulationLock(matchId, token).catch((error) => {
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
  return 3000;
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
        console.error(JSON.stringify(safeErrorDiagnostics(error, {
          event: 'demo_simulation_failed',
          matchId
        })));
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
  allocateSimulatorFence,
  persistDelivery,
  simulateOneDelivery,
  startSimulation,
  stopSimulation,
  isSimulationRunning,
  withMatchLock
};
