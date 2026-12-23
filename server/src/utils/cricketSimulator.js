const WICKET_PROBABILITY = 0.05;

const OUTCOME_WEIGHTS = [
  { extraType: 'none', batsmanRuns: 0, extras: 0, weight: 30 },
  { extraType: 'none', batsmanRuns: 1, extras: 0, weight: 25 },
  { extraType: 'none', batsmanRuns: 2, extras: 0, weight: 12 },
  { extraType: 'none', batsmanRuns: 3, extras: 0, weight: 3 },
  { extraType: 'none', batsmanRuns: 4, extras: 0, weight: 15 },
  { extraType: 'none', batsmanRuns: 6, extras: 0, weight: 8 },
  { extraType: 'wide', batsmanRuns: 0, extras: 1, weight: 3 },
  { extraType: 'no-ball', batsmanRuns: 0, extras: 1, weight: 1 },
  { extraType: 'bye', batsmanRuns: 0, extras: 1, weight: 1.5 },
  { extraType: 'leg-bye', batsmanRuns: 0, extras: 1, weight: 1.5 }
];

const WICKET_WEIGHTS = [
  { wicketType: 'bowled', weight: 25 },
  { wicketType: 'caught', weight: 35 },
  { wicketType: 'lbw', weight: 15 },
  { wicketType: 'run out', weight: 15 },
  { wicketType: 'stumped', weight: 10 }
];

function weightedChoice(items, random = Math.random) {
  const totalWeight = items.reduce((total, item) => total + item.weight, 0);
  let cursor = random() * totalWeight;
  for (const item of items) {
    cursor -= item.weight;
    if (cursor < 0) return item;
  }
  return items[items.length - 1];
}

function buildCommentary({ batter, bowler, runs, extraType, isWicket, wicketType }) {
  if (isWicket) return `WICKET! ${bowler} dismisses ${batter} (${wicketType}).`;
  if (extraType === 'wide') return `${bowler} bowls a wide.`;
  if (extraType === 'no-ball') return `${bowler} oversteps for a no-ball.`;
  if (extraType === 'bye') return `The batting side adds ${runs} bye run${runs === 1 ? '' : 's'}.`;
  if (extraType === 'leg-bye') return `The batting side adds ${runs} leg-bye run${runs === 1 ? '' : 's'}.`;
  if (runs === 0) return `${bowler} to ${batter}, no run.`;
  if (runs === 4) return `${batter} finds the boundary for four.`;
  if (runs === 6) return `${batter} launches it for six!`;
  return `${batter} takes ${runs} run${runs === 1 ? '' : 's'}.`;
}

function simulateDelivery(innings, random = Math.random) {
  const batter = innings.onStrike;
  const bowler = innings.currentBowler;
  let outcome;

  if (random() < WICKET_PROBABILITY) {
    const { wicketType } = weightedChoice(WICKET_WEIGHTS, random);
    const hasWide = wicketType === 'stumped' && random() < 0.08;
    const extraType = hasWide ? 'wide' : 'none';
    const extras = hasWide ? 1 : 0;
    const dismissedPlayer = wicketType === 'run out' && random() < 0.25
      ? innings.offStrike
      : batter;
    const batsmanRuns = wicketType === 'run out' && random() < 0.15 ? 1 : 0;
    outcome = {
      batter, bowler, batsmanRuns, extras,
      runs: batsmanRuns + extras,
      extraType,
      isLegal: extraType !== 'wide',
      isWicket: true,
      wicketType,
      dismissedPlayer,
      completedRuns: batsmanRuns,
      penaltyRuns: 0
    };
  } else {
    const { weight: _weight, ...chosen } = weightedChoice(OUTCOME_WEIGHTS, random);
    const completedRuns = chosen.extraType === 'wide'
      ? chosen.extras - 1
      : chosen.extraType === 'no-ball'
        ? chosen.batsmanRuns
        : chosen.extraType === 'bye' || chosen.extraType === 'leg-bye'
          ? chosen.extras
          : chosen.batsmanRuns;
    outcome = {
      ...chosen,
      batter,
      bowler,
      runs: chosen.batsmanRuns + chosen.extras,
      isLegal: chosen.extraType !== 'wide' && chosen.extraType !== 'no-ball',
      isWicket: false,
      wicketType: null,
      dismissedPlayer: null,
      completedRuns,
      penaltyRuns: 0
    };
  }

  outcome.commentary = buildCommentary({
    batter: outcome.batter,
    bowler: outcome.bowler,
    runs: outcome.runs,
    extraType: outcome.extraType,
    isWicket: outcome.isWicket,
    wicketType: outcome.wicketType
  });
  return outcome;
}

module.exports = {
  WICKET_PROBABILITY,
  OUTCOME_WEIGHTS,
  WICKET_WEIGHTS,
  weightedChoice,
  simulateDelivery
};
