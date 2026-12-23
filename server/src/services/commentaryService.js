const Ball = require('../models/Ball');
const Commentary = require('../models/Commentary');
const Innings = require('../models/Innings');
const Match = require('../models/Match');
const AppError = require('../utils/AppError');
const isGroundedText = require('../utils/isGroundedText');
const {
  publishCommentaryStatus,
  publishCommentaryUpdate
} = require('./socketService');
const { generateCommentary } = require('./geminiMatchProvider');

const DEFAULT_PAGE_SIZE = 50;
const MAX_PAGE_SIZE = 100;
const MAX_COMMENTARY_CONCURRENCY = 2;
const MAX_COMMENTARY_QUEUE = 64;
const commentaryQueue = [];
const drainWaiters = [];
const scheduledCommentary = new Set();
let activeCommentaryCount = 0;

function toMatchContext(match) {
  return {
    matchId: match.matchId,
    title: match.title,
    format: match.format,
    status: match.status,
    totalOvers: match.totalOvers,
    teamA: match.teamA && {
      name: match.teamA.name,
      shortName: match.teamA.shortName
    },
    teamB: match.teamB && {
      name: match.teamB.name,
      shortName: match.teamB.shortName
    }
  };
}

function toInningsContext(innings, ball) {
  const scorecard = ball.scorecard;
  const overs = /^(\d+)\.(\d)$/.exec(scorecard?.overs || '');
  if (!scorecard || !overs) {
    throw new Error('Persisted delivery scorecard is unavailable');
  }
  const legalBalls = Number(overs[1]) * 6 + Number(overs[2]);
  return {
    cycleNumber: innings.cycleNumber,
    inningsNumber: innings.inningsNumber,
    battingTeam: innings.battingTeam,
    bowlingTeam: innings.bowlingTeam,
    totalRuns: scorecard.runs,
    wickets: scorecard.wickets,
    legalBalls,
    runRate: scorecard.runRate
  };
}

function toBallContext(ball) {
  return {
    ballId: String(ball._id),
    seq: ball.seq,
    inningsNumber: ball.inningsNumber,
    cycleNumber: ball.cycleNumber,
    overNumber: ball.overNumber,
    ballInOver: ball.ballInOver,
    batter: ball.batter,
    bowler: ball.bowler,
    runs: ball.runs,
    batsmanRuns: ball.batsmanRuns,
    extras: ball.extras,
    wides: ball.wides,
    noBalls: ball.noBalls,
    byes: ball.byes,
    legByes: ball.legByes,
    extraType: ball.extraType,
    isLegal: ball.isLegal,
    isWicket: ball.isWicket,
    wicketType: ball.wicketType,
    dismissedPlayer: ball.dismissedPlayer
  };
}

function logGenerationFailure(matchId, ballId, error, stage = 'background') {
  console.error(JSON.stringify({
    event: 'commentary_generation_failed',
    matchId,
    ballId: String(ballId),
    stage,
    errorName: error?.name || 'Error'
  }));
}

function publishStatus(record, status) {
  try {
    publishCommentaryStatus({
      type: 'commentary_status',
      matchId: record.matchId,
      ballId: String(record.ballId),
      seq: record.seq,
      status,
      createdAt: new Date(record.createdAt).toISOString()
    });
  } catch (error) {
    console.error(JSON.stringify({
      event: 'commentary_status_broadcast_failed',
      matchId: record.matchId,
      ballId: String(record.ballId),
      errorName: error?.name || 'Error'
    }));
  }
}

async function generateCommentaryForBall(ballId) {
  let stage = 'load_ball';
  const ball = await Ball.findById(ballId)
    .select('_id matchId inningsId cycleNumber inningsNumber seq overNumber ballInOver batter bowler runs batsmanRuns extras wides noBalls byes legByes extraType isLegal isWicket scorecard wicketType dismissedPlayer')
    .lean();
  if (!ball) return false;

  let record;
  try {
    stage = 'create_pending';
    record = await Commentary.create({
      matchId: ball.matchId,
      ballId: ball._id,
      seq: ball.seq,
      status: 'pending',
      provider: 'gemini',
      model: process.env.GEMINI_MODEL || 'unconfigured',
      attemptCount: 1
    });
  } catch (error) {
    if (error.code !== 11000) throw error;
    return false;
  }

  publishStatus(record, 'pending');
  try {
    stage = 'load_context';
    const [match, innings] = await Promise.all([
      Match.findOne({ matchId: ball.matchId }).lean(),
      Innings.findById(ball.inningsId).lean()
    ]);
    if (!match || !innings || innings.matchId !== ball.matchId ||
        innings.cycleNumber !== ball.cycleNumber ||
        innings.inningsNumber !== ball.inningsNumber) {
      throw new Error('Persisted commentary context is unavailable');
    }
    if (!ball.scorecard) throw new Error('Persisted delivery scorecard is unavailable');
    stage = 'generate';
    const generated = await generateCommentary({
      match: toMatchContext(match),
      innings: toInningsContext(innings, ball),
      ball: toBallContext(ball)
    });
    stage = 'validate';
    if (!generated || typeof generated !== 'object' ||
        Array.isArray(generated) || Object.keys(generated).length !== 1 ||
        typeof generated.text !== 'string' ||
        !generated.text.trim() || generated.text.trim().length > 500 ||
        !isGroundedText(generated.text, {
          match: toMatchContext(match),
          innings: toInningsContext(innings, ball),
          ball: toBallContext(ball)
        }, 'commentary')) {
      throw new Error('Gemini returned invalid commentary');
    }

    stage = 'persist';
    const completed = await Commentary.findOneAndUpdate(
      { _id: record._id, status: 'pending' },
      {
        $set: {
          status: 'generated',
          text: generated.text.trim(),
          publishedAt: new Date()
        }
      },
      { new: true }
    );
    if (!completed) return false;

    stage = 'broadcast';
    try {
      const published = publishCommentaryUpdate({
        type: 'commentary',
        matchId: completed.matchId,
        ballId: String(completed.ballId),
        seq: completed.seq,
        text: completed.text,
        createdAt: new Date(completed.updatedAt || completed.createdAt).toISOString()
      });
      if (!published) {
        console.warn(JSON.stringify({
          event: 'commentary_update_not_broadcast',
          matchId: completed.matchId,
          ballId: String(completed.ballId)
        }));
      }
    } catch (error) {
      console.error(JSON.stringify({
        event: 'commentary_update_broadcast_failed',
        matchId: completed.matchId,
        ballId: String(completed.ballId),
        errorName: error?.name || 'Error'
      }));
    }
    return true;
  } catch (error) {
    logGenerationFailure(ball.matchId, ball._id, error, stage);
    const failed = await Commentary.findOneAndUpdate(
      { _id: record._id, status: 'pending' },
      { $set: { status: 'failed', text: null } },
      { new: true }
    );
    if (failed) publishStatus(failed, 'failed');
    return false;
  }
}

