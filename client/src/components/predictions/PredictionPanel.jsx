import { memo, useEffect, useRef, useState } from 'react';
import { Check, LockKeyhole, Target } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { getApiError } from '../../services/api';
import { getPredictionContext, submitPrediction } from '../../services/predictionService';
import { EmptyState, ErrorState, LoadingState } from '../common/ContentState';

const BUCKETS = ['0-5', '6-10', '11+'];

function PredictionPanel({
  matchId = 'demo',
  eventRevision = 0,
  onMatchContext,
  onMatchError
}) {
  const { user } = useAuth();
  const [match, setMatch] = useState(null);
  const [predictions, setPredictions] = useState([]);
  const [latestBall, setLatestBall] = useState(null);
  const [selectedBucket, setSelectedBucket] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [refreshRevision, setRefreshRevision] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const submissionLock = useRef(false);

  useEffect(() => {
    let active = true;
    setLoading((isLoading) => isLoading || !match);
    getPredictionContext(matchId)
      .then((context) => {
        if (!active) return;
        setMatch(context.match);
        setPredictions(context.predictions);
        setLatestBall(context.latestBall);
        onMatchContext?.({
          match: context.match,
          balls: context.balls,
          ballsError: context.ballsError
        });
        const contextError = context.predictionsError || context.ballsError;
        if (contextError) {
          const message = getApiError(contextError);
          setError(message);
        } else {
          setError('');
        }
      })
      .catch((requestError) => {
        if (active) {
          const message = getApiError(requestError);
          setError(message);
          onMatchError?.(message);
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [matchId, eventRevision, refreshRevision, onMatchContext, onMatchError]);

  const inningsNumber = match?.currentInnings;
  const cycleNumber = match?.cycleNumber;
  const targetOver = match ? Math.floor(match.scorecard.legalBalls / 6) : null;
  const currentPrediction = predictions.find((prediction) =>
    prediction.cycleNumber === cycleNumber &&
    prediction.inningsNumber === inningsNumber &&
    prediction.overNumber === targetOver
  );
  const targetOverStarted = latestBall?.cycleNumber === cycleNumber &&
    latestBall?.inningsNumber === inningsNumber &&
    latestBall?.overNumber === targetOver;
  const beyondInnings = match && targetOver >= match.totalOvers;
  const isLocked = !match || Boolean(error) || match.status !== 'live' || beyondInnings ||
    targetOverStarted || currentPrediction?.status === 'locked' ||
    currentPrediction?.status === 'scored';
  const canSubmit = user?.role === 'fan' && !isLocked && !currentPrediction;

  async function handleSubmit(event) {
    event.preventDefault();
    if (!canSubmit || !selectedBucket || submissionLock.current || submitting) return;
    submissionLock.current = true;
    setSubmitting(true);
    setError('');
    setNotice('');
    try {
      await submitPrediction(matchId, {
        innings: inningsNumber,
        over: targetOver,
        bucket: selectedBucket
      });
      setSelectedBucket('');
      setNotice('Your prediction is in. Good luck!');
      setRefreshRevision((revision) => revision + 1);
    } catch (requestError) {
      setError(getApiError(requestError));
      setRefreshRevision((revision) => revision + 1);
    } finally {
      submissionLock.current = false;
      setSubmitting(false);
    }
  }

  return (
    <section className="rounded-2xl border border-line bg-panel p-6 sm:p-7">
      <div className="flex items-center gap-3">
        <span className="grid h-10 w-10 place-items-center rounded-xl bg-lime/10 text-lime">
          <Target size={19} aria-hidden="true" />
        </span>
        <div>
          <h2 className="font-bold text-white">Predict the next over</h2>
          <p className="mt-0.5 text-xs text-muted">Pick the total runs scored</p>
        </div>
      </div>

      {loading && !match ? (
        <LoadingState label="Loading prediction window…" className="mt-5" />
      ) : match ? (
        <>
          <div className="mt-6 flex items-center justify-between rounded-xl border border-line bg-ink/50 px-4 py-3">
            <span className="text-sm text-muted">Innings {inningsNumber}</span>
            <span className="text-sm font-bold text-white">Over {targetOver + 1}</span>
          </div>

          {currentPrediction ? (
            <div className="mt-5 rounded-xl border border-lime/20 bg-lime/5 p-4">
              <div className="flex items-center gap-2 text-sm font-bold text-lime">
                {currentPrediction.status === 'scored' ? (
                  <Check size={17} aria-hidden="true" />
                ) : isLocked ? (
                  <LockKeyhole size={16} aria-hidden="true" />
                ) : null}
                {currentPrediction.status === 'scored'
                  ? 'Over completed'
                  : isLocked ? 'Prediction locked' : 'Prediction submitted'}
              </div>
              <p className="mt-2 text-sm text-white">
                Your pick: <strong>{currentPrediction.bucket} runs</strong>
              </p>
              {currentPrediction.status === 'scored' && (
                <p className="mt-1 text-sm text-muted">
                  Actual: {currentPrediction.actualRuns} runs
                  <span className="mx-2 text-white/20">·</span>
                  {currentPrediction.pointsAwarded} points
                </p>
              )}
            </div>
          ) : isLocked ? (
            <div className="mt-5 rounded-xl border border-line bg-ink/50 p-4 text-sm text-muted">
              <LockKeyhole className="mr-2 inline" size={16} aria-hidden="true" />
              {error
                ? 'Match data could not be refreshed. Predictions are temporarily unavailable.'
                : beyondInnings
                  ? 'No more overs remain in this innings.'
                  : 'This over has started. Predictions are closed.'}
            </div>
          ) : user?.role === 'fan' ? (
            <form onSubmit={handleSubmit} className="mt-5">
              <p className="text-sm font-semibold text-white">How many runs will be scored?</p>
              <div role="group" aria-label="Select predicted runs" className="mt-3 grid grid-cols-3 gap-2">
                {BUCKETS.map((bucket) => (
                  <button
                    key={bucket}
                    type="button"
                    aria-pressed={selectedBucket === bucket}
                    onClick={() => setSelectedBucket(bucket)}
                    className={`rounded-xl border px-2 py-3 text-sm font-bold transition ${
                      selectedBucket === bucket
                        ? 'border-lime bg-lime/10 text-lime'
                        : 'border-line bg-ink/50 text-white/80 hover:border-white/30'
                    }`}
                  >
                    {bucket}
                  </button>
                ))}
              </div>
              <button
                type="submit"
                disabled={!selectedBucket || submitting}
                className="mt-4 w-full rounded-xl bg-lime px-4 py-3 text-sm font-extrabold text-ink transition hover:bg-lime/90 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {submitting ? 'Submitting…' : 'Submit prediction'}
              </button>
            </form>
          ) : (
            <p className="mt-5 rounded-xl border border-line bg-ink/50 p-4 text-sm text-muted">
              Prediction entries are available to fan accounts.
            </p>
          )}
        </>
      ) : (
        error ? (
          <ErrorState
            message={error}
            onRetry={() => setRefreshRevision((revision) => revision + 1)}
            className="mt-5"
          />
        ) : (
          <EmptyState
            title="Prediction details unavailable"
            message="Match prediction data is not available right now."
            className="mt-5"
          />
        )
      )}

      {notice && <p role="status" className="mt-4 text-sm text-lime">{notice}</p>}
      {error && match && (
        <ErrorState
          message={error}
          onRetry={() => setRefreshRevision((revision) => revision + 1)}
          className="mt-4"
        />
      )}
    </section>
  );
}

export default memo(PredictionPanel);
