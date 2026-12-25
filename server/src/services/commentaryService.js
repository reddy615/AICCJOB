const Ball = require('../models/Ball');
const { randomUUID } = require('node:crypto');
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
const {
  acquireCommentaryLease,
  releaseCommentaryLease,
  setCommentaryLatest,
  getCommentaryLatest,
  getCommentaryControlState,
  recordCommentaryFailure,
  recordCommentarySuccess,
  getCommentarySuccess
} = require('../config/redis');

const DEFAULT_PAGE_SIZE = 50;
const MAX_PAGE_SIZE = 100;
const MAX_COMMENTARY_CONCURRENCY = 2;
const MAX_COMMENTARY_QUEUE = 64;
const COMMENTARY_CIRCUIT_FAILURE_THRESHOLD = 3;
const COMMENTARY_CIRCUIT_OPEN_MS = 30000;
const COMMENTARY_LEASE_MS = 120000;
const COMMENTARY_LEASE_RECHECK_MS = 30000;
const commentaryQueue = [];
const drainWaiters = [];
const scheduledCommentary = new Map();
const latestCommentaryByMatch = new Map();
const activeCommentaryMatches = new Set();
const recoveryTimers = new Map();
let activeCommentaryCount = 0;

function getCommentaryFailureType(error) {
  const diagnostics = error?.geminiDiagnostics;
  if (diagnostics?.httpStatusCode === 429) return '429';
  if (diagnostics?.httpStatusCode === 503 ||
      diagnostics?.googleApiErrorStatus === 'UNAVAILABLE') {
    return '503';
  }
  if (error?.name === 'TimeoutError') return 'timeout';
  return null;
}

function scheduleRecovery(matchId, ballId, seq, blockedUntil) {
  if (!ballId) return;
  const existing = recoveryTimers.get(matchId);
  if (existing && existing.seq >= seq) return;
  if (existing) clearTimeout(existing.timer);
  const delayMs = Math.max(0, blockedUntil - Date.now());
  const timer = setTimeout(async () => {
    const current = recoveryTimers.get(matchId);
    if (!current || current.timer !== timer) return;
    recoveryTimers.delete(matchId);
    try {
      const localLatest = latestCommentaryByMatch.get(matchId);
      if (localLatest && localLatest.seq > seq) return;
      const distributedLatest = await getCommentaryLatest(matchId);
      if (distributedLatest && distributedLatest.seq > seq) return;
      scheduleCommentary({ _id: ballId, matchId, seq });
    } catch (error) {
      logGenerationFailure(error, 'recovery');
    }
  }, delayMs);
  timer.unref();
  recoveryTimers.set(matchId, { timer, seq, ballId });
}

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

