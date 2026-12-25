const assert = require('node:assert/strict');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { spawn, spawnSync } = require('node:child_process');
const mongoose = require('mongoose');
const jwt = require('jsonwebtoken');
const { MongoMemoryReplSet } = require('mongodb-memory-server');
const { io: createSocket } = require('socket.io-client');

const JWT_SECRET = 'live-integration-secret-with-at-least-thirty-two-characters';
let sockets = [];
const CHILD_SCRIPT = `
  const { startServer } = require('./server');
  const { publishChatMessage } = require('./src/services/socketService');
  process.on('message', (message) => {
    if (message?.type === 'publish_chat') {
      process.send({
        type: 'chat_published',
        id: message.id,
        success: publishChatMessage(message.payload)
      });
    }
  });
  startServer().then(() => process.send({ type: 'server_ready' }))
    .catch((error) => {
      process.send({ type: 'server_error', message: error.message });
      process.exitCode = 1;
    });
`;

async function run() {
  let replicaSet;
  let redisServer;
  let redisConfig;
  let mongoDataPath;
  let children = [];
  let connected = false;
  const temporaryMatchId = `live-fence-${randomUUID()}`;
  const recoveryMatchId = `live-recovery-${randomUUID()}`;

  try {
    mongoDataPath = fs.mkdtempSync(path.join(
      process.env.MONGO_TEST_DATA_DIR || os.tmpdir(),
      'krikbuzz-live-mongo-'
    ));
    replicaSet = await MongoMemoryReplSet.create({
      replSet: { count: 1, storageEngine: 'wiredTiger' },
      instanceOpts: [{ dbPath: mongoDataPath }]
    });
    const redisExecutable = process.platform === 'win32' ? 'redis-server.exe' : 'redis-server';
    const redisProbe = spawnSync(redisExecutable, ['--version'], {
      encoding: 'utf8',
      timeout: 5000
    });
    if (redisProbe.status !== 0) throw new Error('redis-server is required for live integration tests');
    const redisPort = await getAvailablePort();
    redisServer = spawn(redisExecutable, [
      '--port', String(redisPort), '--save', '', '--appendonly', 'no'
    ], { stdio: 'ignore' });
    await waitForPort(redisPort);

    process.env.MONGO_URI = replicaSet.getUri();
    process.env.JWT_SECRET = JWT_SECRET;
    process.env.REDIS_URL = `redis://127.0.0.1:${redisPort}`;
    process.env.REDIS_REQUIRED = 'true';
    process.env.REDIS_FALLBACK_POLICY = 'fail_closed';
    process.env.SIMULATION_ENABLED = 'false';
    await mongoose.connect(process.env.MONGO_URI, {
      serverSelectionTimeoutMS: 10000,
      maxPoolSize: 20
    });
    connected = true;

    const User = require('../src/models/User');
    const Match = require('../src/models/Match');
    const Innings = require('../src/models/Innings');
    const Ball = require('../src/models/Ball');
    const SimulatorFence = require('../src/models/SimulatorFence');
    const { DEMO_MATCH } = require('../src/services/matchService');
    const { ensureActiveInnings } = require('../src/services/inningsService');
    require('../src/services/commentaryService').scheduleCommentary = () => {};
    const { allocateSimulatorFence, persistDelivery } =
      require('../src/services/ballSimulatorService');
    redisConfig = require('../src/config/redis');
    await redisConfig.connectRedis();
    await Promise.all([
      User.init(), Match.init(), Innings.init(), Ball.init(), SimulatorFence.init()
    ]);
    const fan = await User.create({
      name: 'Live Test Fan',
      email: 'live-fan@example.test',
      password: 'TestPassword123'
    });
    const admin = await User.create({
      name: 'Live Test Admin',
      email: 'live-admin@example.test',
      password: 'TestPassword123',
      role: 'admin'
    });
    const fanToken = makeToken(fan._id);
    const adminToken = makeToken(admin._id);
    const otherMatch = await Match.create({
      ...DEMO_MATCH,
      matchId: 'other-match',
      title: 'Isolation Match'
    });
    await ensureActiveInnings(otherMatch);

    const ports = await Promise.all([getAvailablePort(), getAvailablePort()]);
    const urls = ports.map((port) => `http://127.0.0.1:${port}`);
    children = ports.map((port) => spawn(process.execPath, ['-e', CHILD_SCRIPT], {
      cwd: path.resolve(__dirname, '..'),
      env: {
        ...process.env,
        PORT: String(port),
        MONGO_URI: replicaSet.getUri(),
        JWT_SECRET,
        REDIS_URL: process.env.REDIS_URL,
        REDIS_REQUIRED: 'true',
        REDIS_FALLBACK_POLICY: 'fail_closed',
        SIMULATION_ENABLED: 'false',
        CLIENT_ORIGIN: ''
      },
      stdio: ['ignore', 'ignore', 'ignore', 'ipc']
    }));
    await Promise.all(children.map(waitForApplication));
    const socketResults = await verifyApplicationSockets(
      urls, children, fanToken, adminToken, Ball
    );
    const fencingResults = await verifyMongoFencing({
      Match,
      Innings,
      Ball,
      DEMO_MATCH,
      ensureActiveInnings,
      persistDelivery,
      allocateSimulatorFence,
      redisConfig,
      matchId: temporaryMatchId,
      SimulatorFence
    });
    const recoveryResults = await verifyRedisGenerationRecovery({
      Match,
      Innings,
      Ball,
      SimulatorFence,
      DEMO_MATCH,
      ensureActiveInnings,
      allocateSimulatorFence,
      persistDelivery,
      redisConfig,
      matchId: recoveryMatchId,
      urls,
      restartRedis: async () => {
        redisServer.kill();
        await waitForChildExit(redisServer);
        await waitForPortClosed(redisPort);
        redisServer = spawn(redisExecutable, [
          '--port', String(redisPort), '--save', '', '--appendonly', 'no'
        ], { stdio: 'ignore' });
        await waitForPort(redisPort);
        await waitForApplicationReadiness(urls);
      }
    });
    console.log(JSON.stringify({
      mongodb: 'live replica set',
      redis: 'live redis-server',
      applicationSocketServers: 2,
      socketResults,
      fencingResults,
      recoveryResults
    }, null, 2));
  } finally {
    sockets.forEach((socket) => socket.disconnect());
    children.forEach((child) => child.kill());
    await Promise.all(children.map(waitForChildExit));
    await redisConfig?.closeRedis();
    if (connected) {
      const Match = mongoose.models.Match;
      const Ball = mongoose.models.Ball;
      const Innings = mongoose.models.Innings;
      const User = mongoose.models.User;
      const SimulatorFence = mongoose.models.SimulatorFence;
      await Promise.all([
        Match?.deleteMany({
          matchId: { $in: ['demo', 'other-match', temporaryMatchId, recoveryMatchId] }
        }),
        Ball?.deleteMany({
          matchId: { $in: ['demo', 'other-match', temporaryMatchId, recoveryMatchId] }
        }),
        Innings?.deleteMany({
          matchId: { $in: ['demo', 'other-match', temporaryMatchId, recoveryMatchId] }
        }),
        SimulatorFence?.deleteMany({ matchId: { $in: [temporaryMatchId, recoveryMatchId] } }),
        User?.deleteMany({ email: { $in: ['live-fan@example.test', 'live-admin@example.test'] } })
      ]);
      await mongoose.disconnect();
    }
    redisServer?.kill();
    if (replicaSet) await replicaSet.stop();
    if (mongoDataPath) fs.rmSync(mongoDataPath, { recursive: true, force: true });
  }
}

