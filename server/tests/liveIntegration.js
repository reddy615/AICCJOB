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
const { createClient } = require('redis');

const JWT_SECRET = 'live-integration-secret-with-at-least-thirty-two-characters';
let sockets = [];
const CHILD_SCRIPT = `
  const providerPath = require.resolve('./src/services/geminiMatchProvider');
  const providerState = { mode: 'success', delayMs: 250 };
  const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  require.cache[providerPath] = {
    id: providerPath,
    filename: providerPath,
    loaded: true,
    exports: {
      answerQuestion: async () => ({
        answer: 'The available match context suggests the recent play is composed.'
      }),
      generateCommentary: async (context) => {
        const attempt = {
          type: 'gemini_attempt_start',
          server: process.env.SERVER_LABEL,
          matchId: context.match.matchId,
          seq: context.ball.seq,
          mode: providerState.mode
        };
        process.send(attempt);
        await delay(providerState.delayMs);
        try {
          if (providerState.mode === '429') {
            const error = new Error('mock quota');
            error.geminiDiagnostics = {
              httpStatusCode: 429,
              googleApiErrorStatus: 'RESOURCE_EXHAUSTED',
              retryAfterMs: 1000
            };
            throw error;
          }
          if (providerState.mode === '503') {
            const error = new Error('mock unavailable');
            error.geminiDiagnostics = {
              httpStatusCode: 503,
              googleApiErrorStatus: 'UNAVAILABLE'
            };
            throw error;
          }
          if (providerState.mode === 'timeout') {
            const error = new Error('mock timeout');
            error.name = 'TimeoutError';
            throw error;
          }
          if (context.ball.isWicket) return { text: 'A wicket falls.' };
          if (context.ball.batsmanRuns === 6) {
            return { text: 'A powerful strike clears the boundary.' };
          }
          if (context.ball.batsmanRuns === 4) {
            return { text: 'A clean strike finds the gap.' };
          }
          if (context.ball.batsmanRuns === 0) {
            return { text: 'A quiet delivery passes the batter.' };
          }
          return { text: 'A firm strike meets the ball.' };
        } finally {
          process.send({
            type: 'gemini_attempt_end',
            server: process.env.SERVER_LABEL,
            matchId: context.match.matchId,
            seq: context.ball.seq,
            mode: providerState.mode
          });
        }
      }
    }
  };
  process.on('message', async (message) => {
    if (message?.type === 'provider_control') {
      providerState.mode = message.mode;
      providerState.delayMs = message.delayMs ?? 250;
      return;
    }
    if (message?.type === 'generate_commentary_for_ball') {
      const commentaryService = require('./src/services/commentaryService');
      try {
        const success = await commentaryService.generateCommentaryForBall(
          message.ballId
        );
        process.send({
          type: 'commentary_generation_result',
          id: message.id,
          success
        });
      } catch (error) {
        process.send({
          type: 'commentary_generation_result',
          id: message.id,
          error: error?.message || 'Commentary generation failed'
        });
      }
      return;
    }
    if (message?.type === 'publish_chat') {
      const { publishChatMessage } = require('./src/services/socketService');
      process.send({
        type: 'chat_published',
        id: message.id,
        success: publishChatMessage(message.payload)
      });
    }
  });
  const { startServer } = require('./server');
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
  const geminiAttempts = [];
  const mongooseWarnings = [];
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
    const Commentary = require('../src/models/Commentary');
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
    children = ports.map((port, index) => spawn(process.execPath, ['-e', CHILD_SCRIPT], {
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
        CLIENT_ORIGIN: '',
        SERVER_LABEL: `server-${index + 1}`
      },
      stdio: ['ignore', 'ignore', 'pipe', 'ipc']
    }));
    children.forEach((child) => {
      child.on('message', (message) => {
        if (message?.type === 'gemini_attempt_start' ||
            message?.type === 'gemini_attempt_end') {
          geminiAttempts.push(message);
        }
      });
      child.stderr.on('data', (chunk) => {
        mongooseWarnings.push(chunk.toString());
      });
    });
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
    const commentaryResults = await verifyCommentaryCoordination({
      Match,
      Innings,
      Ball,
      Commentary,
      DEMO_MATCH,
      ensureActiveInnings,
      redisConfig,
      urls,
      children,
      adminToken,
      geminiAttempts,
      mongooseWarnings,
      redisUrl: process.env.REDIS_URL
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
      commentaryResults,
      mongooseWarnings: mongooseWarnings.some((line) =>
        /Mongoose.*(?:new option|findOneAndUpdate|findOneAndReplace)/i.test(line)
      ) ? 'warnings found' : 'none',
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

    async function verifyCommentaryCoordination({
      Match,
      Innings,
      Ball,
      Commentary,
      DEMO_MATCH,
      ensureActiveInnings,
      redisConfig,
      urls,
      children,
      adminToken,
      geminiAttempts,
      mongooseWarnings,
      redisUrl
    }) {
      const createMatch = async (matchId) => {
        const match = await Match.create({ ...DEMO_MATCH, matchId });
        await ensureActiveInnings(match);
        return match;
      };
      const simulate = async (url, matchId) => {
        const response = await fetch(`${url}/api/matches/${matchId}/simulate`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${adminToken}` }
        });
        assert.equal(response.status, 201);
        return (await response.json()).ball;
      };
      const setProvider = (child, mode, delayMs = 250) => {
        child.send({ type: 'provider_control', mode, delayMs });
      };
      const attemptsFor = (matchId, seq) => geminiAttempts.filter((attempt) =>
        attempt.type === 'gemini_attempt_start' &&
        attempt.matchId === matchId &&
        (seq === undefined || attempt.seq === seq)
      );
      const waitForAttemptCount = async (matchId, seq, count, timeoutMs = 10000) =>
        waitForCondition(
          () => attemptsFor(matchId, seq).length >= count,
          timeoutMs
        );
  const waitForAttemptEnd = async (matchId, seq, timeoutMs = 10000) =>
        waitForCondition(
          () => geminiAttempts.some((attempt) =>
            attempt.type === 'gemini_attempt_end' &&
            attempt.matchId === matchId &&
            attempt.seq === seq
          ),
          timeoutMs
        );
  const restartApplicationServer = async (index) => {
        const port = Number(new URL(urls[index]).port);
        const child = spawn(process.execPath, ['-e', CHILD_SCRIPT], {
          cwd: path.resolve(__dirname, '..'),
          env: {
            ...process.env,
            PORT: String(port),
            MONGO_URI: process.env.MONGO_URI,
            JWT_SECRET,
            REDIS_URL: redisUrl,
            REDIS_REQUIRED: 'true',
            REDIS_FALLBACK_POLICY: 'fail_closed',
            SIMULATION_ENABLED: 'false',
            CLIENT_ORIGIN: '',
            SERVER_LABEL: `server-${index + 1}`
          },
          stdio: ['ignore', 'ignore', 'pipe', 'ipc']
        });
        child.on('message', (message) => {
          if (message?.type === 'gemini_attempt_start' ||
              message?.type === 'gemini_attempt_end') {
            geminiAttempts.push(message);
          }
        });
        child.stderr.on('data', (chunk) => {
          mongooseWarnings.push(chunk.toString());
        });
        children[index] = child;
        await waitForApplication(child);
  };
  const waitForCommentaryStatus = async (
        matchId,
        seq,
        status,
        timeoutMs = 10000
  ) => {
        const deadline = Date.now() + timeoutMs;
        while (Date.now() < deadline) {
          const record = await Commentary.findOne({ matchId, seq })
            .select('status')
            .lean();
          if (record?.status === status) return;
          await new Promise((resolve) => setTimeout(resolve, 50));
        }
        throw new Error(
          `Timed out waiting for commentary ${status}: ${mongooseWarnings.join('')}`
        );
  };
  const maxActiveFor = (matchId) => {
        let active = 0;
        let maximum = 0;
        for (const attempt of geminiAttempts) {
          if (attempt.matchId !== matchId) continue;
          if (attempt.type === 'gemini_attempt_start') {
            active += 1;
            maximum = Math.max(maximum, active);
          } else if (attempt.type === 'gemini_attempt_end') {
            active = Math.max(0, active - 1);
          }
        }
        return maximum;
  };
  const maxActiveOverall = () => {
        let active = 0;
        let maximum = 0;
        for (const attempt of geminiAttempts) {
          if (attempt.type === 'gemini_attempt_start') {
            active += 1;
            maximum = Math.max(maximum, active);
          } else if (attempt.type === 'gemini_attempt_end') {
            active = Math.max(0, active - 1);
          }
        }
        return maximum;
  };

      const coalescingMatchId = `commentary-coalescing-${randomUUID()}`;
      await createMatch(coalescingMatchId);
      const coalescingSockets = [
        connectSocket(urls[0], coalescingMatchId, adminToken),
        connectSocket(urls[1], coalescingMatchId, adminToken)
      ];
      await Promise.all(coalescingSockets.map((socket) =>
        waitForEvent(socket, 'connection_ready')
      ));
      const coalescingUpdates = [[], []];
      coalescingSockets.forEach((socket, index) => {
        socket.on('commentary_update', (payload) =>
          coalescingUpdates[index].push(payload)
        );
      });
      setProvider(children[0], 'success', 700);
      setProvider(children[1], 'success', 700);
      const coalescingBalls = [
        await simulate(urls[0], coalescingMatchId),
        await simulate(urls[1], coalescingMatchId),
        await simulate(urls[0], coalescingMatchId)
      ];
      await waitForAttemptCount(coalescingMatchId, undefined, 2, 15000);
      await waitForAttemptEnd(
        coalescingMatchId,
        coalescingBalls[2].seq,
        15000
      );
      await waitForCommentaryStatus(
        coalescingMatchId,
        coalescingBalls[2].seq,
        'generated',
        15000
      );
      await waitForCondition(() =>
        coalescingUpdates.every((updates) =>
          [coalescingBalls[0].seq, coalescingBalls[2].seq].every((seq) =>
            updates.filter((update) => update.seq === seq).length === 1
          )
        ),
        15000
      );
      await waitForCommentaryStatus(
        coalescingMatchId,
        coalescingBalls[0].seq,
        'generated',
        15000
      );
      await waitForCondition(() =>
        attemptsFor(coalescingMatchId, coalescingBalls[0].seq).length === 1 &&
        attemptsFor(coalescingMatchId, coalescingBalls[2].seq).length === 1
      );
      assert.equal(attemptsFor(coalescingMatchId, coalescingBalls[1].seq).length, 0);
      assert.equal(attemptsFor(coalescingMatchId).length, 2);
      assert.equal(maxActiveFor(coalescingMatchId), 1);
      const duplicateCommentaryPublished = coalescingUpdates.reduce(
        (count, updates) => {
          const seen = new Set();
          for (const update of updates) {
            if (seen.has(update.seq)) count += 1;
            seen.add(update.seq);
          }
          return count;
        },
        0
      );
      assert.equal(duplicateCommentaryPublished, 0);
      const coalescingCommentary = await Commentary.find({
        matchId: coalescingMatchId,
        status: 'generated'
      }).select('seq').lean();
      assert.deepEqual(
        coalescingCommentary.map(({ seq }) => seq).sort(),
        [coalescingBalls[0].seq, coalescingBalls[2].seq]
      );

      const cachedBall = coalescingBalls[2];
      const cachedBallRecord = await Ball.findOne({
        matchId: coalescingMatchId,
        seq: cachedBall.seq
      }).select('_id').lean();
      await Commentary.deleteOne({
        matchId: coalescingMatchId,
        ballId: cachedBallRecord._id
      });
      const beforeCacheAttempts = attemptsFor(coalescingMatchId).length;
      const cacheResult = await generateForBallInChild(
        children[0],
        cachedBallRecord._id
      );
      assert.equal(cacheResult, true);
      assert.equal(attemptsFor(coalescingMatchId).length, beforeCacheAttempts);

      const concurrentMatchA = `commentary-concurrent-a-${randomUUID()}`;
      const concurrentMatchB = `commentary-concurrent-b-${randomUUID()}`;
      await createMatch(concurrentMatchA);
      await createMatch(concurrentMatchB);
      const concurrentSockets = [
        connectSocket(urls[0], concurrentMatchA, adminToken),
        connectSocket(urls[1], concurrentMatchB, adminToken)
      ];
      await Promise.all(concurrentSockets.map((socket) =>
        waitForEvent(socket, 'connection_ready')
      ));
      const concurrentDeliveries = [[], []];
      concurrentSockets.forEach((socket, index) => {
        socket.on('ball', (payload) =>
          concurrentDeliveries[index].push(payload)
        );
      });
      setProvider(children[0], 'success', 900);
      setProvider(children[1], 'success', 900);
      const concurrentABall1 = await simulate(urls[0], concurrentMatchA);
      const concurrentABall2 = await simulate(urls[1], concurrentMatchA);
      const concurrentBBall1 = await simulate(urls[1], concurrentMatchB);
      await waitForAttemptCount(concurrentMatchA, concurrentABall1.seq, 1, 15000);
      await waitForAttemptCount(concurrentMatchB, concurrentBBall1.seq, 1, 15000);
      await waitForAttemptCount(concurrentMatchA, concurrentABall2.seq, 1, 15000);
      const directRedis = createClient({ url: redisUrl });
      directRedis.on('error', () => {});
      await directRedis.connect();
      const concurrentLeaseA = await directRedis.get(
        `krikbuzz:commentary-owner:${concurrentMatchA}`
      );
      const concurrentLeaseB = await directRedis.get(
        `krikbuzz:commentary-owner:${concurrentMatchB}`
      );
      await directRedis.quit();
      assert(concurrentLeaseA);
      assert(concurrentLeaseB);
      assert.notEqual(concurrentLeaseA, concurrentLeaseB);
      const leaseConflict = await redisConfig.acquireCommentaryLease(
        concurrentMatchA,
        'server-b',
        5000
      );
      assert.equal(leaseConflict.acquired, false);
      assert.equal(leaseConflict.reason, 'lease_held');
      await waitForCondition(
        () => concurrentDeliveries.every((deliveries) =>
          deliveries.length >= 1
        ),
        15000
      );
      await waitForCommentaryStatus(
        concurrentMatchA,
        concurrentABall1.seq,
        'generated',
        15000
      );
      await waitForCommentaryStatus(
        concurrentMatchB,
        concurrentBBall1.seq,
        'generated',
        15000
      );
      await waitForCommentaryStatus(
        concurrentMatchA,
        concurrentABall2.seq,
        'generated',
        15000
      );
      assert.equal(attemptsFor(concurrentMatchA, concurrentABall2.seq).length, 1);
      assert.equal(attemptsFor(concurrentMatchA).length, 2);
      assert.equal(attemptsFor(concurrentMatchB).length, 1);
      assert.equal(maxActiveFor(concurrentMatchA), 1);
      assert.equal(maxActiveFor(concurrentMatchB), 1);
      assert.equal(maxActiveOverall(), 2);

      const concurrentARecord = await Ball.findOne({
        matchId: concurrentMatchA,
        seq: concurrentABall2.seq
      }).select('_id').lean();
      const concurrentBRecord = await Ball.findOne({
        matchId: concurrentMatchB,
        seq: concurrentBBall1.seq
      }).select('_id').lean();
      await Commentary.deleteMany({
        matchId: { $in: [concurrentMatchA, concurrentMatchB] }
      });
      const beforeIndependentCacheAttempts = geminiAttempts.length;
      assert.equal(
        await generateForBallInChild(children[0], concurrentARecord._id),
        true
      );
      assert.equal(
        await generateForBallInChild(children[1], concurrentBRecord._id),
        true
      );
      assert.equal(geminiAttempts.length, beforeIndependentCacheAttempts);

      const cooldownMatchId = `commentary-cooldown-${randomUUID()}`;
      await createMatch(cooldownMatchId);
      setProvider(children[0], '429', 250);
      setProvider(children[1], 'success', 250);
      const cooldownFirst = await simulate(urls[0], cooldownMatchId);
      await waitForAttemptCount(cooldownMatchId, cooldownFirst.seq, 1);
      const cooldownSecond = await simulate(urls[1], cooldownMatchId);
      await new Promise((resolve) => setTimeout(resolve, 250));
      assert.equal(attemptsFor(cooldownMatchId, cooldownSecond.seq).length, 0);
      await waitForAttemptCount(cooldownMatchId, cooldownSecond.seq, 1, 35000);

      const cooldownIndependentMatch = `cooldown-ind-${randomUUID()}`;
      await createMatch(cooldownIndependentMatch);
      const cooldownIndependentBall = await simulate(
        urls[1],
        cooldownIndependentMatch
      );
      await waitForAttemptCount(
        cooldownIndependentMatch,
        cooldownIndependentBall.seq,
        1,
        10000
      );
      await waitForCommentaryStatus(
        cooldownIndependentMatch,
        cooldownIndependentBall.seq,
        'generated',
        10000
      );

      const circuitMatchId = `commentary-circuit-${randomUUID()}`;
      await createMatch(circuitMatchId);
      const circuitSocket = connectSocket(urls[1], circuitMatchId, adminToken);
      await waitForEvent(circuitSocket, 'connection_ready');
      const circuitBallDeliveries = [];
      circuitSocket.on('ball', (payload) =>
        circuitBallDeliveries.push(payload)
      );
      setProvider(children[0], '503', 250);
      setProvider(children[1], 'success', 250);
      const circuitBalls = [];
      for (let index = 0; index < 3; index += 1) {
        const ball = await simulate(urls[0], circuitMatchId);
        circuitBalls.push(ball);
        await waitForAttemptCount(circuitMatchId, ball.seq, 1, 10000);
      }
      const circuitBlocked = await simulate(urls[1], circuitMatchId);
      await waitForCondition(
        () => circuitBallDeliveries.some(({ seq }) => seq === circuitBlocked.seq),
        10000
      );
      assert.equal(
        (await Ball.findOne({
          matchId: circuitMatchId,
          seq: circuitBlocked.seq
        }).select('seq').lean())?.seq,
        circuitBlocked.seq
      );
      await new Promise((resolve) => setTimeout(resolve, 500));
      assert.equal(attemptsFor(circuitMatchId, circuitBlocked.seq).length, 0);
      await waitForAttemptCount(circuitMatchId, circuitBlocked.seq, 1, 35000);
      const recovered = await simulate(urls[1], circuitMatchId);
      await waitForAttemptCount(circuitMatchId, recovered.seq, 1, 10000);
      await waitForCommentaryStatus(
        circuitMatchId,
        recovered.seq,
        'generated',
        10000
      );
      assert.equal(
        (await redisConfig.getCommentaryControlState(circuitMatchId)).blocked,
        false
      );

      const circuitIndependentMatch = `circuit-ind-${randomUUID()}`;
      await createMatch(circuitIndependentMatch);
      const circuitIndependentBall = await simulate(
        urls[1],
        circuitIndependentMatch
      );
      await waitForAttemptCount(
        circuitIndependentMatch,
        circuitIndependentBall.seq,
        1,
        10000
      );
      await waitForCommentaryStatus(
        circuitIndependentMatch,
        circuitIndependentBall.seq,
        'generated',
        10000
      );

      const crashMatchId = `commentary-crash-${randomUUID()}`;
      await createMatch(crashMatchId);
      setProvider(children[0], 'success', 10000);
      setProvider(children[1], 'success', 250);
      const crashBall = await simulate(urls[0], crashMatchId);
      await waitForAttemptCount(crashMatchId, crashBall.seq, 1, 10000);
      children[0].kill('SIGKILL');
      await waitForChildExit(children[0]);
      const recoveryBall = await simulate(urls[1], crashMatchId);
      const crashRedis = createClient({ url: redisUrl });
      crashRedis.on('error', () => {});
      await crashRedis.connect();
      const leaseKey = `krikbuzz:commentary-owner:${crashMatchId}`;
      const staleToken = await crashRedis.get(leaseKey);
      assert(staleToken);
      await crashRedis.pExpire(leaseKey, 100);
      await crashRedis.quit();
      await waitForAttemptCount(crashMatchId, recoveryBall.seq, 1, 35000);
      assert.equal(
        await redisConfig.releaseCommentaryLease(crashMatchId, staleToken),
        false
      );
      await restartApplicationServer(0);

      const persisted = await Ball.find({
        matchId: {
          $in: [
            coalescingMatchId,
            concurrentMatchA,
            concurrentMatchB,
            cooldownMatchId,
            cooldownIndependentMatch,
            circuitMatchId,
            circuitIndependentMatch,
            crashMatchId
          ]
        }
      }).select('matchId seq').lean();
      assert(persisted.length >= 10);
      const duplicateSequences = persisted.reduce((counts, ball) => {
        const key = `${ball.matchId}:${ball.seq}`;
        counts[key] = (counts[key] || 0) + 1;
        return counts;
      }, {});
      assert(Object.values(duplicateSequences).every((count) => count === 1));

      return {
        coalescingAttempts: attemptsFor(coalescingMatchId).length,
        maxActiveForCoalescingMatch: maxActiveFor(coalescingMatchId),
        coalescingSequences: coalescingBalls.map(({ seq }) => seq),
        concurrentMatchAAttempts: attemptsFor(concurrentMatchA).length,
        concurrentMatchBAttempts: attemptsFor(concurrentMatchB).length,
        maxActiveAcrossMatches: maxActiveOverall(),
        concurrentMatchLeases: [concurrentLeaseA, concurrentLeaseB]
          .every(Boolean),
        independentCacheHits: true,
        cachedSequenceRegenerated: false,
        cooldownRespect: 'passed',
        cooldownIsolation: 'passed',
        circuitRespect: 'passed',
        circuitIsolation: 'passed',
        crashLeaseRecovery: 'passed',
        staleLeaseRelease: 'rejected',
        duplicateCommentaryPublished,
        persistedBalls: persisted.length,
        scoreboardIsolation: 'passed'
      };
    }

    function generateForBallInChild(child, ballId) {
      const id = `commentary-${randomUUID()}`;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Timed out generating commentary')), 10000);
        function listener(message) {
          if (message?.type !== 'commentary_generation_result' || message.id !== id) return;
          clearTimeout(timer);
          child.off('message', listener);
          if (message.error) return reject(new Error(message.error));
          resolve(message.success);
        }
        child.on('message', listener);
        child.send({ type: 'generate_commentary_for_ball', id, ballId: String(ballId) });
      });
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

async function waitForApplicationReadiness(urls, timeoutMs = 30000) {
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
