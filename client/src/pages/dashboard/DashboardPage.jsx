import { useCallback, useEffect, useMemo, useState } from 'react';
import { LogOut, Menu, ShieldCheck, UserRound, X } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import Brand from '../../components/common/Brand';
import LiveMatchPanel from '../../components/live/LiveMatchPanel';
import PredictionPanel from '../../components/predictions/PredictionPanel';
import LeaderboardPanel from '../../components/leaderboard/LeaderboardPanel';
import ChatPanel from '../../components/chat/ChatPanel';
import { ErrorState } from '../../components/common/ContentState';
import { useAuth } from '../../context/AuthContext';
import useLiveMatch from '../../hooks/useLiveMatch';
import { getApiError } from '../../services/api';
import { getMatches } from '../../services/matchService';

const NAV_ITEMS = [
  { id: 'home', label: 'Home' },
  { id: 'live-match', label: 'Live match' },
  { id: 'predictions', label: 'Predictions' },
  { id: 'leaderboard', label: 'Leaderboard' },
  { id: 'fan-chat', label: 'Fan chat' }
];

const EMPTY_MATCH_LIST = [];

function mergeBalls(history, live) {
  const bySequence = new Map();
  for (const ball of [...history, ...live]) {
    if (Number.isSafeInteger(ball?.seq) && ball.seq > 0) {
      bySequence.set(ball.seq, { ...bySequence.get(ball.seq), ...ball });
    }
  }
  return [...bySequence.values()]
    .sort((left, right) => left.seq - right.seq)
    .slice(-50);
}

function SectionNavigation({ mobile = false, activeSection, onNavigate }) {
  return (
    <nav
      aria-label={mobile ? 'Mobile navigation' : 'Main navigation'}
      className={mobile ? 'grid gap-1 border-t border-line px-4 py-3 lg:hidden' : 'hidden items-center gap-1 lg:flex'}
    >
      {NAV_ITEMS.map(({ id, label }) => (
        <a
          key={id}
          href={`#${id}`}
          aria-current={activeSection === id ? 'location' : undefined}
          onClick={() => onNavigate(id)}
          className={`flex min-h-11 items-center rounded-lg px-3 text-sm font-semibold transition ${
            activeSection === id
              ? 'bg-lime/10 text-lime'
              : 'text-white/70 hover:bg-white/[0.05] hover:text-white'
          }`}
        >
          {label}
        </a>
      ))}
    </nav>
  );
}