async function verifyApplicationSockets(urls, children, fanToken, adminToken, Ball) {
  const connectedClients = ['demo', 'demo', 'other-match'].map((matchId, index) =>
    connectSocket(urls[index === 2 ? 1 : index], matchId, fanToken)
  );
  await Promise.all(connectedClients.map((socket) => waitForEvent(socket, 'connection_ready')));

  const invalidChecks = [
    ['', 'demo', 'AUTH_REQUIRED'],
    ['not-a-jwt', 'demo', 'INVALID_TOKEN'],
    [fanToken, 'unknown-match', 'INVALID_MATCH']
  ];
  for (const [token, matchId, expectedCode] of invalidChecks) {
    const client = connectSocket(urls[0], matchId, token);
    const error = await waitForEvent(client, 'connect_error');
    assert.equal(error.data.code, expectedCode);
    client.disconnect();
  }

  const otherMatchBall = [];
  const otherMatchChat = [];
  connectedClients[2].on('ball', (ball) => otherMatchBall.push(ball));
  connectedClients[2].on('chat_message', (message) => otherMatchChat.push(message));

  const ballFromFirst = waitForEvent(connectedClients[0], 'ball');
  const ballFromSecond = waitForEvent(connectedClients[1], 'ball');
  const response = await fetch(`${urls[1]}/api/matches/demo/simulate`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${adminToken}` }
  });
  assert.equal(response.status, 201);
  const { ball } = await response.json();
  assert.equal((await ballFromFirst).seq, ball.seq);
  assert.equal((await ballFromSecond).seq, ball.seq);

  const concurrentDeliveries = [[], []];
  connectedClients[0].on('ball', (payload) => concurrentDeliveries[0].push(payload.seq));
  connectedClients[1].on('ball', (payload) => concurrentDeliveries[1].push(payload.seq));
  const concurrentResponses = await Promise.all(urls.slice(0, 2).map((url) =>
    fetch(`${url}/api/matches/demo/simulate`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}` }
    })
  ));
  const concurrentResults = await Promise.all(concurrentResponses.map(async (response) => ({
    status: response.status,
    body: response.status === 201 ? await response.json() : null
  })));
  assert(concurrentResults.every(({ status }) => [201, 409].includes(status)));
  const expectedConcurrentSequences = concurrentResults
    .filter(({ status }) => status === 201)
    .map(({ body }) => body.ball.seq);
  assert(expectedConcurrentSequences.length >= 1);
  await waitForCondition(() => concurrentDeliveries.every((sequences) =>
    expectedConcurrentSequences.every((sequence) => sequences.includes(sequence))
  ));
  await new Promise((resolve) => setTimeout(resolve, 100));
  for (const sequences of concurrentDeliveries) {
    for (const sequence of expectedConcurrentSequences) {
      assert.equal(sequences.filter((item) => item === sequence).length, 1);
    }
  }
  const persistedDemoBalls = await Ball.find({ matchId: 'demo' })
    .select('seq')
    .sort({ seq: 1 })
    .lean();
  assert.deepEqual(
    persistedDemoBalls.map(({ seq }) => seq),
    Array.from({ length: persistedDemoBalls.length }, (_, index) => index + 1)
  );

  const chatReceived = waitForEvent(connectedClients[1], 'chat_message');
  const publishResult = await publishChatInChild(children[0], {
    messageId: 'live-integration-chat',
    matchId: 'demo',
    senderName: 'Live Test Fan',
    text: 'Cross-instance integration message',
    createdAt: new Date().toISOString()
  });
  assert.equal(publishResult, true);
  assert.equal((await chatReceived).messageId, 'live-integration-chat');

  const unauthorized = connectSocket(urls[0], 'demo', fanToken);
  await waitForEvent(unauthorized, 'connection_ready');
  const disconnected = waitForEvent(unauthorized, 'disconnect');
  unauthorized.emit('join', 'other-match');
  await disconnected;
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.deepEqual(otherMatchBall, []);
  assert.deepEqual(otherMatchChat, []);
  connectedClients.forEach((socket) => socket.disconnect());
  return {
    validJwt: 'accepted',
    invalidAndMissingJwt: 'rejected',
    nonexistentMatch: 'rejected',
    crossInstanceBallAndChat: 'delivered',
    concurrentDeliverySequences: expectedConcurrentSequences,
    duplicateConcurrentBroadcasts: 0,
    matchIsolation: 'passed',
    unauthorizedRoomJoin: 'disconnected'
  };
}

