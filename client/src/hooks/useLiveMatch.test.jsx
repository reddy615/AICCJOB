import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import useLiveMatch from './useLiveMatch';

const mocks = vi.hoisted(() => ({
  getCommentary: vi.fn(),
  createSocket: vi.fn(),
  connections: [],
  disconnects: []
}));

vi.mock('../services/socketService', () => ({
  createLiveMatchSocket: (...args) => mocks.createSocket(...args)
}));

vi.mock('../services/matchAiService', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    matchAiService: { getCommentary: (...args) => mocks.getCommentary(...args) }
  };
});

function deferred() {
  let resolve;
  const promise = new Promise((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

function record(matchId, ballId, seq, status = 'generated', text = `Delivery ${seq}`) {
  return { matchId, ballId, seq, status, text };
}

beforeEach(() => {
  mocks.getCommentary.mockReset();
  mocks.createSocket.mockReset();
  mocks.connections.splice(0);
  mocks.disconnects.splice(0);
  mocks.createSocket.mockImplementation((options) => {
    mocks.connections.push(options);
    const disconnect = vi.fn();
    mocks.disconnects.push(disconnect);
    return { disconnect };
  });
});

afterEach(() => {
  vi.clearAllMocks();
});

describe('useLiveMatch commentary reconciliation', () => {
  it('merges history and socket events by ball when they arrive out of order', async () => {
    const history = deferred();
    mocks.getCommentary.mockReturnValue(history.promise);
    const { result } = renderHook(() => useLiveMatch('demo'));
    const socket = mocks.connections[0];

    act(() => {
      socket.onCommentaryStatus(record('demo', 'ball-2', 2, 'pending'));
      socket.onCommentaryUpdate(record('demo', 'ball-2', 2, 'generated', 'Socket result'));
      socket.onCommentaryUpdate(record('demo', 'ball-3', 3));
    });
    expect(result.current.commentary.map(({ seq }) => seq)).toEqual([2, 3]);
    expect(result.current.commentary[0].text).toBe('Socket result');

    await act(async () => {
      history.resolve({
        commentary: [
          record('demo', 'ball-1', 1),
          record('demo', 'ball-2', 2, 'pending')
        ]
      });
      await history.promise;
    });

    expect(result.current.commentary.map(({ seq }) => seq)).toEqual([1, 2, 3]);
    expect(result.current.commentary.find(({ ballId }) => ballId === 'ball-2'))
      .toMatchObject({ status: 'generated', text: 'Socket result' });
    act(() => socket.onStatus('connected'));
    await waitFor(() => expect(mocks.getCommentary).toHaveBeenCalledTimes(2));
  });

  it('does not show stale history or socket commentary after switching matches', async () => {
    const oldHistory = deferred();
    const newHistory = deferred();
    mocks.getCommentary
      .mockReturnValueOnce(oldHistory.promise)
      .mockReturnValueOnce(newHistory.promise);
    const { result, rerender } = renderHook(
      ({ matchId }) => useLiveMatch(matchId),
      { initialProps: { matchId: 'demo' } }
    );
    const oldSocket = mocks.connections[0];

    act(() => {
      oldSocket.onBall({ matchId: 'demo', seq: 1, inningsNumber: 1, runs: 4 });
      oldSocket.onCommentaryUpdate(record('demo', 'old-ball', 1));
    });
    expect(result.current.balls).toHaveLength(1);
    expect(result.current.commentary).toHaveLength(1);

    rerender({ matchId: 'other-match' });
    expect(result.current.balls).toEqual([]);
    expect(result.current.commentary).toEqual([]);
    act(() => oldSocket.onCommentaryUpdate(record('demo', 'late-old-ball', 2)));
    oldHistory.resolve({ commentary: [record('demo', 'stale-history', 3)] });
    await act(async () => oldHistory.promise);
    act(() => {
      oldSocket.onBall({
        type: 'ball',
        matchId: 'demo',
        seq: 99,
        scorecard: { runs: 999, wickets: 9, overs: '99.0', runRate: 99 }
      });
      oldSocket.onChatMessage({
        messageId: 'old-live',
        matchId: 'demo',
        senderName: 'Old Fan',
        text: 'Stale chat',
        createdAt: '2026-01-01T00:00:00Z'
      });
      oldSocket.onPredictionEvent({ matchId: 'demo' });
      oldSocket.onError(new Error('stale socket error'));
    });
    expect(result.current.commentary).toEqual([]);
    expect(result.current.balls).toEqual([]);
    expect(result.current.chatMessages).toEqual([]);
    expect(result.current.predictionEventRevision).toBe(0);
    expect(result.current.error).toBeNull();

    newHistory.resolve({ commentary: [record('other-match', 'new-ball', 1)] });
    await act(async () => newHistory.promise);
    expect(result.current.commentary).toEqual([
      record('other-match', 'new-ball', 1)
    ]);
  });

  it('retries commentary history and disconnects the socket on unmount', async () => {
    mocks.getCommentary
      .mockRejectedValueOnce(new Error('temporary failure'))
      .mockResolvedValueOnce({ commentary: [] });
    const { result, unmount } = renderHook(() => useLiveMatch('demo'));

    await waitFor(() => expect(result.current.commentaryError).toBeTruthy());
    act(() => result.current.retryCommentary());
    await waitFor(() => expect(result.current.commentaryError).toBeNull());
    expect(mocks.getCommentary).toHaveBeenCalledTimes(2);

    unmount();
    expect(mocks.disconnects[0]).toHaveBeenCalledOnce();
  });
});
