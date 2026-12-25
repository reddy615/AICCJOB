const jwt = require('jsonwebtoken');
const { performance } = require('perf_hooks');
const { Server } = require('socket.io');
const Ball = require('../models/Ball');
const Match = require('../models/Match');
const User = require('../models/User');
const getAllowedOrigins = require('../config/allowedOrigins');
const { safeErrorDiagnostics } = require('../utils/safeErrorDiagnostics');
const { iterateRealtimeReplay } = require('./matchService');

const MATCH_ID_PATTERN = /^[a-zA-Z0-9_-]{1,64}$/;
const MAX_CONNECTIONS = 1000;
const MAX_CONNECTIONS_PER_IP = 100;
const clientsByMatch = new Map();
const lastPublishedSeqByMatch = new Map();
const lastBroadcastMetricsByMatch = new Map();
const connectionsByIp = new Map();
let activeConnections = 0;
let io;

function socketError(code, message) {
  const error = new Error(message);
  error.data = { type: 'error', code, message };
  return error;
}

function parseSequence(value, defaultValue = 0) {
  if (value === undefined) return defaultValue;
  if (typeof value !== 'string' || !/^(0|[1-9]\d*)$/.test(value)) return null;
  const sequence = Number(value);
  return Number.isSafeInteger(sequence) ? sequence : null;
}

function getHandshakeToken(auth) {
  const value = typeof auth?.token === 'string'
    ? auth.token
    : typeof auth?.authorization === 'string'
      ? auth.authorization
      : '';
  return value.startsWith('Bearer ') ? value.slice(7) : value;
}

async function authenticateSocket(socket, next) {
  try {
    const matchId = socket.handshake.query.matchId;
    if (typeof matchId !== 'string' || !MATCH_ID_PATTERN.test(matchId)) {
      throw socketError('INVALID_MATCH', 'A valid matchId is required');
    }

    const since = parseSequence(socket.handshake.query.since);
    if (since === null) {
      throw socketError('INVALID_SEQUENCE', 'since must be a non-negative safe integer');
    }

    const token = getHandshakeToken(socket.handshake.auth);
    if (!token) throw socketError('AUTH_REQUIRED', 'Authentication required');

    let payload;
    try {
      payload = jwt.verify(token, process.env.JWT_SECRET, { issuer: 'krikbuzz-live' });
    } catch (_error) {
      throw socketError('INVALID_TOKEN', 'Invalid or expired authentication token');
    }
    if (typeof payload.sub !== 'string') {
      throw socketError('INVALID_TOKEN', 'Invalid or expired authentication token');
    }

    const user = await User.findById(payload.sub);
    if (!user || !['fan', 'admin'].includes(user.role)) {
      throw socketError('INVALID_TOKEN', 'Invalid or expired authentication token');
    }

    const match = await Match.findOne({ matchId }).select('matchId lastSeq').lean();
    if (!match) throw socketError('INVALID_MATCH', 'Match not found');
    if (since > match.lastSeq) {
      throw socketError('INVALID_SEQUENCE', 'since cannot exceed the latest match sequence');
    }
    if (since > 0 && !await Ball.exists({ matchId, seq: since })) {
      throw socketError('INVALID_SEQUENCE', 'since must identify a persisted ball');
    }

    socket.data.matchId = matchId;
    socket.data.since = since;
    socket.data.user = { id: String(user._id), role: user.role };
    next();
  } catch (error) {
    const handshakeError = error.data
      ? error
      : socketError('AUTHENTICATION_FAILED', 'Unable to authenticate socket connection');
    console.info(JSON.stringify({
      event: 'socket_connection_rejected',
      socketId: socket.id,
      code: handshakeError.data.code
    }));
    next(handshakeError);
  }
}

function getMatchClients(matchId) {
  let clients = clientsByMatch.get(matchId);
  if (!clients) {
    clients = new Map();
    clientsByMatch.set(matchId, clients);
  }
  return clients;
}

function emitProtocolError(socket, code, message) {
  socket.emit('error', { type: 'error', code, message });
}

function sendBall(state, payload) {
  const socketSequence = state.socket.data.lastSentSeq;
  if (Number.isSafeInteger(socketSequence) && socketSequence >= payload.seq) {
    state.lastSentSeq = Math.max(state.lastSentSeq, socketSequence);
    return;
  }
  state.socket.data.lastSentSeq = payload.seq;
  state.lastSentSeq = payload.seq;
  state.socket.emit('ball', payload);
}

