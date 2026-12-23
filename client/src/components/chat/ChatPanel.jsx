import { memo, useEffect, useRef, useState } from 'react';
import { LoaderCircle, MessageCircle, Send } from 'lucide-react';
import {
  canSendChatText,
  chatService,
  getChatSubmissionError,
  mergeChatMessages
} from '../../services/chatService';
import { EmptyState, ErrorState, LoadingState } from '../common/ContentState';

function formatTimestamp(timestamp) {
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: 'short',
    timeStyle: 'short'
  }).format(new Date(timestamp));
}

function ChatPanel({
  matchId = 'demo',
  incomingMessages = []
}) {
  const [messages, setMessages] = useState([]);
  const [draft, setDraft] = useState('');
  const [cursor, setCursor] = useState(null);
  const [hasOlderMessages, setHasOlderMessages] = useState(false);
  const [historyLoading, setHistoryLoading] = useState(true);
  const [olderLoading, setOlderLoading] = useState(false);
  const [sending, setSending] = useState(false);
  const [historyError, setHistoryError] = useState('');
  const [historyRevision, setHistoryRevision] = useState(0);
  const [submitError, setSubmitError] = useState('');
  const [notice, setNotice] = useState('');
  const sendingLock = useRef(false);
  const matchIdRef = useRef(matchId);
  const historyMatchRef = useRef(matchId);
  const sendControllerRef = useRef(null);
  matchIdRef.current = matchId;

  useEffect(() => {
    let active = true;
    const matchChanged = historyMatchRef.current !== matchId;
    historyMatchRef.current = matchId;
    if (matchChanged) {
      setMessages([]);
      setDraft('');
      setCursor(null);
      setHasOlderMessages(false);
      setOlderLoading(false);
      setSending(false);
      setSubmitError('');
      setNotice('');
    }
    setHistoryLoading(true);
    setHistoryError('');

    chatService.getHistory(matchId)
      .then((result) => {
        if (!active) return;
        setMessages((current) => mergeChatMessages(current, result.messages));
        setCursor(result.pagination.nextCursor);
        setHasOlderMessages(result.pagination.hasMore);
      })
      .catch(() => {
        if (active) setHistoryError('Unable to load chat history. Please try again.');
      })
      .finally(() => {
        if (active) setHistoryLoading(false);
      });
    return () => {
      active = false;
    };
  }, [matchId, historyRevision]);

  useEffect(() => () => {
    if (sendControllerRef.current?.matchId === matchId) {
      sendControllerRef.current.controller.abort();
      sendControllerRef.current = null;
      sendingLock.current = false;
    }
  }, [matchId]);

  useEffect(() => {
    const scopedMessages = incomingMessages.filter((message) => message.matchId === matchId);
    if (scopedMessages.length) {
      setMessages((current) => mergeChatMessages(current, scopedMessages));
    }
  }, [incomingMessages, matchId]);

  async function loadOlderMessages() {
    if (!cursor || olderLoading) return;
    const requestedMatchId = matchId;
    setOlderLoading(true);
    setHistoryError('');
    try {
      const result = await chatService.getHistory(requestedMatchId, { before: cursor });
      if (matchIdRef.current !== requestedMatchId) return;
      setMessages((current) => mergeChatMessages(current, result.messages));
      setCursor(result.pagination.nextCursor);
      setHasOlderMessages(result.pagination.hasMore);
    } catch {
      if (matchIdRef.current === requestedMatchId) {
        setHistoryError('Unable to load older messages. Please try again.');
      }
    } finally {
      if (matchIdRef.current === requestedMatchId) setOlderLoading(false);
    }
  }

  async function handleSubmit(event) {
    event.preventDefault();
    if (sendingLock.current || !canSendChatText(draft)) return;

    const requestedMatchId = matchId;
    const controller = new AbortController();
    sendingLock.current = true;
    sendControllerRef.current = { matchId: requestedMatchId, controller };
    setSending(true);
    setSubmitError('');
    setNotice('');
    try {
      const message = await chatService.sendMessage(
        requestedMatchId,
        draft,
        { signal: controller.signal }
      );
      if (matchIdRef.current !== requestedMatchId) return;
      setMessages((current) => mergeChatMessages(current, [message]));
      setDraft('');
      setNotice('Message sent.');
    } catch (error) {
      if (matchIdRef.current === requestedMatchId && !controller.signal.aborted) {
        setSubmitError(getChatSubmissionError(error));
      }
    } finally {
      if (sendControllerRef.current?.controller === controller) {
        sendControllerRef.current = null;
        sendingLock.current = false;
        if (matchIdRef.current === requestedMatchId) setSending(false);
      }
    }
  }

  const visibleMessages = messages.filter((message) => message.matchId === matchId);

  return (
    <section className="overflow-hidden rounded-2xl border border-line bg-panel">
      <header className="flex items-center gap-3 border-b border-line px-5 py-4 sm:px-6">
        <span className="grid h-10 w-10 place-items-center rounded-xl bg-lime/10 text-lime">
          <MessageCircle size={19} aria-hidden="true" />
        </span>
        <div>
          <h2 className="font-bold text-white">Fan chat</h2>
          <p className="mt-0.5 text-xs text-muted">Chat with fans following this match</p>
        </div>
      </header>

      <div className="p-4 sm:p-5">
        {hasOlderMessages && (
          <button
            type="button"
            onClick={loadOlderMessages}
            disabled={olderLoading}
            className="mb-3 min-h-11 w-full rounded-lg border border-line px-3 py-2 text-xs font-semibold text-white/75 hover:border-white/30 disabled:opacity-50"
          >
            {olderLoading ? 'Loading older messages…' : 'Load older messages'}
          </button>
        )}
        <div
          role="log"
          aria-label="Chat messages"
          aria-live="polite"
          aria-relevant="additions"
          className="flex h-72 flex-col gap-3 overflow-y-auto rounded-xl border border-line bg-ink/50 p-3 sm:h-80"
        >
          {historyLoading && visibleMessages.length === 0 && (
            <LoadingState label="Loading chat…" className="m-auto w-full" />
          )}
          {!historyLoading && visibleMessages.length === 0 && !historyError && (
            <EmptyState
              title="No messages yet"
              message="Start the conversation with fans following this match."
              className="m-auto w-full"
            />
          )}
          {visibleMessages.map((message) => (
            <article key={message.messageId} className="max-w-[92%] self-start">
              <div className="flex flex-wrap items-baseline gap-x-2">
                <span className="text-xs font-bold text-lime">{message.senderName}</span>
                <time
                  dateTime={message.createdAt}
                  className="text-[10px] text-muted"
                  title={message.createdAt}
                >
                  {formatTimestamp(message.createdAt)}
                </time>
              </div>
              <p className="mt-1 whitespace-pre-wrap break-words rounded-xl rounded-tl-sm bg-panel px-3 py-2 text-sm leading-5 text-white/90">
                {message.text}
              </p>
            </article>
          ))}
        </div>

        {historyError && (
          <ErrorState
            message={historyError}
            onRetry={() => setHistoryRevision((revision) => revision + 1)}
            className="mt-3"
          />
        )}
        <form onSubmit={handleSubmit} className="mt-4">
          <label htmlFor="chat-message" className="sr-only">Write a chat message</label>
          <div className="flex items-end gap-2">
            <textarea
              id="chat-message"
              value={draft}
              aria-describedby="chat-message-counter"
              onChange={(event) => {
                setDraft(event.target.value);
                setSubmitError('');
                setNotice('');
              }}
              maxLength={500}
              rows={2}
              placeholder="Share a reaction…"
              className="min-h-11 flex-1 resize-y rounded-xl border border-line bg-ink px-3 py-2.5 text-sm text-white placeholder:text-muted/70 focus:border-lime focus:outline-none"
            />
            <button
              type="submit"
              aria-label={sending ? 'Sending message' : 'Send message'}
              disabled={sending || !canSendChatText(draft)}
              className="inline-flex h-11 shrink-0 items-center gap-2 rounded-xl bg-lime px-3 text-sm font-extrabold text-ink hover:bg-lime/90 disabled:cursor-not-allowed disabled:opacity-50 sm:px-4"
            >
              {sending ? (
                <LoaderCircle size={16} className="animate-spin" aria-hidden="true" />
              ) : (
                <Send size={16} aria-hidden="true" />
              )}
              <span className="hidden sm:inline">{sending ? 'Sending…' : 'Send'}</span>
            </button>
          </div>
          <div className="mt-2 flex min-h-5 items-center justify-between gap-3">
            <p aria-live="polite" role={submitError ? 'alert' : 'status'}
              className={`text-xs ${submitError ? 'text-rose-300' : 'text-lime'}`}>
              {submitError || notice}
            </p>
            <span id="chat-message-counter" className="shrink-0 text-[10px] text-muted">{draft.length}/500</span>
          </div>
        </form>
      </div>
    </section>
  );
}

export default memo(ChatPanel);
