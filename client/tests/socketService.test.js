import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { afterEach, test } from 'node:test';
import { Server } from 'socket.io';
import { createLiveMatchSocket } from '../src/services/socketService.js';

const activeFixtures = [];
const storageValues = new Map();
globalThis.sessionStorage = {
  getItem(key) {
    return storageValues.has(key) ? storageValues.get(key) : null;
  },
  setItem(key, value) {
    storageValues.set(key, String(value));
  }
};

async function createFixture(onConnection) {
  const httpServer = createServer();
  const socketServer = new Server(httpServer, {
    path: '/ws',
    addTrailingSlash: false
  });
  socketServer.on('connection', onConnection);
  await new Promise((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
  const fixture = {
    httpServer,
    socketServer,
    url: `http://127.0.0.1:${httpServer.address().port}`,
    connection: null,
    close() {
      fixture.connection?.disconnect();
      return new Promise((resolve) => socketServer.close(resolve));
    }
  };
  activeFixtures.push(fixture);
  return fixture;
}

function waitUntil(predicate, timeoutMs = 3000) {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const check = () => {
      if (predicate()) return resolve();
      if (Date.now() - started >= timeoutMs) {
        return reject(new Error('Timed out waiting for expected socket state'));
      }
      setTimeout(check, 10);
    };
    check();
  });
}

function ball(seq) {
  return {
    type: 'ball',
    matchId: 'demo',
    seq,
    inningsNumber: 1,
    overNumber: 0,
    ballInOver: seq,
    runs: 1,
    isLegal: true,
    isWicket: false,
    commentary: `Ball ${seq}`,
    scorecard: { runs: seq, wickets: 0, overs: `0.${seq}`, runRate: seq }
  };
}

afterEach(async () => {
  await Promise.all(activeFixtures.splice(0).map((fixture) => fixture.close()));
  storageValues.clear();
});

test('reports connection status and persists only newly processed balls', async () => {
  sessionStorage.setItem('krikbuzz_token', 'test-token');
  const fixture = await createFixture((socket) => {
    assert.equal(socket.handshake.auth.token, 'Bearer test-token');
    assert.equal(socket.handshake.query.matchId, 'demo');
    assert.equal(socket.handshake.query.since, '0');
    socket.emit('ball', ball(1));
    socket.emit('connection_ready', {
      type: 'connection_ready',
      matchId: 'demo',
      lastSeq: 1
    });
  });
  const received = [];
  const statuses = [];
  const errors = [];
  fixture.connection = createLiveMatchSocket({
    matchId: 'demo',
    url: fixture.url,
    onBall: (delivery) => received.push(delivery.seq),
    onStatus: (status) => statuses.push(status),
    onError: (error) => errors.push(error)
  });
  await waitUntil(() => received.length === 1 && statuses.includes('connected'));

  assert.deepEqual(received, [1]);
  assert.equal(sessionStorage.getItem('krikbuzz:match-seq:demo'), '1');
  assert.ok(statuses.includes('connecting'));
  assert.deepEqual(errors, []);
});

test('ignores duplicates and requests recovery rather than skipping a sequence gap', async () => {
  let recoverRequest;
  const fixture = await createFixture((socket) => {
    socket.emit('ball', ball(1));
    socket.emit('connection_ready', {
      type: 'connection_ready',
      matchId: 'demo',
      lastSeq: 1
    });
    socket.on('recover', (request) => {
      recoverRequest = request;
      socket.emit('ball', ball(2));
      socket.emit('ball', ball(3));
      socket.emit('ball', ball(3));
      socket.emit('connection_ready', {
        type: 'connection_ready',
        matchId: 'demo',
        lastSeq: 3
      });
      socket.emit('replay_complete', {
        type: 'replay_complete',
        matchId: 'demo',
        lastSeq: 3
      });
    });
    setTimeout(() => socket.emit('ball', ball(3)), 20);
  });
  const received = [];
  const errors = [];
  fixture.connection = createLiveMatchSocket({
    matchId: 'demo',
    url: fixture.url,
    onBall: (delivery) => received.push(delivery.seq),
    onStatus() {},
    onError: (error) => errors.push(error)
  });
  await waitUntil(() => received.length === 3);

  assert.deepEqual(recoverRequest, { since: 1 });
  assert.deepEqual(received, [1, 2, 3]);
  assert.equal(sessionStorage.getItem('krikbuzz:match-seq:demo'), '3');
  assert.deepEqual(errors, []);
});