async function verifyMongoFencing({
  Match,
  Innings,
  Ball,
  DEMO_MATCH,
  ensureActiveInnings,
  allocateSimulatorFence,
  persistDelivery,
  redisConfig,
  matchId,
  SimulatorFence
}) {
  const match = await Match.create({ ...DEMO_MATCH, matchId });
  await ensureActiveInnings(match);

  const lockA = await redisConfig.acquireSimulationLock(matchId, 'server-a', 100);
  const ownerA = {
    ...lockA,
    fencingGeneration: await allocateSimulatorFence(matchId, 'server-a')
  };
  assert.equal(ownerA.fencingGeneration, 1);
  await new Promise((resolve) => setTimeout(resolve, 180));
  const lockB = await redisConfig.acquireSimulationLock(matchId, 'server-b', 5000);
  const ownerB = {
    ...lockB,
    fencingGeneration: await allocateSimulatorFence(matchId, 'server-b')
  };
  assert.equal(ownerB.fencingGeneration, 2);
  const renewB = () => redisConfig.renewSimulationLock(matchId, 'server-b', 5000);
  const firstBall = await persistDelivery(matchId, ownerB, renewB);
  assert.equal(firstBall.seq, 1);
  await assert.rejects(
    persistDelivery(matchId, ownerA, async () => true),
    /fencing token is stale/i
  );

  const additionalBalls = await Promise.all([
    persistDelivery(matchId, ownerB, renewB),
    persistDelivery(matchId, ownerB, renewB)
  ]);
  const sequences = [firstBall.seq, ...additionalBalls.map((ball) => ball.seq)].sort();
  assert.deepEqual(sequences, [1, 2, 3]);
  const balls = await Ball.find({ matchId }).sort({ seq: 1 }).lean();
  assert.deepEqual(balls.map((ball) => ball.seq), [1, 2, 3]);
  const finalMatch = await Match.findOne({ matchId }).lean();
  assert.equal(finalMatch.lastSeq, 3);
  assert.equal(finalMatch.simulatorFenceGeneration, 2);
  assert.equal(finalMatch.simulatorFenceOwner, 'server-b');
  const concurrentGenerations = await Promise.all([
    allocateSimulatorFence(matchId, 'server-c'),
    allocateSimulatorFence(matchId, 'server-d')
  ]);
  assert.deepEqual(concurrentGenerations.slice().sort((a, b) => a - b), [3, 4]);
  const fence = await SimulatorFence.findOne({ matchId }).lean();
  assert.equal(fence.generation, 4);
  await redisConfig.releaseSimulationLock(matchId, 'server-b');
  return {
    generations: [ownerA.fencingGeneration, ownerB.fencingGeneration],
    staleTransaction: 'rejected',
    persistedSequences: balls.map((ball) => ball.seq),
    concurrentAllocatorGenerations: concurrentGenerations,
    duplicateBalls: 0,
    sequenceGaps: 0
  };
}

