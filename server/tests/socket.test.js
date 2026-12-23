const mockMatches = new Map();
const mockBalls = [];
const mockUsers = new Map();

function mockQuery(getValue) {
  const state = { sort: null };
  return {
    select() { return this; },
    sort(sort) { state.sort = sort; return this; },
    resolve() {
      const value = getValue();
      if (!Array.isArray(value)) return value;
      const sorted = [...value];
      if (state.sort) {
        const [field, direction] = Object.entries(state.sort)[0];
        sorted.sort((a, b) => direction * ((a[field] ?? 0) - (b[field] ?? 0)));
      }
      return sorted;
    },
    lean() { return this; },
    cursor() {
      const query = this;
      let values;
      let index = 0;
      return {
        [Symbol.asyncIterator]() { return this; },
        async next() {
          values ||= query.resolve();
          return index < values.length
            ? { value: values[index++], done: false }
            : { done: true };
        },
        async return() { return { done: true }; },
        async close() {}
      };
    },
    then(resolve, reject) {
      return Promise.resolve(this.resolve()).then(resolve, reject);
    }
  };
}

function mockBallFind(filter) {
  return mockQuery(() => mockBalls.filter((ball) => {
    if (ball.matchId !== filter.matchId) return false;
    if (filter.cycleNumber !== undefined && ball.cycleNumber !== filter.cycleNumber) return false;
    if (filter.inningsNumber !== undefined && ball.inningsNumber !== filter.inningsNumber) return false;
    if (filter.seq?.$gt !== undefined && ball.seq <= filter.seq.$gt) return false;
    if (filter.seq?.$lt !== undefined && ball.seq >= filter.seq.$lt) return false;
    return true;
  }));
}

jest.mock('../src/models/Match', () => ({
  findOne: jest.fn(({ matchId }) => mockQuery(() => mockMatches.get(matchId) || null))
}));

jest.mock('../src/models/Ball', () => ({
  find: jest.fn((filter) => mockBallFind(filter)),
  exists: jest.fn(async ({ matchId, seq }) =>
    mockBalls.some((ball) => ball.matchId === matchId && ball.seq === seq))
}));

jest.mock('../src/models/User', () => ({
  findById: jest.fn(async (id) => mockUsers.get(id) || null)
}));

const http = require('http');
const jwt = require('jsonwebtoken');
const { io: createClient } = require('socket.io-client');
const app = require('../src/app');
const Ball = require('../src/models/Ball');
const {
  closeSocketServer,
  getLastBroadcastMetrics,
  initializeSocketServer,
  publishCommittedBall,
  publishChatMessage,
  publishCommentaryStatus,
  publishCommentaryUpdate,
  publishMatchEvent
} = require('../src/services/socketService');

const MATCH_ID = 'demo';
const SECRET = 'socket-test-secret-with-at-least-thirty-two-characters';
let httpServer;
let socketServer;
let serverUrl;
let clients;
let infoSpy;

function createBall(seq, options = {}) {
  return {
    matchId: options.matchId || MATCH_ID,
    seq,
    cycleNumber: options.cycleNumber || 1,
    inningsNumber: options.inningsNumber || 1,
    overNumber: Math.floor((seq - 1) / 6),
    ballInOver: ((seq - 1) % 6) + 1,
    runs: options.runs ?? 1,
    isLegal: options.isLegal ?? true,
    isWicket: options.isWicket ?? false,
    commentary: `Delivery ${seq}`,
    scorecard: {
      runs: seq,
      wickets: Number(options.isWicket ?? false),
      overs: `0.${seq}`,
      runRate: seq
    }
  };
}

function addBall(seq, options) {
  const ball = createBall(seq, options);
  mockBalls.push(ball);
  const match = mockMatches.get(ball.matchId);
  if (match) match.lastSeq = Math.max(match.lastSeq, seq);
  return ball;
}

function tokenFor(userId = 'fan-1', expiresIn = '1h') {
  return jwt.sign({ sub: userId }, SECRET, { issuer: 'krikbuzz-live', expiresIn });
}

