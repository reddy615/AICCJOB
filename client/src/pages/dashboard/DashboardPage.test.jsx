import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import DashboardPage from './DashboardPage';

const mocks = vi.hoisted(() => ({
  auth: {
    user: { _id: 'user-1', name: 'Riley Fan', email: 'riley@example.com', role: 'fan' },
    logout: vi.fn()
  },
  liveMatch: {
    status: 'connected',
    balls: [],
    error: null,
    predictionEventRevision: 0,
    chatMessages: [],
    commentary: [],
    commentaryError: null,
    commentaryLoading: false
  },
  useLiveMatch: vi.fn(),
  getMatches: vi.fn(),
  getPredictionContext: vi.fn(),
  submitPrediction: vi.fn(),
  getLeaderboard: vi.fn(),
  getChatHistory: vi.fn(),
  sendMessage: vi.fn()
}));

vi.mock('../../context/AuthContext', () => ({
  useAuth: () => mocks.auth
}));

vi.mock('../../hooks/useLiveMatch', () => ({
  default: (...args) => {
    mocks.useLiveMatch(...args);
    return mocks.liveMatch;
  }
}));

vi.mock('../../services/matchService', () => ({
  getMatches: (...args) => mocks.getMatches(...args)
}));

vi.mock('../../services/predictionService', () => ({
  getPredictionContext: (...args) => mocks.getPredictionContext(...args),
  submitPrediction: (...args) => mocks.submitPrediction(...args),
  getLeaderboard: (...args) => mocks.getLeaderboard(...args)
}));

vi.mock('../../services/chatService', async (importOriginal) => ({
  ...(await importOriginal()),
  chatService: {
    getHistory: (...args) => mocks.getChatHistory(...args),
    sendMessage: (...args) => mocks.sendMessage(...args)
  }
}));

const match = {
  matchId: 'demo',
  title: 'Regional Final',
  format: 'T20',
  status: 'live',
  currentInnings: 1,
  cycleNumber: 1,
  totalOvers: 20,
  battingTeam: 'NTH',
  bowlingTeam: 'SOU',
  teams: {
    teamA: { name: 'Northern Stars', shortName: 'NTH' },
    teamB: { name: 'Southern Comets', shortName: 'SOU' }
  },
  scorecard: {
    runs: 72,
    wickets: 2,
    overs: '10.4',
    legalBalls: 64,
    runRate: 6.75,
    extras: 5
  }
};

beforeEach(() => {
  mocks.auth.user = {
    _id: 'user-1',
    name: 'Riley Fan',
    email: 'riley@example.com',
    role: 'fan'
  };
  mocks.auth.logout.mockReset();
  mocks.useLiveMatch.mockReset();
  mocks.getMatches.mockResolvedValue([
    { matchId: 'demo', title: 'Regional Final', status: 'live', format: 'T20' },
    { matchId: 'other-match', title: 'Other Match', status: 'scheduled', format: 'ODI' }
  ]);
  mocks.getPredictionContext.mockResolvedValue({
    match,
    predictions: [],
    balls: [{
      seq: 64,
      cycleNumber: 1,
      inningsNumber: 1,
      overNumber: 10,
      ballInOver: 4,
      runs: 6,
      batsmanRuns: 6,
      isLegal: true,
      isWicket: false,
      batter: 'Taylor',
      bowler: 'Morgan',
      commentary: 'A persisted six.'
    }],
    latestBall: null
  });
  mocks.getLeaderboard.mockResolvedValue({
    leaderboard: [],
    pagination: { page: 1, totalPages: 1 }
  });
  mocks.getChatHistory.mockResolvedValue({
    messages: [],
    pagination: { nextCursor: null, hasMore: false }
  });
});

afterEach(cleanup);

describe('DashboardPage', () => {
  it('renders API-backed match details, score, and available dashboard sections', async () => {
    render(
      <MemoryRouter>
        <DashboardPage />
      </MemoryRouter>
    );

    expect(await screen.findByText('72/2')).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Welcome back, Riley Fan' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Regional Final' })).toBeTruthy();
    expect(screen.getByText('Northern Stars')).toBeTruthy();
    expect(screen.getByText('Southern Comets')).toBeTruthy();
    expect(screen.getByText('A persisted six.')).toBeTruthy();
    expect(screen.queryByText('Harbor Hawks')).toBeNull();
    expect(screen.getByRole('navigation', { name: 'Main navigation' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Predict the next over' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Match leaderboard' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Fan chat' })).toBeTruthy();
  });

  it('opens mobile navigation, highlights destinations, and provides account logout', async () => {
    render(
      <MemoryRouter>
        <DashboardPage />
      </MemoryRouter>
    );

    const openNavigation = screen.getByRole('button', { name: 'Open navigation' });
    fireEvent.click(openNavigation);
    const mobileNavigation = screen.getByRole('navigation', { name: 'Mobile navigation' });
    const liveLink = within(mobileNavigation).getByRole('link', { name: 'Live match' });
    fireEvent.click(liveLink);

    expect(within(screen.getByRole('navigation', { name: 'Main navigation' }))
      .getByRole('link', { name: 'Live match' }).getAttribute('aria-current'))
      .toBe('location');
    expect(screen.queryByRole('navigation', { name: 'Mobile navigation' })).toBeNull();

    fireEvent.click(screen.getByLabelText('Open account details'));
    fireEvent.click(screen.getByRole('button', { name: 'Log out' }));
    expect(mocks.auth.logout).toHaveBeenCalledOnce();
  });

  it('switches between backend-listed matches without carrying over the old live feed', async () => {
    mocks.getPredictionContext.mockImplementation((matchId) => Promise.resolve({
      match: {
        ...match,
        matchId,
        title: matchId === 'other-match' ? 'Other Match' : match.title,
        status: matchId === 'other-match' ? 'scheduled' : match.status
      },
      predictions: [],
      balls: [],
      latestBall: null
    }));
    render(
      <MemoryRouter>
        <DashboardPage />
      </MemoryRouter>
    );

    const matchSelect = await screen.findByRole('combobox', { name: 'Select match' });
    fireEvent.change(matchSelect, { target: { value: 'other-match' } });

    expect(await screen.findByRole('heading', { name: 'Other Match' })).toBeTruthy();
    expect(mocks.useLiveMatch).toHaveBeenLastCalledWith('other-match');
    expect(screen.getByLabelText('Match status: Scheduled')).toBeTruthy();
  });
});