async function verifyRedisGenerationRecovery({
  Match,
  Ball,
  SimulatorFence,
  DEMO_MATCH,
  ensureActiveInnings,
  allocateSimulatorFence,
  persistDelivery,
  redisConfig,
  matchId,
  urls,
  restartRedis
}) {
  await Match.create({ ...DEMO_MATCH, matchId });
  await ensureActiveInnings(await Match.findOne({ matchId }));
  const crashedProcessScript = `
    const mongoose = require('mongoose');
    const redisConfig = require('./src/config/redis');
    const { allocateSimulatorFence } = require('./src/services/ballSimulatorService');
    (async () => {
      await mongoose.connect(process.env.MONGO_URI);
      await redisConfig.connectRedis();
      const lock = await redisConfig.acquireSimulationLock(
        process.env.FENCE_MATCH_ID, 'crashed-owner', 30000
      );
      if (!lock.acquired) throw new Error('Crash-test owner did not acquire Redis lock');
      const generation = await allocateSimulatorFence(
        process.env.FENCE_MATCH_ID, 'crashed-owner'
      );
      process.send({ generation }, () => process.exit(0));
    })().catch((error) => {
      process.send({ error: error.message }, () => process.exit(1));
    });
  `;
  const crashedProcess = spawn(process.execPath, ['-e', crashedProcessScript], {
    cwd: path.resolve(__dirname, '..'),
    env: {
      ...process.env,
      FENCE_MATCH_ID: matchId,
      REDIS_REQUIRED: 'true',
      REDIS_FALLBACK_POLICY: 'fail_closed'
    },
    stdio: ['ignore', 'ignore', 'ignore', 'ipc']
  });
  const firstGeneration = await waitForChildMessage(crashedProcess);
  assert.equal(firstGeneration, 1);
  await waitForChildExit(crashedProcess);

  await restartRedis();
  await waitForCondition(() => redisConfig.isRedisReady());
  const lock = await redisConfig.acquireSimulationLock(matchId, 'recovered-owner', 5000);
  assert.equal(lock.acquired, true);
  const secondGeneration = await allocateSimulatorFence(matchId, 'recovered-owner');
  assert.equal(secondGeneration, 2);
  const recoveredOwner = { ...lock, fencingGeneration: secondGeneration };
  const renew = () => redisConfig.renewSimulationLock(matchId, 'recovered-owner', 5000);
  const committed = await persistDelivery(matchId, recoveredOwner, renew);
  assert.equal(committed.seq, 1);
  await assert.rejects(
    persistDelivery(
      matchId,
      { acquired: true, redis: true, token: 'crashed-owner', fencingGeneration: firstGeneration },
      async () => true
    ),
    /fencing token is stale/i
  );
  const persisted = await Ball.find({ matchId }).select('seq').lean();
  assert.deepEqual(persisted.map(({ seq }) => seq), [1]);
  const fence = await SimulatorFence.findOne({ matchId }).lean();
  assert.equal(fence.generation, 2);
  await redisConfig.releaseSimulationLock(matchId, 'recovered-owner');
  return {
    processCrashAfterAllocation: 'generation consumed',
    redisRestartWithLostState: 'MongoDB allocated next generation',
    generations: [firstGeneration, secondGeneration],
    staleOwnerAfterRestart: 'rejected',
    persistedSequences: [committed.seq]
  };
}

