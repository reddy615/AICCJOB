const net = require('node:net');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const { MongoMemoryReplSet } = require('mongodb-memory-server');
const mongoose = require('mongoose');
const jwt = require('jsonwebtoken');
const { io: createClient } = require('socket.io-client');

const RUN_INTEGRATION = process.env.RUN_MONGO_INTEGRATION === 'true';
const JWT_SECRET = 'application-socket-test-secret-at-least-32-characters';
const childScript = `
  const { startServer } = require('./server');
  const { publishChatMessage } = require('./src/services/socketService');
  process.on('message', (message) => {
    if (message?.type === 'publish_chat') {
      const success = publishChatMessage(message.payload);
      process.send({ type: 'chat_published', id: message.id, success });
    }
  });
  startServer().then(() => process.send({ type: 'server_ready' }))
    .catch((error) => {
      process.send({ type: 'server_error', message: error.message });
      process.exitCode = 1;
    });
`;

describe('application Socket.IO integration across instances', () => {
  let replicaSet;
  let mongoDataPath;
  let redisServer;
  let children = [];
  let clients = [];
  let fanToken;
  let adminToken;
  let urls;
  let redisUrl;

  beforeAll(async () => {
    if (!RUN_INTEGRATION) return;
    mongoDataPath = fs.mkdtempSync(path.join(
      process.env.MONGO_TEST_DATA_DIR || os.tmpdir(),
      'krikbuzz-socket-mongo-'
    ));
    replicaSet = await MongoMemoryReplSet.create({
      replSet: { count: 1, storageEngine: 'wiredTiger' },
      instanceOpts: [{ dbPath: mongoDataPath }]
    });
    await mongoose.connect(replicaSet.getUri(), {
      serverSelectionTimeoutMS: 10000,
      maxPoolSize: 20
    });

    const redisExecutable = process.platform === 'win32' ? 'redis-server.exe' : 'redis-server';
    const probe = spawnSync(redisExecutable, ['--version'], {
      encoding: 'utf8',
      timeout: 5000
    });
    if (probe.status !== 0) throw new Error('Redis is required for application socket integration');
    const redisPort = await getAvailablePort();
    redisServer = spawn(redisExecutable, [
      '--port', String(redisPort), '--save', '', '--appendonly', 'no'
    ], { stdio: 'ignore' });
    await waitForPort(redisPort);
    redisUrl = `redis://127.0.0.1:${redisPort}`;

    const User = require('../src/models/User');
    const Match = require('../src/models/Match');
    const { DEMO_MATCH } = require('../src/services/matchService');
    const { ensureActiveInnings } = require('../src/services/inningsService');
    await Promise.all([User.init(), Match.init()]);
    const fan = await User.create({
      name: 'Socket Test Fan',
      email: 'socket-fan@example.test',
      password: 'TestPassword123'
    });
    const admin = await User.create({
      name: 'Socket Test Admin',
      email: 'socket-admin@example.test',
      password: 'TestPassword123',
      role: 'admin'
    });
    fanToken = createToken(fan._id);
    adminToken = createToken(admin._id);

    const otherMatch = await Match.create({
      ...DEMO_MATCH,
      matchId: 'other-match',
      title: 'Socket Isolation Match'
    });
    await ensureActiveInnings(otherMatch);

    const serverRoot = path.resolve(__dirname, '..');
    const ports = await Promise.all([getAvailablePort(), getAvailablePort()]);
    urls = ports.map((port) => `http://127.0.0.1:${port}`);
    children = ports.map((port) => spawn(process.execPath, ['-e', childScript], {
      cwd: serverRoot,
      env: {
        ...process.env,
        PORT: String(port),
        MONGO_URI: replicaSet.getUri(),
        JWT_SECRET,
        REDIS_URL: redisUrl,
        REDIS_REQUIRED: 'true',
        REDIS_FALLBACK_POLICY: 'fail_closed',
        SIMULATION_ENABLED: 'false',
        CLIENT_ORIGIN: ''
      },
      stdio: ['ignore', 'ignore', 'ignore', 'ipc']
    }));
    await Promise.all(children.map(waitForApplication));
  }, 120000);

  afterEach(() => {
    clients.forEach((client) => client.disconnect());
    clients = [];
  });

  afterAll(async () => {
    children.forEach((child) => child.kill());
    await Promise.all(children.map(waitForChildExit));
    redisServer?.kill();
    await mongoose.disconnect();
    if (replicaSet) await replicaSet.stop();
    if (mongoDataPath) fs.rmSync(mongoDataPath, { recursive: true, force: true });
  }, 30000);

  const itWhenEnabled = RUN_INTEGRATION ? test : test.skip;

  itWhenEnabled('authenticates, joins only authorized match rooms, and fans out balls and chat', async () => {
    const firstInstance = connect(urls[0], { matchId: 'demo', token: fanToken });
    const secondInstance = connect(urls[1], { matchId: 'demo', token: fanToken });
    const otherMatchClient = connect(urls[1], { matchId: 'other-match', token: fanToken });
    clients.push(firstInstance, secondInstance, otherMatchClient);
    await Promise.all([
      waitForEvent(firstInstance, 'connection_ready'),
      waitForEvent(secondInstance, 'connection_ready'),
      waitForEvent(otherMatchClient, 'connection_ready')
    ]);

    const otherMatchBall = jest.fn();
    const otherMatchChat = jest.fn();
    otherMatchClient.on('ball', otherMatchBall);
    otherMatchClient.on('chat_message', otherMatchChat);

    const firstBall = waitForEvent(firstInstance, 'ball');
    const secondBall = waitForEvent(secondInstance, 'ball');
    const response = await fetch(`${urls[1]}/api/matches/demo/simulate`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}` }
    });
    expect(response.status).toBe(201);
    const { ball } = await response.json();
    await expect(firstBall).resolves.toMatchObject({ matchId: 'demo', seq: ball.seq });
    await expect(secondBall).resolves.toMatchObject({ matchId: 'demo', seq: ball.seq });

    const chatReceived = waitForEvent(secondInstance, 'chat_message');
    const chatSent = await publishChatInChild(children[0], {
      messageId: 'integration-message-1',
      matchId: 'demo',
      senderName: 'Socket Test Fan',
      text: 'Cross-instance integration message',
      createdAt: new Date().toISOString()
    });
    expect(chatSent).toBe(true);
    await expect(chatReceived).resolves.toMatchObject({
      matchId: 'demo',
      messageId: 'integration-message-1'
    });

    const joinAttempt = waitForEvent(firstInstance, 'disconnect');
    firstInstance.emit('join', 'other-match');
    await joinAttempt;
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(otherMatchBall).not.toHaveBeenCalled();
    expect(otherMatchChat).not.toHaveBeenCalled();
  }, 30000);

  itWhenEnabled.each([
    ['missing JWT', { token: '' }, 'AUTH_REQUIRED'],
    ['invalid JWT', { token: 'not-a-jwt' }, 'INVALID_TOKEN'],
    ['nonexistent match', { matchId: 'missing-match', token: fanToken }, 'INVALID_MATCH']
  ])('rejects %s using application authentication', async (_label, options, code) => {
    const client = connect(urls[0], options);
    clients.push(client);
    const error = await waitForEvent(client, 'connect_error');
    expect(error.data).toMatchObject({ type: 'error', code });
  }, 15000);
});

function createToken(userId) {
  return jwt.sign({ sub: String(userId) }, JWT_SECRET, { issuer: 'krikbuzz-live' });
}

function connect(url, { matchId = 'demo', token = fanToken } = {}) {
  const client = createClient(url, {
    path: '/ws',
    addTrailingSlash: false,
    autoConnect: false,
    reconnection: false,
    timeout: 5000,
    transports: ['websocket'],
    query: { matchId, since: '0' },
    auth: { token }
  });
  client.connect();
  return client;
}

function waitForEvent(socket, eventName, timeoutMs = 8000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off(eventName, listener);
      reject(new Error(`Timed out waiting for socket event ${eventName}`));
    }, timeoutMs);
    function listener(...args) {
      clearTimeout(timer);
      socket.off(eventName, listener);
      resolve(args[0]);
    }
    socket.on(eventName, listener);
  });
}

function publishChatInChild(child, payload) {
  const id = `chat-${Date.now()}-${Math.random()}`;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      child.off('message', listener);
      reject(new Error('Timed out waiting for chat publisher response'));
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
    const timer = setTimeout(() => {
      child.off('message', listener);
      reject(new Error('Application Socket.IO server did not start'));
    }, 20000);
    function listener(message) {
      if (message?.type === 'server_error') {
        clearTimeout(timer);
        child.off('message', listener);
        reject(new Error(message.message));
      }
      if (message?.type === 'server_ready') {
        clearTimeout(timer);
        child.off('message', listener);
        resolve();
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
