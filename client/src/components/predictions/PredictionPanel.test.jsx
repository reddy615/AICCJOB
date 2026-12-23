import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import PredictionPanel from './PredictionPanel';

const mocks = vi.hoisted(() => ({
  user: { _id: 'fan-1', name: 'Riley', role: 'fan' },
  getPredictionContext: vi.fn(),
  submitPrediction: vi.fn()
}));

vi.mock('../../context/AuthContext', () => ({
  useAuth: () => ({ user: mocks.user })
}));

vi.mock('../../services/predictionService', () => ({
  getPredictionContext: (...args) => mocks.getPredictionContext(...args),
  submitPrediction: (...args) => mocks.submitPrediction(...args)
}));

const context = {
  match: {
    matchId: 'demo',
    status: 'live',
    currentInnings: 1,
    cycleNumber: 1,
    totalOvers: 20,
    scorecard: { legalBalls: 6 }
  },
  predictions: [],
  latestBall: null,
  balls: []
};

function deferred() {
  let resolve;
  const promise = new Promise((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

beforeEach(() => {
  mocks.getPredictionContext.mockReset();
  mocks.submitPrediction.mockReset().mockResolvedValue({});
  mocks.user = { _id: 'fan-1', name: 'Riley', role: 'fan' };
  mocks.getPredictionContext.mockResolvedValue(context);
});

afterEach(cleanup);

describe('PredictionPanel', () => {
  it('shows loading, submits a valid bucket, and confirms the server submission', async () => {
    let resolveContext;
    mocks.getPredictionContext.mockReturnValueOnce(new Promise((resolve) => {
      resolveContext = resolve;
    }));
    render(<PredictionPanel matchId="demo" />);
    expect(screen.getByText('Loading prediction window…')).toBeTruthy();

    resolveContext(context);
    fireEvent.click(await screen.findByRole('button', { name: '11+' }));
    fireEvent.click(screen.getByRole('button', { name: 'Submit prediction' }));

    await screen.findByText('Your prediction is in. Good luck!');
    expect(mocks.submitPrediction).toHaveBeenCalledWith('demo', {
      innings: 1,
      over: 1,
      bucket: '11+'
    });
    await waitFor(() => expect(mocks.getPredictionContext).toHaveBeenCalledTimes(2));
  });

  it('prevents duplicate prediction requests from repeated submissions', async () => {
    let resolveSubmission;
    mocks.submitPrediction.mockReturnValueOnce(new Promise((resolve) => {
      resolveSubmission = resolve;
    }));
    render(<PredictionPanel matchId="demo" />);
    fireEvent.click(await screen.findByRole('button', { name: '6-10' }));
    const submitButton = screen.getByRole('button', { name: 'Submit prediction' });
    fireEvent.click(submitButton);
    fireEvent.click(submitButton);

    expect(mocks.submitPrediction).toHaveBeenCalledTimes(1);
    resolveSubmission({});
    expect(await screen.findByText('Your prediction is in. Good luck!')).toBeTruthy();
  });

  it('locks an over once a persisted delivery has started it', async () => {
    mocks.getPredictionContext.mockResolvedValueOnce({
      ...context,
      latestBall: { cycleNumber: 1, inningsNumber: 1, overNumber: 1 }
    });
    render(<PredictionPanel matchId="demo" />);

    expect(await screen.findByText('This over has started. Predictions are closed.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Submit prediction' })).toBeNull();
  });

  it('shows a retryable API error when match context cannot load', async () => {
    mocks.getPredictionContext
      .mockRejectedValueOnce({ response: { status: 503 } })
      .mockResolvedValueOnce(context);
    render(<PredictionPanel matchId="demo" />);

    const retryButton = await screen.findByRole('button', { name: 'Try again' });
    fireEvent.click(retryButton);
    expect(await screen.findByText('Over 2')).toBeTruthy();
    expect(mocks.getPredictionContext).toHaveBeenCalledTimes(2);
  });

  it('does not apply old-match context after switching matches', async () => {
    const oldContext = deferred();
    mocks.getPredictionContext
      .mockReturnValueOnce(oldContext.promise)
      .mockResolvedValueOnce({
        ...context,
        match: { ...context.match, matchId: 'other-match', title: 'Other Match' }
      });
    const { rerender } = render(<PredictionPanel matchId="demo" />);

    rerender(<PredictionPanel matchId="other-match" />);
    expect(await screen.findByText('Over 2')).toBeTruthy();
    oldContext.resolve(context);
    await waitFor(() => {
      expect(screen.queryByText('Innings 1')).toBeTruthy();
    });
  });
});
