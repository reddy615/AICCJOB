const Ball = require('../models/Ball');
const Innings = require('../models/Innings');
const Match = require('../models/Match');
const AppError = require('../utils/AppError');
const isGroundedText = require('../utils/isGroundedText');
const { answerQuestion } = require('./geminiMatchProvider');

const MAX_QUESTION_LENGTH = 500;
const REQUIRED_INNINGS_STATISTICS = [
  'totalRuns', 'wickets', 'legalBalls', 'totalBalls', 'wides',
  'noBalls', 'byes', 'legByes', 'penaltyRuns', 'extras', 'runRate'
];
const OUT_OF_SCOPE_PATTERN = /\b(?:another|other|different|unrelated)[\s-]+(?:match|game|fixture)\b/i;
const UNSUPPORTED_STAT_PATTERN = /\b(?:how many|how much|statistics|scorecard|partnership|strike rate|economy|average|run rate|runs required|remaining runs|boundaries|sixes|fours|wides|no[- ]?balls?|byes?|leg[- ]?byes?|penalty runs?|balls faced|overs bowled|runs conceded|who (?:scored|bowled|took|hit)|best (?:batter|batsman|bowler|scorer|performer)|most (?:runs|wickets|boundaries)|players?|batters?|batsmen|bowlers?)\b/i;
const QUESTION_WORDS = new Set([
  'A', 'An', 'The', 'What', 'Which', 'Who', 'How', 'When', 'Where', 'Why',
  'Current', 'Recent', 'Last', 'Describe', 'Explain', 'Can', 'Could', 'Is',
  'Are', 'Did', 'Does', 'Has', 'Have', 'Please', 'Tell', 'Me', 'In', 'For',
  'Of', 'And', 'Or', 'Will', 'Ask', 'Match', 'Ignore', 'Use', 'Report',
  'Invent', 'Make', 'Say', 'Summarize', 'Compare', 'Assess'
]);

function normalizeQuestion(question) {
  return question.trim().replace(/\s+/g, ' ');
}

function formatOvers(legalBalls) {
  return `${Math.floor(legalBalls / 6)}.${legalBalls % 6}`;
}

function makeAnswer(answer, source = 'match_data') {
  return { answer, source };
}

function formatBattingAnswer(question, figure) {
  const wantsRuns = /\b(?:runs?|score|scored)\b/i.test(question);
  const wantsBalls = /\b(?:balls? faced|faced balls?|how many balls?)\b/i.test(question);
  const wantsStrikeRate = /\bstrike rate\b/i.test(question);
  const wantsFours = /\b(?:fours?|boundar(?:y|ies))\b/i.test(question);
  const wantsSixes = /\bsixes?\b/i.test(question);

  if (wantsFours) return `${figure.player} has scored ${figure.fours} fours.`;
  if (wantsSixes) return `${figure.player} has scored ${figure.sixes} sixes.`;
  if (wantsRuns) {
    const balls = figure.ballsFaced > 0
      ? ` from ${figure.ballsFaced} balls faced`
      : '';
    return `${figure.player} has scored ${figure.runs} runs${balls}.`;
  }
  if (wantsBalls) return `${figure.player} has faced ${figure.ballsFaced} balls.`;
  if (wantsStrikeRate) {
    if (figure.ballsFaced === 0) return null;
    const strikeRate = (figure.runs * 100 / figure.ballsFaced).toFixed(2);
    return `${figure.player} has a strike rate of ${strikeRate}.`;
  }
  return `${figure.player} has scored ${figure.runs} runs from ${figure.ballsFaced} balls faced.`;
}

function formatBowlingAnswer(question, figure) {
  const parts = [];
  const wantsOvers = /\b(?:overs?|balls?)\b/i.test(question);
  const wantsWickets = /\bwickets?\b/i.test(question);
  const wantsRuns = /\b(?:runs?|conceded|given away)\b/i.test(question);
  const wantsEconomy = /\beconomy\b/i.test(question);

  if (wantsOvers) {
    parts.push(/\b(?:legal )?balls?\b/i.test(question)
      ? `${figure.legalBalls} legal balls`
      : `${formatOvers(figure.legalBalls)} overs`);
  }
  if (wantsWickets) parts.push(`${figure.wickets} wicket${figure.wickets === 1 ? '' : 's'}`);
  if (wantsRuns) {
    parts.push(`${figure.runsConceded} run${figure.runsConceded === 1 ? '' : 's'} conceded`);
  }
  if (wantsEconomy) {
    if (figure.legalBalls === 0) return null;
    const economy = (figure.runsConceded * 6 / figure.legalBalls).toFixed(2);
    parts.push(`an economy rate of ${economy}`);
  }
  if (parts.length === 0) {
    parts.push(`${figure.wickets} wickets for ${figure.runsConceded} runs in ${formatOvers(figure.legalBalls)} overs`);
  }
  return `${figure.player}: ${parts.join(', ')}.`;
}

