import { CircleDot, Crosshair, ShieldAlert, Zap } from 'lucide-react';
import { EmptyState, ErrorState } from '../common/ContentState';

function deliveryDetails(ball) {
  const extras = [];
  if (ball.wides > 0) extras.push('Wide');
  if (ball.noBalls > 0) extras.push('No-ball');
  if (ball.byes > 0) extras.push('Byes');
  if (ball.legByes > 0) extras.push('Leg-byes');
  if (ball.penaltyRuns > 0) extras.push('Penalty');

  let outcome = `${ball.runs} ${ball.runs === 1 ? 'run' : 'runs'}`;
  let tone = 'neutral';
  let Icon = CircleDot;

  if (ball.isWicket) {
    outcome = 'Wicket';
    tone = 'wicket';
    Icon = ShieldAlert;
  } else if (extras.length) {
    outcome = extras.join(' · ');
    tone = 'extra';
    Icon = Crosshair;
  } else if (ball.batsmanRuns === 6) {
    outcome = 'Six';
    tone = 'six';
    Icon = Zap;
  } else if (ball.batsmanRuns === 4) {
    outcome = 'Four';
    tone = 'four';
    Icon = Crosshair;
  } else if (ball.runs === 0) {
    outcome = 'Dot ball';
    tone = 'dot';
  }

  return { extras, outcome, tone, Icon };
}

const outcomeStyles = {
  neutral: 'border-line bg-white/[0.05] text-white/85',
  dot: 'border-line bg-white/[0.04] text-muted',
  four: 'border-sky-300/25 bg-sky-300/10 text-sky-200',
  six: 'border-lime/30 bg-lime/10 text-lime',
  wicket: 'border-rose-300/25 bg-rose-300/10 text-rose-200',
  extra: 'border-amber-200/25 bg-amber-200/10 text-amber-100'
};

export default function LiveBallFeed({ balls = [], error, onRetry }) {
  if (!balls.length && !error) {
    return (
      <EmptyState
        title="Waiting for deliveries"
        message="Persisted ball-by-ball updates will appear here."
      />
    );
  }

  return (
    <>
      {error && (
        <ErrorState
          message="Recent delivery history could not be loaded."
          onRetry={onRetry}
          className="my-3"
        />
      )}
      <ol aria-label="Recent live deliveries, newest first" className="divide-y divide-line">
        {balls.slice().reverse().map((ball) => {
          const { extras, outcome, tone, Icon } = deliveryDetails(ball);
          return (
            <li key={ball.seq} className="flex min-w-0 items-start gap-3 py-3.5">
              <span className={`mt-0.5 grid h-9 w-9 shrink-0 place-items-center rounded-xl border ${outcomeStyles[tone]}`}>
                <Icon size={16} aria-hidden="true" />
              </span>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <span className="text-xs font-bold text-white">
                    Innings {ball.inningsNumber} · Over {ball.overNumber}.{ball.ballInOver}
                  </span>
                  <span className={`rounded-full border px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide ${outcomeStyles[tone]}`}>
                    {outcome}
                  </span>
                  {ball.isWicket && ball.dismissedPlayer && (
                    <span className="text-xs text-muted">· {ball.dismissedPlayer} out</span>
                  )}
                </div>
                {(ball.batter || ball.bowler) && (
                  <p className="mt-1 truncate text-xs text-muted">
                    {[ball.batter, ball.bowler && `vs ${ball.bowler}`].filter(Boolean).join(' ')}
                  </p>
                )}
                {ball.commentary && (
                  <p className="mt-1 break-words text-sm leading-5 text-white/80">{ball.commentary}</p>
                )}
                {(extras.length > 1 || (ball.isWicket && extras.length > 0)) && (
                  <p className="mt-1 text-[11px] text-amber-100/80">
                    Recorded extras: {extras.join(', ')}
                  </p>
                )}
              </div>
              <span className="shrink-0 rounded-lg bg-ink px-2.5 py-1 text-sm font-extrabold tabular-nums text-white">
                {ball.runs} <span className="text-[10px] font-semibold text-muted">RUNS</span>
              </span>
            </li>
          );
        })}
      </ol>
    </>
  );
}