async function synchronize(state) {
  if (state.syncPromise) return state.syncPromise;
  state.syncing = true;
  state.syncPromise = (async () => {
    while (state.socket.connected) {
      for await (const payload of iterateRealtimeReplay(state.matchId, state.lastSentSeq)) {
        if (!state.socket.connected) return;
        if (payload.seq <= state.lastSentSeq) continue;
        if (payload.seq !== state.lastSentSeq + 1) {
          throw new Error(`Persisted sequence gap at ${state.lastSentSeq + 1}`);
        }
        sendBall(state, payload);
      }

      if (state.pendingSeq > state.lastSentSeq) continue;

      state.syncing = false;
      const ready = {
        type: 'connection_ready',
        matchId: state.matchId,
        lastSeq: state.lastSentSeq
      };
      state.socket.emit('connection_ready', ready);
      state.socket.emit('replay_complete', {
        type: 'replay_complete',
        matchId: state.matchId,
        lastSeq: state.lastSentSeq
      });
      return;
    }
  })().catch((error) => {
    console.error(JSON.stringify(safeErrorDiagnostics(error, {
      event: 'socket_replay_failed',
      matchId: state.matchId,
      socketId: state.socket.id
    })));
    emitProtocolError(state.socket, 'REPLAY_FAILED', 'Unable to recover match history');
    state.socket.disconnect(true);
  }).finally(() => {
    state.syncPromise = null;
  });
  return state.syncPromise;
}

function handleRecover(state, request) {
  if (!request || typeof request !== 'object' || Array.isArray(request) ||
      Object.keys(request).length !== 1) {
    emitProtocolError(state.socket, 'INVALID_RECOVERY', 'Recovery requires a since sequence');
    state.socket.disconnect(true);
    return;
  }
  const since = request.since;
  if (!Number.isSafeInteger(since) || since < 0 || since > state.lastSentSeq) {
    emitProtocolError(state.socket, 'INVALID_SEQUENCE', 'Recovery sequence is invalid');
    state.socket.disconnect(true);
    return;
  }
  const now = Date.now();
  if (now - state.lastRecoveryAt < 250) return;
  state.lastRecoveryAt = now;
  if (state.syncing) return;

  state.lastSentSeq = since;
  state.socket.data.lastSentSeq = since;
  state.syncing = true;
  void (async () => {
    if (since > 0 && !await Ball.exists({ matchId: state.matchId, seq: since })) {
      throw socketError('INVALID_SEQUENCE', 'since must identify a persisted ball');
    }
    await synchronize(state);
  })().catch((error) => {
    const data = error.data || {
      type: 'error',
      code: 'REPLAY_FAILED',
      message: 'Unable to recover match history'
    };
    emitProtocolError(state.socket, data.code, data.message);
    state.socket.disconnect(true);
  });
}

function registerSocket(socket) {
  const { matchId, since } = socket.data;
  const state = {
    socket,
    matchId,
    lastSentSeq: since,
    syncing: true,
    syncPromise: null,
    pendingSeq: since,
    lastRecoveryAt: 0
  };
  socket.data.lastSentSeq = since;
  socket.data.onBallDelivery = (sequence) => {
    state.syncing = true;
    state.pendingSeq = Math.max(state.pendingSeq, sequence);
    void synchronize(state);
  };
  getMatchClients(matchId).set(socket.id, state);

  console.info(JSON.stringify({
    event: 'socket_connected',
    socketId: socket.id,
    matchId,
    userId: socket.data.user.id,
    role: socket.data.user.role,
    transport: socket.conn.transport.name
  }));

  socket.on('recover', (request) => handleRecover(state, request));
  socket.onAny((event) => {
    if (event === 'recover') return;
    console.info(JSON.stringify({
      event: 'socket_unsupported_event',
      socketId: socket.id,
      matchId,
      requestedEvent: event
    }));
    emitProtocolError(socket, 'UNSUPPORTED_EVENT', 'This socket event is not supported');
    socket.disconnect(true);
  });
  socket.on('disconnect', (reason) => {
    const clients = clientsByMatch.get(matchId);
    clients?.delete(socket.id);
    if (clients?.size === 0) clientsByMatch.delete(matchId);
    console.info(JSON.stringify({
      event: 'socket_disconnected',
      socketId: socket.id,
      matchId,
      reason
    }));
  });

  void Promise.resolve(socket.join(`match:${matchId}`))
    .then(() => synchronize(state))
    .catch((error) => {
      console.error(JSON.stringify(safeErrorDiagnostics(error, {
        event: 'socket_room_initialization_failed',
        matchId,
        socketId: socket.id
      })));
      emitProtocolError(socket, 'ROOM_JOIN_FAILED', 'Unable to join match room');
      socket.disconnect(true);
    });
}

