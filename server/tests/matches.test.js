const mockMatches = new Map();
const mockSimulatorFences = new Map();
const mockInnings = new Map();
const mockBalls = [];
const mockUsers = new Map();
const mockPredictions = [];
const mockPublishCommittedBall = jest.fn();
const mockPublishMatchEvent = jest.fn();
const mockScheduleCommentary = jest.fn();
const mockSimulateDelivery = jest.fn();
const mockAcquireSimulationLock = jest.fn();
const mockRenewSimulationLock = jest.fn();
const mockReleaseSimulationLock = jest.fn();
let mockRedisConfigured = false;
let mockId = 0;

jest.mock('../src/services/socketService', () => ({
  publishCommittedBall: (...args) => mockPublishCommittedBall(...args),
  publishMatchEvent: (...args) => mockPublishMatchEvent(...args)
}));

jest.mock('../src/services/commentaryService', () => ({
  scheduleCommentary: (...args) => mockScheduleCommentary(...args)
}));

jest.mock('../src/config/redis', () => ({
  acquireSimulationLock: (...args) => mockAcquireSimulationLock(...args),
  renewSimulationLock: (...args) => mockRenewSimulationLock(...args),
  releaseSimulationLock: (...args) => mockReleaseSimulationLock(...args),
  configured: () => mockRedisConfigured
}));

jest.mock('../src/utils/cricketSimulator', () => ({
  simulateDelivery: (...args) => mockSimulateDelivery(...args)
}));

function mockQuery(getValue) {
  const state = { sort: null, skip: 0, limit: null };
  const query = {
    session() { return this; },
    select() { return this; },
    sort(sort) { state.sort = sort; return this; },
    skip(skip) { state.skip = skip; return this; },
    limit(limit) { state.limit = limit; return this; },
    resolve() {
      const value = getValue();
      if (!Array.isArray(value)) return value;
      const sorted = [...value];
      if (state.sort) {
        const sortEntries = Object.entries(state.sort);
        sorted.sort((a, b) => {
          for (const [field, direction] of sortEntries) {
            const left = a[field] ?? '';
            const right = b[field] ?? '';
            if (left < right) return -direction;
            if (left > right) return direction;
          }
          return 0;
        });
      }
      const page = sorted.slice(state.skip);
      return state.limit === null ? page : page.slice(0, state.limit);
    },
    lean() { return Promise.resolve(this.resolve()); },
    then(resolve, reject) { return Promise.resolve(this.resolve()).then(resolve, reject); }
  };
  return query;
}

function mockFindOneAndUpdateFence(filter, update) {
  return mockQuery(() => {
    const fence = mockSimulatorFences.get(filter.matchId);
    if (!fence) return null;
    if (filter.generation?.$lt !== undefined) {
      if (fence.generation >= filter.generation.$lt) return null;
      fence.generation += update.$inc.generation;
      fence.ownerToken = update.$set.ownerToken;
      return { ...fence };
    }
    if (fence.generation !== filter.generation ||
        fence.ownerToken !== filter.ownerToken) return null;
    fence.deliverySerial += update.$inc.deliverySerial;
    return { ...fence };
  });
}

function mockMatchDocument(data) {
  const document = {
    simulatorFenceGeneration: 0,
    simulatorFenceOwner: null,
    ...data
  };
  document.save = jest.fn(async () => {
    mockMatches.set(document.matchId, document);
    return document;
  });
  return document;
}

function mockInningsDocument(data) {
  const document = {
    totalRuns: 0, wickets: 0, legalBalls: 0, totalBalls: 0,
    wides: 0, noBalls: 0, byes: 0, legByes: 0, penaltyRuns: 0, extras: 0, runRate: 0,
    ...data,
    _id: data._id || `innings-${++mockId}`
  };
  document.save = jest.fn(async () => {
    mockInnings.set(
      `${document.matchId}:${document.cycleNumber}:${document.inningsNumber}`,
      document
    );
    return document;
  });
  return document;
}

jest.mock('../src/models/Match', () => ({
  init: jest.fn(async () => {}),
  findOne: jest.fn(({ matchId }) => mockQuery(() => mockMatches.get(matchId) || null)),
  find: jest.fn(() => mockQuery(() => [...mockMatches.values()])),
  exists: jest.fn(async ({ matchId }) => mockMatches.has(matchId)),
  updateOne: jest.fn(async ({ matchId }, update) => {
    const match = mockMatches.get(matchId);
    if (!match) return { matchedCount: 0 };
    match.predictionRevision = (match.predictionRevision || 0) + update.$inc.predictionRevision;
    return { matchedCount: 1 };
  }),
  create: jest.fn(async (data) => {
    if (mockMatches.has(data.matchId)) {
      const error = new Error('Duplicate match');
      error.code = 11000;
      throw error;
    }
    const match = mockMatchDocument(data);
    mockMatches.set(match.matchId, match);
    return match;
  }),
  findOneAndUpdate: jest.fn(async (filter, update) => {
    const { matchId } = filter;
    const match = mockMatches.get(matchId);
    if (!match) return null;
    if (filter.$or && !filter.$or.some((condition) => {
      if (condition.simulatorFenceGeneration?.$lt !== undefined) {
        return match.simulatorFenceGeneration < condition.simulatorFenceGeneration.$lt;
      }
      if (condition.simulatorFenceGeneration?.$exists === false) {
        return match.simulatorFenceGeneration === undefined;
      }
      return match.simulatorFenceGeneration === condition.simulatorFenceGeneration &&
        match.simulatorFenceOwner === condition.simulatorFenceOwner;
    })) return null;
    match.lastSeq += update.$inc.lastSeq;
    Object.assign(match, update.$set || {});
    return match;
  })
}));

jest.mock('../src/models/SimulatorFence', () => ({
  init: jest.fn(async () => {}),
  updateOne: jest.fn(async (filter, update) => {
    const { matchId } = filter;
    let fence = mockSimulatorFences.get(matchId);
    if (!fence) {
      fence = {
        matchId,
        generation: update.$max.generation,
        ownerToken: null,
        deliverySerial: 0
      };
      mockSimulatorFences.set(matchId, fence);
    } else {
      fence.generation = Math.max(fence.generation, update.$max.generation);
    }
    return { matchedCount: 1 };
  }),
  findOne: jest.fn(({ matchId }) => mockQuery(() =>
    mockSimulatorFences.get(matchId) || null
  )),
  findOneAndUpdate: jest.fn(mockFindOneAndUpdateFence)
}));

