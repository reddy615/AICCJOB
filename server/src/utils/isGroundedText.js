const ANSWER_PREFIX = 'The available match context suggests';
const NUMBER_WORD_PATTERN = /\b(?:zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|million|first|second|third|couple|dozen|single|double|triple|treble|twice)\b/i;
const STAT_CLAIM_PATTERN = /\b(?:runs?|wickets?|overs?|balls?|extras?|wides?|no[- ]?balls?|byes?|leg[- ]?byes?|score(?:card)?|strike rate|economy|average|partnership|target|boundary|boundaries|fours?|sixes?|run rate|dismiss(?:al|ed)?)\b/i;
const COMMENTARY_STAT_PATTERN = /\b(?:score(?:card)?|overs?|run rate|strike rate|economy|average|statistics?|figures|extras?|target|partnership)\b/i;
const SIX_STYLE_PATTERN = /\b(?:enormous|huge|massive|clears? the ropes|soars? over|sails? over)\b/i;
const SHOT_PATTERN = /\b(?:shot|strike|drive|hit|timed|launch(?:es|ed)?|loft(?:s|ed)?|swing|gap)\b/i;
const PROPER_NAME_PATTERN = /\b[A-Z][a-z]+(?:[ '-][A-Z][a-z]+)+\b|\b[A-Z]{2,}\b/g;
const COMMENTARY_OPENERS = new Set([
  'A', 'An', 'The', 'What', 'That', "That's", 'That’s', 'No', 'Too', 'Beautifully',
  'Tightly', 'Firmly', 'Powerfully', 'Nicely', 'Well'
]);

function containsMatchName(text, context) {
  const battingFigures = Array.isArray(context?.battingFigures)
    ? context.battingFigures
    : [];
  const bowlingFigures = Array.isArray(context?.bowlingFigures)
    ? context.bowlingFigures
    : [];
  const candidates = [
    context?.match?.teamA?.name,
    context?.match?.teamA?.shortName,
    context?.match?.teamB?.name,
    context?.match?.teamB?.shortName,
    context?.innings?.battingTeam?.name,
    context?.innings?.bowlingTeam?.name,
    ...battingFigures.map(({ player }) => player),
    ...bowlingFigures.map(({ player }) => player)
  ].filter((name) => typeof name === 'string' && name.trim());
  return candidates.some((name) => {
    const escapedName = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`\\b${escapedName}\\b`, 'i').test(text);
  });
}

function hasUnsupportedName(text, context, strict = false) {
  if (containsMatchName(text, context)) return true;
  if ([...text.matchAll(PROPER_NAME_PATTERN)].length > 0) return true;
  if (!strict) {
    const firstWord = text.match(/^[("'“]?([A-Z][A-Za-z'’-]*)/)?.[1];
    if (!firstWord || !COMMENTARY_OPENERS.has(firstWord)) return true;
    const rest = text.slice(firstWord.length);
    return /\b[A-Z][a-z]+\b/.test(rest);
  }
  return [...text.matchAll(/\b[A-Z][a-z]+\b/g)]
    .some((match) => match.index > 0);
}

function isGroundedAnswer(text, context) {
  return typeof text === 'string' &&
    text.startsWith(ANSWER_PREFIX) &&
    !/\d/.test(text) &&
    !NUMBER_WORD_PATTERN.test(text) &&
    !STAT_CLAIM_PATTERN.test(text) &&
    !hasUnsupportedName(text, context, true);
}

function isGroundedCommentary(text, context) {
  if (typeof text !== 'string' || /\d/.test(text) || containsMatchName(text, context)) {
    return false;
  }
  if (COMMENTARY_STAT_PATTERN.test(text)) return false;

  const ball = context?.ball;
  if (!ball) return false;
  if (SIX_STYLE_PATTERN.test(text) && ball.batsmanRuns !== 6) return false;
  if (SHOT_PATTERN.test(text) && ball.batsmanRuns === 0) return false;

  const numberWords = [...text.matchAll(new RegExp(NUMBER_WORD_PATTERN.source, 'gi'))]
    .map(([word]) => word.toLowerCase());
  if (numberWords.some((word) => {
    const unrelatedCountUnit =
      /\b(?:wickets?|overs?|balls?|extras?|wides?|no[- ]?balls?|byes?|leg[- ]?byes?|deliveries?|players?|innings?|teams?|four boundaries|six boundaries)\b/i
        .test(text);
    if (word === 'four') {
      return ball.batsmanRuns !== 4 || unrelatedCountUnit ||
        (/\bfour runs?\b/i.test(text) && ball.runs !== 4) ||
        !/\b(?:four runs?|a four|boundar(?:y|ies))\b/i.test(text);
    }
    if (word === 'six') {
      return ball.batsmanRuns !== 6 || unrelatedCountUnit ||
        (/\bsix runs?\b/i.test(text) && ball.runs !== 6) ||
        !/\b(?:six runs?|a six|boundar(?:y|ies)|ropes?)\b/i.test(text);
    }
    return true;
  })) return false;

  if (hasUnsupportedName(text, context)) return false;

  const claims = [
    [/\b(?:wicket|dismiss(?:al|ed)|out|breakthrough)\b/i, ball.isWicket === true],
    [/\bwide\b/i, Number(ball.wides) > 0 || ball.extraType === 'wide'],
    [/\bno[- ]?ball\b|\boversteps?\b|\boverstepped\b/i, Number(ball.noBalls) > 0 || ball.extraType === 'no-ball'],
    [/\bleg[- ]?byes?\b/i, Number(ball.legByes) > 0 || ball.extraType === 'leg-bye'],
    [/\bbyes?\b/i, Number(ball.byes) > 0 || ball.extraType === 'bye'],
    [/\bboundar(?:y|ies)\b/i, ball.batsmanRuns === 4 || ball.batsmanRuns === 6],
    [/\b(?:four|fours)\b/i, ball.batsmanRuns === 4],
    [/\b(?:six|sixes|clears? the (?:boundary|ropes))\b/i, ball.batsmanRuns === 6],
    [/\b(?:dot ball|no run|without scoring|no room to score)\b/i, ball.runs === 0]
  ];
  return claims.every(([pattern, supported]) => !pattern.test(text) || supported);
}

function isGroundedText(text, context, type = 'answer') {
  return type === 'commentary'
    ? isGroundedCommentary(text, context)
    : isGroundedAnswer(text, context);
}

module.exports = isGroundedText;
module.exports.ANSWER_PREFIX = ANSWER_PREFIX;
