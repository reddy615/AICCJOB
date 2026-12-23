const mockRecords = new Map();
const mockBalls = new Map();
const mockMatches = new Map();
const mockInnings = new Map();
const mockUsers = new Map();
const mockGenerateCommentary = jest.fn();
const mockPublishCommentaryUpdate = jest.fn();
const mockPublishCommentaryStatus = jest.fn();
let mockId = 0;

function mockQuery(value) {
  return {
    select() { return this; },
    lean() { return Promise.resolve(value); }
  };
}

function mockHistoryQuery(filter) {
  const state = { sort: null, limit: null };
  return {
    select() { return this; },
    sort(sort) { state.sort = sort; return this; },
    limit(limit) { state.limit = limit; return this; },
    lean() {
      let records = [...mockRecords.values()].filter((record) =>
        record.matchId === filter.matchId &&
        (filter.seq?.$lt === undefined || record.seq < filter.seq.$lt)
      );
      if (state.sort) {
        records.sort((left, right) => state.sort.seq *
          (left.seq - right.seq));
      }
      if (state.limit !== null) records = records.slice(0, state.limit);
      return Promise.resolve(records);
    }
  };
}

jest.mock('../src/models/Ball', () => ({
  findById: jest.fn((ballId) => mockQuery(mockBalls.get(String(ballId)) || null)),
  find: jest.fn((filter) => mockQuery([...mockBalls.values()].filter((ball) =>
    ball.matchId === filter.matchId &&
    ball.cycleNumber === filter.cycleNumber &&
    ball.inningsNumber === filter.inningsNumber &&
    ball.seq <= filter.seq.$lte
  )))
}));

jest.mock('../src/models/Match', () => ({
  exists: jest.fn(async ({ matchId }) => mockMatches.has(matchId)),
  findOne: jest.fn(({ matchId }) => mockQuery(mockMatches.get(matchId) || null))
}));

jest.mock('../src/models/Innings', () => ({
  findById: jest.fn((inningsId) => mockQuery(mockInnings.get(String(inningsId)) || null))
}));

jest.mock('../src/models/Commentary', () => ({
  create: jest.fn(async (data) => {
    if ([...mockRecords.values()].some((record) => record.ballId === String(data.ballId))) {
      const error = new Error('Duplicate commentary');
      error.code = 11000;
      throw error;
    }
    const record = {
      ...data,
      ballId: String(data.ballId),
      _id: `commentary-${++mockId}`,
      createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, mockId))
    };
    mockRecords.set(record.ballId, record);
    return record;
  }),
  find: jest.fn((filter) => mockHistoryQuery(filter)),
  updateOne: jest.fn(async (filter, update) => {
    const record = [...mockRecords.values()].find((item) =>
      String(item._id) === String(filter._id) &&
      (typeof filter.status === 'string'
        ? item.status === filter.status
        : !filter.status?.$in || filter.status.$in.includes(item.status))
    );
    if (!record) return { matchedCount: 0 };
    Object.assign(record, update.$set);
    return { matchedCount: 1 };
  }),
  findOneAndUpdate: jest.fn(async (filter, update) => {
    const record = [...mockRecords.values()].find((item) =>
      String(item._id) === String(filter._id) && item.status === filter.status
    );
    if (!record) return null;
    Object.assign(record, update.$set);
    return record;
  })
}));

jest.mock('../src/models/User', () => ({
  findById: jest.fn(async (userId) => mockUsers.get(String(userId)) || null)
}));

jest.mock('../src/services/geminiMatchProvider', () => ({
  generateCommentary: (...args) => mockGenerateCommentary(...args)
}));

jest.mock('../src/services/socketService', () => ({
  publishCommittedBall: jest.fn(),
  publishMatchEvent: jest.fn(),
  publishChatMessage: jest.fn(),
  publishCommentaryUpdate: (...args) => mockPublishCommentaryUpdate(...args),
  publishCommentaryStatus: (...args) => mockPublishCommentaryStatus(...args),
  closeSocketServer: jest.fn()
}));

const jwt = require('jsonwebtoken');
const request = require('supertest');
const app = require('../src/app');
const Commentary = require('../src/models/Commentary');
const commentaryService = require('../src/services/commentaryService');

const SECRET = 'commentary-test-secret-with-at-least-thirty-two-characters';
const FAN_ID = '000000000000000000000001';

function auth(userId = FAN_ID) {
  const token = jwt.sign({ sub: userId }, SECRET, { issuer: 'krikbuzz-live' });
  return { Authorization: `Bearer ${token}` };
}

function makeGeneratedRecord({ matchId = 'demo', seq, status = 'generated' }) {
  return {
    _id: `history-${matchId}-${seq}`,
    matchId,
    ballId: `ball-${matchId}-${seq}`,
    seq,
    status,
    text: status === 'generated' ? `Commentary ${seq}` : undefined,
    createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, seq))
  };
}

