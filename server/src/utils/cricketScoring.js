const EXTRA_TYPES = ['none', 'wide', 'no-ball', 'bye', 'leg-bye'];
const WICKET_TYPES = ['bowled', 'caught', 'lbw', 'run out', 'stumped'];
const EXTRA_BREAKDOWN_FIELDS = ['wides', 'noBalls', 'byes', 'legByes'];

function formatOvers(legalBalls) {
  if (!Number.isInteger(legalBalls) || legalBalls < 0) {
    throw new TypeError('legalBalls must be a non-negative integer');
  }
  return `${Math.floor(legalBalls / 6)}.${legalBalls % 6}`;
}

function calculateRunRate(totalRuns, legalBalls) {
  if (!Number.isInteger(totalRuns) || totalRuns < 0 ||
      !Number.isInteger(legalBalls) || legalBalls < 0) {
    throw new TypeError('Score and legal balls must be non-negative integers');
  }
  if (legalBalls === 0) return 0;
  return Math.round((totalRuns * 600) / legalBalls) / 100;
}

function getExtraBreakdown(delivery) {
  const explicitBreakdown = EXTRA_BREAKDOWN_FIELDS.some((field) => delivery[field] !== undefined);
  if (explicitBreakdown) {
    return Object.fromEntries(EXTRA_BREAKDOWN_FIELDS.map((field) => [
      field,
      delivery[field] ?? 0
    ]));
  }

  const deliveryExtras = Math.max(0, delivery.extras - (delivery.penaltyRuns ?? 0));
  return {
    wides: delivery.extraType === 'wide' ? deliveryExtras : 0,
    noBalls: delivery.extraType === 'no-ball' ? deliveryExtras : 0,
    byes: delivery.extraType === 'bye' ? deliveryExtras : 0,
    legByes: delivery.extraType === 'leg-bye' ? deliveryExtras : 0
  };
}

function validateDelivery(delivery, innings) {
  const integerFields = [
    'batsmanRuns', 'extras', 'penaltyRuns', 'completedRuns',
    ...EXTRA_BREAKDOWN_FIELDS
  ];
  for (const field of integerFields) {
    if (delivery[field] !== undefined &&
        (!Number.isInteger(delivery[field]) || delivery[field] < 0)) {
      throw new TypeError(`${field} must be a non-negative integer`);
    }
  }
  if (!EXTRA_TYPES.includes(delivery.extraType)) {
    throw new TypeError('Invalid extra type');
  }
  const breakdown = getExtraBreakdown(delivery);
  const categorizedExtras = EXTRA_BREAKDOWN_FIELDS.reduce(
    (total, field) => total + breakdown[field], 0
  );
  if (categorizedExtras + (delivery.penaltyRuns ?? 0) !== delivery.extras) {
    throw new TypeError('Extra breakdown and penalty runs must equal total extras');
  }
  if ((breakdown.byes && breakdown.legByes) ||
      (delivery.batsmanRuns > 0 && (breakdown.byes || breakdown.legByes))) {
    throw new TypeError('A delivery cannot combine batsman runs, byes, and leg byes');
  }
  const expectedLegal = delivery.extraType !== 'wide' && delivery.extraType !== 'no-ball';
  if (delivery.isLegal !== expectedLegal) {
    throw new TypeError('Delivery legality does not match its extra type');
  }
  const expectedRuns = delivery.batsmanRuns + delivery.extras;
  if (delivery.runs !== expectedRuns) {
    throw new TypeError('Total runs must equal batsman runs plus extras');
  }
  if (delivery.extraType === 'wide' &&
      (delivery.batsmanRuns !== 0 || breakdown.wides < 1 ||
        breakdown.noBalls || breakdown.byes || breakdown.legByes)) {
    throw new TypeError('A wide must add at least one extra and no batsman runs');
  }
  if (delivery.extraType === 'no-ball' && (breakdown.noBalls < 1 || breakdown.wides)) {
    throw new TypeError('A no-ball must add at least one extra');
  }
  if (delivery.extraType === 'bye' &&
      (delivery.batsmanRuns !== 0 || breakdown.byes < 1 ||
        breakdown.wides || breakdown.noBalls || breakdown.legByes)) {
    throw new TypeError('Byes must be scored as extras');
  }
  if (delivery.extraType === 'leg-bye' &&
      (delivery.batsmanRuns !== 0 || breakdown.legByes < 1 ||
        breakdown.wides || breakdown.noBalls || breakdown.byes)) {
    throw new TypeError('Leg byes must be scored as extras');
  }
  if (delivery.extraType === 'none' && categorizedExtras > 0) {
    throw new TypeError('A delivery without an extra type cannot include delivery extras');
  }
  const expectedCompletedRuns = delivery.batsmanRuns +
    breakdown.byes + breakdown.legByes +
    (delivery.extraType === 'wide' ? Math.max(0, breakdown.wides - 1) : 0);
  if ((delivery.completedRuns ?? 0) !== expectedCompletedRuns) {
    throw new TypeError('Completed runs do not match the delivery outcome');
  }

  if (delivery.isWicket) {
    if (!WICKET_TYPES.includes(delivery.wicketType)) {
      throw new TypeError('A wicket requires a valid wicket type');
    }
    if (![innings.onStrike, innings.offStrike].includes(delivery.dismissedPlayer)) {
      throw new TypeError('Dismissed player must be one of the active batters');
    }
    if (delivery.extraType === 'no-ball' && delivery.wicketType !== 'run out') {
      throw new TypeError('Only a run out can be recorded from a no-ball');
    }
    if (delivery.extraType === 'wide' &&
        !['run out', 'stumped'].includes(delivery.wicketType)) {
      throw new TypeError('A wide can only dismiss a batter by run out or stumping');
    }
    if (['bowled', 'caught', 'lbw'].includes(delivery.wicketType) &&
        (delivery.extraType !== 'none' || delivery.batsmanRuns !== 0 ||
          categorizedExtras !== 0)) {
      throw new TypeError(`${delivery.wicketType} cannot be recorded with runs or delivery extras`);
    }
  } else if (delivery.wicketType || delivery.dismissedPlayer) {
    throw new TypeError('A non-wicket delivery cannot include a dismissal');
  }
}

