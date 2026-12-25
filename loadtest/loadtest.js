const { performance } = require('node:perf_hooks');
const path = require('node:path');
const { createRequire } = require('node:module');

const baseUrl = process.env.LOADTEST_BASE_URL || 'http://127.0.0.1:5000';
const concurrency = parseNumber('LOADTEST_CONCURRENT_USERS', 10);
const iterations = parseNumber('LOADTEST_ITERATIONS', 100);
const matchId = process.env.LOADTEST_MATCH_ID || 'demo';
const token = process.env.LOADTEST_BEARER_TOKEN;
const durationSeconds = parseNumber('LOADTEST_DURATION_SECONDS', 0);
const runSockets = process.env.LOADTEST_SOCKET === 'true';
const triggerSimulation = process.env.LOADTEST_TRIGGER_SIMULATION === 'true';
const reconnect = process.env.LOADTEST_RECONNECT === 'true';
const testChat = process.env.LOADTEST_CHAT_RATE_LIMIT === 'true';
const testAsk = process.env.LOADTEST_ASK_RATE_LIMIT === 'true';
const remoteHosts = new Set(['localhost', '127.0.0.1', '::1']);

function parseNumber(name, defaultValue) {
  return process.env[name] === undefined ? defaultValue : Number(process.env[name]);
}

async function run() {
  const target = new URL(baseUrl);
  if (!remoteHosts.has(target.hostname) && process.env.LOADTEST_ALLOW_REMOTE !== 'true') {
    throw new Error('Remote load targets require LOADTEST_ALLOW_REMOTE=true');
  }
  if (!Number.isSafeInteger(concurrency) || concurrency < 1 || concurrency > 1000) {
    throw new Error('LOADTEST_CONCURRENT_USERS must be an integer from 1 to 1000');
  }
  if (!Number.isSafeInteger(iterations) || iterations < 1 || iterations > 1000000) {
    throw new Error('LOADTEST_ITERATIONS must be an integer from 1 to 1000000');
  }
  if (!Number.isInteger(durationSeconds) || durationSeconds < 0 || durationSeconds > 3600) {
    throw new Error('LOADTEST_DURATION_SECONDS must be between 1 and 3600');
  }
  if ((runSockets || testChat || testAsk) && !token) {
    throw new Error('LOADTEST_BEARER_TOKEN is required for authenticated test options');
  }
  if (triggerSimulation && !process.env.LOADTEST_ADMIN_BEARER_TOKEN) {
    throw new Error('LOADTEST_ADMIN_BEARER_TOKEN is required to trigger deliveries');
  }

  const latencies = [];
  const socketLatencies = [];
  let failures = 0;
  let completed = 0;
  let receivedBalls = 0;
  let duplicateSequences = 0;
  let sequenceGaps = 0;
  let rateLimitedRequests = 0;
  const deadline = durationSeconds ? Date.now() + durationSeconds * 1000 : Infinity;

  const httpTask = Promise.all(Array.from({ length: concurrency }, async (_, worker) => {
    let index = 0;
    while (Date.now() < deadline &&
        (durationSeconds > 0 || index < Math.ceil(iterations / concurrency))) {
      const started = performance.now();
      try {
        const headers = token ? { Authorization: `Bearer ${token}` } : {};
        const response = await fetch(`${baseUrl}/api/matches/${matchId}/balls?limit=30`, { headers });
        if (!response.ok) failures += 1;
      } catch (_error) {
        failures += 1;
      } finally {
        latencies.push(performance.now() - started);
        completed += 1;
      }
      if (testChat) {
        const response = await postJson(`/api/matches/${matchId}/chat`, {
          text: process.env.LOADTEST_CHAT_MESSAGE || `Load test message ${worker}-${index}`
        }, token);
        if (response.status === 429) rateLimitedRequests += 1;
        else if (!response.ok) failures += 1;
      }
      if (testAsk) {
        const response = await postJson(`/api/matches/${matchId}/ask`, {
          question: process.env.LOADTEST_ASK_QUESTION || 'What is the current score?'
        }, token);
        if (response.status === 429) rateLimitedRequests += 1;
        else if (!response.ok) failures += 1;
      }
      index += 1;
    }
  }));

  const socketTask = (async () => {
    if (!runSockets) return;
    const socketIoRequire = createRequire(path.resolve(__dirname, '../server/package.json'));
    const { io: createSocket } = socketIoRequire('socket.io-client');
    const socketResults = await Promise.all(Array.from(
      { length: concurrency },
      (_, worker) => runSocketWorker({
        createSocket,
        worker,
        deadline,
        iterations: Math.ceil(iterations / concurrency),
        token,
        socketLatencies
      })
    ));
    receivedBalls = socketResults.reduce((sum, result) => sum + result.received, 0);
    duplicateSequences = socketResults.reduce((sum, result) => sum + result.duplicates, 0);
    sequenceGaps = socketResults.reduce((sum, result) => sum + result.gaps, 0);
  })();
  await Promise.all([httpTask, socketTask]);

  latencies.sort((left, right) => left - right);
  socketLatencies.sort((left, right) => left - right);
  const percentile = (value) => latencies[
    Math.min(latencies.length - 1, Math.floor(latencies.length * value))
  ] || 0;
  const socketPercentile = (value) => socketLatencies[
    Math.min(socketLatencies.length - 1, Math.floor(socketLatencies.length * value))
  ] || 0;

  console.log(JSON.stringify({
    baseUrl,
    concurrency,
    durationSeconds: durationSeconds || null,
    requests: completed,
    failures,
    errorPercent: Number(((failures / Math.max(1, completed)) * 100).toFixed(2)),
    p50Ms: Number(percentile(0.50).toFixed(2)),
    p95Ms: Number(percentile(0.95).toFixed(2)),
    p99Ms: Number(percentile(0.99).toFixed(2)),
    socket: runSockets ? {
      receivedBalls,
      duplicateSequences,
      sequenceGaps,
      p50DeliveryMs: Number(socketPercentile(0.50).toFixed(2)),
      p95DeliveryMs: Number(socketPercentile(0.95).toFixed(2)),
      p99DeliveryMs: Number(socketPercentile(0.99).toFixed(2))
    } : null,
    rateLimitedRequests
  }));
}