function logGenerationFailure(error, stage = 'background') {
  console.error(JSON.stringify({
    event: 'commentary_generation_failed',
    stage,
    errorName: error?.name || 'Error',
    geminiDiagnostics: error?.geminiDiagnostics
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

  await setCommentaryLatest(ball.matchId, ball.seq, String(ball._id));
  const localLatest = latestCommentaryByMatch.get(ball.matchId);
  if (localLatest && localLatest.seq > ball.seq) return false;

  const controlState = await getCommentaryControlState(ball.matchId);
  if (controlState?.blocked) {
    scheduleRecovery(
      ball.matchId,
      String(ball._id),
      ball.seq,
      controlState.blockedUntil
    );
    return false;
  }

  const lease = await acquireCommentaryLease(
    ball.matchId,
    randomUUID(),
    COMMENTARY_LEASE_MS
  );
  if (!lease.acquired) {
    scheduleRecovery(
      ball.matchId,
      String(ball._id),
      ball.seq,
      Date.now() + COMMENTARY_LEASE_RECHECK_MS
    );
    return false;
  }

  let record;
  let completed = false;
  let generatedText;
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
    await releaseCommentaryLease(ball.matchId, lease.token);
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

    const distributedLatest = await getCommentaryLatest(ball.matchId);
    if (distributedLatest && distributedLatest.seq > ball.seq) {
      return false;
    }

    stage = 'generate';
    generatedText = await getCommentarySuccess(ball.matchId, ball.seq);
    if (!generatedText) {
      const generated = await generateCommentary({
        match: toMatchContext(match),
        innings: toInningsContext(innings, ball),
        ball: toBallContext(ball)
      });
      if (!generated || typeof generated !== 'object' ||
          Array.isArray(generated) || Object.keys(generated).length !== 1 ||
          typeof generated.text !== 'string') {
        throw new Error('Gemini returned invalid commentary');
      }
      generatedText = generated.text;
    }
    stage = 'validate';
    if (typeof generatedText !== 'string' ||
        !generatedText.trim() || generatedText.trim().length > 500 ||
        !isGroundedText(generatedText, {
          match: toMatchContext(match),
          innings: toInningsContext(innings, ball),
          ball: toBallContext(ball)
        }, 'commentary')) {
      throw new Error('Gemini returned invalid commentary');
    }
    generatedText = generatedText.trim();
    await recordCommentarySuccess(ball.matchId, ball.seq, generatedText);

    stage = 'persist';
    const persisted = await Commentary.findOneAndUpdate(
      { _id: record._id, status: 'pending' },
      {
        $set: {
          status: 'generated',
          text: generatedText,
          publishedAt: new Date()
        }
      },
      { returnDocument: 'after' }
    );
    if (!persisted) return false;

    stage = 'broadcast';
    try {
      const published = publishCommentaryUpdate({
        type: 'commentary',
        matchId: persisted.matchId,
        ballId: String(persisted.ballId),
        seq: persisted.seq,
        text: persisted.text,
        createdAt: new Date(persisted.updatedAt || persisted.createdAt).toISOString()
      });
      if (!published) {
        console.warn(JSON.stringify({
          event: 'commentary_update_not_broadcast',
          matchId: persisted.matchId,
          ballId: String(persisted.ballId)
        }));
      }
    } catch (error) {
      console.error(JSON.stringify({
        event: 'commentary_update_broadcast_failed',
        matchId: persisted.matchId,
        ballId: String(persisted.ballId),
        errorName: error?.name || 'Error'
      }));
    }
    completed = true;
  } catch (error) {
    logGenerationFailure(error, stage);
    const failureType = getCommentaryFailureType(error);
    if (failureType) {
      await recordCommentaryFailure(
        ball.matchId,
        failureType,
        error?.geminiDiagnostics?.retryAfterMs,
        COMMENTARY_CIRCUIT_FAILURE_THRESHOLD,
        COMMENTARY_CIRCUIT_OPEN_MS
      );
    }
    const failed = await Commentary.findOneAndUpdate(
      { _id: record._id, status: 'pending' },
      { $set: { status: 'failed', text: null } },
      { returnDocument: 'after' }
    );
    if (failed) publishStatus(failed, 'failed');
  } finally {
    await releaseCommentaryLease(ball.matchId, lease.token);
  }

  if (completed) {
    const latest = await getCommentaryLatest(ball.matchId);
    if (latest && latest.seq > ball.seq &&
        latest.ballId !== String(ball._id)) {
      await generateCommentaryForBall(latest.ballId);
    }
    return true;
  }
  return false;
}

function notifyDrained() {
  if (activeCommentaryCount !== 0 || commentaryQueue.length !== 0) return;
  while (drainWaiters.length) drainWaiters.shift()();
}

function pumpCommentaryQueue() {
  while (activeCommentaryCount < MAX_COMMENTARY_CONCURRENCY && commentaryQueue.length) {
    const jobIndex = commentaryQueue.findIndex((job) =>
      !activeCommentaryMatches.has(job.matchId)
    );
    if (jobIndex === -1) break;
    const [job] = commentaryQueue.splice(jobIndex, 1);
    activeCommentaryCount += 1;
    activeCommentaryMatches.add(job.matchId);
    const finish = () => {
      activeCommentaryCount -= 1;
      activeCommentaryMatches.delete(job.matchId);
      const latest = scheduledCommentary.get(job.matchId);
      if (latest && latest.ballId !== job.ballId) {
        commentaryQueue.push(latest);
      } else {
        scheduledCommentary.delete(job.matchId);
      }
      pumpCommentaryQueue();
      notifyDrained();
    };
    try {
      setImmediate(() => {
        generateCommentaryForBall(job.ballId)
          .catch((error) => logGenerationFailure(error, 'queue'))
          .finally(finish)
          .catch((error) => logGenerationFailure(error, 'queue'));
      });
    } catch (error) {
      logGenerationFailure(error, 'schedule');
      finish();
    }
  }
  notifyDrained();
}

function scheduleCommentary(ball) {
  if (!ball?._id) return false;
  const ballId = String(ball._id);
  const seq = Number(ball.seq) || 0;
  const existing = scheduledCommentary.get(ball.matchId);
  if (existing?.ballId === ballId) return false;
  if (existing && existing.seq > seq) return false;
  const latest = latestCommentaryByMatch.get(ball.matchId);
  if (latest && latest.seq > seq) return false;
  if (!latest || seq > latest.seq) {
    latestCommentaryByMatch.set(ball.matchId, { seq, ballId });
  }
  const job = { matchId: ball.matchId, ballId, seq };
  scheduledCommentary.set(ball.matchId, job);
  void setCommentaryLatest(ball.matchId, seq, ballId).catch((error) => {
    console.error(JSON.stringify({
      event: 'commentary_latest_scheduling_failed',
      matchId: ball.matchId,
      errorName: error?.name || 'Error'
    }));
  });
  if (activeCommentaryMatches.has(ball.matchId)) return true;
  const queuedIndex = commentaryQueue.findIndex((item) =>
    item.matchId === ball.matchId
  );
  if (queuedIndex !== -1) {
    commentaryQueue[queuedIndex] = job;
    return true;
  }
  if (commentaryQueue.length >= MAX_COMMENTARY_QUEUE) {
    console.warn(JSON.stringify({
      event: 'commentary_queue_full',
      matchId: ball.matchId,
      ballId: String(ball._id)
    }));
    return false;
  }
  commentaryQueue.push(job);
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
  COMMENTARY_CIRCUIT_FAILURE_THRESHOLD,
  COMMENTARY_CIRCUIT_OPEN_MS,
  drainCommentaryQueue,
  getCommentaryQueueState: () => ({
    active: activeCommentaryCount,
    queued: commentaryQueue.length
  }),
  generateCommentaryForBall,
  getCommentaryHistory,
  scheduleCommentary
};
