import { io } from 'socket.io-client';

const TOKEN_KEY = 'krikbuzz_token';
const SEQUENCE_KEY_PREFIX = 'krikbuzz:match-seq:';

function readLastProcessedSeq(matchId, onError) {
  let stored;
  try {
    stored = sessionStorage.getItem(`${SEQUENCE_KEY_PREFIX}${matchId}`);
  } catch (error) {
    onError?.(error);
    return 0;
  }
  if (stored === null || !/^(0|[1-9]\d*)$/.test(stored)) return 0;
  const sequence = Number(stored);
  return Number.isSafeInteger(sequence) ? sequence : 0;
}

function createBallError(message) {
  const error = new Error(message);
  error.code = 'INVALID_BALL_EVENT';
  return error;
}

function getBearerToken() {
  const token = sessionStorage.getItem(TOKEN_KEY);
  return token ? `Bearer ${token}` : '';
}

export function createLiveMatchSocket({
  matchId,
  url,
  onBall,
  onStatus,
  onError,
  onPredictionEvent,
  onChatMessage,
  onCommentaryUpdate,
  onCommentaryStatus
}) {
  let lastProcessedSeq = readLastProcessedSeq(matchId, onError);
  let recoveryRequested = false;
  let intentionallyClosed = false;
  let hasConnected = false;
  const baseUrl = url || (import.meta.env?.MODE === 'production'
    ? window.location.origin
    : import.meta.env?.VITE_SOCKET_URL ||
      import.meta.env?.VITE_API_URL ||
      'http://localhost:5000');

  const socket = io(baseUrl, {
    path: '/ws',
    addTrailingSlash: false,
    autoConnect: false,
    query: { matchId, since: String(lastProcessedSeq) },
    auth: { token: getBearerToken() }
  });

  function reportError(error) {
    onStatus('error');
    onError?.(error);
  }

  function persistProgress(sequence) {
    lastProcessedSeq = sequence;
    try {
      sessionStorage.setItem(`${SEQUENCE_KEY_PREFIX}${matchId}`, String(sequence));
    } catch (error) {
      reportError(error);
    }
  }

  function acceptBall(payload) {
    if (!payload || payload.type !== 'ball' || payload.matchId !== matchId ||
        !Number.isSafeInteger(payload.seq) || payload.seq < 1 ||
        !payload.scorecard || !Number.isSafeInteger(payload.scorecard.runs) ||
        !Number.isSafeInteger(payload.scorecard.wickets) ||
        typeof payload.scorecard.overs !== 'string' ||
        typeof payload.scorecard.runRate !== 'number') {
      reportError(createBallError('The server sent an invalid ball event'));
      return;
    }

    if (payload.seq <= lastProcessedSeq) return;
    if (payload.seq !== lastProcessedSeq + 1) {
      requestRecovery();
      return;
    }

    try {
      onBall(payload);
      persistProgress(payload.seq);
    } catch (error) {
      reportError(error);
      requestRecovery();
    }
  }

  function refreshHandshake() {
    socket.io.opts.query = {
      matchId,
      since: String(lastProcessedSeq)
    };
    socket.auth = { token: getBearerToken() };
  }

  function requestRecovery() {
    if (recoveryRequested) return;
    recoveryRequested = true;
    if (socket.connected) {
      socket.emit('recover', { since: lastProcessedSeq });
    } else {
      refreshHandshake();
    }
  }

  socket.on('connect', () => {
    onStatus(hasConnected ? 'reconnecting' : 'connecting');
    hasConnected = true;
  });
  socket.on('ball', acceptBall);
  for (const eventName of [
    'prediction_locked',
    'prediction_scored',
    'leaderboard_updated'
  ]) {
    socket.on(eventName, (payload) => {
      if (payload?.matchId === matchId) {
        onPredictionEvent?.({ ...payload, type: eventName });
      }
    });
  }
  socket.on('chat_message', (message) => {
    if (message?.matchId === matchId &&
        typeof message.messageId === 'string' && message.messageId.length > 0 &&
        typeof message.senderName === 'string' &&
        typeof message.text === 'string' && message.text.length > 0 &&
        message.text.length <= 500 &&
        typeof message.createdAt === 'string' &&
        Number.isFinite(Date.parse(message.createdAt))) {
      onChatMessage?.(message);
    }
  });
  socket.on('commentary_update', (commentary) => {
    if (commentary?.type === 'commentary' &&
        commentary.matchId === matchId &&
        typeof commentary.ballId === 'string' &&
        /^[a-f\d]{24}$/i.test(commentary.ballId) &&
        Number.isSafeInteger(commentary.seq) && commentary.seq > 0 &&
        typeof commentary.text === 'string' &&
        commentary.text.trim().length > 0 &&
        commentary.text.length <= 500 &&
        typeof commentary.createdAt === 'string' &&
        Number.isFinite(Date.parse(commentary.createdAt))) {
      onCommentaryUpdate?.({
        type: 'commentary',
        matchId: commentary.matchId,
        ballId: commentary.ballId,
        seq: commentary.seq,
        text: commentary.text,
        createdAt: commentary.createdAt
      });
    }
  });
  socket.on('commentary_status', (status) => {
    if (status?.type === 'commentary_status' &&
        status.matchId === matchId &&
        typeof status.ballId === 'string' &&
        /^[a-f\d]{24}$/i.test(status.ballId) &&
        Number.isSafeInteger(status.seq) && status.seq > 0 &&
        ['pending', 'failed'].includes(status.status) &&
        typeof status.createdAt === 'string' &&
        Number.isFinite(Date.parse(status.createdAt))) {
      onCommentaryStatus?.({
        type: 'commentary_status',
        matchId: status.matchId,
        ballId: status.ballId,
        seq: status.seq,
        status: status.status,
        createdAt: status.createdAt
      });
    }
  });
  socket.on('connection_ready', (event) => {
    if (event?.matchId !== matchId || !Number.isSafeInteger(event.lastSeq)) {
      reportError(createBallError('The server sent an invalid readiness event'));
      return;
    }
    recoveryRequested = false;
    onStatus('connected');
    if (lastProcessedSeq < event.lastSeq) requestRecovery();
  });
  socket.on('replay_complete', (event) => {
    if (event?.matchId !== matchId || !Number.isSafeInteger(event.lastSeq)) {
      reportError(createBallError('The server sent an invalid replay event'));
      return;
    }
    recoveryRequested = false;
    if (lastProcessedSeq < event.lastSeq) requestRecovery();
  });
  socket.on('error', (details) => {
    const error = new Error(details?.message || 'Live connection error');
    error.code = details?.code || 'SOCKET_ERROR';
    reportError(error);
  });
  socket.on('connect_error', (error) => {
    onStatus('error');
    reportError(error);
  });
  socket.on('disconnect', () => {
    if (intentionallyClosed) {
      onStatus('disconnected');
      return;
    }
    onStatus(socket.active ? 'reconnecting' : 'disconnected');
  });
  socket.io.on('reconnect_attempt', refreshHandshake);

  onStatus('connecting');
  socket.connect();

  return {
    disconnect() {
      intentionallyClosed = true;
      socket.disconnect();
    },
    getLastProcessedSeq() {
      return lastProcessedSeq;
    }
  };
}
