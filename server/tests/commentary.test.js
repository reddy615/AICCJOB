const mockRecords = new Map();
const mockBalls = new Map();
const mockMatches = new Map();
const mockInnings = new Map();
const mockUsers = new Map();
const mockGenerateCommentary = jest.fn();
const mockAcquireCommentaryLease = jest.fn();
const mockReleaseCommentaryLease = jest.fn();
const mockSetCommentaryLatest = jest.fn();
const mockGetCommentaryLatest = jest.fn();
const mockGetCommentaryControlState = jest.fn();
const mockRecordCommentaryFailure = jest.fn();
const mockRecordCommentarySuccess = jest.fn();
const mockGetCommentarySuccess = jest.fn();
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

jest.mock('../src/config/redis', () => ({
  acquireCommentaryLease: (...args) => mockAcquireCommentaryLease(...args),
  releaseCommentaryLease: (...args) => mockReleaseCommentaryLease(...args),
  setCommentaryLatest: (...args) => mockSetCommentaryLatest(...args),
  getCommentaryLatest: (...args) => mockGetCommentaryLatest(...args),
  getCommentaryControlState: (...args) =>
    mockGetCommentaryControlState(...args),
  recordCommentaryFailure: (...args) => mockRecordCommentaryFailure(...args),
  recordCommentarySuccess: (...args) => mockRecordCommentarySuccess(...args),
  getCommentarySuccess: (...args) => mockGetCommentarySuccess(...args)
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
  mockAcquireCommentaryLease.mockReset();
  mockAcquireCommentaryLease.mockResolvedValue({
    acquired: true,
    token: 'lease-token'
  });
  mockReleaseCommentaryLease.mockReset();
  mockReleaseCommentaryLease.mockResolvedValue(true);
  mockSetCommentaryLatest.mockReset();
  mockSetCommentaryLatest.mockResolvedValue(true);
  mockGetCommentaryLatest.mockReset();
  mockGetCommentaryLatest.mockResolvedValue(null);
  mockGetCommentaryControlState.mockReset();
  mockGetCommentaryControlState.mockResolvedValue({
    blocked: false,
    blockedUntil: 0
  });
  mockRecordCommentaryFailure.mockReset();
  mockRecordCommentaryFailure.mockResolvedValue({
    cooldownUntil: 0,
    circuitOpenUntil: 0
  });
  mockRecordCommentarySuccess.mockReset();
  mockRecordCommentarySuccess.mockResolvedValue(true);
  mockGetCommentarySuccess.mockReset();
  mockGetCommentarySuccess.mockResolvedValue(null);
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
    expect(Commentary.findOneAndUpdate.mock.calls[0][2]).toEqual({
      returnDocument: 'after'
    });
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

  test('uses cached successful commentary for the same match sequence', async () => {
    mockGetCommentarySuccess.mockResolvedValueOnce(
      'A clean strike finds the gap.'
    );

    await expect(commentaryService.generateCommentaryForBall('ball-1'))
      .resolves.toBe(true);

    expect(mockGenerateCommentary).not.toHaveBeenCalled();
    expect(mockRecordCommentarySuccess).toHaveBeenCalledWith(
      'demo',
      9,
      'A clean strike finds the gap.'
    );
    expect(mockPublishCommentaryUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ text: 'A clean strike finds the gap.' })
    );
  });

  test('shared background commentary is unaffected by an unrelated aborted signal', async () => {
    const controller = new AbortController();
    controller.abort();

    await expect(commentaryService.generateCommentaryForBall('ball-1'))
      .resolves.toBe(true);

    expect(mockGenerateCommentary).toHaveBeenCalledTimes(1);
    expect(mockAcquireCommentaryLease).toHaveBeenCalledTimes(1);
    expect(controller.signal.aborted).toBe(true);
  });

  test.each([
    ['HTTP 429', Object.assign(new Error('quota'), {
      geminiDiagnostics: {
        httpStatusCode: 429,
        retryAfterMs: 5000
      }
    }), '429'],
    ['HTTP 503', Object.assign(new Error('unavailable'), {
      geminiDiagnostics: {
        httpStatusCode: 503,
        googleApiErrorStatus: 'UNAVAILABLE'
      }
    }), '503'],
    ['timeout', Object.assign(new Error('timeout'), {
      name: 'TimeoutError'
    }), 'timeout']
  ])('records %s provider failure for shared cooldown or circuit state', async (
    _label,
    providerError,
    failureType
  ) => {
    const logError = jest.spyOn(console, 'error').mockImplementation(() => {});
    mockGenerateCommentary.mockRejectedValueOnce(providerError);
    try {
      await expect(commentaryService.generateCommentaryForBall('ball-1'))
        .resolves.toBe(false);

      expect(mockRecordCommentaryFailure).toHaveBeenCalledWith(
        'demo',
        failureType,
        failureType === '429' ? 5000 : undefined,
        commentaryService.COMMENTARY_CIRCUIT_FAILURE_THRESHOLD,
        commentaryService.COMMENTARY_CIRCUIT_OPEN_MS
      );
      expect(mockRecords.get('ball-1')).toMatchObject({ status: 'failed' });
    } finally {
      logError.mockRestore();
    }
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

  test('coalesces repeated balls for a match to one active generation', async () => {
    expect(commentaryService.scheduleCommentary({
      _id: 'ball-1', matchId: 'demo', seq: 1
    })).toBe(true);
    expect(commentaryService.scheduleCommentary({
      _id: 'ball-2', matchId: 'demo', seq: 2
    })).toBe(true);

    expect(commentaryService.getCommentaryQueueState()).toEqual({
      active: 1,
      queued: 0
    });
    expect(mockSetCommentaryLatest).toHaveBeenCalledWith('demo', 2, 'ball-2');
    await commentaryService.drainCommentaryQueue();
  });

  test('allows generation after a provider cooldown clears', async () => {
    jest.useFakeTimers();
    try {
      mockGetCommentaryControlState
        .mockResolvedValueOnce({
          blocked: true,
          blockedUntil: Date.now() + 1000
        })
        .mockResolvedValueOnce({
          blocked: false,
          blockedUntil: 0
        });

      await expect(commentaryService.generateCommentaryForBall('ball-1'))
        .resolves.toBe(false);
      await expect(commentaryService.generateCommentaryForBall('ball-1'))
        .resolves.toBe(true);

      expect(mockAcquireCommentaryLease).toHaveBeenCalledTimes(1);
      expect(mockGenerateCommentary).toHaveBeenCalledTimes(1);
    } finally {
      jest.clearAllTimers();
      jest.useRealTimers();
    }
  });

  test('ignores a stale recovery timer after a newer sequence completes', async () => {
    jest.useFakeTimers();
    try {
      mockGetCommentaryControlState.mockResolvedValue({
        blocked: true,
        blockedUntil: Date.now() + 1000
      });
      mockGetCommentaryLatest.mockResolvedValue({
        seq: 10,
        ballId: 'ball-10'
      });
      mockBalls.set('stale-ball', {
        ...mockBalls.get('ball-1'),
        _id: 'stale-ball',
        matchId: 'stale-match',
        seq: 9
      });

      await expect(commentaryService.generateCommentaryForBall('stale-ball'))
        .resolves.toBe(false);
      const setLatestCalls = mockSetCommentaryLatest.mock.calls.length;

      await jest.advanceTimersByTimeAsync(1000);

      expect(mockSetCommentaryLatest).toHaveBeenCalledTimes(setLatestCalls);
      expect(mockGetCommentaryLatest).toHaveBeenCalledTimes(1);
    } finally {
      jest.clearAllTimers();
      jest.useRealTimers();
    }
  });

  test('rejects an older sequence after a newer sequence is scheduled', async () => {
    const newer = commentaryService.scheduleCommentary({
      _id: 'newer-ball',
      matchId: 'ordering-match',
      seq: 10
    });
    const older = commentaryService.scheduleCommentary({
      _id: 'older-ball',
      matchId: 'ordering-match',
      seq: 9
    });

    expect(newer).toBe(true);
    expect(older).toBe(false);
    await commentaryService.drainCommentaryQueue();
  });

  test('deduplicates scheduled work and caps concurrent and queued generation', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      for (let index = 0; index < 70; index += 1) {
        const scheduled = commentaryService.scheduleCommentary({
          _id: `unknown-ball-${index}`,
          matchId: `match-${index}`
        });
        expect(scheduled).toBe(index < 66);
      }
      expect(commentaryService.scheduleCommentary({
        _id: 'unknown-ball-0',
        matchId: 'match-0'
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