function notifyDrained() {
  if (activeCommentaryCount !== 0 || commentaryQueue.length !== 0) return;
  while (drainWaiters.length) drainWaiters.shift()();
}

function pumpCommentaryQueue() {
  while (activeCommentaryCount < MAX_COMMENTARY_CONCURRENCY && commentaryQueue.length) {
    const job = commentaryQueue.shift();
    activeCommentaryCount += 1;
    const finish = () => {
      activeCommentaryCount -= 1;
      scheduledCommentary.delete(job.ballId);
      pumpCommentaryQueue();
      notifyDrained();
    };
    try {
      setImmediate(() => {
        generateCommentaryForBall(job.ballId)
          .catch((error) => logGenerationFailure(job.matchId, job.ballId, error))
          .finally(finish)
          .catch((error) => logGenerationFailure(job.matchId, job.ballId, error));
      });
    } catch (error) {
      logGenerationFailure(job.matchId, job.ballId, error, 'schedule');
      finish();
    }
  }
  notifyDrained();
}

function scheduleCommentary(ball) {
  if (!ball?._id) return false;
  const ballId = String(ball._id);
  if (scheduledCommentary.has(ballId)) return false;
  if (commentaryQueue.length >= MAX_COMMENTARY_QUEUE) {
    console.warn(JSON.stringify({
      event: 'commentary_queue_full',
      matchId: ball.matchId,
      ballId: String(ball._id)
    }));
    return false;
  }
  commentaryQueue.push({
    matchId: ball.matchId,
    ballId
  });
  scheduledCommentary.add(ballId);
  pumpCommentaryQueue();
  return true;
}

function drainCommentaryQueue() {
  if (activeCommentaryCount === 0 && commentaryQueue.length === 0) {
    return Promise.resolve();
  }
  return new Promise((resolve) => drainWaiters.push(resolve));
}

function mapCommentary(record) {
  const result = {
    matchId: record.matchId,
    ballId: String(record.ballId),
    seq: record.seq,
    status: record.status,
    createdAt: new Date(record.createdAt).toISOString()
  };
  if (record.status === 'generated' && typeof record.text === 'string') {
    result.text = record.text;
  }
  return result;
}

async function getCommentaryHistory({ matchId, limit = DEFAULT_PAGE_SIZE, before }) {
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_PAGE_SIZE) {
    throw new AppError(`limit must be an integer between 1 and ${MAX_PAGE_SIZE}`, 400);
  }
  if (!await Match.exists({ matchId })) throw new AppError('Match not found', 404);

  const filter = { matchId };
  if (before !== undefined) filter.seq = { $lt: before };
  const fetched = await Commentary.find(filter)
    .select('matchId ballId seq status text createdAt')
    .sort({ seq: -1 })
    .limit(limit + 1)
    .lean();
  const hasMore = fetched.length > limit;
  const page = fetched.slice(0, limit).reverse();
  return {
    matchId,
    commentary: page.map(mapCommentary),
    pagination: {
      limit,
      hasMore,
      nextBefore: hasMore && page.length ? page[0].seq : null
    }
  };
}

module.exports = {
  DEFAULT_PAGE_SIZE,
  MAX_PAGE_SIZE,
  MAX_COMMENTARY_CONCURRENCY,
  MAX_COMMENTARY_QUEUE,
  drainCommentaryQueue,
  getCommentaryQueueState: () => ({
    active: activeCommentaryCount,
    queued: commentaryQueue.length
  }),
  generateCommentaryForBall,
  getCommentaryHistory,
  scheduleCommentary
};
