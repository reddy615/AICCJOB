import { useEffect, useRef, useState } from 'react';
import { LoaderCircle, Send, Sparkles } from 'lucide-react';
import {
  canAskQuestion,
  getAskError,
  matchAiService
} from '../../services/matchAiService';

const EXAMPLE_QUESTIONS = [
  'What is the current score?',
  'Who is batting?',
  'How many wickets have fallen?',
  'What happened in the last over?'
];

export default function AskTheMatchPanel({ matchId = 'demo' }) {
  const [question, setQuestion] = useState('');
  const [submittedQuestion, setSubmittedQuestion] = useState('');
  const [answer, setAnswer] = useState('');
  const [answerSource, setAnswerSource] = useState(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const requestLock = useRef(false);
  const activeRequest = useRef(null);
  const matchIdRef = useRef(matchId);
  matchIdRef.current = matchId;

  useEffect(() => {
    setQuestion('');
    setSubmittedQuestion('');
    setAnswer('');
    setAnswerSource(null);
    setError('');
    setLoading(false);
    requestLock.current = false;
    return () => {
      activeRequest.current?.controller.abort();
      activeRequest.current = null;
      requestLock.current = false;
    };
  }, [matchId]);

  async function handleSubmit(event) {
    event.preventDefault();
    if (requestLock.current || !canAskQuestion(question)) return;

    const requestedMatchId = matchId;
    const controller = new AbortController();
    requestLock.current = true;
    activeRequest.current = { controller, matchId: requestedMatchId };
    setLoading(true);
    setSubmittedQuestion(question.trim());
    setAnswer('');
    setAnswerSource(null);
    setError('');
    try {
      const result = await matchAiService.ask(
        requestedMatchId,
        question,
        { signal: controller.signal }
      );
      if (matchIdRef.current === requestedMatchId) {
        if (typeof result.answer !== 'string' || !result.answer.trim()) {
          throw new Error('The response did not contain an answer.');
        }
        setAnswer(result.answer);
        setAnswerSource(result.source || 'unknown');
      }
    } catch (requestError) {
      if (matchIdRef.current === requestedMatchId && !controller.signal.aborted) {
        setError(getAskError(requestError));
      }
    } finally {
      if (activeRequest.current?.controller === controller) {
        activeRequest.current = null;
        requestLock.current = false;
        if (matchIdRef.current === requestedMatchId) setLoading(false);
      }
    }
  }

  return (
    <section aria-busy={loading} className="rounded-xl border border-line bg-ink/50 p-4 sm:p-5">
      <div className="flex items-center gap-3">
        <span className="grid h-9 w-9 place-items-center rounded-lg bg-lime/10 text-lime">
          <Sparkles size={17} aria-hidden="true" />
        </span>
        <div>
          <h3 className="text-sm font-bold text-white">Ask the Match</h3>
          <p className="mt-0.5 text-xs text-muted">
            Questions and answers are limited to this match.
          </p>
        </div>
      </div>

      <div className="mt-4 flex flex-wrap gap-2">
        {EXAMPLE_QUESTIONS.map((example) => (
          <button
            key={example}
            type="button"
            onClick={() => {
              setQuestion(example);
              setError('');
            }}
            className="min-h-11 rounded-full border border-line px-3 py-2 text-left text-xs text-white/75 transition hover:border-lime/50 hover:text-white"
          >
            {example}
          </button>
        ))}
      </div>

      <form onSubmit={handleSubmit} className="mt-4">
        <label htmlFor="ask-match-question" className="sr-only">
          Ask a question about this match
        </label>
        <div className="flex items-end gap-2">
          <textarea
            id="ask-match-question"
            aria-describedby="ask-match-status ask-match-counter"
            value={question}
            onChange={(event) => {
              setQuestion(event.target.value);
              setError('');
            }}
            maxLength={500}
            rows={2}
            placeholder="Ask about this match…"
            className="min-h-11 flex-1 resize-y rounded-xl border border-line bg-panel px-3 py-2.5 text-sm text-white placeholder:text-muted/70 focus:border-lime focus:outline-none"
          />
          <button
            type="submit"
            disabled={loading || !canAskQuestion(question)}
            className="inline-flex h-11 shrink-0 items-center gap-2 rounded-xl bg-lime px-3 text-sm font-extrabold text-ink hover:bg-lime/90 disabled:cursor-not-allowed disabled:opacity-50 sm:px-4"
          >
            {loading ? (
              <LoaderCircle size={16} className="animate-spin motion-reduce:animate-none" aria-hidden="true" />
            ) : (
              <Send size={16} aria-hidden="true" />
            )}
            <span>{loading ? 'Thinking…' : 'Ask'}</span>
          </button>
        </div>
        <div className="mt-2 flex min-h-5 items-center justify-between gap-3">
          <p id="ask-match-status" role={error ? 'alert' : 'status'} aria-live="polite"
            className={`text-xs ${error ? 'text-rose-300' : 'text-lime'}`}>
            {error || (loading ? 'Checking match data…' : '')}
          </p>
          <span id="ask-match-counter" className="shrink-0 text-[10px] text-muted">{question.length}/500</span>
        </div>
      </form>

      {answer && (
        <div role="region" aria-label="Ask the Match answer" aria-live="polite" className="mt-3 rounded-lg border border-lime/20 bg-lime/[0.06] p-3">
          <p className="text-[10px] font-bold uppercase tracking-wider text-muted">You asked</p>
          <p className="mt-1 break-words text-sm text-white/80">{submittedQuestion}</p>
          <p className="text-xs font-bold uppercase tracking-wider text-lime">
            {answerSource === 'ai'
              ? 'AI-generated interpretation · Not authoritative match data'
              : answerSource === 'unavailable'
                ? 'Match data limitation'
                : answerSource === 'match_data'
                  ? 'Calculated from persisted match data'
                  : 'Answer'}
          </p>
          <p className="mt-1 whitespace-pre-wrap break-words text-sm leading-6 text-white/90">
            {answer}
          </p>
        </div>
      )}
    </section>
  );
}
