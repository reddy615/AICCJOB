import { Activity, Radio, ShieldAlert, Target } from 'lucide-react';
import ConnectionStatus from './ConnectionStatus';
import LiveBallFeed from './LiveBallFeed';
import AskTheMatchPanel from './AskTheMatchPanel';
import { EmptyState, ErrorState, LoadingState } from '../common/ContentState';

const matchStatus = {
  live: 'Live',
  scheduled: 'Scheduled',
  innings_break: 'Innings break',
  completed: 'Completed'
};

function TeamMark({ team, active, role }) {
  if (!team) return null;
  return (
    <div className={`flex min-w-0 items-center gap-3 rounded-xl border px-3 py-3 ${
      active ? 'border-lime/30 bg-lime/[0.07]' : 'border-line bg-ink/45'
    }`}>
      <span className={`grid h-10 w-10 shrink-0 place-items-center rounded-xl text-xs font-black ${
        active ? 'bg-lime text-ink' : 'bg-white/[0.07] text-white'
      }`}>
        {team.shortName}
      </span>
      <span className="min-w-0">
        <span className="block truncate text-sm font-bold text-white">{team.name}</span>
        <span className="mt-0.5 block text-[10px] font-bold uppercase tracking-wider text-muted">
          {role}
        </span>
      </span>
    </div>
  );
}

