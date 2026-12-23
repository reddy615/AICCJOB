const Match = require('../models/Match');
const Innings = require('../models/Innings');
const Ball = require('../models/Ball');
const Prediction = require('../models/Prediction');
const AppError = require('../utils/AppError');
const { ensureActiveInnings } = require('./inningsService');
const { calculateRunRate, formatOvers } = require('../utils/cricketScoring');

const DEMO_MATCH = {
  matchId: 'demo',
  title: 'Krikbuzz Live Demo Match',
  format: 'T20',
  status: 'live',
  currentInnings: 1,
  cycleNumber: 1,
  teamA: { name: 'Harbor Hawks', shortName: 'HAW' },
  teamB: { name: 'Summit Strikers', shortName: 'STR' },
  battingTeam: 'HAW',
  bowlingTeam: 'STR',
  totalOvers: 20,
  lastSeq: 0
};

async function initializeDemoMatch() {
  await Promise.all([Match.init(), Innings.init(), Ball.init(), Prediction.init()]);
  let match = await Match.findOne({ matchId: DEMO_MATCH.matchId });
  if (!match) {
    try {
      match = await Match.create(DEMO_MATCH);
    } catch (error) {
      if (error.code !== 11000) throw error;
      match = await Match.findOne({ matchId: DEMO_MATCH.matchId });
      if (!match) throw error;
    }
  }
  await ensureActiveInnings(match);
  return match;
}

async function listMatches() {
  const matches = await Match.find({})
    .select('matchId title status format currentInnings')
    .sort({ createdAt: 1 })
    .lean();
  return {
    matches: matches.map(({ matchId, title, status, format, currentInnings }) => ({
      matchId, title, status, format, currentInnings
    }))
  };
}

async function getMatchDetails(matchId) {
  const match = await Match.findOne({ matchId }).lean();
  if (!match) throw new AppError('Match not found', 404);
  const innings = await Innings.findOne({
    matchId,
    cycleNumber: match.cycleNumber,
    inningsNumber: match.currentInnings
  }).lean();
  if (!innings) throw new AppError('Current innings not found', 404);

  return {
    matchId: match.matchId,
    title: match.title,
    format: match.format,
    status: match.status,
    currentInnings: match.currentInnings,
    cycleNumber: match.cycleNumber,
    totalOvers: match.totalOvers,
    teams: { teamA: match.teamA, teamB: match.teamB },
    battingTeam: innings.battingTeam,
    bowlingTeam: innings.bowlingTeam,
    scorecard: {
      runs: innings.totalRuns,
      wickets: innings.wickets,
      overs: formatOvers(innings.legalBalls),
      legalBalls: innings.legalBalls,
      totalBalls: innings.totalBalls,
      runRate: innings.runRate,
      extras: innings.extras,
      wides: innings.wides,
      noBalls: innings.noBalls,
      byes: innings.byes,
      legByes: innings.legByes,
      penaltyRuns: innings.penaltyRuns
    }
  };
}

function validatePositiveQueryInteger(value, name) {
  if (!/^(0|[1-9]\d*)$/.test(value) || !Number.isSafeInteger(Number(value))) {
    throw new AppError(`${name} must be a non-negative safe integer`, 400);
  }
  return Number(value);
}

function mapBall(ball) {
  return {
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
    wides: ball.wides ?? 0,
    noBalls: ball.noBalls ?? 0,
    byes: ball.byes ?? 0,
    legByes: ball.legByes ?? 0,
    penaltyRuns: ball.penaltyRuns,
    completedRuns: ball.completedRuns,
    extraType: ball.extraType,
    isLegal: ball.isLegal,
    isWicket: ball.isWicket,
    scorecard: ball.scorecard,
    wicketType: ball.wicketType,
    dismissedPlayer: ball.dismissedPlayer,
    commentary: ball.commentary,
    createdAt: ball.createdAt
  };
}

