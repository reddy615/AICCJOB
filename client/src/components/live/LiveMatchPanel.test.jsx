import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import LiveMatchPanel from './LiveMatchPanel';

afterEach(cleanup);

const match = {
  title: 'Regional Final',
  format: 'T20',
  status: 'live',
  currentInnings: 1,
  cycleNumber: 1,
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

describe('LiveMatchPanel AI commentary', () => {
  it('associates generated and pending commentary with persisted ball sequence numbers', () => {
    render(
      <LiveMatchPanel
        status="connected"
        balls={[{
          seq: 12,
          scorecard: { runs: 45, wickets: 1, overs: '7.2', runRate: 6.25 },
          commentary: 'Persisted delivery.'
        }]}
        commentary={[
          {
            ballId: 'ball-11',
            seq: 11,
            status: 'pending'
          },
          {
            ballId: 'ball-12',
            seq: 12,
            status: 'generated',
            text: '<script>unsafe()</script>'
          }
        ]}
      />
    );

    expect(screen.getByText('Persisted delivery.')).toBeTruthy();
    expect(screen.getByText('Delivery #12')).toBeTruthy();
    expect(screen.getByText('<script>unsafe()</script>')).toBeTruthy();
    expect(screen.queryByRole('script')).toBeNull();
    expect(screen.getByText('Generating commentary…')).toBeTruthy();
  });

  it('renders the authoritative scoreboard, real teams, live state, and delivery outcomes', () => {
    render(
      <LiveMatchPanel
        status="connected"
        match={match}
        balls={[
          {
            seq: 21,
            inningsNumber: 1,
            cycleNumber: 1,
            overNumber: 10,
            ballInOver: 3,
            runs: 0,
            batsmanRuns: 0,
            isLegal: true,
            isWicket: false,
            commentary: 'A tight dot ball.'
          },
          {
            seq: 22,
            inningsNumber: 1,
            cycleNumber: 1,
            overNumber: 10,
            ballInOver: 4,
            runs: 5,
            batsmanRuns: 4,
            noBalls: 1,
            isLegal: false,
            isWicket: false,
            scorecard: { runs: 72, wickets: 2, overs: '10.4', runRate: 6.75 },
            batter: 'Taylor',
            bowler: 'Morgan',
            commentary: 'The ball reaches the boundary.'
          },
          {
            seq: 23,
            inningsNumber: 1,
            cycleNumber: 1,
            overNumber: 10,
            ballInOver: 5,
            runs: 4,
            batsmanRuns: 4,
            isLegal: true,
            isWicket: false
          },
          {
            seq: 24,
            inningsNumber: 1,
            cycleNumber: 1,
            overNumber: 10,
            ballInOver: 6,
            runs: 6,
            batsmanRuns: 6,
            isLegal: true,
            isWicket: false
          },
          {
            seq: 25,
            inningsNumber: 1,
            cycleNumber: 1,
            overNumber: 11,
            ballInOver: 1,
            runs: 1,
            batsmanRuns: 0,
            isLegal: true,
            isWicket: true,
            dismissedPlayer: 'Lee'
          }
        ]}
      />
    );

    expect(screen.getByRole('heading', { name: 'Regional Final' })).toBeTruthy();
    expect(screen.getByText('72/2')).toBeTruthy();
    expect(screen.getByText('Northern Stars')).toBeTruthy();
    expect(screen.getByText('Southern Comets')).toBeTruthy();
    expect(screen.getByLabelText('Match status: Live')).toBeTruthy();
    expect(screen.getByText('Dot ball')).toBeTruthy();
    expect(screen.getByText('No-ball')).toBeTruthy();
    expect(screen.getByText('Four')).toBeTruthy();
    expect(screen.getByText('Six')).toBeTruthy();
    expect(screen.getByText('Wicket')).toBeTruthy();
    expect(screen.getByText('Taylor vs Morgan')).toBeTruthy();
    expect(screen.queryByText(/Target:/i)).toBeNull();
  });

  it('does not show a live indicator for a completed match', () => {
    render(
      <LiveMatchPanel
        status="disconnected"
        match={{ ...match, status: 'completed' }}
        balls={[]}
      />
    );

    expect(screen.getByText('Completed')).toBeTruthy();
    expect(screen.queryByLabelText('Match status: Live')).toBeNull();
  });
});