jest.mock('../src/models/Innings', () => ({
  init: jest.fn(async () => {}),
  findOne: jest.fn((filter) => mockQuery(() => mockInnings.get(
    `${filter.matchId}:${filter.cycleNumber}:${filter.inningsNumber}`
  ) || null)),
  create: jest.fn(async ([data]) => {
    const document = mockInningsDocument(data);
    mockInnings.set(
      `${document.matchId}:${document.cycleNumber}:${document.inningsNumber}`,
      document
    );
    return [document];
  })
}));

jest.mock('../src/models/Ball', () => ({
  init: jest.fn(async () => {}),
  exists: jest.fn((filter) => mockQuery(() => mockBalls.some((ball) =>
    ball.matchId === filter.matchId &&
    ball.cycleNumber === filter.cycleNumber &&
    ball.inningsNumber === filter.inningsNumber &&
    ball.overNumber === filter.overNumber
  ))),
  find: jest.fn((filter) => mockQuery(() => mockBalls.filter((ball) => {
    if (ball.matchId !== filter.matchId) return false;
    if (filter.cycleNumber !== undefined && ball.cycleNumber !== filter.cycleNumber) return false;
    if (filter.inningsNumber !== undefined && ball.inningsNumber !== filter.inningsNumber) return false;
    if (filter.overNumber !== undefined && ball.overNumber !== filter.overNumber) return false;
    if (filter.seq?.$gt !== undefined) return ball.seq > filter.seq.$gt;
    if (filter.seq?.$lt !== undefined) return ball.seq < filter.seq.$lt;
    return true;
  }))),
  create: jest.fn(async ([data]) => {
    const document = { ...data, _id: `ball-${++mockId}`, createdAt: new Date() };
    mockBalls.push(document);
    return [document];
  })
}));

jest.mock('../src/models/Prediction', () => ({
  init: jest.fn(async () => {}),
  updateMany: jest.fn(async (filter, update) => {
    let modifiedCount = 0;
    mockPredictions.forEach((prediction) => {
      if (prediction.matchId === filter.matchId &&
          prediction.cycleNumber === filter.cycleNumber &&
          prediction.inningsNumber === filter.inningsNumber &&
          prediction.overNumber === filter.overNumber &&
          prediction.status === filter.status) {
        Object.assign(prediction, update.$set);
        modifiedCount += 1;
      }
    });
    return { modifiedCount };
  }),
  create: jest.fn(async ([data]) => {
    if (mockPredictions.some((prediction) =>
      prediction.matchId === data.matchId &&
      prediction.cycleNumber === data.cycleNumber &&
      prediction.inningsNumber === data.inningsNumber &&
      prediction.overNumber === data.overNumber &&
      String(prediction.userId) === String(data.userId)
    )) {
      const error = new Error('Duplicate prediction');
      error.code = 11000;
      throw error;
    }
    const prediction = {
      ...data,
      _id: `prediction-${++mockId}`,
      createdAt: new Date()
    };
    mockPredictions.push(prediction);
    return [prediction];
  }),
  find: jest.fn((filter) => mockQuery(() => mockPredictions.filter((prediction) =>
    prediction.matchId === filter.matchId &&
    (filter.userId === undefined ||
      prediction.userId?.toString() === filter.userId?.toString()) &&
    (filter.cycleNumber === undefined || prediction.cycleNumber === filter.cycleNumber) &&
    (filter.inningsNumber === undefined || prediction.inningsNumber === filter.inningsNumber) &&
    (filter.overNumber === undefined || prediction.overNumber === filter.overNumber) &&
    (typeof filter.status === 'string'
      ? prediction.status === filter.status
      : !filter.status || filter.status.$in.includes(prediction.status))
  ))),
  countDocuments: jest.fn(async ({ matchId, userId }) =>
    mockPredictions.filter((prediction) =>
      prediction.matchId === matchId &&
      prediction.userId?.toString() === userId?.toString()
    ).length),
  bulkWrite: jest.fn(async (operations) => {
    let modifiedCount = 0;
    operations.forEach(({ updateOne }) => {
      const prediction = mockPredictions.find((item) =>
        item._id === updateOne.filter._id &&
        updateOne.filter.status.$in.includes(item.status)
      );
      if (!prediction) return;
      Object.assign(prediction, updateOne.update.$set);
      modifiedCount += 1;
    });
    return { modifiedCount };
  }),
  aggregate: jest.fn(() => ({
    exec: async () => [{ entries: [], total: [] }]
  }))
}));

jest.mock('../src/models/User', () => ({
  collection: { name: 'users' },
  findById: jest.fn(async (id) => mockUsers.get(id) || null)
}));

const request = require('supertest');
const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');
const app = require('../src/app');
const matchService = require('../src/services/matchService');
const {
  allocateSimulatorFence,
  isSimulationRunning,
  simulateOneDelivery,
  startSimulation,
  stopSimulation
} = require('../src/services/ballSimulatorService');

const demoMatch = () => mockMatches.get('demo');
const inningKey = (cycleNumber = 1, inningsNumber = 1) =>
  `demo:${cycleNumber}:${inningsNumber}`;

function addBall(seq) {
  mockBalls.push({
    matchId: 'demo', seq, inningsNumber: 1, cycleNumber: 1,
    overNumber: 0, ballInOver: seq, batter: 'Aarav Mehta',
    bowler: 'Ayaan Khanna', runs: 1, batsmanRuns: 1, extras: 0,
    extraType: 'none', isLegal: true, isWicket: false,
    wicketType: null, dismissedPlayer: null, commentary: 'One run.'
  });
}

function addPrediction({ userId = 'fan-id', bucket = '6-10', ...data } = {}) {
  const prediction = {
    _id: `prediction-${++mockId}`,
    matchId: 'demo',
    cycleNumber: 1,
    inningsNumber: 1,
    overNumber: 0,
    userId,
    bucket,
    status: 'open',
    actualRuns: null,
    pointsAwarded: 0,
    createdAt: new Date(),
    ...data
  };
  mockPredictions.push(prediction);
  return prediction;
}

let session;
let sessionSpy;

beforeAll(async () => {
  process.env.JWT_SECRET = 'test-secret-with-more-than-thirty-two-characters';
  process.env.JWT_EXPIRES_IN = '1h';
  sessionSpy = jest.spyOn(mongoose, 'startSession');
});

