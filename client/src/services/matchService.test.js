import { afterEach, describe, expect, it, vi } from 'vitest';
import api from './api';
import { getMatches } from './matchService';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('match service', () => {
  it('loads only matches returned by the backend', async () => {
    const matches = [
      { matchId: 'demo', title: 'Demo match', status: 'live' },
      { matchId: 'final', title: 'Final', status: 'scheduled' }
    ];
    vi.spyOn(api, 'get').mockResolvedValue({ data: { matches } });

    await expect(getMatches()).resolves.toEqual(matches);
    expect(api.get).toHaveBeenCalledWith('/api/matches');
  });
});