function addBallToScorecard(scorecard, ball) {
  scorecard.runs += ball.runs;
  scorecard.wickets += Number(ball.isWicket);
  scorecard.legalBalls += Number(ball.isLegal);
}

function toScorecardSnapshot(scorecard) {
  return {
    runs: scorecard.runs,
    wickets: scorecard.wickets,
    overs: formatOvers(scorecard.legalBalls),
    runRate: calculateRunRate(scorecard.runs, scorecard.legalBalls)
  };
}

async function* iterateRealtimeReplay(matchId, since) {
  const replayCursor = Ball.find({ matchId, seq: { $gt: since } })
    .select('seq cycleNumber inningsNumber overNumber ballInOver runs isLegal isWicket commentary scorecard')
    .sort({ seq: 1 })
    .lean()
    .cursor();
  let scorecard = null;
  let inningsKey = null;

  try {
    for await (const ball of replayCursor) {
      const nextInningsKey = `${ball.cycleNumber}:${ball.inningsNumber}`;
      if (scorecard === null) {
        scorecard = { runs: 0, wickets: 0, legalBalls: 0 };
        const previousCursor = Ball.find({
          matchId,
          cycleNumber: ball.cycleNumber,
          inningsNumber: ball.inningsNumber,
          seq: { $lt: ball.seq }
        }).select('seq runs isLegal isWicket').sort({ seq: 1 }).lean().cursor();
        try {
          for await (const previousBall of previousCursor) {
            addBallToScorecard(scorecard, previousBall);
          }
        } finally {
          await previousCursor.close();
        }
        inningsKey = nextInningsKey;
      } else if (nextInningsKey !== inningsKey) {
        scorecard = { runs: 0, wickets: 0, legalBalls: 0 };
        inningsKey = nextInningsKey;
      }

      addBallToScorecard(scorecard, ball);
      yield {
        type: 'ball',
        matchId,
        seq: ball.seq,
        inningsNumber: ball.inningsNumber,
        overNumber: ball.overNumber,
        ballInOver: ball.ballInOver,
        runs: ball.runs,
        isLegal: ball.isLegal,
        isWicket: ball.isWicket,
        commentary: ball.commentary,
        scorecard: ball.scorecard || toScorecardSnapshot(scorecard)
      };
    }
  } finally {
    await replayCursor.close();
  }
}

async function getBallHistory(matchId, query) {
  const matchExists = await Match.exists({ matchId });
  if (!matchExists) throw new AppError('Match not found', 404);

  const hasSince = query.since !== undefined;
  const hasBefore = query.before !== undefined;
  if (hasSince && (hasBefore || query.limit !== undefined)) {
    throw new AppError('since cannot be combined with limit or before', 400);
  }
  if (hasSince) {
    const since = validatePositiveQueryInteger(query.since, 'since');
    const balls = await Ball.find({ matchId, seq: { $gt: since } })
      .sort({ seq: 1 })
      .lean();
    return { balls: balls.map(mapBall) };
  }

  const limit = query.limit === undefined
    ? 50
    : validatePositiveQueryInteger(query.limit, 'limit');
  if (limit < 1 || limit > 250) throw new AppError('limit must be between 1 and 250', 400);
  const filter = { matchId };
  if (hasBefore) {
    filter.seq = { $lt: validatePositiveQueryInteger(query.before, 'before') };
  }
  const descending = await Ball.find(filter)
    .sort({ seq: -1 })
    .limit(limit + 1)
    .lean();
  const hasMore = descending.length > limit;
  const page = descending.slice(0, limit).reverse();
  return {
    balls: page.map(mapBall),
    pagination: {
      limit,
      hasMore,
      nextBefore: hasMore && page.length ? page[0].seq : null
    }
  };
}

module.exports = {
  DEMO_MATCH,
  initializeDemoMatch,
  listMatches,
  getMatchDetails,
  getBallHistory,
  iterateRealtimeReplay,
  validatePositiveQueryInteger
};