beforeEach(async () => {
  require('../src/models/Ball').create.mockClear();
  mockMatches.clear();
  mockSimulatorFences.clear();
  mockInnings.clear();
  mockBalls.splice(0, mockBalls.length);
  mockUsers.clear();
  mockPredictions.splice(0, mockPredictions.length);
  mockPublishCommittedBall.mockClear();
  mockPublishMatchEvent.mockClear();
  mockScheduleCommentary.mockClear();
  mockAcquireSimulationLock.mockReset().mockImplementation(async (_matchId, token) => ({
    acquired: true, redis: false, token
  }));
  mockRenewSimulationLock.mockReset();
  mockReleaseSimulationLock.mockReset().mockResolvedValue(true);
  const fenceModel = require('../src/models/SimulatorFence');
  fenceModel.findOneAndUpdate.mockReset().mockImplementation(mockFindOneAndUpdateFence);
  mockRedisConfigured = false;
  mockSimulateDelivery.mockReset();
  mockSimulateDelivery.mockImplementation((innings) => ({
    batter: innings.onStrike,
    bowler: innings.currentBowler,
    batsmanRuns: 0,
    extras: 0,
    runs: 0,
    extraType: 'none',
    isLegal: true,
    isWicket: false,
    wicketType: null,
    dismissedPlayer: null,
    completedRuns: 0,
    penaltyRuns: 0,
    commentary: 'Dot ball.'
  }));
  mockId = 0;
  session = {
    withTransaction: jest.fn(async (operation) => operation()),
    endSession: jest.fn(async () => {})
  };
  sessionSpy.mockResolvedValue(session);
  await matchService.initializeDemoMatch();
});

afterEach(async () => {
  await stopSimulation('demo');
});

afterAll(() => sessionSpy.mockRestore());

describe('demo match lifecycle and read APIs', () => {
  test('creates the demo match and innings once and preserves existing state on recovery', async () => {
    const first = demoMatch();
    first.lastSeq = 17;
    addBall(17);
    await matchService.initializeDemoMatch();
    expect(mockMatches.size).toBe(1);
    expect(mockInnings.size).toBe(1);
    expect(demoMatch().lastSeq).toBe(17);
    expect(mockBalls).toHaveLength(1);
  });

  test('lists matches and returns match details with the current scorecard', async () => {
    const list = await request(app).get('/api/matches');
    expect(list.status).toBe(200);
    expect(list.body.matches).toHaveLength(1);
    expect(list.body.matches[0]).toMatchObject({
      matchId: 'demo', title: 'Krikbuzz Live Demo Match', status: 'live',
      format: 'T20', currentInnings: 1
    });

    const details = await request(app).get('/api/matches/demo');
    expect(details.status).toBe(200);
    expect(details.body.teams.teamA).toMatchObject({ name: 'Harbor Hawks', shortName: 'HAW' });
    expect(details.body.scorecard).toMatchObject({
      runs: 0, wickets: 0, overs: '0.0', legalBalls: 0, runRate: 0, extras: 0
    });
  });

  test('rejects malformed and unknown match IDs', async () => {
    await request(app).get('/api/matches/bad%20id').expect(400);
    await request(app).get('/api/matches/unknown').expect(404);
  });

  test('returns complete ordered history after since and paginates recent history', async () => {
    [1, 5, 6, 9].forEach(addBall);
    const replay = await request(app).get('/api/matches/demo/balls?since=5');
    expect(replay.status).toBe(200);
    expect(replay.body.balls.map((ball) => ball.seq)).toEqual([6, 9]);
    expect(replay.body.pagination).toBeUndefined();

    const invalid = await request(app).get('/api/matches/demo/balls?since=-1');
    expect(invalid.status).toBe(400);
    await request(app).get('/api/matches/demo/balls?since=5&limit=2').expect(400);
  });

  test('supports a bounded recent-history page and a cursor for older balls', async () => {
    for (let seq = 1; seq <= 4; seq += 1) addBall(seq);
    const firstPage = await request(app).get('/api/matches/demo/balls?limit=2');
    expect(firstPage.body.balls.map((ball) => ball.seq)).toEqual([3, 4]);
    expect(firstPage.body.pagination).toMatchObject({ hasMore: true, nextBefore: 3 });
    const olderPage = await request(app).get('/api/matches/demo/balls?limit=2&before=3');
    expect(olderPage.body.balls.map((ball) => ball.seq)).toEqual([1, 2]);
  });
});