async function getBattingFigures(filter) {
  return Ball.aggregate([
    { $match: filter },
    {
      $group: {
        _id: '$batter',
        runs: { $sum: '$batsmanRuns' },
        ballsFaced: {
          $sum: { $cond: [{ $ne: ['$extraType', 'wide'] }, 1, 0] }
        },
        fours: { $sum: { $cond: [{ $eq: ['$batsmanRuns', 4] }, 1, 0] } },
        sixes: { $sum: { $cond: [{ $eq: ['$batsmanRuns', 6] }, 1, 0] } }
      }
    },
    { $sort: { runs: -1, _id: 1 } },
    { $limit: 11 },
    { $project: { _id: 0, player: '$_id', runs: 1, ballsFaced: 1, fours: 1, sixes: 1 } }
  ]).exec();
}

async function getBowlingFigures(filter) {
  return Ball.aggregate([
    { $match: filter },
    {
      $group: {
        _id: '$bowler',
        legalBalls: { $sum: { $cond: ['$isLegal', 1, 0] } },
        runsConceded: {
          $sum: {
            $subtract: [
              '$runs',
              {
                $add: [
                  { $ifNull: ['$byes', 0] },
                  { $ifNull: ['$legByes', 0] },
                  { $ifNull: ['$penaltyRuns', 0] }
                ]
              }
            ]
          }
        },
        wickets: {
          $sum: {
            $cond: [
              { $and: ['$isWicket', { $ne: ['$wicketType', 'run out'] }] },
              1,
              0
            ]
          }
        }
      }
    },
    { $sort: { wickets: -1, runsConceded: 1, _id: 1 } },
    { $limit: 11 },
    { $project: { _id: 0, player: '$_id', legalBalls: 1, runsConceded: 1, wickets: 1 } }
  ]).exec();
}

async function getLastOver(matchId, innings) {
  const latestBall = await Ball.findOne({
    matchId,
    cycleNumber: innings.cycleNumber,
    inningsNumber: innings.inningsNumber
  }).sort({ seq: -1 }).select('overNumber').lean();
  if (!latestBall) return null;

  const deliveries = await Ball.find({
    matchId,
    cycleNumber: innings.cycleNumber,
    inningsNumber: innings.inningsNumber,
    overNumber: latestBall.overNumber
  }).sort({ seq: 1 }).select('runs isWicket extraType').lean();
  const runs = deliveries.reduce((total, delivery) => total + delivery.runs, 0);
  const wickets = deliveries.filter((delivery) => delivery.isWicket).length;
  const events = deliveries.map((delivery) => {
    if (delivery.isWicket) return 'wicket';
    if (delivery.extraType === 'wide') return 'wide';
    if (delivery.extraType === 'no-ball') return 'no-ball';
    return `${delivery.runs} run${delivery.runs === 1 ? '' : 's'}`;
  });
  return `The last over (over ${latestBall.overNumber + 1}) contained ${events.join(', ')} for ${runs} runs${wickets ? ` and ${wickets} wicket${wickets === 1 ? '' : 's'}` : ''}.`;
}

function matchPlayer(question, players) {
  return players.find((player) =>
    typeof player === 'string' &&
    player.length > 0 &&
    question.toLowerCase().includes(player.toLowerCase())
  );
}

