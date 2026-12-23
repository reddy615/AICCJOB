const {
  applyDeliveryToInnings,
  calculateRunRate,
  formatOvers
} = require('../src/utils/cricketScoring');

function createInnings(overrides = {}) {
  return {
    totalRuns: 0,
    wickets: 0,
    legalBalls: 0,
    totalBalls: 0,
    wides: 0,
    noBalls: 0,
    byes: 0,
    legByes: 0,
    penaltyRuns: 0,
    extras: 0,
    runRate: 0,
    status: 'live',
    battingOrder: ['A', 'B', 'C', 'D'],
    bowlingOrder: ['X', 'Y'],
    onStrike: 'A',
    offStrike: 'B',
    nextBatterIndex: 2,
    currentBowler: 'X',
    ...overrides
  };
}

function delivery(overrides = {}) {
  const batsmanRuns = overrides.batsmanRuns ?? 0;
  const extras = overrides.extras ?? 0;
  return {
    batsmanRuns,
    extras,
    runs: batsmanRuns + extras,
    extraType: 'none',
    isLegal: true,
    isWicket: false,
    wicketType: null,
    dismissedPlayer: null,
    completedRuns: batsmanRuns,
    penaltyRuns: 0,
    ...overrides
  };
}

describe('cricket scoring', () => {
  test.each([
    [0, '0.0'], [1, '0.1'], [5, '0.5'], [6, '1.0'], [7, '1.1']
  ])('formats %i legal balls as %s overs', (balls, overs) => {
    expect(formatOvers(balls)).toBe(overs);
  });

  test('scores batsman runs, rotates strike on odd runs, and calculates run rate', () => {
    const result = applyDeliveryToInnings(createInnings(), delivery({ batsmanRuns: 3 }), 20);
    expect(result).toMatchObject({
      totalRuns: 3, legalBalls: 1, totalBalls: 1,
      runRate: 18, onStrike: 'B', offStrike: 'A'
    });
  });

  test('wide adds extras and does not count as a legal ball', () => {
    const result = applyDeliveryToInnings(createInnings(), delivery({
      extras: 2, runs: 2, extraType: 'wide', isLegal: false, completedRuns: 1
    }), 20);
    expect(result).toMatchObject({ totalRuns: 2, extras: 2, wides: 2, legalBalls: 0, totalBalls: 1 });
    expect(result.onStrike).toBe('B');
  });

  test('no-ball adds its extra and does not count as a legal ball', () => {
    const result = applyDeliveryToInnings(createInnings(), delivery({
      batsmanRuns: 4, extras: 1, runs: 5, extraType: 'no-ball',
      isLegal: false, completedRuns: 4
    }), 20);
    expect(result).toMatchObject({ totalRuns: 5, extras: 1, noBalls: 1, legalBalls: 0 });
  });

  test('a no-ball can include byes and rotates strike for completed bye runs only', () => {
    const result = applyDeliveryToInnings(createInnings(), delivery({
      extras: 3, runs: 3, extraType: 'no-ball', isLegal: false,
      noBalls: 1, byes: 2, completedRuns: 2
    }), 20);
    expect(result).toMatchObject({
      totalRuns: 3, extras: 3, noBalls: 1, byes: 2,
      legalBalls: 0, onStrike: 'A', offStrike: 'B'
    });
  });

  test('separates penalty runs from wides when updating extras totals', () => {
    const result = applyDeliveryToInnings(createInnings(), delivery({
      extras: 2, runs: 2, extraType: 'wide', isLegal: false,
      wides: 1, penaltyRuns: 1
    }), 20);
    expect(result).toMatchObject({ totalRuns: 2, extras: 2, wides: 1, penaltyRuns: 1 });
  });

  test.each(['bye', 'leg-bye'])('%s counts as a legal delivery', (extraType) => {
    const result = applyDeliveryToInnings(createInnings(), delivery({
      extras: 1, runs: 1, extraType, isLegal: true, completedRuns: 1
    }), 20);
    expect(result.legalBalls).toBe(1);
    expect(result.totalRuns).toBe(1);
    expect(result[extraType === 'bye' ? 'byes' : 'legByes']).toBe(1);
    expect(result.onStrike).toBe('B');
  });

  test('six legal deliveries end the over and rotate strike and bowler', () => {
    const innings = createInnings({
      legalBalls: 5,
      totalBalls: 5,
      onStrike: 'A',
      offStrike: 'B'
    });
    const result = applyDeliveryToInnings(innings, delivery(), 20);
    expect(result).toMatchObject({
      legalBalls: 6, status: 'live', onStrike: 'B',
      offStrike: 'A', currentBowler: 'Y'
    });
    expect(formatOvers(result.legalBalls)).toBe('1.0');
  });

  test('a wicket replaces only the dismissed striker and does not count as a strike change', () => {
    const result = applyDeliveryToInnings(createInnings(), delivery({
      isWicket: true, wicketType: 'bowled', dismissedPlayer: 'A'
    }), 20);
    expect(result).toMatchObject({
      wickets: 1, onStrike: 'C', offStrike: 'B', nextBatterIndex: 3
    });
  });

  test('a run out can dismiss the non-striker without replacing the striker', () => {
    const result = applyDeliveryToInnings(createInnings(), delivery({
      batsmanRuns: 1, runs: 1, completedRuns: 1, isWicket: true,
      wicketType: 'run out', dismissedPlayer: 'B'
    }), 20);
    expect(result).toMatchObject({ wickets: 1, onStrike: 'C', offStrike: 'A' });
  });

  test('ends an innings at ten wickets and after the configured overs', () => {
    const allOut = applyDeliveryToInnings(createInnings({ wickets: 9 }), delivery({
      isWicket: true, wicketType: 'caught', dismissedPlayer: 'A'
    }), 20);
    expect(allOut.status).toBe('completed');

    const finalBall = applyDeliveryToInnings(createInnings({
      legalBalls: 119, totalBalls: 119
    }), delivery(), 20);
    expect(finalBall).toMatchObject({ legalBalls: 120, status: 'completed' });
  });

  test('calculates run rate using legal balls only and avoids NaN at zero balls', () => {
    expect(calculateRunRate(42, 39)).toBe(6.46);
    expect(calculateRunRate(10, 0)).toBe(0);
  });

  test('rejects invalid legality and unsupported wicket combinations', () => {
    expect(() => applyDeliveryToInnings(createInnings(), delivery({
      extraType: 'wide', isLegal: true, extras: 1, runs: 1
    }), 20)).toThrow('Delivery legality');
    expect(() => applyDeliveryToInnings(createInnings(), delivery({
      isWicket: true, wicketType: 'caught', dismissedPlayer: 'A', extraType: 'no-ball',
      isLegal: false, extras: 1, runs: 1
    }), 20)).toThrow('Only a run out');
    expect(() => applyDeliveryToInnings(createInnings(), delivery({
      isWicket: true, wicketType: 'caught', dismissedPlayer: 'A',
      extraType: 'bye', extras: 1, runs: 1, completedRuns: 1
    }), 20)).toThrow('caught cannot be recorded');
  });
});
