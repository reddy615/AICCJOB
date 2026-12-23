import { afterEach, describe, expect, it, vi } from 'vitest';
import api from './api';
import { getPredictionContext } from './predictionService';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('prediction service match context', () => {
  it('loads a bounded recent ball history and identifies the latest persisted delivery', async () => {
    const balls = [
      { seq: 8, inningsNumber: 1, overNumber: 1, ballInOver: 2 },
      { seq: 9, inningsNumber: 1, overNumber: 1, ballInOver: 3 }
    ];
    vi.spyOn(api, 'get')
      .mockResolvedValueOnce({ data: { matchId: 'demo' } })
      .mockResolvedValueOnce({ data: { predictions: [] } })
      .mockResolvedValueOnce({ data: { balls } });

    const context = await getPredictionContext('demo');

    expect(api.get).toHaveBeenNthCalledWith(3, '/api/matches/demo/balls?limit=30');
    expect(context.balls).toEqual(balls);
    expect(context.latestBall).toBe(balls[1]);
  });

  it('keeps match data available when prediction history is temporarily unavailable', async () => {
    const matchData = { matchId: 'demo', scorecard: { runs: 45 } };
    const predictionError = { response: { status: 503 } };
    vi.spyOn(api, 'get')
      .mockResolvedValueOnce({ data: matchData })
      .mockRejectedValueOnce(predictionError)
      .mockResolvedValueOnce({ data: { balls: [] } });

    const context = await getPredictionContext('demo');

    expect(context.match).toBe(matchData);
    expect(context.predictions).toEqual([]);
    expect(context.predictionsError).toBe(predictionError);
  });
});