test('refreshes resume sequence and token on automatic reconnect', async () => {
  const handshakes = [];
  let socketCount = 0;
  const fixture = await createFixture((socket) => {
    handshakes.push({
      since: socket.handshake.query.since,
      token: socket.handshake.auth.token
    });
    socketCount += 1;
    const sequence = Number(socket.handshake.query.since) + 1;
    socket.emit('ball', ball(sequence));
    socket.emit('connection_ready', {
      type: 'connection_ready',
      matchId: 'demo',
      lastSeq: sequence
    });
    if (socketCount === 1) {
      setTimeout(() => socket.conn.close(), 100);
    }
  });
  const received = [];
  const errors = [];
  fixture.connection = createLiveMatchSocket({
    matchId: 'demo',
    url: fixture.url,
    onBall: (delivery) => received.push(delivery.seq),
    onStatus() {},
    onError: (error) => errors.push(error)
  });
  await waitUntil(() => received.length === 2 && handshakes.length >= 2, 6000);

  assert.deepEqual(received, [1, 2]);
  assert.deepEqual(handshakes.map(({ since }) => since), ['0', '1']);
  assert.deepEqual(errors, []);
});

test('forwards matching prediction and leaderboard events only', async () => {
  const fixture = await createFixture((socket) => {
    socket.emit('prediction_locked', {
      matchId: 'demo', inningsNumber: 1, overNumber: 2
    });
    socket.emit('prediction_scored', {
      matchId: 'demo', inningsNumber: 1, overNumber: 2, actualRuns: 8
    });
    socket.emit('leaderboard_updated', { matchId: 'demo' });
    socket.emit('prediction_locked', {
      matchId: 'other-match', inningsNumber: 1, overNumber: 2
    });
  });
  const events = [];
  fixture.connection = createLiveMatchSocket({
    matchId: 'demo',
    url: fixture.url,
    onBall() {},
    onStatus() {},
    onPredictionEvent: (event) => events.push(event)
  });
  await waitUntil(() => events.length === 3);

  assert.deepEqual(events.map(({ type }) => type), [
    'prediction_locked',
    'prediction_scored',
    'leaderboard_updated'
  ]);
});

test('forwards only valid chat messages from the selected match', async () => {
  const fixture = await createFixture((socket) => {
    socket.emit('chat_message', {
      messageId: 'message-1',
      matchId: 'demo',
      senderName: 'Fan',
      text: 'Great shot!',
      createdAt: '2026-01-01T00:00:00.000Z'
    });
    socket.emit('chat_message', {
      messageId: 'message-2',
      matchId: 'other-match',
      senderName: 'Other fan',
      text: 'Other match message',
      createdAt: '2026-01-01T00:00:00.000Z'
    });
    socket.emit('chat_message', {
      messageId: 'message-3',
      matchId: 'demo',
      senderName: 'Fan',
      text: '<script>unsafe()</script>',
      createdAt: 'invalid date'
    });
  });
  const received = [];
  fixture.connection = createLiveMatchSocket({
    matchId: 'demo',
    url: fixture.url,
    onBall() {},
    onStatus() {},
    onChatMessage: (message) => received.push(message)
  });
  await waitUntil(() => received.length === 1);

  assert.deepEqual(received, [{
    messageId: 'message-1',
    matchId: 'demo',
    senderName: 'Fan',
    text: 'Great shot!',
    createdAt: '2026-01-01T00:00:00.000Z'
  }]);
});

test('forwards only valid match-scoped commentary and status events', async () => {
  const fixture = await createFixture((socket) => {
    socket.emit('commentary_update', {
      type: 'commentary',
      matchId: 'demo',
      ballId: '0123456789abcdef01234567',
      seq: 2,
      text: 'A grounded delivery note.',
      createdAt: '2026-01-01T00:00:02.000Z'
    });
    socket.emit('commentary_update', {
      type: 'commentary',
      matchId: 'other-match',
      ballId: '0123456789abcdef01234568',
      seq: 3,
      text: 'Other match',
      createdAt: '2026-01-01T00:00:03.000Z'
    });
    socket.emit('commentary_status', {
      type: 'commentary_status',
      matchId: 'demo',
      ballId: '0123456789abcdef01234569',
      seq: 3,
      status: 'failed',
      createdAt: '2026-01-01T00:00:03.000Z'
    });
    socket.emit('commentary_status', {
      type: 'commentary_status',
      matchId: 'demo',
      ballId: 'invalid',
      seq: 4,
      status: 'failed',
      createdAt: '2026-01-01T00:00:04.000Z'
    });
  });
  const updates = [];
  const statuses = [];
  fixture.connection = createLiveMatchSocket({
    matchId: 'demo',
    url: fixture.url,
    onBall() {},
    onStatus() {},
    onCommentaryUpdate: (event) => updates.push(event),
    onCommentaryStatus: (event) => statuses.push(event)
  });
  await waitUntil(() => updates.length === 1 && statuses.length === 1);

  assert.equal(updates[0].seq, 2);
  assert.equal(updates[0].text, 'A grounded delivery note.');
  assert.equal(statuses[0].ballId, '0123456789abcdef01234569');
  assert.equal(statuses[0].status, 'failed');
});