function makeToken(userId) {
  return jwt.sign({ sub: String(userId) }, JWT_SECRET, { issuer: 'krikbuzz-live' });
}

function connectSocket(url, matchId, token) {
  const socket = createSocket(url, {
    path: '/ws',
    addTrailingSlash: false,
    autoConnect: false,
    reconnection: false,
    transports: ['websocket'],
    timeout: 5000,
    query: { matchId, since: '0' },
    auth: { token }
  });
  sockets.push(socket);
  socket.connect();
  return socket;
}

function waitForEvent(socket, eventName, timeoutMs = 10000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off(eventName, listener);
      reject(new Error(`Timed out waiting for Socket.IO ${eventName}`));
    }, timeoutMs);
    function listener(payload) {
      clearTimeout(timer);
      socket.off(eventName, listener);
      resolve(payload);
    }

    socket.on(eventName, listener);
  });
}

async function waitForCondition(condition, timeoutMs = 10000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('Timed out waiting for concurrent Socket.IO deliveries');
}

async function waitForApplicationReadiness(urls, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const readiness = await Promise.all(urls.map(async (url) => {
      try {
        const response = await fetch(`${url}/api/ready`);
        const body = await response.json();
        return response.status === 200 && body.dependencies?.redis === 'ready';
      } catch (_error) {
        return false;
      }
    }));
    if (readiness.every(Boolean)) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error('Application servers did not recover both Redis clients');
}

async function waitForPortClosed(port, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const isOpen = await new Promise((resolve) => {
      const socket = net.createConnection({ host: '127.0.0.1', port }, () => {
        socket.end();
        resolve(true);
      });
      socket.once('error', () => resolve(false));
    });
    if (!isOpen) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error('Redis did not stop before restart');
}

function waitForChildMessage(child) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Crash-test process did not allocate a fence')), 15000);
    child.on('message', (message) => {
      clearTimeout(timer);
      if (message.error) return reject(new Error(message.error));
      resolve(message.generation);
    });
    child.once('exit', (code) => {
      if (code !== 0) {
        clearTimeout(timer);
        reject(new Error(`Crash-test process exited before allocation (${code})`));
      }
    });
  });
}

function publishChatInChild(child, payload) {
  const id = `chat-${randomUUID()}`;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      child.off('message', listener);
      reject(new Error('Timed out waiting for the chat publisher'));
    }, 5000);
    function listener(message) {
      if (message?.type !== 'chat_published' || message.id !== id) return;
      clearTimeout(timer);
      child.off('message', listener);
      resolve(message.success);
    }
    child.on('message', listener);
    child.send({ type: 'publish_chat', id, payload });
  });
}

function waitForApplication(child) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Application server did not start')), 20000);
    function listener(message) {
      if (message?.type === 'server_ready') {
        clearTimeout(timer);
        child.off('message', listener);
        resolve();
      } else if (message?.type === 'server_error') {
        clearTimeout(timer);
        child.off('message', listener);
        reject(new Error(message.message));
      }
    }
    child.on('message', listener);
    child.once('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`Application process exited before ready (${code})`));
    });
  });
}

function waitForChildExit(child) {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
  return new Promise((resolve) => child.once('exit', resolve));
}

async function getAvailablePort() {
  const server = net.createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return port;
}

async function waitForPort(port) {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    try {
      await new Promise((resolve, reject) => {
        const socket = net.createConnection({ host: '127.0.0.1', port }, () => {
          socket.end();
          resolve();
        });
        socket.once('error', reject);
      });
      return;
    } catch (_error) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }
  throw new Error('Redis did not start');
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
