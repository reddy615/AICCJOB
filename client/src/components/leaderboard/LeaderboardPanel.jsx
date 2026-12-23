import { memo, useEffect, useState } from 'react';
import { Award, ChevronLeft, ChevronRight, Trophy } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { getApiError } from '../../services/api';
import { getLeaderboard } from '../../services/predictionService';
import { EmptyState, ErrorState, LoadingState } from '../common/ContentState';

function LeaderboardPanel({ matchId = 'demo', refreshRevision = 0 }) {
  const { user } = useAuth();
  const [page, setPage] = useState(1);
  const [result, setResult] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [retryRevision, setRetryRevision] = useState(0);

  useEffect(() => {
    let active = true;
    setLoading(true);
    getLeaderboard(matchId, page)
      .then((data) => {
        if (!active) return;
        setResult(data);
        setError('');
      })
      .catch((requestError) => {
        if (active) setError(getApiError(requestError));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [matchId, page, refreshRevision, retryRevision]);

  const pagination = result?.pagination;

  return (
    <section className="rounded-2xl border border-line bg-panel p-6 sm:p-7">
      <div className="flex items-center gap-3">
        <span className="grid h-10 w-10 place-items-center rounded-xl bg-lime/10 text-lime">
          <Trophy size={19} aria-hidden="true" />
        </span>
        <div>
          <h2 className="font-bold text-white">Match leaderboard</h2>
          <p className="mt-0.5 text-xs text-muted">Prediction points</p>
        </div>
      </div>

      {error && (
        <ErrorState
          message={error}
          onRetry={() => setRetryRevision((revision) => revision + 1)}
          className="mt-5"
        />
      )}
      {loading && !result ? (
        <LoadingState label="Loading leaderboard…" className="mt-5" />
      ) : result?.leaderboard.length ? (
        <div className="mt-5">
          <ol className="divide-y divide-line">
            {result.leaderboard.map((entry) => (
              <li
                key={entry.userId}
                className={`flex items-center gap-3 py-3 ${
                  String(entry.userId) === String(user?._id) ? 'rounded-lg bg-lime/5 px-2' : ''
                }`}
              >
                <span className={`grid h-8 w-8 shrink-0 place-items-center rounded-full text-xs font-extrabold ${
                  entry.rank === 1 ? 'bg-lime text-ink' : 'bg-white/[0.06] text-muted'
                }`}>
                  {entry.rank === 1 ? <Award size={16} aria-label="First place" /> : entry.rank}
                </span>
                <span className="min-w-0 flex-1 truncate text-sm font-semibold text-white">
                  {entry.name}
                  {String(entry.userId) === String(user?._id) && (
                    <span className="ml-2 text-xs font-medium text-lime">You</span>
                  )}
                </span>
                <span className="text-right">
                  <span className="block text-sm font-extrabold text-lime">{entry.totalPoints} pts</span>
                  <span className="block text-[11px] text-muted">
                    {entry.correctPredictions}/{entry.totalPredictions} correct
                  </span>
                </span>
              </li>
            ))}
          </ol>
          <div className="mt-4 flex items-center justify-between border-t border-line pt-4">
            <p className="text-xs text-muted">
              Page {pagination.page} of {Math.max(1, pagination.totalPages)}
            </p>
            <div className="flex gap-2">
              <button
                type="button"
                aria-label="Previous leaderboard page"
                disabled={page <= 1 || loading}
                onClick={() => setPage((current) => current - 1)}
                className="grid min-h-11 min-w-11 place-items-center rounded-lg border border-line text-white disabled:opacity-40"
              >
                <ChevronLeft size={16} />
              </button>
              <button
                type="button"
                aria-label="Next leaderboard page"
                disabled={!pagination || page >= pagination.totalPages || loading}
                onClick={() => setPage((current) => current + 1)}
                className="grid min-h-11 min-w-11 place-items-center rounded-lg border border-line text-white disabled:opacity-40"
              >
                <ChevronRight size={16} />
              </button>
            </div>
          </div>
        </div>
      ) : !loading && !error ? (
        <EmptyState
          title="No leaderboard entries yet"
          message="Scored predictions will appear here when results are available."
          className="mt-5"
        />
      ) : null}
    </section>
  );
}

export default memo(LeaderboardPanel);
