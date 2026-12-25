const mongoose = require('mongoose');
const { MongoMemoryReplSet } = require('mongodb-memory-server');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const { spawn, spawnSync } = require('node:child_process');
const { randomUUID } = require('node:crypto');

describe('MongoDB replica-set integration', () => {
  let replicaSet;
  let mongoDataPath;
  const integrationTest = process.env.RUN_MONGO_INTEGRATION === 'true' ? test : test.skip;

  beforeAll(async () => {
    if (process.env.RUN_MONGO_INTEGRATION !== 'true') return;
    mongoDataPath = fs.mkdtempSync(path.join(
      process.env.MONGO_TEST_DATA_DIR || os.tmpdir(),
      'krikbuzz-mongo-'
    ));
    replicaSet = await MongoMemoryReplSet.create({
      replSet: { count: 1, storageEngine: 'wiredTiger' },
      instanceOpts: [{ dbPath: mongoDataPath }]
    });
    await mongoose.connect(replicaSet.getUri(), {
      serverSelectionTimeoutMS: 10000,
      socketTimeoutMS: 45000,
      maxPoolSize: 20
    });
    await require('../src/models/SimulatorFence').init();
    jest.spyOn(require('../src/services/commentaryService'), 'scheduleCommentary')
      .mockImplementation(() => {});
  }, 60000);

  afterAll(async () => {
    jest.restoreAllMocks();
    await mongoose.disconnect();
    if (replicaSet) await replicaSet.stop();
    if (mongoDataPath) fs.rmSync(mongoDataPath, { recursive: true, force: true });
  });

  integrationTest('commits and rolls back a transaction atomically', async () => {
    const collection = mongoose.connection.collection('phase8_transaction_test');
    await collection.deleteMany({});

    const session = await mongoose.startSession();
    await session.withTransaction(async () => {
      await collection.insertOne({ value: 'committed' }, { session });
    });
    await session.endSession();
    await expect(collection.findOne({ value: 'committed' }))
      .resolves.toEqual(expect.objectContaining({ value: 'committed' }));

    await collection.deleteMany({});
    const rollbackSession = await mongoose.startSession();
    await rollbackSession.withTransaction(async () => {
      await collection.insertOne({ value: 'rolled-back' }, { session: rollbackSession });
      throw new Error('intentional rollback');
    }).catch(() => {});
    await rollbackSession.endSession();
    await expect(collection.findOne({ value: 'rolled-back' })).resolves.toBeNull();
  });

  integrationTest('creates required unique indexes and rejects duplicate ball sequences', async () => {
    const Ball = require('../src/models/Ball');
    await Ball.init();
    await Ball.deleteMany({ matchId: 'phase8-index-test' });
    const base = {
      matchId: 'phase8-index-test',
      inningsId: new mongoose.Types.ObjectId(),
      inningsNumber: 1,
      cycleNumber: 1,
      seq: 1,
      overNumber: 0,
      ballInOver: 1,
      batter: 'Test Batter',
      bowler: 'Test Bowler',
      runs: 1,
      batsmanRuns: 1,
      extras: 0,
      extraType: 'none',
      isLegal: true,
      isWicket: false
    };
    await Ball.create(base);
    await expect(Ball.create(base)).rejects.toMatchObject({ code: 11000 });

    const indexes = await Ball.collection.indexes();
    expect(indexes.some((index) => index.unique && index.key?.matchId === 1 && index.key?.seq === 1))
      .toBe(true);
  });

  integrationTest('repeated User initialization preserves existing user data', async () => {
    const User = require('../src/models/User');
    const email = `user-init-${randomUUID()}@example.test`;
    try {
      await User.init();
      const created = await User.create({
        name: 'Persistent User',
        email,
        password: 'TestPassword123'
      });
      await User.init();
      const preserved = await User.findOne({ email }).select('+password').lean();
      expect(preserved).toMatchObject({
        _id: created._id,
        name: 'Persistent User',
        email,
        role: 'fan'
      });
      expect(preserved.password).not.toBe('TestPassword123');
      expect(preserved.password).toMatch(/^\\$2[aby]\\$/);
    } finally {
      await User.deleteMany({ email });
    }
  });

  integrationTest('MongoDB fencing rejects an expired owner after the successor commits', async () => {
    const redisExecutable = process.platform === 'win32' ? 'redis-server.exe' : 'redis-server';
    const redisProbe = spawnSync(redisExecutable, ['--version'], {
      encoding: 'utf8',
      timeout: 5000
    });
    if (redisProbe.status !== 0) {
      throw new Error('Redis is required for this live fencing integration test');
    }

    const Match = require('../src/models/Match');
    const SimulatorFence = require('../src/models/SimulatorFence');
    const Innings = require('../src/models/Innings');
    const Ball = require('../src/models/Ball');
    const { DEMO_MATCH } = require('../src/services/matchService');
    const { ensureActiveInnings } = require('../src/services/inningsService');
    const { persistDelivery } = require('../src/services/ballSimulatorService');
    const { allocateSimulatorFence } = require('../src/services/ballSimulatorService');
    const port = await getAvailablePort();
    const redisServer = spawn(redisExecutable, [
      '--port', String(port), '--save', '', '--appendonly', 'no'
    ], { stdio: 'ignore' });
    let redisConfig;
    const matchId = `fencing-${randomUUID()}`;
    try {
      await waitForPort(port);
      redisConfig = require('../src/config/redis');

      const match = await Match.create({ ...DEMO_MATCH, matchId });
      await ensureActiveInnings(match);
      process.env.REDIS_URL = `redis://127.0.0.1:${port}`;
      process.env.REDIS_REQUIRED = 'true';
      process.env.REDIS_FALLBACK_POLICY = 'fail_closed';
      await redisConfig.connectRedis();

      const lockA = await redisConfig.acquireSimulationLock(matchId, 'owner-a', 100);
      expect(lockA).toMatchObject({ acquired: true, redis: true });
      const ownerAGeneration = await allocateSimulatorFence(matchId, 'owner-a');
      const ownerA = { ...lockA, fencingGeneration: ownerAGeneration };
      expect(ownerAGeneration).toBe(1);
      await new Promise((resolve) => setTimeout(resolve, 180));
      const lockB = await redisConfig.acquireSimulationLock(matchId, 'owner-b', 5000);
      expect(lockB).toMatchObject({ acquired: true, redis: true });
      const ownerBGeneration = await allocateSimulatorFence(matchId, 'owner-b');
      const ownerB = { ...lockB, fencingGeneration: ownerBGeneration };
      expect(ownerBGeneration).toBe(2);

      const ownerBStillValid = () =>
        redisConfig.renewSimulationLock(matchId, 'owner-b', 5000);
      const committed = await persistDelivery(matchId, ownerB, ownerBStillValid);
      expect(committed.seq).toBe(1);
      await expect(persistDelivery(matchId, ownerA, async () => true))
        .rejects.toThrow(/fencing token is stale/i);

      const parallelDeliveries = await Promise.all([
        persistDelivery(matchId, ownerB, ownerBStillValid),
        persistDelivery(matchId, ownerB, ownerBStillValid)
      ]);
      expect(parallelDeliveries.map(({ seq }) => seq).sort()).toEqual([2, 3]);
      const persisted = await Ball.find({ matchId }).sort({ seq: 1 }).lean();
      expect(persisted.map(({ seq }) => seq)).toEqual([1, 2, 3]);
      expect(new Set(persisted.map(({ seq }) => seq)).size).toBe(3);
      const finalMatch = await Match.findOne({ matchId }).lean();
      expect(finalMatch).toMatchObject({
        lastSeq: 3,
        simulatorFenceGeneration: 2,
        simulatorFenceOwner: 'owner-b'
      });
      const concurrentGenerations = await Promise.all([
        allocateSimulatorFence(matchId, 'owner-c'),
        allocateSimulatorFence(matchId, 'owner-d')
      ]);
      expect(new Set(concurrentGenerations).size).toBe(2);
      expect(concurrentGenerations.sort((left, right) => left - right)).toEqual([3, 4]);
      await expect(persistDelivery(matchId, ownerB, ownerBStillValid))
        .rejects.toThrow(/fencing token is stale/i);
      const fence = await SimulatorFence.findOne({ matchId }).lean();
      expect(fence).toMatchObject({
        generation: 4,
        ownerToken: expect.stringMatching(/^owner-[cd]$/)
      });
      expect(await redisConfig.releaseSimulationLock(matchId, 'owner-b')).toBe(true);
    } finally {
      await redisConfig?.closeRedis();
      await Promise.all([
        Ball.deleteMany({ matchId }),
        Innings.deleteMany({ matchId }),
        SimulatorFence.deleteMany({ matchId }),
        Match.deleteOne({ matchId })
      ]);
      delete process.env.REDIS_URL;
      delete process.env.REDIS_REQUIRED;
      delete process.env.REDIS_FALLBACK_POLICY;
      redisServer.kill();
    }
  }, 60000);
});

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