function connectClient({
  matchId = MATCH_ID,
  since = '0',
  token = tokenFor(),
  origin
} = {}) {
  const client = createClient(serverUrl, {
    path: '/ws',
    addTrailingSlash: false,
    autoConnect: false,
    reconnection: false,
    timeout: 2000,
    transports: ['websocket'],
    extraHeaders: origin ? { Origin: origin } : undefined,
    query: { matchId, since },
    auth: { token }
  });
  clients.push(client);
  client.connect();
  return client;
}

function waitForEvent(socket, eventName, predicate = () => true, timeoutMs = 3000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off(eventName, listener);
      reject(new Error(`Timed out waiting for ${eventName}`));
    }, timeoutMs);
    function listener(payload) {
      if (!predicate(payload)) return;
      clearTimeout(timer);
      socket.off(eventName, listener);
      resolve(payload);
    }
    socket.on(eventName, listener);
  });
}

async function waitForRoomSize(size, timeoutMs = 1000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if ((socketServer.sockets.adapter.rooms.get(`match:${MATCH_ID}`)?.size || 0) === size) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`Room did not reach expected size ${size}`);
}

async function waitForEngineClientCount(count, timeoutMs = 1000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (socketServer.engine.clientsCount === count) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`Engine.IO client count did not reach ${count}`);
}

beforeAll(() => {
  process.env.JWT_SECRET = SECRET;
  process.env.CLIENT_ORIGIN = 'http://localhost:5173';
});

