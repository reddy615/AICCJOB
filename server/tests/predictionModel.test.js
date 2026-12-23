const Prediction = require('../src/models/Prediction');

describe('Prediction model', () => {
  test('allows an unscored prediction to keep actualRuns null', async () => {
    const prediction = new Prediction({
      matchId: 'demo',
      inningsNumber: 1,
      overNumber: 0,
      userId: '507f1f77bcf86cd799439011',
      bucket: '0-5'
    });

    expect(prediction.actualRuns).toBeNull();
    await expect(prediction.validate()).resolves.toBeUndefined();
  });

  test('rejects invalid actual run totals', async () => {
    const prediction = new Prediction({
      matchId: 'demo',
      inningsNumber: 1,
      overNumber: 0,
      userId: '507f1f77bcf86cd799439011',
      bucket: '0-5',
      actualRuns: -1
    });

    await expect(prediction.validate()).rejects.toMatchObject({
      errors: { actualRuns: expect.anything() }
    });
  });
});