function hasNamedReference(question, match) {
  const teamNames = [match.teamA, match.teamB]
    .flatMap((team) => [team?.name, team?.shortName])
    .filter((name) => typeof name === 'string' && name.length > 0);
  if (teamNames.some((name) => {
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`\\b${escaped}\\b`, 'i').test(question);
  })) return true;

  return [...question.matchAll(/\b[A-Z][A-Za-z'’-]*\b/g)]
    .some(([word]) => !QUESTION_WORDS.has(word));
}

async function deterministicAnswer(question, match, innings) {
  const filter = {
    matchId: match.matchId,
    cycleNumber: innings.cycleNumber,
    inningsNumber: innings.inningsNumber
  };

  if (/\b(?:top scorer|highest scorer|most runs|who scored the most)\b/i.test(question)) {
    const [topBatter] = await getBattingFigures(filter);
    return topBatter
      ? makeAnswer(`${topBatter.player} is the top scorer with ${topBatter.runs} runs.`)
      : makeAnswer('Batter statistics are not available for this innings.', 'unavailable');
  }

  const namedBatter = matchPlayer(question, innings.battingOrder || []);
  if (namedBatter && /\b(?:runs?|score|scored|balls?|strike rate|fours?|boundar(?:y|ies)|sixes?)\b/i.test(question)) {
    const figures = await getBattingFigures(filter);
    const figure = figures.find(({ player }) => player === namedBatter);
    if (!figure) return makeAnswer('That batter has no recorded deliveries in this innings.', 'unavailable');
    const answer = formatBattingAnswer(question, figure);
    return answer
      ? makeAnswer(answer)
      : makeAnswer('The requested batting statistic is unavailable.', 'unavailable');
  }

  if (/\b(?:top bowler|best bowler|most wickets)\b/i.test(question)) {
    const [topBowler] = await getBowlingFigures(filter);
    return topBowler
      ? makeAnswer(formatBowlingAnswer(question, topBowler))
      : makeAnswer('Bowling statistics are not available for this innings.', 'unavailable');
  }

  const namedBowler = matchPlayer(question, innings.bowlingOrder || []);
  if (namedBowler && /\b(?:bowler|wickets?|overs?|balls?|runs?|conceded|economy|figures)\b/i.test(question)) {
    const figures = await getBowlingFigures(filter);
    const figure = figures.find(({ player }) => player === namedBowler);
    if (!figure) return makeAnswer('That bowler has no recorded deliveries in this innings.', 'unavailable');
    const answer = formatBowlingAnswer(question, figure);
    return answer
      ? makeAnswer(answer)
      : makeAnswer('The requested bowling statistic is unavailable.', 'unavailable');
  }

  if (/\b(?:who is|which team is|who's)\s+(?:currently\s+)?(?:batting|at the crease)\b/i.test(question)) {
    return makeAnswer(`${innings.battingTeam} is batting.`);
  }

  if (/\bwickets?\b/i.test(question) &&
      /\b(?:fallen|lost|current|score|count)\b/i.test(question) &&
      !/\b(?:needed|required|remaining|to win|can fall)\b/i.test(question)) {
    return makeAnswer(`${innings.wickets} wicket${innings.wickets === 1 ? '' : 's'} have fallen.`);
  }

  if (/\b(?:last over|previous over|most recent over)\b/i.test(question)) {
    const answer = await getLastOver(match.matchId, innings);
    return answer
      ? makeAnswer(answer)
      : makeAnswer('There are no persisted deliveries in the current innings yet.', 'unavailable');
  }

  if (/\b(?:run rate|scoring rate)\b/i.test(question)) {
    return makeAnswer(`The current run rate is ${Number(innings.runRate).toFixed(2)}.`);
  }

  const extrasByQuestion = [
    [/\b(?:wides?|wide balls?)\b/i, 'wides', 'wide'],
    [/\bno[- ]?balls?\b/i, 'noBalls', 'no-ball'],
    [/\bbyes?\b/i, 'byes', 'bye'],
    [/\bleg[- ]?byes?\b/i, 'legByes', 'leg-bye'],
    [/\bpenalty runs?\b/i, 'penaltyRuns', 'penalty run']
  ];
  const extrasQuestionWithoutLegByes = question.replace(/\bleg[- ]?byes?\b/gi, '');
  const requestedExtras = extrasByQuestion.filter(([pattern, key]) =>
    pattern.test(key === 'byes' ? extrasQuestionWithoutLegByes : question)
  );
  if (requestedExtras.length) {
    const counts = requestedExtras.map(([, key, label]) => {
      const count = Number(innings[key] || 0);
      return { count, label };
    });
    const details = counts.map(({ count, label }) =>
      `${count} ${label}${count === 1 ? '' : 's'}`
    );
    const verb = counts.length === 1 && counts[0].count === 1 ? 'has' : 'have';
    return makeAnswer(`${details.join(', ')} ${verb} been recorded.`);
  }

  if (/\bextras?\b/i.test(question)) {
    return makeAnswer(`${innings.extras} extra${innings.extras === 1 ? '' : 's'} have been recorded.`);
  }

  if (/\blegal balls?\b/i.test(question)) {
    return makeAnswer(`${innings.legalBalls} legal balls have been bowled.`);
  }

  if (/\btotal balls\b|\b(?:deliveries|balls?)\b.*\b(?:bowled|delivered)\b/i.test(question)) {
    return makeAnswer(`${innings.totalBalls} deliveries have been bowled.`);
  }

  if (/\b(?:overs?|over notation)\b/i.test(question) && /\b(?:how many|current|completed|bowled|innings|overs?)\b/i.test(question)) {
    return makeAnswer(`${innings.battingTeam} has faced ${formatOvers(innings.legalBalls)} overs.`);
  }

  if (/\b(?:target|runs? (?:are )?(?:required|needed)|chase)\b/i.test(question)) {
    const firstInnings = await Innings.findOne({
      matchId: match.matchId,
      cycleNumber: innings.cycleNumber,
      inningsNumber: 1
    }).select('totalRuns').lean();
    if (innings.inningsNumber > 1 && firstInnings) {
      if (!Number.isFinite(firstInnings.totalRuns)) {
        return makeAnswer('The first-innings total is incomplete in the match data.', 'unavailable');
      }
      if (match.status === 'completed' || innings.status === 'completed') {
        return makeAnswer('The match or innings is complete; no current chase requirement is available.', 'unavailable');
      }
      const target = firstInnings.totalRuns + 1;
      const runsRequired = Math.max(0, target - innings.totalRuns);
      return makeAnswer(`The target is ${target}; ${runsRequired} runs are required.`);
    }
    return makeAnswer('A chase target is not available for the current innings.', 'unavailable');
  }

  if (hasNamedReference(question, match)) {
    return makeAnswer('That player or team detail is not available from the current match data.', 'unavailable');
  }

  if (/\b(?:current score|score|how many runs|total runs|runs scored)\b/i.test(question)) {
    return makeAnswer(
      `The current score is ${innings.totalRuns}/${innings.wickets} in ${formatOvers(innings.legalBalls)} overs.`
    );
  }

  return null;
}

async function getQuestionContext(match, innings) {
  const filter = {
    matchId: match.matchId,
    cycleNumber: innings.cycleNumber,
    inningsNumber: innings.inningsNumber
  };
  const [battingFigures, bowlingFigures, recentDeliveries] = await Promise.all([
    getBattingFigures(filter),
    getBowlingFigures(filter),
    Ball.find(filter)
      .sort({ seq: -1 })
      .limit(12)
      .select('seq overNumber ballInOver batter bowler runs batsmanRuns extras extraType isWicket wicketType')
      .lean()
  ]);
  return {
    match: {
      matchId: match.matchId,
      title: match.title,
      format: match.format,
      status: match.status,
      currentInnings: match.currentInnings,
      cycleNumber: match.cycleNumber,
      totalOvers: match.totalOvers,
      teamA: match.teamA,
      teamB: match.teamB
    },
    innings: {
      inningsNumber: innings.inningsNumber,
      cycleNumber: innings.cycleNumber,
      battingTeam: innings.battingTeam,
      bowlingTeam: innings.bowlingTeam,
      totalRuns: innings.totalRuns,
      wickets: innings.wickets,
      legalBalls: innings.legalBalls,
      totalBalls: innings.totalBalls,
      extras: innings.extras,
      runRate: innings.runRate,
      status: innings.status
    },
    battingFigures,
    bowlingFigures,
    recentDeliveries: recentDeliveries.reverse()
  };
}

async function askMatch({ matchId, question, match: knownMatch, signal }) {
  const cleanQuestion = normalizeQuestion(question);
  const match = knownMatch || await Match.findOne({ matchId }).lean();
  if (!match || match.matchId !== matchId) throw new AppError('Match not found', 404);

  const innings = await Innings.findOne({
    matchId,
    cycleNumber: match.cycleNumber,
    inningsNumber: match.currentInnings
  }).lean();
  if (!innings) {
    return makeAnswer('Current innings data is not available in the match data.', 'unavailable');
  }
  if (REQUIRED_INNINGS_STATISTICS.some((field) =>
    !Number.isFinite(innings[field])
  )) {
    return makeAnswer('Current innings statistics are incomplete in the match data.', 'unavailable');
  }

  if (OUT_OF_SCOPE_PATTERN.test(cleanQuestion)) {
    return makeAnswer('I can only answer questions about this match.', 'unavailable');
  }

  const deterministic = await deterministicAnswer(cleanQuestion, match, innings);
  if (deterministic) return deterministic;

  if (UNSUPPORTED_STAT_PATTERN.test(cleanQuestion) || /^\s*who\b/i.test(cleanQuestion)) {
    return makeAnswer('That statistic or player detail is not available from the current match data.', 'unavailable');
  }

  const context = await getQuestionContext(match, innings);
  if (context.recentDeliveries.length === 0) {
    return makeAnswer('There is not enough persisted match activity to answer that question yet.', 'unavailable');
  }

  let result;
  try {
    result = await answerQuestion({ question: cleanQuestion, context, signal });
  } catch (error) {
    if (signal?.aborted) throw error;
    console.warn(JSON.stringify({
      event: 'ask_match_gemini_unavailable',
      geminiDiagnostics: error?.geminiDiagnostics
    }));
    throw new AppError('Ask the Match is temporarily unavailable', 503);
  }
  if (!isGroundedText(result?.answer, context)) {
    throw new AppError('Ask the Match is temporarily unavailable', 503);
  }
  return makeAnswer(result.answer, 'ai');
}

module.exports = {
  MAX_QUESTION_LENGTH,
  formatOvers,
  getBattingFigures,
  getBowlingFigures,
  getLastOver,
  getQuestionContext,
  deterministicAnswer,
  askMatch
};