beforeEach(async () => {
  infoSpy = jest.spyOn(console, 'info').mockImplementation(() => {});
  Ball.find.mockReset();
  Ball.find.mockImplementation((filter) => mockBallFind(filter));
  Ball.exists.mockClear();
  mockMatches.clear();
  mockBalls.splice(0, mockBalls.length);
  mockUsers.clear();
  mockMatches.set(MATCH_ID, { matchId: MATCH_ID, lastSeq: 0 });
  mockMatches.set('other-match', { matchId: 'other-match', lastSeq: 0 });
  mockUsers.set('fan-1', { _id: 'fan-1', role: 'fan' });
  mockUsers.set('admin-1', { _id: 'admin-1', role: 'admin' });
  mockUsers.set('guest-1', { _id: 'guest-1', role: 'guest' });
  clients = [];

  httpServer = http.createServer(app);
  socketServer = initializeSocketServer(httpServer, mockMatches.get(MATCH_ID));
  await new Promise((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
  serverUrl = `http://127.0.0.1:${httpServer.address().port}`;
});

afterEach(async () => {
  clients.forEach((client) => client.disconnect());
  await closeSocketServer();
  infoSpy.mockRestore();
});

describe('Socket.IO connection security and room lifecycle', () => {
  test('connects authenticated fans and administrators and sends readiness after replay', async () => {
    const response = await fetch(`${serverUrl}/api/health`);
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ status: 'ok' });

    const fan = connectClient();
    const ready = waitForEvent(fan, 'connection_ready');
    await expect(ready).resolves.toMatchObject({
      type: 'connection_ready',
      matchId: MATCH_ID,
      lastSeq: 0
    });

    const admin = connectClient({ token: tokenFor('admin-1') });
    await expect(waitForEvent(admin, 'connection_ready')).resolves.toMatchObject({
      matchId: MATCH_ID
    });
  });

  test.each([
    ['missing token', { token: '' }, 'AUTH_REQUIRED'],
    ['invalid token', { token: 'not-a-jwt' }, 'INVALID_TOKEN'],
    ['expired token', { token: tokenFor('fan-1', '-1s') }, 'INVALID_TOKEN'],
    ['unknown user', { token: tokenFor('missing-user') }, 'INVALID_TOKEN'],
    ['unauthorized database role', { token: tokenFor('guest-1') }, 'INVALID_TOKEN'],
    ['invalid match', { matchId: 'not a match' }, 'INVALID_MATCH'],
    ['unknown match', { matchId: 'unknown' }, 'INVALID_MATCH'],
    ['invalid since', { since: '-1' }, 'INVALID_SEQUENCE']
  ])('rejects %s handshakes', async (_label, options, expectedCode) => {
    const client = connectClient(options);
    const error = await waitForEvent(client, 'connect_error');
    expect(error.data).toMatchObject({ type: 'error', code: expectedCode });
  });

  test('validates the resume sequence against the persisted match sequence', async () => {
    const client = connectClient({ since: '1' });
    const error = await waitForEvent(client, 'connect_error');
    expect(error.data.code).toBe('INVALID_SEQUENCE');
  });

  test('rejects origins outside CLIENT_ORIGIN', async () => {
    const client = connectClient({ origin: 'https://untrusted.example' });
    const error = await waitForEvent(client, 'connect_error');
    expect(error.message).toMatch(/websocket error|origin/i);
  });

  test('isolates match rooms and removes disconnected sockets', async () => {
    const demoClient = connectClient();
    const otherClient = connectClient({ matchId: 'other-match' });
    await Promise.all([
      waitForEvent(demoClient, 'connection_ready'),
      waitForEvent(otherClient, 'connection_ready')
    ]);

    const demoDelivery = waitForEvent(demoClient, 'ball');
    const otherDelivery = jest.fn();
    otherClient.on('ball', otherDelivery);
    const ball = addBall(1);
    expect(publishCommittedBall(ball)).toBe(true);
    await expect(demoDelivery).resolves.toMatchObject({ matchId: MATCH_ID, seq: 1 });
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(otherDelivery).not.toHaveBeenCalled();

    demoClient.disconnect();
    await waitForRoomSize(1);
    otherClient.disconnect();
    await waitForRoomSize(0);
  });

  test('publishes chat only to its match room and allowlists the event payload', async () => {
    const demoClient = connectClient();
    const otherClient = connectClient({ matchId: 'other-match' });
    await Promise.all([
      waitForEvent(demoClient, 'connection_ready'),
      waitForEvent(otherClient, 'connection_ready')
    ]);
    const received = waitForEvent(demoClient, 'chat_message');
    const unrelated = jest.fn();
    otherClient.on('chat_message', unrelated);
    const payload = {
      messageId: 'message-1',
      matchId: MATCH_ID,
      senderName: 'A Fan',
      text: 'Great shot!',
      createdAt: new Date().toISOString(),
      email: 'private@example.com',
      role: 'admin'
    };

    expect(publishChatMessage(payload)).toBe(true);
    await expect(received).resolves.toEqual({
      messageId: 'message-1',
      matchId: MATCH_ID,
      senderName: 'A Fan',
      text: 'Great shot!',
      createdAt: payload.createdAt
    });
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(unrelated).not.toHaveBeenCalled();
    expect(publishChatMessage({ ...payload, text: 'x'.repeat(501) })).toBe(false);
  });

  test('publishes commentary only to its match room with approved fields', async () => {
    const demoClient = connectClient();
    const otherClient = connectClient({ matchId: 'other-match' });
    await Promise.all([
      waitForEvent(demoClient, 'connection_ready'),
      waitForEvent(otherClient, 'connection_ready')
    ]);
    const received = waitForEvent(demoClient, 'commentary_update');
    const unrelated = jest.fn();
    otherClient.on('commentary_update', unrelated);
    const createdAt = new Date().toISOString();

    expect(publishCommentaryUpdate({
      matchId: MATCH_ID,
      ballId: '0123456789abcdef01234567',
      seq: 4,
      text: 'A firm drive finds the gap.',
      createdAt,
      provider: 'gemini',
      email: 'private@example.com'
    })).toBe(true);
    await expect(received).resolves.toEqual({
      type: 'commentary',
      matchId: MATCH_ID,
      ballId: '0123456789abcdef01234567',
      seq: 4,
      text: 'A firm drive finds the gap.',
      createdAt
    });
    expect(publishCommentaryStatus({
      matchId: MATCH_ID,
      ballId: '0123456789abcdef01234567',
      seq: 4,
      status: 'failed',
      createdAt
    })).toBe(true);
    expect(publishCommentaryUpdate({
      matchId: MATCH_ID,
      ballId: 'invalid',
      seq: 4,
      text: 'Not persisted',
      createdAt
    })).toBe(false);
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(unrelated).not.toHaveBeenCalled();
  });

  test('publishes allowlisted prediction events only to the matching room', async () => {
    const demoClient = connectClient();
    const otherClient = connectClient({ matchId: 'other-match' });
    await Promise.all([
      waitForEvent(demoClient, 'connection_ready'),
      waitForEvent(otherClient, 'connection_ready')
    ]);
    const scoredEvent = waitForEvent(demoClient, 'prediction_scored');
    const unrelatedEvent = jest.fn();
    otherClient.on('prediction_scored', unrelatedEvent);

    expect(publishMatchEvent('prediction_scored', {
      matchId: MATCH_ID,
      inningsNumber: 1,
      overNumber: 2,
      actualRuns: 8,
      email: 'private@example.com'
    })).toBe(true);
    await expect(scoredEvent).resolves.toEqual({
      type: 'prediction_scored',
      matchId: MATCH_ID,
      inningsNumber: 1,
      overNumber: 2,
      actualRuns: 8
    });
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(unrelatedEvent).not.toHaveBeenCalled();
    expect(publishMatchEvent('prediction_locked', {
      matchId: MATCH_ID,
      inningsNumber: 0,
      overNumber: -1
    })).toBe(false);
  });
});