function applyDeliveryToInnings(innings, delivery, totalOvers) {
  validateDelivery(delivery, innings);
  if (!Number.isInteger(totalOvers) || totalOvers < 1) {
    throw new TypeError('totalOvers must be a positive integer');
  }

  const completedRuns = delivery.completedRuns ?? 0;
  let onStrike = innings.onStrike;
  let offStrike = innings.offStrike;
  if (completedRuns % 2 === 1) [onStrike, offStrike] = [offStrike, onStrike];

  const wickets = innings.wickets + Number(delivery.isWicket);
  let nextBatterIndex = innings.nextBatterIndex;
  if (delivery.isWicket && wickets < 10) {
    const replacement = innings.battingOrder[nextBatterIndex];
    if (!replacement) throw new TypeError('No replacement batter is available');
    if (onStrike === delivery.dismissedPlayer) onStrike = replacement;
    else offStrike = replacement;
    nextBatterIndex += 1;
  }

  const legalBalls = innings.legalBalls + Number(delivery.isLegal);
  const totalBalls = innings.totalBalls + 1;
  const inningsComplete = wickets >= 10 || legalBalls >= totalOvers * 6;
  if (delivery.isLegal && legalBalls % 6 === 0 && !inningsComplete) {
    [onStrike, offStrike] = [offStrike, onStrike];
  }

  const breakdown = getExtraBreakdown(delivery);
  const wides = innings.wides + breakdown.wides;
  const noBalls = innings.noBalls + breakdown.noBalls;
  const byes = innings.byes + breakdown.byes;
  const legByes = innings.legByes + breakdown.legByes;
  const penaltyRuns = innings.penaltyRuns + (delivery.penaltyRuns ?? 0);
  const extras = innings.extras + delivery.extras;
  const totalRuns = innings.totalRuns + delivery.runs;

  return {
    totalRuns,
    wickets,
    legalBalls,
    totalBalls,
    wides,
    noBalls,
    byes,
    legByes,
    penaltyRuns,
    extras,
    runRate: calculateRunRate(totalRuns, legalBalls),
    status: inningsComplete ? 'completed' : 'live',
    onStrike,
    offStrike,
    nextBatterIndex,
    inningsComplete,
    currentBowler: innings.bowlingOrder[
      Math.floor(legalBalls / 6) % innings.bowlingOrder.length
    ] || innings.currentBowler
  };
}

module.exports = {
  EXTRA_TYPES,
  WICKET_TYPES,
  EXTRA_BREAKDOWN_FIELDS,
  formatOvers,
  calculateRunRate,
  getExtraBreakdown,
  validateDelivery,
  applyDeliveryToInnings
};
