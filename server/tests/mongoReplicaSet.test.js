const mongoose = require('mongoose');
const { MongoMemoryReplSet } = require('mongodb-memory-server');

describe('MongoDB replica-set integration', () => {
  let replicaSet;

  beforeAll(async () => {
    if (process.env.RUN_MONGO_INTEGRATION !== 'true') return;
    replicaSet = await MongoMemoryReplSet.create({
      replSet: { count: 1, storageEngine: 'wiredTiger' }
    });
    await mongoose.connect(replicaSet.getUri(), {
      serverSelectionTimeoutMS: 10000,
      socketTimeoutMS: 45000,
      maxPoolSize: 20
    });
  }, 60000);

  afterAll(async () => {
    await mongoose.disconnect();
    if (replicaSet) await replicaSet.stop();
  });

  test('commits and rolls back a transaction atomically', async () => {
    if (!replicaSet) return;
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

  test('creates required unique indexes and rejects duplicate ball sequences', async () => {
    if (!replicaSet) return;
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
});