describe('delivery persistence and simulation API', () => {
  test('preserves an existing durable fencing generation during allocation', async () => {
    demoMatch().simulatorFenceGeneration = 100;
    mockSimulatorFences.set('demo', {
      matchId: 'demo',
      generation: 105,
      ownerToken: 'previous-owner',
      deliverySerial: 0
    });

    const generation = await allocateSimulatorFence('demo', 'new-owner');

    expect(generation).toBe(106);
    expect(mockSimulatorFences.get('demo')).toMatchObject({
      generation: 106,
      ownerToken: 'new-owner'
    });
  });

  test('releases the Redis lock when durable fence allocation fails', async () => {
    const fenceModel = require('../src/models/SimulatorFence');
    mockAcquireSimulationLock.mockImplementation(async (_matchId, token) => ({
      acquired: true,
      redis: true,
      token
    }));
    mockRenewSimulationLock.mockResolvedValue(true);
    fenceModel.findOneAndUpdate.mockRejectedValueOnce(new Error('majority write failed'));

    await expect(simulateOneDelivery('demo')).rejects.toThrow('majority write failed');
    expect(session.withTransaction).not.toHaveBeenCalled();
    expect(mockBalls).toHaveLength(0);
    expect(mockReleaseSimulationLock).toHaveBeenCalledWith(
      'demo', mockAcquireSimulationLock.mock.calls[0][1]
    );
  });

  test('reuses the same durable owner generation when a mocked transaction callback retries', async () => {
    const fenceModel = require('../src/models/SimulatorFence');
    const match = demoMatch();
    const innings = mockInnings.get(inningKey());
    const fenceGeneration = await allocateSimulatorFence('demo', 'retry-owner');
    const matchSnapshot = {
      lastSeq: match.lastSeq,
      simulatorFenceGeneration: match.simulatorFenceGeneration,
      simulatorFenceOwner: match.simulatorFenceOwner
    };
    const inningsSnapshot = {
      totalRuns: innings.totalRuns,
      wickets: innings.wickets,
      legalBalls: innings.legalBalls,
      totalBalls: innings.totalBalls,
      runRate: innings.runRate
    };
    const fence = mockSimulatorFences.get('demo');
    const deliverySerial = fence.deliverySerial;
    const initialBallCount = mockBalls.length;
    const fenceChecks = [];
    fenceModel.findOneAndUpdate.mockImplementation((filter, update) => {
      fenceChecks.push({ ...filter });
      return mockQuery(() => {
        const currentFence = mockSimulatorFences.get(filter.matchId);
        if (currentFence.generation !== filter.generation ||
            currentFence.ownerToken !== filter.ownerToken) return null;
        currentFence.deliverySerial += update.$inc.deliverySerial;
        return currentFence;
      });
    });
    session.withTransaction.mockImplementation(async (operation) => {
      await operation();
      Object.assign(match, matchSnapshot);
      Object.assign(innings, inningsSnapshot);
      mockBalls.splice(initialBallCount);
      fence.deliverySerial = deliverySerial;
      await operation();
    });

    const ball = await require('../src/services/ballSimulatorService').persistDelivery(
      'demo',
      { token: 'retry-owner', fencingGeneration: fenceGeneration }
    );

    expect(ball.seq).toBe(1);
    expect(mockBalls).toHaveLength(1);
    expect(mockPublishCommittedBall).toHaveBeenCalledTimes(1);
    expect(fenceChecks).toHaveLength(2);
    expect(fenceChecks).toEqual([
      { matchId: 'demo', generation: fenceGeneration, ownerToken: 'retry-owner' },
      { matchId: 'demo', generation: fenceGeneration, ownerToken: 'retry-owner' }
    ]);
  });

  test('stops before persistence when Redis lease renewal fails', async () => {
    mockAcquireSimulationLock.mockResolvedValue({
      acquired: true,
      redis: true,
      token: 'stale-owner',
      fencingGeneration: 101
    });
    mockRenewSimulationLock.mockResolvedValue(false);

    await expect(simulateOneDelivery('demo')).rejects.toThrow(
      'Redis simulation ownership lease was lost'
    );
    expect(session.withTransaction).not.toHaveBeenCalled();
    expect(mockBalls).toHaveLength(0);
    expect(mockReleaseSimulationLock).toHaveBeenCalledWith(
      'demo', mockAcquireSimulationLock.mock.calls[0][1]
    );
  });

  test('persists deliveries with unique increasing sequences under concurrent requests', async () => {
    const [first, second] = await Promise.all([
      simulateOneDelivery('demo'),
      simulateOneDelivery('demo')
    ]);
    expect([first.seq, second.seq]).toEqual([1, 2]);
    expect(mockBalls.map((ball) => ball.seq)).toEqual([1, 2]);
    expect(mockPublishCommittedBall).toHaveBeenCalledTimes(2);
    expect(mockInnings.get(inningKey()).totalBalls).toBe(2);
    expect(session.withTransaction).toHaveBeenCalledTimes(2);
    const details = await request(app).get('/api/matches/demo');
    const currentInnings = mockInnings.get(inningKey());
    expect(details.body.scorecard).toMatchObject({
      runs: currentInnings.totalRuns,
      legalBalls: currentInnings.legalBalls,
      extras: currentInnings.extras
    });
  });

  test('publishes a persisted ball before scheduling non-blocking commentary', async () => {
    let releaseCommentary;
    const delayedCommentary = new Promise((resolve) => {
      releaseCommentary = resolve;
    });
    mockScheduleCommentary.mockReturnValue(delayedCommentary);
    const Ball = require('../src/models/Ball');
    let timer;
    const result = await Promise.race([
      simulateOneDelivery('demo'),
      new Promise((resolve) => {
        timer = setTimeout(() => resolve('timed out'), 100);
      })
    ]);
    clearTimeout(timer);

    expect(result).not.toBe('timed out');
    expect(mockScheduleCommentary).toHaveBeenCalledWith(result);
    expect(Ball.create.mock.invocationCallOrder[0])
      .toBeLessThan(mockPublishCommittedBall.mock.invocationCallOrder[0]);
    expect(mockPublishCommittedBall.mock.invocationCallOrder[0])
      .toBeLessThan(mockScheduleCommentary.mock.invocationCallOrder[0]);
    releaseCommentary();
  });

  describe('prediction submission, locking, and scoring', () => {
      const tokenFor = (id) => jwt.sign({ sub: id }, process.env.JWT_SECRET, {
        issuer: 'krikbuzz-live'
      });

      beforeEach(() => {
        mockUsers.set('fan-id', { _id: 'fan-id', role: 'fan' });
        mockUsers.set('admin-id', { _id: 'admin-id', role: 'admin' });
      });

      test('fans can submit one prediction; duplicates and client score fields are rejected', async () => {
        const response = await request(app).post('/api/matches/demo/predictions')
          .set('Authorization', `Bearer ${tokenFor('fan-id')}`)
          .send({ innings: 1, over: 0, bucket: '6-10' });
        expect(response.status).toBe(201);
        expect(response.body).toMatchObject({
          success: true,
          prediction: {
            matchId: 'demo', cycleNumber: 1, inningsNumber: 1,
            overNumber: 0, bucket: '6-10', status: 'open'
          }
        });

        await request(app).post('/api/matches/demo/predictions')
          .set('Authorization', `Bearer ${tokenFor('fan-id')}`)
          .send({ innings: 1, over: 0, bucket: '0-5' })
          .expect(409);
        await request(app).post('/api/matches/demo/predictions')
          .set('Authorization', `Bearer ${tokenFor('fan-id')}`)
          .send({ innings: 1, over: 1, bucket: '11+', actualRuns: 0 })
          .expect(400);
        await request(app).post('/api/matches/demo/predictions')
          .set('Authorization', `Bearer ${tokenFor('fan-id')}`)
          .send({ innings: 1, over: 1, bucket: '11+', pointsAwarded: 100 })
          .expect(400);
      });

      test('rejects a duplicate when two submissions race', async () => {
        const token = `Bearer ${tokenFor('fan-id')}`;
        const responses = await Promise.all([
          request(app).post('/api/matches/demo/predictions')
            .set('Authorization', token)
            .send({ innings: 1, over: 0, bucket: '6-10' }),
          request(app).post('/api/matches/demo/predictions')
            .set('Authorization', token)
            .send({ innings: 1, over: 0, bucket: '0-5' })
        ]);
        expect(responses.map((response) => response.status).sort()).toEqual([201, 409]);
        expect(mockPredictions).toHaveLength(1);
      });

      test('a prediction racing the first delivery is either rejected or locked', async () => {
        const responsePromise = request(app).post('/api/matches/demo/predictions')
          .set('Authorization', `Bearer ${tokenFor('fan-id')}`)
          .send({ innings: 1, over: 0, bucket: '6-10' });
        const deliveryPromise = simulateOneDelivery('demo');
        const [response] = await Promise.all([responsePromise, deliveryPromise]);

        expect([201, 409]).toContain(response.status);
        expect(mockPredictions.every(({ status }) => status !== 'open')).toBe(true);
      });

      test('requires a fan, validates prediction input and rejects inactive or invalid overs', async () => {
        await request(app).post('/api/matches/demo/predictions')
          .send({ innings: 1, over: 0, bucket: '0-5' })
          .expect(401);
        await request(app).post('/api/matches/demo/predictions')
          .set('Authorization', `Bearer ${tokenFor('admin-id')}`)
          .send({ innings: 1, over: 0, bucket: '0-5' })
          .expect(403);

        const token = `Bearer ${tokenFor('fan-id')}`;
        await request(app).post('/api/matches/demo/predictions')
          .set('Authorization', token).send({ innings: 0, over: 0, bucket: '0-5' }).expect(400);
        await request(app).post('/api/matches/demo/predictions')
          .set('Authorization', token).send({ innings: 1, over: -1, bucket: '0-5' }).expect(400);
        await request(app).post('/api/matches/demo/predictions')
          .set('Authorization', token).send({ innings: 1, over: 0, bucket: 'invalid' }).expect(400);
        await request(app).post('/api/matches/demo/predictions')
          .set('Authorization', token).send({ innings: 2, over: 0, bucket: '0-5' }).expect(409);
        await request(app).post('/api/matches/demo/predictions')
          .set('Authorization', token).send({ innings: 1, over: 20, bucket: '0-5' }).expect(400);
        await request(app).post('/api/matches/demo/predictions')
          .set('Authorization', token).send({ innings: 1, over: 1, bucket: '0-5' }).expect(400);
      });

      test.each([
        ['wide', {
          batsmanRuns: 0, extras: 1, runs: 1, extraType: 'wide',
          isLegal: false, isWicket: false, completedRuns: 0, penaltyRuns: 0
        }],
        ['no-ball', {
          batsmanRuns: 0, extras: 1, runs: 1, extraType: 'no-ball',
          isLegal: false, isWicket: false, completedRuns: 0, penaltyRuns: 0
        }]
      ])('locks the current over on its first %s delivery', async (_type, outcome) => {
        addPrediction();
        mockSimulateDelivery.mockImplementationOnce((innings) => ({
          batter: innings.onStrike,
          bowler: innings.currentBowler,
          wicketType: null,
          dismissedPlayer: null,
          commentary: 'Extra delivery.',
          ...outcome
        }));
        const ball = await simulateOneDelivery('demo');
        expect(ball.overNumber).toBe(0);
        expect(mockPredictions[0].status).toBe('locked');
        expect(mockPublishMatchEvent).toHaveBeenCalledWith('prediction_locked', {
          matchId: 'demo', inningsNumber: 1, overNumber: 0
        });
        expect(mockPublishCommittedBall.mock.invocationCallOrder[0])
          .toBeLessThan(mockPublishMatchEvent.mock.invocationCallOrder[0]);

        await request(app).post('/api/matches/demo/predictions')
          .set('Authorization', `Bearer ${tokenFor('fan-id')}`)
          .send({ innings: 1, over: 0, bucket: '6-10' })
          .expect(409);
      });

      test.each([
        ['wide', { batsmanRuns: 0, extras: 1, runs: 1, extraType: 'wide' }],
        ['no-ball', { batsmanRuns: 0, extras: 1, runs: 1, extraType: 'no-ball' }]
      ])('does not score an over on an illegal %s after six legal balls', async (_type, outcome) => {
        const innings = mockInnings.get(inningKey());
        innings.legalBalls = 6;
        innings.totalBalls = 6;
        for (let seq = 1; seq <= 6; seq += 1) addBall(seq);
        demoMatch().lastSeq = 6;
        const prediction = addPrediction({
          overNumber: 1,
          bucket: '0-5',
          status: 'open'
        });
        mockSimulateDelivery.mockImplementationOnce((current) => ({
          batter: current.onStrike,
          bowler: current.currentBowler,
          wicketType: null,
          dismissedPlayer: null,
          isLegal: false,
          isWicket: false,
          completedRuns: 0,
          penaltyRuns: 0,
          commentary: 'Illegal delivery.',
          ...outcome
        }));

        const ball = await simulateOneDelivery('demo');

        expect(ball.overNumber).toBe(1);
        expect(prediction.status).toBe('locked');
        expect(prediction.actualRuns).toBeNull();
        expect(mockPublishMatchEvent.mock.calls.map(([name]) => name))
          .toEqual(['prediction_locked']);
      });

      test('scores the over from all delivery runs, including extras, and publishes events in order', async () => {
        const innings = mockInnings.get(inningKey());
        innings.legalBalls = 4;
        innings.totalBalls = 4;
        for (let seq = 1; seq <= 4; seq += 1) addBall(seq);
        demoMatch().lastSeq = 4;
        const correct = addPrediction({ status: 'locked', bucket: '11+' });
        const adjacent = addPrediction({ status: 'locked', bucket: '6-10', userId: 'fan-adjacent' });
        const incorrect = addPrediction({ status: 'locked', bucket: '0-5', userId: 'fan-incorrect' });
        const nextCycle = addPrediction({
          cycleNumber: 2,
          status: 'locked',
          bucket: '11+',
          userId: 'fan-next-cycle'
        });
        mockSimulateDelivery
          .mockImplementationOnce((current) => ({
            batter: current.onStrike, bowler: current.currentBowler,
            batsmanRuns: 0, extras: 2, runs: 2, extraType: 'wide',
            isLegal: false, isWicket: false, wicketType: null,
            dismissedPlayer: null, completedRuns: 1, penaltyRuns: 0,
            commentary: 'Wide.'
          }))
          .mockImplementationOnce((current) => ({
            batter: current.onStrike, bowler: current.currentBowler,
            batsmanRuns: 1, extras: 1, runs: 2, extraType: 'no-ball',
            isLegal: false, isWicket: false, wicketType: null,
            dismissedPlayer: null, completedRuns: 1, penaltyRuns: 0,
            commentary: 'No-ball.'
          }))
          .mockImplementationOnce((current) => ({
            batter: current.onStrike, bowler: current.currentBowler,
            batsmanRuns: 1, extras: 0, runs: 1, extraType: 'none',
            isLegal: true, isWicket: false, wicketType: null,
            dismissedPlayer: null, completedRuns: 1, penaltyRuns: 0,
            commentary: 'One.'
          }))
          .mockImplementationOnce((current) => ({
            batter: current.onStrike, bowler: current.currentBowler,
            batsmanRuns: 4, extras: 0, runs: 4, extraType: 'none',
            isLegal: true, isWicket: false, wicketType: null,
            dismissedPlayer: null, completedRuns: 4, penaltyRuns: 0,
            commentary: 'Four.'
          }));

        await simulateOneDelivery('demo');
        await simulateOneDelivery('demo');
        await simulateOneDelivery('demo');
        const completedBall = await simulateOneDelivery('demo');

        expect(completedBall.overNumber).toBe(0);
        expect(correct).toMatchObject({ status: 'scored', actualRuns: 13, pointsAwarded: 10 });
        expect(adjacent).toMatchObject({ status: 'scored', actualRuns: 13, pointsAwarded: 3 });
        expect(incorrect).toMatchObject({ status: 'scored', actualRuns: 13, pointsAwarded: 0 });
        expect(nextCycle).toMatchObject({ status: 'locked', actualRuns: null, pointsAwarded: 0 });
        const { scoreCompletedOver } = require('../src/services/predictionScoringService');
        const secondScore = await scoreCompletedOver({
          matchId: 'demo', cycleNumber: 1, inningsNumber: 1, overNumber: 0
        }, session);
        expect(secondScore).toEqual({ actualRuns: 13, scoredCount: 0 });
        expect(require('../src/models/Prediction').bulkWrite).toHaveBeenCalledTimes(1);
        expect(correct).toMatchObject({
          status: 'scored', actualRuns: 13, pointsAwarded: 10
        });
        expect(mockPublishMatchEvent.mock.calls.map(([eventName]) => eventName)).toEqual([
          'prediction_scored', 'leaderboard_updated'
        ]);
        expect(mockPublishMatchEvent.mock.invocationCallOrder[0])
          .toBeLessThan(mockPublishMatchEvent.mock.invocationCallOrder[1]);
        expect(mockPublishMatchEvent.mock.calls[0][1]).toMatchObject({
          matchId: 'demo', inningsNumber: 1, overNumber: 0, actualRuns: 13
        });
      });

      test('scores a partial innings-ending over and does not score a prediction twice', async () => {
        const bulkWrite = require('../src/models/Prediction').bulkWrite;
        bulkWrite.mockClear();
        const innings = mockInnings.get(inningKey());
        innings.wickets = 9;
        innings.legalBalls = 2;
        innings.totalBalls = 2;
        addBall(1);
        addBall(2);
        demoMatch().lastSeq = 2;
        const prediction = addPrediction({ bucket: '0-5', status: 'locked' });
        mockSimulateDelivery.mockImplementationOnce((current) => ({
          batter: current.onStrike,
          bowler: current.currentBowler,
          batsmanRuns: 0,
          extras: 0,
          runs: 0,
          extraType: 'none',
          isLegal: true,
          isWicket: true,
          wicketType: 'bowled',
          dismissedPlayer: current.onStrike,
          completedRuns: 0,
          penaltyRuns: 0,
          commentary: 'Wicket.'
        }));

        await simulateOneDelivery('demo');
        expect(prediction).toMatchObject({
          status: 'scored', actualRuns: 2, pointsAwarded: 10
        });

        expect(mockInnings.get(inningKey()).status).toBe('completed');
        expect(bulkWrite).toHaveBeenCalledTimes(1);
        expect(mockPublishMatchEvent.mock.calls.map(([name]) => name)).toEqual([
          'prediction_scored', 'leaderboard_updated'
        ]);
      });

      test('classifies bucket boundaries and awards only adjacent-bucket points', () => {
        const { classifyRuns, scoreBucket } = require('../src/services/predictionScoringService');
        expect([0, 5, 6, 10, 11, 100].map(classifyRuns))
          .toEqual(['0-5', '0-5', '6-10', '6-10', '11+', '11+']);
        expect(scoreBucket('0-5', 4)).toBe(10);
        expect(scoreBucket('0-5', 8)).toBe(3);
        expect(scoreBucket('6-10', 14)).toBe(3);
        expect(scoreBucket('0-5', 18)).toBe(0);
      });

      test('sums all delivery-attributed extras and penalty runs exactly once', async () => {
        const { scoreCompletedOver } = require('../src/services/predictionScoringService');
        const scope = {
          matchId: 'demo', cycleNumber: 1, inningsNumber: 1, overNumber: 0
        };
        mockBalls.push(
          { ...scope, runs: 2, wides: 2, noBalls: 0, byes: 0, legByes: 0, penaltyRuns: 0 },
          { ...scope, runs: 2, wides: 0, noBalls: 1, byes: 0, legByes: 0, penaltyRuns: 0 },
          { ...scope, runs: 2, wides: 0, noBalls: 0, byes: 2, legByes: 0, penaltyRuns: 0 },
          { ...scope, runs: 1, wides: 0, noBalls: 0, byes: 0, legByes: 1, penaltyRuns: 0 },
          { ...scope, runs: 2, wides: 0, noBalls: 0, byes: 0, legByes: 0, penaltyRuns: 2 }
        );
        const prediction = addPrediction({ bucket: '6-10', status: 'locked' });

        const result = await scoreCompletedOver(scope, session);

        expect(result).toEqual({ actualRuns: 9, scoredCount: 1 });
        expect(prediction).toMatchObject({
          status: 'scored', actualRuns: 9, pointsAwarded: 10
        });
      });

      test('keeps prediction events unpublished if the delivery transaction fails', async () => {
        const innings = mockInnings.get(inningKey());
        innings.legalBalls = 5;
        innings.totalBalls = 5;
        const prediction = addPrediction({ status: 'locked', bucket: '0-5' });
        const matchDocument = demoMatch();
        const matchSnapshot = { ...matchDocument };
        const inningsSnapshot = { ...innings };
        const predictionSnapshot = { ...prediction };
        session.withTransaction.mockImplementationOnce(async (operation) => {
          await operation();
          Object.assign(matchDocument, matchSnapshot);
          Object.assign(innings, inningsSnapshot);
          mockBalls.splice(0);
          Object.assign(prediction, predictionSnapshot);
          throw new Error('commit failed');
        });
        await expect(simulateOneDelivery('demo')).rejects.toThrow('commit failed');
        expect(mockBalls).toHaveLength(0);
        expect(prediction).toMatchObject({ status: 'locked', actualRuns: null, pointsAwarded: 0 });
        expect(mockPublishMatchEvent).not.toHaveBeenCalled();
        expect(mockPublishCommittedBall).not.toHaveBeenCalled();
      });

      test('re-executes a retried transaction without duplicate scoring or events', async () => {
        const innings = mockInnings.get(inningKey());
        innings.legalBalls = 5;
        innings.totalBalls = 5;
        for (let seq = 1; seq <= 5; seq += 1) addBall(seq);
        demoMatch().lastSeq = 5;
        const prediction = addPrediction({ status: 'locked', bucket: '0-5' });
        const matchDocument = demoMatch();
        const matchSnapshot = { ...matchDocument };
        const inningsSnapshot = { ...innings };
        const originalBalls = mockBalls.length;
        const predictionSnapshot = { ...prediction };
        let attempts = 0;
        session.withTransaction.mockImplementationOnce(async (operation) => {
          attempts += 1;
          await operation();

          Object.assign(matchDocument, matchSnapshot);
          Object.assign(innings, inningsSnapshot);
          mockBalls.splice(originalBalls);
          Object.assign(prediction, predictionSnapshot);

          attempts += 1;
          await operation();
        });

        const ball = await simulateOneDelivery('demo');

        expect(attempts).toBe(2);
        expect(mockBalls).toHaveLength(6);
        expect(ball.seq).toBe(6);
        expect(prediction).toMatchObject({
          status: 'scored', actualRuns: 5, pointsAwarded: 10
        });
        expect(mockPublishCommittedBall).toHaveBeenCalledTimes(1);
        expect(mockPublishMatchEvent.mock.calls.map(([name]) => name)).toEqual([
          'prediction_scored', 'leaderboard_updated'
        ]);
      });

      test('allows the same fan to predict the corresponding over in a later cycle', async () => {
        const match = demoMatch();
        match.cycleNumber = 2;
        const innings = mockInningsDocument({
          ...mockInnings.get(inningKey()),
          cycleNumber: 2,
          inningsNumber: 1
        });
        mockInnings.set(inningKey(2, 1), innings);
        const token = `Bearer ${tokenFor('fan-id')}`;
        await request(app).post('/api/matches/demo/predictions')
          .set('Authorization', token)
          .send({ innings: 1, over: 0, bucket: '11+' })
          .expect(201);
        await request(app).post('/api/matches/demo/predictions')
          .set('Authorization', token)
          .send({ innings: 1, over: 0, bucket: '0-5' })
          .expect(409);
        expect(mockPredictions[0].cycleNumber).toBe(2);
      });
    });

    describe('prediction history and leaderboard APIs', () => {
      beforeEach(() => {
        mockUsers.set('fan-id', { _id: 'fan-id', name: 'Test Fan', role: 'fan' });
      });

      test('returns paginated history only for the authenticated user', async () => {
        addPrediction({ userId: 'fan-id', actualRuns: 8, pointsAwarded: 10, status: 'scored' });
        addPrediction({ userId: 'other-fan', bucket: '0-5' });
        const token = jwt.sign({ sub: 'fan-id' }, process.env.JWT_SECRET, {
          issuer: 'krikbuzz-live'
        });
        const response = await request(app).get('/api/matches/demo/predictions/me?limit=1')
          .set('Authorization', `Bearer ${token}`)
          .expect(200);

        expect(response.body).toMatchObject({
          matchId: 'demo',
          predictions: [{
            cycleNumber: 1, inningsNumber: 1, overNumber: 0,
            bucket: '6-10', status: 'scored', actualRuns: 8, pointsAwarded: 10
          }],
          pagination: { page: 1, limit: 1, total: 1, totalPages: 1 }
        });
        expect(response.body.predictions[0].email).toBeUndefined();
        await request(app).get('/api/matches/demo/predictions/me?page=0')
          .set('Authorization', `Bearer ${token}`)
          .expect(400);
      });

      test('returns an empty paginated leaderboard and omits sensitive user fields', async () => {
        const aggregate = require('../src/models/Prediction').aggregate;
        aggregate.mockReturnValueOnce({
          exec: async () => [{
            entries: [{
              userId: 'user-1', name: 'Test Fan', totalPoints: 30,
              correctPredictions: 3, totalPredictions: 4, email: 'private@example.com'
            }],
            total: [{ count: 1 }]
          }]
        });
        const token = jwt.sign({ sub: 'fan-id' }, process.env.JWT_SECRET, {
          issuer: 'krikbuzz-live'
        });
        const populated = await request(app).get('/api/matches/demo/leaderboard')
          .set('Authorization', `Bearer ${token}`).expect(200);
        expect(populated.body.leaderboard[0]).toEqual({
          rank: 1, userId: 'user-1', name: 'Test Fan', totalPoints: 30,
          correctPredictions: 3, totalPredictions: 4
        });
        expect(populated.body.leaderboard[0].email).toBeUndefined();
        const pipeline = require('../src/models/Prediction').aggregate.mock.calls[0][0];
        expect(pipeline.find((stage) => stage.$sort)?.$sort).toEqual({
          totalPoints: -1,
          correctPredictions: -1,
          totalPredictions: -1,
          name: 1,
          userId: 1
        });

        const empty = await request(app).get('/api/matches/demo/leaderboard')
          .set('Authorization', `Bearer ${token}`).expect(200);
        expect(empty.body.leaderboard).toEqual([]);
      });

      test('uses stable ranks across leaderboard pages', async () => {
        const aggregate = require('../src/models/Prediction').aggregate;
        aggregate.mockClear();
        aggregate.mockReturnValueOnce({
          exec: async () => [{
            entries: [{
              userId: 'fan-id',
              name: 'Test Fan',
              totalPoints: 20,
              correctPredictions: 2,
              totalPredictions: 3
            }],
            total: [{ count: 11 }]
          }]
        });
        const token = jwt.sign({ sub: 'fan-id' }, process.env.JWT_SECRET, {
          issuer: 'krikbuzz-live'
        });
        const response = await request(app)
          .get('/api/matches/demo/leaderboard?page=2&limit=1')
          .set('Authorization', `Bearer ${token}`)
          .expect(200);

        expect(response.body.leaderboard[0].rank).toBe(2);
        expect(response.body.pagination).toMatchObject({
          page: 2, limit: 1, total: 11, totalPages: 11
        });
      });
  });

  test('does not publish when ball persistence fails', async () => {
    const Ball = require('../src/models/Ball');
    Ball.create.mockRejectedValueOnce(new Error('persistence failed'));

    await expect(simulateOneDelivery('demo')).rejects.toThrow('persistence failed');
    expect(mockPublishCommittedBall).not.toHaveBeenCalled();
    expect(mockScheduleCommentary).not.toHaveBeenCalled();
  });

  test('does not publish when the transaction commit fails after writes', async () => {
    session.withTransaction.mockImplementationOnce(async (operation) => {
      await operation();
      throw new Error('transaction commit failed');
    });

    await expect(simulateOneDelivery('demo')).rejects.toThrow('transaction commit failed');
    expect(mockPublishCommittedBall).not.toHaveBeenCalled();
    expect(mockScheduleCommentary).not.toHaveBeenCalled();
  });

  test('returns a committed ball if broadcasting fails after commit', async () => {
    const logError = jest.spyOn(console, 'error').mockImplementation(() => {});
    mockPublishCommittedBall.mockRejectedValueOnce(new Error('socket unavailable'));
    try {
      const ball = await simulateOneDelivery('demo');
      expect(ball.seq).toBe(1);
      expect(mockBalls).toHaveLength(1);
      expect(JSON.parse(logError.mock.calls[0][0])).toMatchObject({
        event: 'committed_ball_broadcast_failed',
        errorName: 'Error',
        errorMessage: 'socket unavailable',
        matchId: 'demo',
        sequence: 1
      });
    } finally {
      logError.mockRestore();
    }
  });

  test('returns a committed ball if commentary scheduling fails', async () => {
    const logError = jest.spyOn(console, 'error').mockImplementation(() => {});
    mockScheduleCommentary.mockImplementationOnce(() => {
      throw new Error('commentary provider unavailable');
    });
    try {
      const ball = await simulateOneDelivery('demo');
      expect(ball.seq).toBe(1);
      expect(mockBalls).toHaveLength(1);
      expect(mockPublishCommittedBall).toHaveBeenCalledWith(
        expect.objectContaining({ seq: 1 })
      );
      expect(JSON.parse(logError.mock.calls[0][0])).toMatchObject({
        event: 'commentary_scheduling_failed',
        errorName: 'Error',
        errorMessage: 'commentary provider unavailable',
        matchId: 'demo',
        sequence: 1
      });
    } finally {
      logError.mockRestore();
    }
  });

  test('starts the next innings and rolls into a new cycle without resetting sequence history', async () => {
    const firstInnings = mockInnings.get(inningKey());
    firstInnings.legalBalls = 119;
    firstInnings.totalBalls = 119;
    const random = jest.spyOn(Math, 'random').mockReturnValue(0.5);
    try {
      const firstFinish = await simulateOneDelivery('demo');
      expect(firstFinish.seq).toBe(1);
      expect(demoMatch()).toMatchObject({ currentInnings: 2, cycleNumber: 1 });
      expect(mockInnings.get(inningKey(1, 1)).status).toBe('completed');
      expect(mockInnings.get(inningKey(1, 2)).status).toBe('live');

      const secondInnings = mockInnings.get(inningKey(1, 2));
      secondInnings.legalBalls = 119;
      secondInnings.totalBalls = 119;
      const secondFinish = await simulateOneDelivery('demo');
      expect(secondFinish.seq).toBe(2);
      expect(demoMatch()).toMatchObject({ currentInnings: 1, cycleNumber: 2, lastSeq: 2 });
      expect(mockInnings.get(inningKey(2, 1)).status).toBe('live');
      expect(mockBalls.map((ball) => ball.seq)).toEqual([1, 2]);
    } finally {
      random.mockRestore();
    }
  });

  test('allows one active simulation loop and resumes without replacing saved state', async () => {
    expect(startSimulation('demo', 3000)).toBe(true);
    expect(startSimulation('demo', 3000)).toBe(false);
    expect(isSimulationRunning('demo')).toBe(true);
    await stopSimulation('demo');
    expect(isSimulationRunning('demo')).toBe(false);
    expect(mockBalls).toHaveLength(0);
    expect(demoMatch().lastSeq).toBe(0);
  });

  test('schedules sequential delivery attempts at the configured interval', async () => {
    jest.useFakeTimers();
    const originalInterval = process.env.SIMULATION_INTERVAL_MS;
    process.env.SIMULATION_INTERVAL_MS = '2500';
    try {
      startSimulation('demo');
      await jest.advanceTimersByTimeAsync(0);
      expect(mockBalls).toHaveLength(1);
      await jest.advanceTimersByTimeAsync(2999);
      expect(mockBalls).toHaveLength(1);
      await jest.advanceTimersByTimeAsync(1);
      expect(mockBalls).toHaveLength(2);
      expect(mockPublishCommittedBall).toHaveBeenCalledTimes(2);
    } finally {
      if (originalInterval === undefined) delete process.env.SIMULATION_INTERVAL_MS;
      else process.env.SIMULATION_INTERVAL_MS = originalInterval;
      await stopSimulation('demo');
      jest.useRealTimers();
    }
  });

  test('does not overlap timer deliveries and waits for an active write during shutdown', async () => {
    const Ball = require('../src/models/Ball');
    const createBall = Ball.create.getMockImplementation();
    let releaseWrite;
    const blockedWrite = new Promise((resolve) => { releaseWrite = resolve; });
    Ball.create.mockImplementationOnce(async (documents, options) => {
      await blockedWrite;
      return createBall(documents, options);
    });

    jest.useFakeTimers();
    try {
      startSimulation('demo', 3000);
      await jest.advanceTimersByTimeAsync(0);
      expect(Ball.create).toHaveBeenCalledTimes(1);

      let stopped = false;
      const stopping = stopSimulation('demo').then(() => { stopped = true; });
      await jest.advanceTimersByTimeAsync(10000);
      expect(Ball.create).toHaveBeenCalledTimes(1);
      expect(stopped).toBe(false);

      releaseWrite();
      await stopping;
      expect(stopped).toBe(true);
      expect(mockBalls).toHaveLength(1);
      expect(isSimulationRunning('demo')).toBe(false);
    } finally {
      releaseWrite?.();
      jest.useRealTimers();
    }
  });

  test('fans cannot manually simulate while admins persist a delivery', async () => {
    mockUsers.set('fan-id', { _id: 'fan-id', role: 'fan' });
    mockUsers.set('admin-id', { _id: 'admin-id', role: 'admin' });
    const tokenFor = (id) => jwt.sign({ sub: id }, process.env.JWT_SECRET, {
      issuer: 'krikbuzz-live'
    });

    await request(app).post('/api/matches/demo/simulate')
      .set('Authorization', `Bearer ${tokenFor('fan-id')}`)
      .expect(403);
    expect(mockBalls).toHaveLength(0);

    const response = await request(app).post('/api/matches/demo/simulate')
      .set('Authorization', `Bearer ${tokenFor('admin-id')}`);
    expect(response.status).toBe(201);
    expect(response.body.ball.seq).toBe(1);
    expect(mockBalls).toHaveLength(1);
    expect(mockPublishCommittedBall).toHaveBeenCalledTimes(1);
  });

  test('rejects client-supplied scores and missing admin authentication', async () => {
    await request(app).post('/api/matches/demo/simulate')
      .send({ runs: 6 }).expect(401);
    mockUsers.set('admin-id', { _id: 'admin-id', role: 'admin' });
    const token = jwt.sign({ sub: 'admin-id' }, process.env.JWT_SECRET, {
      issuer: 'krikbuzz-live'
    });
    await request(app).post('/api/matches/demo/simulate')
      .set('Authorization', `Bearer ${token}`)
      .send({ runs: 6 }).expect(400);
    await request(app).post('/api/matches/demo/simulate')
      .set('Authorization', `Bearer ${token}`)
      .send([]).expect(400);
    await request(app).post('/api/matches/demo/simulate')
      .set('Authorization', `Bearer ${token}`)
      .set('Content-Type', 'text/plain')
      .send('{"runs":6}').expect(400);
    expect(mockBalls).toHaveLength(0);
  });
});
