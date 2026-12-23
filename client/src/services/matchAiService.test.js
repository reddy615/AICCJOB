import { describe, expect, it, vi } from 'vitest';
import {
  canAskQuestion,
  createMatchAiService,
  getAskError,
  mergeCommentary
} from './matchAiService';

describe('match AI client service', () => {
  it('loads commentary history with bounded pagination parameters', async () => {
    const client = {
      get: vi.fn().mockResolvedValue({ data: { commentary: [], pagination: {} } }),
      post: vi.fn()
    };
    const service = createMatchAiService(client);
    await service.getCommentary('demo', { limit: 20, before: 40 });

    expect(client.get).toHaveBeenCalledWith(
      '/api/matches/demo/commentary?limit=20&before=40'
    );
  });

  it('submits a trimmed question with request cancellation support', async () => {
    const client = {
      get: vi.fn(),
      post: vi.fn().mockResolvedValue({ data: { answer: '125/3', source: 'match_data' } })
    };
    const service = createMatchAiService(client);
    const controller = new AbortController();
    await expect(service.ask('demo', '  What is the score?  ', {
      signal: controller.signal
    })).resolves.toEqual({ answer: '125/3', source: 'match_data' });
    expect(client.post).toHaveBeenCalledWith(
      '/api/matches/demo/ask',
      { question: 'What is the score?' },
      { signal: controller.signal }
    );
  });

  it('merges generated commentary by ball ID and orders late arrivals by sequence', () => {
    const later = {
      matchId: 'demo', ballId: 'ball-2', seq: 2, status: 'generated', text: 'Two'
    };
    const earlier = {
      matchId: 'demo', ballId: 'ball-1', seq: 1, status: 'pending'
    };
    const merged = mergeCommentary([later], [
      earlier,
      { ...later, text: 'Duplicate' },
      { ...earlier, matchId: 'another-match', ballId: 'ball-other', seq: 3 }
    ]);

    expect(merged.map(({ ballId }) => ballId)).toEqual(['ball-1', 'ball-2']);
    expect(merged[1].text).toBe('Duplicate');
    expect(mergeCommentary(merged, [{
      ...later, status: 'pending', text: undefined
    }])[1].text).toBe('Duplicate');
    expect(mergeCommentary([{
      ...earlier, status: 'failed'
    }], [{ ...earlier, status: 'pending' }])[0].status).toBe('failed');
    expect(mergeCommentary([], [
      { ...later, matchId: 'unrelated' },
      later
    ], 'demo')).toEqual([later]);
  });

  it('validates questions and maps rate-limit and provider errors distinctly', () => {
    expect(canAskQuestion('  ')).toBe(false);
    expect(canAskQuestion('x'.repeat(501))).toBe(false);
    expect(canAskQuestion('What is the score?')).toBe(true);
    expect(getAskError({ response: { status: 429 } })).toMatch(/too many/i);
    expect(getAskError({ response: { status: 503 } })).toMatch(/temporarily unavailable/i);
  });
});