export default function LiveMatchPanel({
  status,
  balls,
  error,
  commentary = [],
  commentaryError,
  commentaryLoading = false,
  onCommentaryRetry,
  matchId = 'demo',
  match = null,
  matchLoading = false,
  matchError = '',
  ballHistoryError = '',
  onMatchRetry
}) {
  const teams = match?.teams || {};
  const battingTeam = [teams.teamA, teams.teamB].find(
    (team) => team?.shortName === match?.battingTeam
  );
  const bowlingTeam = [teams.teamA, teams.teamB].find(
    (team) => team?.shortName === match?.bowlingTeam
  );
  const currentBalls = balls.filter((ball) =>
    ball.inningsNumber === match?.currentInnings &&
    (ball.cycleNumber === undefined || ball.cycleNumber === match?.cycleNumber)
  );
  const lastCurrentBall = currentBalls.at(-1);
  const scorecard = lastCurrentBall?.scorecard || match?.scorecard;
  const isLive = match?.status === 'live';

  return (
    <section id="live-match" aria-labelledby="live-match-heading" className="scroll-mt-28 overflow-hidden rounded-2xl border border-line bg-panel shadow-glow">
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-line px-5 py-4 sm:px-7">
        <div className="flex min-w-0 items-center gap-3">
          <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-lime/10 text-lime">
            <Radio size={19} aria-hidden="true" />
          </span>
          <div className="min-w-0">
            <h2 id="live-match-heading" className="truncate font-bold text-white">
              {match?.title || 'Match centre'}
            </h2>
            <p className="mt-0.5 text-xs text-muted">
              {match ? `${match.format} · Innings ${match.currentInnings}` : 'Live scores and ball-by-ball'}
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {match && (
            <span
              role="status"
              aria-label={`Match status: ${matchStatus[match.status] || 'Status unavailable'}`}
              className={`inline-flex min-h-8 items-center gap-2 rounded-full border px-3 text-xs font-bold ${
              isLive
                ? 'border-lime/30 bg-lime/10 text-lime'
                : 'border-line bg-ink/60 text-muted'
              }`}
            >
              <span className={`h-2 w-2 rounded-full ${isLive ? 'bg-lime' : 'bg-muted/60'}`} aria-hidden="true" />
              {matchStatus[match.status] || 'Status unavailable'}
            </span>
          )}
          <ConnectionStatus status={status} />
        </div>
      </div>

      <div className="grid gap-5 p-4 sm:gap-6 sm:p-7 xl:grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)]">
        <div className="min-w-0 space-y-4">
          {matchLoading && !match ? (
            <LoadingState label="Loading match score…" />
          ) : matchError && !match ? (
            <ErrorState message={matchError} onRetry={onMatchRetry} />
          ) : !match ? (
            <EmptyState
              title="Match details unavailable"
              message="The live scoreboard will appear when match data can be loaded."
            />
          ) : (
            <>
              {matchError && <ErrorState message={matchError} onRetry={onMatchRetry} />}
              <div className="rounded-2xl border border-line bg-ink/60 p-4 sm:p-5">
                <div className="flex items-center justify-between gap-3">
                  <p className="text-xs font-bold uppercase tracking-[0.16em] text-muted">
                    Innings {match.currentInnings} score
                  </p>
                  {isLive && (
                    <span className="inline-flex items-center gap-1.5 text-[10px] font-extrabold uppercase tracking-wider text-lime">
                      <Activity size={13} aria-hidden="true" /> Live
                    </span>
                  )}
                </div>
                {scorecard ? (
                  <>
                    <p className="mt-3 flex flex-wrap items-baseline gap-x-3">
                      <span className="text-5xl font-black tracking-tight text-white tabular-nums sm:text-6xl">
                        {scorecard.runs}/{scorecard.wickets}
                      </span>
                      <span className="text-sm font-semibold text-muted">
                        {scorecard.overs} overs
                      </span>
                    </p>
                    <div className="mt-4 flex flex-wrap gap-x-4 gap-y-2 border-t border-line pt-3 text-xs text-muted">
                      <span>Run rate <strong className="ml-1 text-white">{Number(scorecard.runRate).toFixed(2)}</strong></span>
                      {Number.isFinite(scorecard.legalBalls) && (
                        <span>Legal balls <strong className="ml-1 text-white">{scorecard.legalBalls}</strong></span>
                      )}
                      {Number.isFinite(scorecard.extras) && (
                        <span>Extras <strong className="ml-1 text-white">{scorecard.extras}</strong></span>
                      )}
                    </div>
                  </>
                ) : (
                  <p className="mt-3 text-sm text-muted">Score data is not available yet.</p>
                )}

                <div className="mt-5 grid gap-2 sm:grid-cols-2">
                  <TeamMark team={battingTeam} active role="Batting" />
                  <TeamMark team={bowlingTeam} role="Bowling" />
                </div>
                {lastCurrentBall && (lastCurrentBall.batter || lastCurrentBall.bowler) && (
                  <p className="mt-3 rounded-lg bg-white/[0.03] px-3 py-2 text-xs text-muted">
                    Last delivery: <strong className="text-white">{lastCurrentBall.batter || 'Batter unavailable'}</strong>
                    {lastCurrentBall.bowler && <> · bowled by <strong className="text-white">{lastCurrentBall.bowler}</strong></>}
                  </p>
                )}
                {match.status === 'completed' && (
                  <p className="mt-3 flex items-center gap-2 text-xs font-semibold text-muted">
                    <ShieldAlert size={14} aria-hidden="true" /> This match is complete.
                  </p>
                )}
              </div>
              <div className="flex items-start gap-2 rounded-xl border border-line bg-white/[0.025] px-3 py-3 text-xs leading-5 text-muted">
                <Target className="mt-0.5 shrink-0 text-lime" size={15} aria-hidden="true" />
                <p>
                  Score and extras come from persisted match data. Player aggregates and chase targets are not provided by this match API.
                </p>
              </div>
            </>
          )}
          {error && <ErrorState message="Live updates are temporarily unavailable. The displayed score may be behind." />}
        </div>

        <div className="min-w-0 rounded-xl border border-line bg-ink/35 px-4 sm:px-5">
          <div className="flex items-center justify-between gap-3 border-b border-line py-4">
            <div>
              <h3 className="text-sm font-bold text-white">Ball-by-ball</h3>
              <p className="mt-1 text-xs text-muted">Persisted delivery timeline · newest first</p>
            </div>
            <span className="shrink-0 rounded-full border border-line px-2.5 py-1 text-[10px] font-bold text-muted">
              {balls.length} recent
            </span>
          </div>
          <div className="max-h-[28rem] overflow-y-auto overscroll-contain">
            <LiveBallFeed
              balls={balls}
              error={ballHistoryError}
              onRetry={onMatchRetry}
            />
          </div>
        </div>

        <section aria-labelledby="commentary-heading" className="min-w-0 xl:col-span-2">
          <div className="mb-3 flex flex-wrap items-end justify-between gap-2">
            <div>
              <h3 id="commentary-heading" className="text-sm font-bold text-white">AI ball commentary</h3>
              <p className="mt-1 text-xs text-muted">AI-generated context, linked to its persisted delivery</p>
            </div>
            <span className="rounded-full border border-lime/20 bg-lime/[0.06] px-2.5 py-1 text-[10px] font-bold text-lime">
              Not scorecard data
            </span>
          </div>
          {commentaryError && (
            <ErrorState
              message="Recent AI commentary could not be loaded. The live score remains available."
              onRetry={onCommentaryRetry}
              className="mb-3"
            />
          )}
          {commentary.length === 0 ? (
            commentaryLoading ? (
              <LoadingState label="Loading recent AI commentary…" />
            ) : (
              <EmptyState
                title="No AI commentary yet"
                message="The persisted ball feed remains available while commentary is pending or unavailable."
              />
            )
          ) : (
            <ol aria-label="AI commentary by delivery, newest first" className="grid gap-2 sm:grid-cols-2">
              {commentary.slice().reverse().map((item) => (
                <li key={item.ballId} className="min-w-0 rounded-xl border border-line bg-ink/45 p-3">
                  <p className="text-[10px] font-bold uppercase tracking-wider text-lime">
                    Delivery #{item.seq}
                  </p>
                  {item.status === 'generated' ? (
                    <p className="mt-1 break-words text-sm leading-6 text-white/90">{item.text}</p>
                  ) : (
                    <p className="mt-1 text-sm text-muted">
                      {item.status === 'failed'
                        ? 'AI commentary is unavailable for this delivery.'
                        : 'Generating commentary…'}
                    </p>
                  )}
                </li>
              ))}
            </ol>
          )}
        </section>

        <div className="min-w-0 xl:col-span-2">
          <AskTheMatchPanel key={matchId} matchId={matchId} />
        </div>
      </div>
    </section>
  );
}