function initializeSocketServer(httpServer, initialMatch, redisAdapter) {
  if (io) throw new Error('Socket.IO server is already initialized');
  if (initialMatch) setSequenceBaseline(initialMatch.matchId, initialMatch.lastSeq);

  const allowedOrigins = getAllowedOrigins();
  function getRequestAddress(request) {
    return request.socket.remoteAddress || 'unknown';
  }

  io = new Server(httpServer, {
    path: '/ws',
    addTrailingSlash: false,
    cors: {
      origin(origin, callback) {
        if (!origin || allowedOrigins.includes(origin)) return callback(null, true);
        return callback(new Error('Origin is not allowed by CORS'));
      },
      methods: ['GET', 'POST']
    },
    allowRequest(request, callback) {
      const origin = request.headers.origin;
      if (origin && !allowedOrigins.includes(origin)) {
        return callback('Origin is not allowed by CORS', false);
      }
      const address = getRequestAddress(request);
      if (activeConnections >= MAX_CONNECTIONS ||
          (connectionsByIp.get(address) || 0) >= MAX_CONNECTIONS_PER_IP) {
        return callback('Connection limit exceeded', false);
      }
      return callback(null, true);
    },
    maxHttpBufferSize: 1024
  });
  if (redisAdapter) {
    io.adapter(redisAdapter);
    console.info(JSON.stringify({ event: 'socket_redis_adapter_enabled' }));
  }
  io.engine.on('connection', (engineSocket) => {
    const address = getRequestAddress(engineSocket.request);
    const addressConnections = connectionsByIp.get(address) || 0;
    if (activeConnections >= MAX_CONNECTIONS || addressConnections >= MAX_CONNECTIONS_PER_IP) {
      console.warn(JSON.stringify({
        event: 'socket_connection_limit_reached',
        address,
        activeConnections,
        addressConnections
      }));
      engineSocket.close();
      return;
    }

    activeConnections += 1;
    connectionsByIp.set(address, addressConnections + 1);
    engineSocket.once('close', () => {
      activeConnections = Math.max(0, activeConnections - 1);
      const remaining = (connectionsByIp.get(address) || 1) - 1;
      if (remaining > 0) connectionsByIp.set(address, remaining);
      else connectionsByIp.delete(address);
    });
  });
  io.use(authenticateSocket);
  io.on('connection', registerSocket);
  return io;
}

function setSequenceBaseline(matchId, sequence) {
  if (typeof matchId !== 'string' || !Number.isSafeInteger(sequence) || sequence < 0) {
    throw new TypeError('A valid match ID and sequence baseline are required');
  }
  lastPublishedSeqByMatch.set(matchId, sequence);
}

function publishCommittedBall(ball) {
  if (!io || !ball?.matchId || !Number.isSafeInteger(ball.seq) || !ball.scorecard) {
    return false;
  }
  const startedAt = performance.now();
  const previousSeq = lastPublishedSeqByMatch.get(ball.matchId);
  if (previousSeq !== undefined && ball.seq <= previousSeq) return false;
  lastPublishedSeqByMatch.set(ball.matchId, ball.seq);

  const payload = {
    type: 'ball',
    matchId: ball.matchId,
    seq: ball.seq,
    inningsNumber: ball.inningsNumber,
    overNumber: ball.overNumber,
    ballInOver: ball.ballInOver,
    runs: ball.runs,
    isLegal: ball.isLegal,
    isWicket: ball.isWicket,
    commentary: ball.commentary,
    scorecard: {
      runs: ball.scorecard.runs,
      wickets: ball.scorecard.wickets,
      overs: ball.scorecard.overs,
      runRate: ball.scorecard.runRate
    }
  };
  const clients = clientsByMatch.get(ball.matchId);
  const excludedSocketIds = [];
  const resynchronize = [];
  for (const [socketId, state] of clients || []) {
    if (state.syncing) {
      state.pendingSeq = Math.max(state.pendingSeq, payload.seq);
      excludedSocketIds.push(socketId);
      continue;
    }
    if (payload.seq <= state.lastSentSeq) {
      excludedSocketIds.push(socketId);
      continue;
    }
    if (payload.seq !== state.lastSentSeq + 1) {
      state.syncing = true;
      state.pendingSeq = Math.max(state.pendingSeq, payload.seq);
      excludedSocketIds.push(socketId);
      resynchronize.push(state);
      continue;
    }
    state.lastSentSeq = payload.seq;
  }

  io.to(`match:${ball.matchId}`).except(excludedSocketIds).emit('ball', payload);
  for (const state of resynchronize) void synchronize(state);
  lastBroadcastMetricsByMatch.set(ball.matchId, {
    seq: ball.seq,
    clientCount: clients?.size || 0,
    enqueueMs: performance.now() - startedAt
  });
  return true;
}

const MATCH_EVENT_NAMES = new Set([
  'prediction_locked',
  'prediction_scored',
  'leaderboard_updated'
]);

