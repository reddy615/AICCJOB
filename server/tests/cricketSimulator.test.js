const {
  OUTCOME_WEIGHTS,
  WICKET_PROBABILITY,
  simulateDelivery
} = require('../src/utils/cricketSimulator');
const { validateDelivery } = require('../src/utils/cricketScoring');

const innings = {
  onStrike: 'Batter One',
  offStrike: 'Batter Two',
  currentBowler: 'Bowler One'
};

describe('cricket simulator', () => {
  test('uses centralized outcome probabilities and a separate wicket probability', () => {
    expect(OUTCOME_WEIGHTS.reduce((sum, item) => sum + item.weight, 0)).toBe(100);
    expect(WICKET_PROBABILITY).toBeGreaterThan(0);
    expect(WICKET_PROBABILITY).toBeLessThan(1);
  });

  test.each([0.1, 0.45, 0.7, 0.97])('creates a valid non-wicket delivery for random value %s', (value) => {
    const sequence = [0.5, value];
    const outcome = simulateDelivery(innings, () => sequence.shift() ?? 0.5);
    expect(outcome).toMatchObject({
      batter: innings.onStrike, bowler: innings.currentBowler, isWicket: false
    });
    expect(outcome.commentary).toEqual(expect.any(String));
    expect(() => validateDelivery(outcome, innings)).not.toThrow();
  });

  test('creates a valid wicket outcome with a dismissed active batter', () => {
    const sequence = [0, 0.4, 0.9, 0.9];
    const outcome = simulateDelivery(innings, () => sequence.shift() ?? 0.9);
    expect(outcome.isWicket).toBe(true);
    expect([innings.onStrike, innings.offStrike]).toContain(outcome.dismissedPlayer);
    expect(() => validateDelivery(outcome, innings)).not.toThrow();
  });

  test('can generate wide and no-ball deliveries without consuming a legal ball', () => {
    const wide = simulateDelivery(innings, (() => {
      const values = [0.5, 0.955];
      return () => values.shift() ?? 0.5;
    })());
    const noBall = simulateDelivery(innings, (() => {
      const values = [0.5, 0.965];
      return () => values.shift() ?? 0.5;
    })());
    expect(wide).toMatchObject({ extraType: 'wide', isLegal: false, extras: 1 });
    expect(noBall).toMatchObject({ extraType: 'no-ball', isLegal: false, extras: 1 });
    expect(() => validateDelivery(wide, innings)).not.toThrow();
    expect(() => validateDelivery(noBall, innings)).not.toThrow();
  });
});