beforeEach(() => {
  process.env.JWT_SECRET = SECRET;
  process.env.GEMINI_MODEL = 'test-model';
  mockRecords.clear();
  mockBalls.clear();
  mockMatches.clear();
  mockInnings.clear();
  mockUsers.clear();
  mockUsers.set(FAN_ID, { _id: FAN_ID, name: 'Test Fan', role: 'fan' });
  mockMatches.set('demo', {
    matchId: 'demo',
    title: 'Demo Match',
    format: 'T20',
    status: 'live',
    totalOvers: 20,
    teamA: { name: 'Harbor Hawks', shortName: 'HAW' },
    teamB: { name: 'Summit Strikers', shortName: 'STR' }
  });
  mockMatches.set('other-match', { matchId: 'other-match' });
  mockInnings.set('innings-1', {
    _id: 'innings-1',
    matchId: 'demo',
    cycleNumber: 1,
    inningsNumber: 1,
    battingTeam: 'HAW',
    bowlingTeam: 'STR',
    totalRuns: 18,
    wickets: 1,
    legalBalls: 9,
    totalBalls: 11,
    wides: 1,
    noBalls: 1,
    byes: 0,
    legByes: 0,
    penaltyRuns: 0,
    extras: 2,
    runRate: 12,
    status: 'live',
    onStrike: 'Aarav Mehta',
    offStrike: 'Kabir Rao',
    currentBowler: 'Ayaan Khanna'
  });
  mockBalls.set('ball-1', {
    _id: 'ball-1',
    matchId: 'demo',
    inningsId: 'innings-1',
    cycleNumber: 1,
    inningsNumber: 1,
    seq: 9,
    overNumber: 1,
    ballInOver: 3,
    batter: 'Aarav Mehta',
    bowler: 'Ayaan Khanna',
    runs: 4,
    batsmanRuns: 4,
    extras: 0,
    extraType: 'none',
    isLegal: true,
    isWicket: false,
    wicketType: null,
    dismissedPlayer: null,
    scorecard: { runs: 18, wickets: 1, overs: '1.3', runRate: 12 }
  });
  mockId = 0;
  mockGenerateCommentary.mockReset();
  mockGenerateCommentary.mockResolvedValue({ text: 'A clean strike finds the gap.' });
  mockPublishCommentaryUpdate.mockReset();
  mockPublishCommentaryUpdate.mockReturnValue(true);
  mockPublishCommentaryStatus.mockReset();
  mockPublishCommentaryStatus.mockReturnValue(true);
  Commentary.create.mockClear();
  Commentary.find.mockClear();
  Commentary.updateOne.mockClear();
  Commentary.findOneAndUpdate.mockClear();
});