function publishMatchEvent(eventName, payload) {
  if (!io || !MATCH_EVENT_NAMES.has(eventName) ||
      !payload || typeof payload.matchId !== 'string') {
    return false;
  }

  let event;
  if (eventName === 'prediction_locked' &&
      Number.isSafeInteger(payload.inningsNumber) && payload.inningsNumber > 0 &&
      Number.isSafeInteger(payload.overNumber) && payload.overNumber >= 0) {
    event = {
      type: eventName,
      matchId: payload.matchId,
      inningsNumber: payload.inningsNumber,
      overNumber: payload.overNumber
    };
  } else if (eventName === 'prediction_scored' &&
      Number.isSafeInteger(payload.inningsNumber) && payload.inningsNumber > 0 &&
      Number.isSafeInteger(payload.overNumber) && payload.overNumber >= 0 &&
      Number.isSafeInteger(payload.actualRuns) && payload.actualRuns >= 0) {
    event = {
      type: eventName,
      matchId: payload.matchId,
      inningsNumber: payload.inningsNumber,
      overNumber: payload.overNumber,
      actualRuns: payload.actualRuns
    };
  } else if (eventName === 'leaderboard_updated') {
    event = { type: eventName, matchId: payload.matchId };
  } else {
    return false;
  }

  io.to(`match:${payload.matchId}`).emit(eventName, event);
  return true;
}

function publishChatMessage(message) {
  if (!io || !message || typeof message.messageId !== 'string' ||
      typeof message.matchId !== 'string' || typeof message.senderName !== 'string' ||
      typeof message.text !== 'string' || message.text.length < 1 ||
      message.text.length > 500 || typeof message.createdAt !== 'string' ||
      Number.isNaN(Date.parse(message.createdAt))) {
    return false;
  }

  io.to(`match:${message.matchId}`).emit('chat_message', {
    messageId: message.messageId,
    matchId: message.matchId,
    senderName: message.senderName,
    text: message.text,
    createdAt: message.createdAt
  });
  return true;
}

function publishCommentaryUpdate(commentary) {
  if (!io || !commentary || typeof commentary.matchId !== 'string' ||
      !MATCH_ID_PATTERN.test(commentary.matchId) ||
      typeof commentary.ballId !== 'string' ||
      !/^[a-f\d]{24}$/i.test(commentary.ballId) ||
      !Number.isSafeInteger(commentary.seq) || commentary.seq < 1 ||
      typeof commentary.text !== 'string' || !commentary.text.trim() ||
      commentary.text.length > 500 ||
      typeof commentary.createdAt !== 'string' ||
      Number.isNaN(Date.parse(commentary.createdAt))) {
    return false;
  }

  io.to(`match:${commentary.matchId}`).emit('commentary_update', {
    type: 'commentary',
    matchId: commentary.matchId,
    ballId: commentary.ballId,
    seq: commentary.seq,
    text: commentary.text,
    createdAt: commentary.createdAt
  });
  return true;
}

function publishCommentaryStatus(status) {
  if (!io || !status || typeof status.matchId !== 'string' ||
      !MATCH_ID_PATTERN.test(status.matchId) ||
      typeof status.ballId !== 'string' ||
      !/^[a-f\d]{24}$/i.test(status.ballId) ||
      !Number.isSafeInteger(status.seq) || status.seq < 1 ||
      !['pending', 'failed'].includes(status.status) ||
      typeof status.createdAt !== 'string' ||
      Number.isNaN(Date.parse(status.createdAt))) {
    return false;
  }

  io.to(`match:${status.matchId}`).emit('commentary_status', {
    type: 'commentary_status',
    matchId: status.matchId,
    ballId: status.ballId,
    seq: status.seq,
    status: status.status,
    createdAt: status.createdAt
  });
  return true;
}

function closeSocketServer() {
  if (!io) return Promise.resolve();
  const socketServer = io;
  io = null;
  clientsByMatch.clear();
  lastPublishedSeqByMatch.clear();
  lastBroadcastMetricsByMatch.clear();
  return new Promise((resolve) => socketServer.close(() => {
    connectionsByIp.clear();
    activeConnections = 0;
    resolve();
  }));
}

function getSocketServer() {
  return io;
}

function getLastBroadcastMetrics(matchId) {
  return lastBroadcastMetricsByMatch.get(matchId) || null;
}

module.exports = {
  initializeSocketServer,
  publishCommittedBall,
  publishMatchEvent,
  publishChatMessage,
  publishCommentaryUpdate,
  publishCommentaryStatus,
  setSequenceBaseline,
  closeSocketServer,
  getSocketServer,
  getLastBroadcastMetrics
};
