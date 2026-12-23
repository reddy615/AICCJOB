import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import LeaderboardPanel from './LeaderboardPanel';

const mocks = vi.hoisted(() => ({
  user: { _id: 'user-1' },
  getLeaderboard: vi.fn()
}));

vi.mock('../../context/AuthContext', () => ({
  useAuth: () => ({ user: mocks.user })
}));

vi.mock('../../services/predictionService', () => ({
  getLeaderboard: (...args) => mocks.getLeaderboard(...args)
}));

beforeEach(() => {
  mocks.getLeaderboard.mockReset();
  mocks.getLeaderboard.mockImplementation((_matchId, page) => Promise.resolve({
    leaderboard: [{
      userId: 'user-1',
      rank: 1,
      name: 'Riley',
      totalPoints: 25,
      correctPredictions: 3,
      totalPredictions: 4
    }],
    pagination: { page, totalPages: 2 }
  }));
});

afterEach(cleanup);

describe('LeaderboardPanel', () => {
  it('renders the server ranking and requests the next page', async () => {
    render(<LeaderboardPanel matchId="demo" />);
    expect(await screen.findByText('Riley')).toBeTruthy();
    expect(screen.getByText('25 pts')).toBeTruthy();
    const nextButton = screen.getByRole('button', { name: 'Next leaderboard page' });
    await waitFor(() => expect(nextButton.disabled).toBe(false));
    fireEvent.click(nextButton);

    expect(await screen.findByText('Page 2 of 2')).toBeTruthy();
    expect(mocks.getLeaderboard).toHaveBeenLastCalledWith('demo', 2);
  });

  it('shows a meaningful empty state and a retry action on failure', async () => {
    mocks.getLeaderboard
      .mockRejectedValueOnce({ response: { status: 503 } })
      .mockResolvedValueOnce({ leaderboard: [], pagination: { page: 1, totalPages: 0 } });
    render(<LeaderboardPanel matchId="demo" />);

    fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('No leaderboard entries yet')).toBeTruthy();
    expect(mocks.getLeaderboard).toHaveBeenCalledTimes(2);
  });
});