async function postJson(pathname, body, bearerToken) {
  return fetch(`${baseUrl}${pathname}`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${bearerToken}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify(body)
  });
}

async function runSocketWorker({
  createSocket,
  worker,
  deadline,
  iterations: workerIterations,
  token: bearerToken,
  socketLatencies
}) {
  let lastSequence = Number(process.env.LOADTEST_SINCE_SEQUENCE) || 0;
  let received = 0;
  let duplicates = 0;
  let gaps = 0;
  const seen = new Set();
  const connect = (since) => new Promise((resolve, reject) => {
    const socket = createSocket(baseUrl, {
      path: '/ws',
      addTrailingSlash: false,
      transports: ['websocket'],
      reconnection: false,
      query: { matchId, since: String(since) },
      auth: { token: bearerToken }
    });
    const timer = setTimeout(() => {
      socket.disconnect();
      reject(new Error('Timed out waiting for authenticated Socket.IO connection'));
    }, 10000);
    socket.once('connect_error', (error) => {
      clearTimeout(timer);
      socket.disconnect();
      reject(error);
    });
    socket.once('connection_ready', () => {
      clearTimeout(timer);
      resolve(socket);
    });
    socket.on('ball', (payload) => {
      if (seen.has(payload.seq)) duplicates += 1;
      else if (payload.seq > lastSequence + 1 && lastSequence > 0) gaps += 1;
      seen.add(payload.seq);
      lastSequence = Math.max(lastSequence, payload.seq);
      received += 1;
    });
  });

  let socket = await connect(lastSequence);
  const count = durationSeconds ? Infinity : workerIterations;
  for (let index = 0; index < count && Date.now() < deadline; index += 1) {
    if (triggerSimulation) {
      const started = performance.now();
      const previousSequence = lastSequence;
      const response = await fetch(`${baseUrl}/api/matches/${matchId}/simulate`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${process.env.LOADTEST_ADMIN_BEARER_TOKEN}`
        }
      });
      if (!response.ok) throw new Error(`Simulation request failed with HTTP ${response.status}`);
      await waitForNewBall(socket, previousSequence, seen, 10000);
      socketLatencies.push(performance.now() - started);
    }
    if (reconnect) {
      socket.disconnect();
      if (triggerSimulation) {
        const response = await fetch(`${baseUrl}/api/matches/${matchId}/simulate`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${process.env.LOADTEST_ADMIN_BEARER_TOKEN}`
          }
        });
        if (!response.ok) throw new Error(`Replay setup failed with HTTP ${response.status}`);
      }
      const previousSequence = lastSequence;
      socket = await connect(lastSequence);
      if (triggerSimulation) {
        await waitForSequence(socket, previousSequence + 1, seen, 10000);
      }
    }
  }
  socket.disconnect();
  return { received, duplicates, gaps };
}

function waitForNewBall(socket, previousSequence, seen, timeoutMs) {
  return waitForSequence(socket, previousSequence + 1, seen, timeoutMs);
}

function waitForSequence(socket, sequence, seen, timeoutMs) {
  if (seen.has(sequence)) return Promise.resolve({ seq: sequence });
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off('ball', listener);
      reject(new Error(`Timed out waiting for ball sequence ${sequence}`));
    }, timeoutMs);
    function listener(ball) {
      if (ball.seq < sequence) return;
      clearTimeout(timer);
      socket.off('ball', listener);
      resolve(ball);
    }
    socket.on('ball', listener);
  });
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