export default function DashboardPage() {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const [matchId, setMatchId] = useState('demo');
  const [matches, setMatches] = useState(EMPTY_MATCH_LIST);
  const [matchesLoading, setMatchesLoading] = useState(true);
  const [matchesError, setMatchesError] = useState('');
  const [matchesRetryRevision, setMatchesRetryRevision] = useState(0);
  const {
    status: liveStatus,
    balls: liveBalls,
    error: liveError,
    predictionEventRevision,
    chatMessages,
    commentary,
    commentaryError,
    commentaryLoading,
    retryCommentary
  } = useLiveMatch(matchId);
  const [matchContext, setMatchContext] = useState({ match: null, balls: [] });
  const [matchLoading, setMatchLoading] = useState(true);
  const [matchError, setMatchError] = useState('');
  const [ballHistoryError, setBallHistoryError] = useState('');
  const [matchRetryRevision, setMatchRetryRevision] = useState(0);
  const [activeSection, setActiveSection] = useState('home');
  const [mobileNavOpen, setMobileNavOpen] = useState(false);

  useEffect(() => {
    let active = true;
    setMatchesLoading(true);
    setMatchesError('');
    getMatches()
      .then((availableMatches) => {
        if (!active) return;
        const nextMatches = Array.isArray(availableMatches) ? availableMatches : [];
        setMatches(nextMatches);
        setMatchId((current) => nextMatches.some((match) => match.matchId === current)
          ? current
          : nextMatches.find((match) => match.status === 'live')?.matchId ||
            nextMatches[0]?.matchId || 'demo');
      })
      .catch((requestError) => {
        if (active) setMatchesError(getApiError(requestError));
      })
      .finally(() => {
        if (active) setMatchesLoading(false);
      });
    return () => {
      active = false;
    };
  }, [matchesRetryRevision]);

  useEffect(() => {
    setMatchContext({ match: null, balls: [] });
    setMatchLoading(true);
    setMatchError('');
    setBallHistoryError('');
  }, [matchId]);

  const handleMatchContext = useCallback((context) => {
    setMatchContext(context);
    setMatchLoading(false);
    setMatchError('');
    setBallHistoryError(context.ballsError ? getApiError(context.ballsError) : '');
    setMatches((current) => current.map((item) =>
      item.matchId === context.match.matchId
        ? { ...item, title: context.match.title, status: context.match.status, format: context.match.format }
        : item
    ));
  }, []);
  const handleMatchError = useCallback((message) => {
    setMatchLoading(false);
    setMatchError(message);
  }, []);

  function handleMatchRetry() {
    setMatchLoading(true);
    setMatchError('');
    setMatchRetryRevision((revision) => revision + 1);
  }

  const activeMatch = matchContext.match?.matchId === matchId
    ? matchContext.match
    : null;
  const matchHistoryBalls = activeMatch ? matchContext.balls : EMPTY_MATCH_LIST;
  const balls = useMemo(
    () => mergeBalls(matchHistoryBalls, liveBalls),
    [matchHistoryBalls, liveBalls]
  );

  useEffect(() => {
    if (typeof IntersectionObserver === 'undefined') return undefined;
    const observer = new IntersectionObserver((entries) => {
      const visible = entries
        .filter((entry) => entry.isIntersecting)
        .sort((left, right) => left.boundingClientRect.top - right.boundingClientRect.top);
      if (visible[0]) setActiveSection(visible[0].target.id);
    }, { rootMargin: '-96px 0px -65% 0px', threshold: 0 });
    for (const { id } of NAV_ITEMS) {
      const section = document.getElementById(id);
      if (section) observer.observe(section);
    }
    return () => observer.disconnect();
  }, []);

  function handleLogout() {
    logout();
    navigate('/login', { replace: true });
  }

  function handleNavigation(id) {
    setActiveSection(id);
    setMobileNavOpen(false);
  }

  return (
    <div className="min-h-screen bg-ink text-white">
      <header className="sticky top-0 z-30 border-b border-line/80 bg-ink/95 backdrop-blur">
        <div className="mx-auto flex min-h-[4.5rem] max-w-[90rem] items-center justify-between gap-3 px-4 sm:px-7">
          <a href="#home" aria-label="Krikbuzz Live home" onClick={() => handleNavigation('home')} className="shrink-0 rounded-lg">
            <Brand />
          </a>
          <SectionNavigation activeSection={activeSection} onNavigate={handleNavigation} />

          <div className="flex shrink-0 items-center gap-2">
            <details className="group relative">
              <summary
                aria-label="Open account details"
                className="flex min-h-11 cursor-pointer list-none items-center gap-2 rounded-xl border border-line px-2.5 text-left transition hover:border-white/25 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-lime sm:px-3 [&::-webkit-details-marker]:hidden"
              >
                <span className="grid h-8 w-8 place-items-center rounded-full bg-lime/10 text-lime">
                  <UserRound size={16} aria-hidden="true" />
                </span>
                <span className="hidden max-w-32 lg:block">
                  <span className="block truncate text-xs font-bold text-white">{user.name}</span>
                  <span className="block text-[10px] capitalize text-muted">{user.role}</span>
                </span>
              </summary>
              <div className="absolute right-0 top-full mt-2 w-[min(18rem,calc(100vw-2rem))] rounded-xl border border-line bg-panel p-4 shadow-glow">
                <p className="font-semibold text-white">{user.name}</p>
                <p className="mt-1 break-all text-xs text-muted">{user.email}</p>
                <p className="mt-2 flex items-center gap-1.5 text-xs capitalize text-muted">
                  <ShieldCheck size={14} className="text-lime" aria-hidden="true" />
                  {user.role} account
                </p>
                <button
                  type="button"
                  onClick={handleLogout}
                  className="mt-4 inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-lg border border-line text-sm font-semibold text-white/80 transition hover:border-rose-300/40 hover:text-white"
                >
                  <LogOut size={15} aria-hidden="true" /> Log out
                </button>
              </div>
            </details>
            <button
              type="button"
              aria-label={mobileNavOpen ? 'Close navigation' : 'Open navigation'}
              aria-expanded={mobileNavOpen}
              aria-controls="mobile-navigation"
              onClick={() => setMobileNavOpen((open) => !open)}
              className="grid h-11 w-11 place-items-center rounded-xl border border-line text-white transition hover:bg-white/[0.05] lg:hidden"
            >
              {mobileNavOpen ? <X size={19} aria-hidden="true" /> : <Menu size={19} aria-hidden="true" />}
            </button>
          </div>
        </div>
        <div id="mobile-navigation" hidden={!mobileNavOpen}>
          <SectionNavigation mobile activeSection={activeSection} onNavigate={handleNavigation} />
        </div>
      </header>

      <main className="mx-auto max-w-[90rem] px-4 pb-12 pt-7 sm:px-7 sm:pt-10">
        <section id="home" aria-labelledby="welcome-heading" className="mb-6 scroll-mt-28 flex flex-wrap items-end justify-between gap-4">
          <div>
            <p className="text-xs font-extrabold tracking-[0.2em] text-lime">YOUR MATCH DAY, IN REAL TIME</p>
            <h1 id="welcome-heading" className="mt-2 text-2xl font-black tracking-tight text-white sm:text-4xl">
              Welcome back, {user.name}
            </h1>
            <p className="mt-2 max-w-2xl text-sm leading-6 text-muted sm:text-base">
              Follow the score, every persisted delivery, and the conversation around the match.
            </p>
          </div>
          <span className="rounded-full border border-line bg-panel px-3 py-2 text-xs font-semibold capitalize text-muted">
            {user.role} account
          </span>
        </section>

        <section aria-label="Select a match" className="mb-5">
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-line bg-panel px-4 py-3 sm:px-5">
            <div>
              <label htmlFor="match-select" className="block text-sm font-semibold text-white">Match</label>
              <p className="mt-1 text-xs text-muted">Choose an available match to follow.</p>
            </div>
            <select
              id="match-select"
              aria-label="Select match"
              value={matchId}
              disabled={matchesLoading || matches.length === 0}
              onChange={(event) => setMatchId(event.target.value)}
              className="min-h-11 w-full min-w-0 rounded-lg border border-line bg-ink px-3 text-sm font-semibold text-white focus:border-lime sm:w-auto sm:min-w-64"
            >
              {matches.length
                ? matches.map((item) => (
                  <option key={item.matchId} value={item.matchId}>
                    {item.title} · {String(item.status || 'status unavailable').replaceAll('_', ' ')}
                  </option>
                ))
                : (
                  <option value={matchId}>
                    {matchesLoading ? 'Loading matches…' : 'No matches available'}
                  </option>
                )}
            </select>
          </div>
          {matchesError && (
            <ErrorState
              message="The available match list could not be loaded."
              onRetry={() => setMatchesRetryRevision((revision) => revision + 1)}
              className="mt-3"
            />
          )}
        </section>

        <LiveMatchPanel
          status={liveStatus}
          balls={balls}
          error={liveError}
          commentary={commentary}
          commentaryError={commentaryError}
          commentaryLoading={commentaryLoading}
          onCommentaryRetry={retryCommentary}
          matchId={matchId}
          match={activeMatch}
          matchLoading={matchLoading || !activeMatch}
          matchError={matchError}
          ballHistoryError={ballHistoryError}
          onMatchRetry={handleMatchRetry}
        />

        <section id="fan-chat" aria-label="Fan chat" className="mt-5 scroll-mt-28">
          <ChatPanel key={matchId} matchId={matchId} incomingMessages={chatMessages} />
        </section>

        <div className="mt-5 grid items-start gap-5 xl:grid-cols-2">
          <div id="predictions" className="scroll-mt-28">
            <PredictionPanel
              key={matchId}
              matchId={matchId}
              eventRevision={predictionEventRevision + matchRetryRevision}
              onMatchContext={handleMatchContext}
              onMatchError={handleMatchError}
            />
          </div>
          <div id="leaderboard" className="scroll-mt-28">
            <LeaderboardPanel key={matchId} matchId={matchId} refreshRevision={predictionEventRevision} />
          </div>
        </div>
        <p className="mt-10 text-center text-xs text-muted/70">
          Krikbuzz Live · For the love of cricket
        </p>
      </main>
    </div>
  );
}