describe('persisted ball broadcasting and replay synchronization', () => {
  test('replays every persisted ball strictly after since in ascending order', async () => {
    addBall(1);
    const second = addBall(2);
    delete second.scorecard;
    addBall(3);
    const client = connectClient({ since: '1' });
    const delivered = [];
    client.on('ball', (ball) => delivered.push(ball));

    await waitForEvent(client, 'replay_complete', (event) => event.lastSeq === 3);
    expect(delivered.every((ball) =>
      ball.type === 'ball' && Number.isSafeInteger(ball.seq)
    )).toBe(true);
    expect(delivered.map((ball) => ball.seq)).toEqual([2, 3]);
    expect(delivered[0].scorecard).toMatchObject({
      runs: 2, wickets: 0, overs: '0.2', runRate: 6
    });
  });

  test('does not truncate large missed-ball replays', async () => {
    for (let seq = 1; seq <= 300; seq += 1) addBall(seq);
    const client = connectClient();
    const delivered = [];
    client.on('ball', (ball) => delivered.push(ball));

    await waitForEvent(client, 'replay_complete', (event) => event.lastSeq === 300);
    expect(delivered).toHaveLength(300);
    expect(delivered.map((ball) => ball.seq)).toEqual(
      Array.from({ length: 300 }, (_, index) => index + 1)
    );
    expect(delivered.every((ball) => ball.type === 'ball')).toBe(true);
    expect(delivered[0].seq).toBe(1);
    expect(delivered[299].seq).toBe(300);
  });

  test('recovers live commits arriving during replay without gaps or duplicates', async () => {
    addBall(1);
    let releaseReplay;
    let replayStarted;
    const replayStartedPromise = new Promise((resolve) => { replayStarted = resolve; });
    const replayGate = new Promise((resolve) => { releaseReplay = resolve; });
    Ball.find.mockImplementation((filter) => {
      const query = mockBallFind(filter);
      if (filter.seq?.$gt === 0) {
        let firstCursor = true;
        return {
          select() { return this; },
          sort: query.sort,
          lean() { return this; },
          cursor() {
            let values;
            let index = 0;
            return {
              [Symbol.asyncIterator]() { return this; },
              async next() {
                if (!values) {
                  values = query.resolve();
                  if (firstCursor) {
                    firstCursor = false;
                    replayStarted();
                    await replayGate;
                  }
                }
                return index < values.length
                  ? { value: values[index++], done: false }
                  : { done: true };
              },
              async return() { return { done: true }; },
              async close() {}
            };
          }
        };
      }
      return query;
    });

    const client = connectClient();
    const delivered = [];
    client.on('ball', (ball) => delivered.push(ball));
    await replayStartedPromise;
    const second = addBall(2);
    const third = addBall(3);
    third.scorecard = { runs: 45, wickets: 1, overs: '0.3', runRate: 15 };
    expect(publishCommittedBall(second)).toBe(true);
    expect(publishCommittedBall(third)).toBe(true);
    releaseReplay();

    await waitForEvent(client, 'replay_complete', (event) => event.lastSeq === 3);
    expect(delivered.map((ball) => ball.seq)).toEqual([1, 2, 3]);
    expect(delivered.every((ball) => ball.type === 'ball')).toBe(true);
    expect(delivered[2].scorecard).toEqual({
      runs: 45, wickets: 1, overs: '0.3', runRate: 15
    });
  });

  test('emits a committed delivery only once even if the publisher is called twice', async () => {
    const client = connectClient();
    await waitForEvent(client, 'connection_ready');
    const received = [];
    client.on('ball', (ball) => received.push(ball.seq));
    const delivery = waitForEvent(client, 'ball', (payload) => payload.seq === 1);
    const ball = addBall(1);
    expect(publishCommittedBall(ball)).toBe(true);
    expect(publishCommittedBall(ball)).toBe(false);
    await delivery;
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(received).toEqual([1]);
  });

  test('recovers a sequence gap on the same connection', async () => {
    const first = addBall(1);
    const client = connectClient({ since: '1' });
    await waitForEvent(client, 'connection_ready');
    expect(first.seq).toBe(1);

    const second = addBall(2);
    const third = addBall(3);
    const received = [];
    client.on('ball', (ball) => received.push(ball.seq));
    const recoveryComplete = waitForEvent(
      client,
      'replay_complete',
      (event) => event.lastSeq === 3
    );
    client.emit('recover', { since: 1 });
    await recoveryComplete;
    expect(received).toEqual([2, 3]);
    expect(second.seq).toBe(2);
    expect(third.seq).toBe(3);
  });

  test('rejects unsupported client-side score update events', async () => {
    const client = connectClient();
    await waitForEvent(client, 'connection_ready');
    const error = waitForEvent(client, 'error');
    client.emit('simulate_ball', { runs: 6 });
    await expect(error).resolves.toMatchObject({
      type: 'error',
      code: 'UNSUPPORTED_EVENT'
    });
  });

  test('delivers a committed ball to 50 connected clients within one second', async () => {
    const count = 50;
    const connected = Array.from({ length: count }, () => connectClient());
    await Promise.all(connected.map((client) => waitForEvent(client, 'connection_ready')));
    await waitForRoomSize(count);

    const arrivals = connected.map((client) => waitForEvent(client, 'ball'));
    const startedAt = performance.now();
    const ball = addBall(1);
    publishCommittedBall(ball);
    const received = await Promise.all(arrivals);
    const clientReceiptLatencyMs = performance.now() - startedAt;
    const serverMetrics = getLastBroadcastMetrics(MATCH_ID);
    console.log(
      `Socket.IO local 50-client broadcast enqueue: ${serverMetrics.enqueueMs.toFixed(2)} ms; ` +
      `max client receipt: ${clientReceiptLatencyMs.toFixed(2)} ms`
    );
    expect(received).toHaveLength(count);
    expect(serverMetrics).toMatchObject({ seq: 1, clientCount: count });
    expect(received.every((event) =>
      event.type === 'ball' &&
      event.matchId === MATCH_ID &&
      Number.isSafeInteger(event.seq) &&
      event.seq === 1
    )).toBe(true);
    expect(serverMetrics.enqueueMs).toBeLessThan(1000);
    expect(clientReceiptLatencyMs).toBeLessThan(1000);

    connected.forEach((client) => client.disconnect());
    await waitForRoomSize(0);
    await waitForEngineClientCount(0);
    expect(socketServer.engine.clientsCount).toBe(0);
  });
});