describe('commentary generation and persistence', () => {
  test('generates from persisted ball and innings data, persists before publishing', async () => {
    await expect(commentaryService.generateCommentaryForBall('ball-1')).resolves.toBe(true);

    expect(mockGenerateCommentary).toHaveBeenCalledWith(expect.objectContaining({
      match: expect.objectContaining({ matchId: 'demo', format: 'T20' }),
      innings: expect.objectContaining({
        cycleNumber: 1, inningsNumber: 1, totalRuns: 18, legalBalls: 9
      }),
      ball: expect.objectContaining({
        ballId: 'ball-1', seq: 9, batter: 'Aarav Mehta', runs: 4
      })
    }));
    expect(Commentary.create).toHaveBeenCalledWith(expect.objectContaining({
      matchId: 'demo',
      ballId: 'ball-1',
      seq: 9,
      status: 'pending',
      provider: 'gemini',
      model: 'test-model'
    }));
    expect(Commentary.findOneAndUpdate.mock.invocationCallOrder[0])
      .toBeLessThan(mockPublishCommentaryUpdate.mock.invocationCallOrder[0]);
    expect(mockPublishCommentaryUpdate).toHaveBeenCalledWith(expect.objectContaining({
      type: 'commentary',
      matchId: 'demo',
      ballId: 'ball-1',
      seq: 9,
      text: 'A clean strike finds the gap.'
    }));
    expect(mockPublishCommentaryUpdate).toHaveBeenCalledTimes(1);
  });

  test('does not regenerate or publish twice for a ball', async () => {
    await commentaryService.generateCommentaryForBall('ball-1');
    await commentaryService.generateCommentaryForBall('ball-1');

    expect(Commentary.create).toHaveBeenCalledTimes(2);
    expect(mockGenerateCommentary).toHaveBeenCalledTimes(1);
    expect(mockPublishCommentaryUpdate).toHaveBeenCalledTimes(1);
  });

  test.each([
    ['provider failure', () => mockGenerateCommentary.mockRejectedValue(new Error('provider secret'))],
    ['invalid response', () => mockGenerateCommentary.mockResolvedValue({ text: '' })],
    ['fabricated statistics', () => mockGenerateCommentary.mockResolvedValue({
      text: 'The batter has scored 77 runs.'
    })],
    ['unsupported wicket claim', () => mockGenerateCommentary.mockResolvedValue({
      text: 'A wicket falls.'
    })],
    ['wrong boundary outcome', () => mockGenerateCommentary.mockResolvedValue({
      text: 'A powerful strike clears the boundary for six.'
    })],
    ['unexpected response fields', () => mockGenerateCommentary.mockResolvedValue({
      text: 'A shot.', answer: 'unexpected'
    })]
  ])('records %s without broadcasting commentary content', async (_label, configure) => {
    const logError = jest.spyOn(console, 'error').mockImplementation(() => {});
    try {
      configure();
      await expect(commentaryService.generateCommentaryForBall('ball-1')).resolves.toBe(false);

      expect(mockRecords.get('ball-1')).toMatchObject({ status: 'failed' });
      expect(mockPublishCommentaryUpdate).not.toHaveBeenCalled();
      expect(mockPublishCommentaryStatus).toHaveBeenCalledWith(expect.objectContaining({
        matchId: 'demo', ballId: 'ball-1', seq: 9, status: 'failed'
      }));
      expect(mockPublishCommentaryStatus.mock.calls[0][0].text).toBeUndefined();
      expect(JSON.stringify(logError.mock.calls)).not.toContain('provider secret');
    } finally {
      logError.mockRestore();
    }
  });

  test('schedules generation asynchronously and performs no reads in the caller', async () => {
    expect(commentaryService.scheduleCommentary({
      _id: 'ball-1', matchId: 'demo'
    })).toBe(true);
    expect(mockGenerateCommentary).not.toHaveBeenCalled();
    expect(Commentary.create).not.toHaveBeenCalled();
    await commentaryService.drainCommentaryQueue();
    expect(mockGenerateCommentary).toHaveBeenCalledTimes(1);
  });

  test('deduplicates scheduled work and caps concurrent and queued generation', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      for (let index = 0; index < 70; index += 1) {
        const scheduled = commentaryService.scheduleCommentary({
          _id: `unknown-ball-${index}`,
          matchId: 'demo'
        });
        expect(scheduled).toBe(index < 66);
      }
      expect(commentaryService.scheduleCommentary({
        _id: 'unknown-ball-0',
        matchId: 'demo'
      })).toBe(false);
      expect(commentaryService.getCommentaryQueueState()).toEqual({
        active: commentaryService.MAX_COMMENTARY_CONCURRENCY,
        queued: commentaryService.MAX_COMMENTARY_QUEUE
      });
      await commentaryService.drainCommentaryQueue();
      expect(commentaryService.getCommentaryQueueState()).toEqual({
        active: 0,
        queued: 0
      });
    } finally {
      warn.mockRestore();
    }
  });
});

describe('commentary history API', () => {
  test('requires auth, scopes to the match, and returns chronological bounded pages', async () => {
    mockRecords.set('demo-1', makeGeneratedRecord({ seq: 1 }));
    mockRecords.set('demo-2', makeGeneratedRecord({ seq: 2, status: 'pending' }));
    mockRecords.set('demo-3', makeGeneratedRecord({ seq: 3 }));
    mockRecords.set('other-4', makeGeneratedRecord({
      matchId: 'other-match', seq: 4
    }));

    await request(app).get('/api/matches/demo/commentary').expect(401);
    const first = await request(app)
      .get('/api/matches/demo/commentary?limit=2')
      .set(auth())
      .expect(200);
    expect(first.body.commentary.map(({ seq }) => seq)).toEqual([2, 3]);
    expect(first.body.pagination).toMatchObject({
      limit: 2, hasMore: true, nextBefore: 2
    });
    expect(first.body.commentary.every(({ matchId }) => matchId === 'demo')).toBe(true);

    const older = await request(app)
      .get('/api/matches/demo/commentary?limit=2&before=2')
      .set(auth())
      .expect(200);
    expect(older.body.commentary.map(({ seq }) => seq)).toEqual([1]);
    expect(older.body.commentary.some(({ matchId }) => matchId === 'other-match')).toBe(false);
  });

  test('rejects invalid commentary pagination and unknown matches', async () => {
    await request(app).get('/api/matches/demo/commentary?limit=101')
      .set(auth()).expect(400);
    await request(app).get('/api/matches/demo/commentary?before=0')
      .set(auth()).expect(400);
    await request(app).get('/api/matches/missing/commentary')
      .set(auth()).expect(404);
  });
});
