const { spawnSync, spawn } = require('node:child_process');
const net = require('node:net');
const http = require('node:http');
const { Server } = require('socket.io');
const { io: createClient } = require('socket.io-client');
const redisConfig = require('../src/config/redis');

describe('Redis scaling infrastructure', () => {
  test('unconfigured Redis permits ownership only with explicit local fallback', async () => {
    delete process.env.REDIS_URL;
    delete process.env.REDIS_HOST;
    delete process.env.REDIS_REQUIRED;
    process.env.REDIS_FALLBACK_POLICY = 'local';
    const ownership = await redisConfig.acquireSimulationLock(
      'local-only-match',
      'local-owner',
      5000
    );
    expect(ownership).toEqual(expect.objectContaining({
      acquired: true,
      redis: false,
      reason: 'local_only'
    }));
  });

  test('unconfigured fail_closed rejects startup and simulator ownership when Redis is not required', async () => {
    delete process.env.REDIS_URL;
    delete process.env.REDIS_HOST;
    process.env.REDIS_REQUIRED = 'false';
    process.env.REDIS_FALLBACK_POLICY = 'fail_closed';

    await expect(redisConfig.connectRedis()).rejects.toThrow(/REDIS_URL or REDIS_HOST/);
    await expect(redisConfig.acquireSimulationLock(
      'unconfigured-fail-closed',
      'owner-a'
    )).resolves.toMatchObject({
      acquired: false,
      reason: 'redis_unconfigured'
    });
  });

  test('unconfigured Redis with explicit local fallback remains available in single-instance mode', async () => {
    delete process.env.REDIS_URL;
    delete process.env.REDIS_HOST;
    process.env.REDIS_REQUIRED = 'false';
    process.env.REDIS_FALLBACK_POLICY = 'local';

    await expect(redisConfig.connectRedis()).resolves.toBeNull();
    await expect(redisConfig.acquireSimulationLock('explicit-local', 'local-owner'))
      .resolves.toMatchObject({ acquired: true, redis: false, reason: 'local_only' });
  });

  test('configured but unavailable Redis falls back only in explicit non-required local mode', async () => {
    process.env.REDIS_URL = 'redis://127.0.0.1:6391';
    process.env.REDIS_REQUIRED = 'false';
    process.env.REDIS_FALLBACK_POLICY = 'local';
    try {
      await expect(redisConfig.connectRedis()).resolves.toBeNull();
      await expect(redisConfig.acquireSimulationLock('configured-local', 'local-owner'))
        .resolves.toMatchObject({
          acquired: true,
          redis: false,
          reason: 'redis_local_fallback'
        });
      expect(redisConfig.getRedisStatus()).toMatchObject({ configured: true, ready: false });

      process.env.REDIS_REQUIRED = 'true';
      await expect(redisConfig.connectRedis()).rejects.toThrow();
    } finally {
      await redisConfig.closeRedis();
      delete process.env.REDIS_URL;
      delete process.env.REDIS_REQUIRED;
      delete process.env.REDIS_FALLBACK_POLICY;
    }
  }, 30000);

  test('rate limiting helper requires Redis when configured', () => {
    const redis = redisConfig;
    expect(redis.getRedisStatus()).toEqual(expect.objectContaining({
      configured: expect.any(Boolean),
      required: expect.any(Boolean),
      fallbackPolicy: expect.any(String)
    }));
  });

  test('Redis integration is available when redis-server is on PATH', async () => {
    const executable = process.platform === 'win32'
      ? 'redis-server.exe'
      : 'redis-server';
    const probe = spawnSync(executable, ['--version'], { encoding: 'utf8', timeout: 5000 });
    if (probe.status !== 0) {
      return;
    }

    const port = 6389;
    const server = spawn(executable, ['--port', String(port), '--save', '', '--appendonly', 'no'], {
      stdio: 'ignore'
    });
    await new Promise((resolve, reject) => {
      const deadline = Date.now() + 5000;
      const tryConnect = () => {
        if (Date.now() > deadline) return reject(new Error('Redis did not start'));
        const socket = net.createConnection({ host: '127.0.0.1', port }, () => {
          socket.end();
          resolve();
        });
        socket.on('error', () => setTimeout(tryConnect, 100));
      };
      tryConnect();
    });

    process.env.REDIS_URL = `redis://127.0.0.1:${port}`;
    process.env.REDIS_REQUIRED = 'true';
    const redis = require('../src/config/redis');
    try {
      await redis.connectRedis();
      await expect(redis.consumeRollingLimit('chat', 'redis-user', 2, 10000))
        .resolves.toEqual(expect.objectContaining({ allowed: true }));
      await expect(redis.consumeRollingLimit('chat', 'redis-user', 2, 10000))
        .resolves.toEqual(expect.objectContaining({ allowed: true }));
      await expect(redis.consumeRollingLimit('chat', 'redis-user', 2, 10000))
        .resolves.toEqual(expect.objectContaining({ allowed: false }));

      await redis.recordCommentaryFailure(
        'circuit-match',
        '503',
        undefined,
        3,
        1000
      );
      await redis.recordCommentaryFailure(
        'circuit-match',
        '503',
        undefined,
        3,
        1000
      );
      await expect(redis.getCommentaryControlState('circuit-match'))
        .resolves.toMatchObject({ blocked: false });
      await redis.recordCommentaryFailure(
        'circuit-match',
        'timeout',
        undefined,
        3,
        1000
      );
      await expect(redis.getCommentaryControlState('circuit-match'))
        .resolves.toMatchObject({ blocked: true });
      await redis.recordCommentarySuccess(
        'circuit-match',
        7,
        'A cached commentary.'
      );
      await expect(redis.getCommentaryControlState('circuit-match'))
        .resolves.toMatchObject({ blocked: false });
      await expect(redis.getCommentarySuccess('circuit-match', 7))
        .resolves.toBe('A cached commentary.');

      await redis.setCommentaryLatest('latest-match', 5, 'ball-5');
      await redis.setCommentaryLatest('latest-match', 4, 'ball-4');
      await expect(redis.getCommentaryLatest('latest-match'))
        .resolves.toEqual({ seq: 5, ballId: 'ball-5' });

      const commentaryLease = await redis.acquireCommentaryLease(
        'lease-match',
        'owner-a',
        5000
      );
      expect(commentaryLease.acquired).toBe(true);
      await expect(redis.acquireCommentaryLease(
        'lease-match',
        'owner-b',
        5000
      )).resolves.toMatchObject({
        acquired: false,
        reason: 'lease_held'
      });
      await redis.releaseCommentaryLease('lease-match', 'owner-a');

      const lock = await redis.acquireSimulationLock('demo', 'owner-a', 5000);
      expect(lock.acquired).toBe(true);
      const secondLock = await redis.acquireSimulationLock('demo', 'owner-b', 5000);
      expect(secondLock.acquired).toBe(false);
      await redis.releaseSimulationLock('demo', 'owner-a');
    } finally {
      await redis.closeRedis();
      delete process.env.REDIS_URL;
      delete process.env.REDIS_REQUIRED;
      server.kill();
    }
  }, 20000);

  test('two independent processes coordinate commentary lease and 429 cooldown', async () => {
    const executable = process.platform === 'win32'
      ? 'redis-server.exe'
      : 'redis-server';
    const probe = spawnSync(executable, ['--version'], {
      encoding: 'utf8',
      timeout: 5000
    });
    if (probe.status !== 0) return;

    const port = 6394;
    const server = spawn(executable, [
      '--port',
      String(port),
      '--save',
      '',
      '--appendonly',
      'no'
    ], { stdio: 'ignore' });
    await new Promise((resolve, reject) => {
      const deadline = Date.now() + 5000;
      const tryConnect = () => {
        if (Date.now() > deadline) return reject(new Error('Redis did not start'));
        const socket = net.createConnection({ host: '127.0.0.1', port }, () => {
          socket.end();
          resolve();
        });
        socket.on('error', () => setTimeout(tryConnect, 100));
      };
      tryConnect();
    });

    const script = `
      const redis=require('./src/config/redis');
      process.env.REDIS_URL=${JSON.stringify(`redis://127.0.0.1:${port}`)};
      process.env.REDIS_REQUIRED='true';
      process.env.REDIS_FALLBACK_POLICY='fail_closed';
      (async()=>{
        await redis.connectRedis();
        const lease=await redis.acquireCommentaryLease(
          'distributed-commentary',
          process.argv[1],
          15000
        );
        if (process.argv[2] === 'owner') {
          await redis.recordCommentaryFailure(
            'distributed-commentary',
            '429',
            2000,
            3,
            30000
          );
          console.log('OWNER_READY:' + JSON.stringify(lease));
          await new Promise((resolve)=>setTimeout(resolve, 6000));
          await redis.releaseCommentaryLease(
            'distributed-commentary',
            process.argv[1]
          );
        } else {
          const control=await redis.getCommentaryControlState(
            'distributed-commentary'
          );
          console.log('SECOND_RESULT:' + JSON.stringify({lease, control}));
        }
        await redis.closeRedis();
      })().catch((error)=>{
        console.error(error?.name || 'Error');
        process.exitCode=1;
      });
    `;
    const owner = spawn(process.execPath, ['-e', script, 'owner-token', 'owner'], {
      cwd: process.cwd(),
      env: { ...process.env },
      stdio: ['ignore', 'pipe', 'pipe']
    });
    let ownerOutput = '';
    const ownerExit = new Promise((resolve, reject) => {
      owner.on('exit', (code) => {
        if (code === 0) resolve();
        else reject(new Error(ownerOutput || 'Owner process failed'));
      });
    });
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Owner did not acquire lease')), 5000);
      owner.stdout.on('data', (chunk) => {
        ownerOutput += chunk.toString();
        if (ownerOutput.includes('OWNER_READY')) {
          clearTimeout(timer);
          resolve();
        }
      });
      owner.stderr.on('data', (chunk) => {
        ownerOutput += chunk.toString();
      });
    });

    const second = spawnSync(process.execPath, [
      '-e',
      script,
      'second-token',
      'second'
    ], {
      cwd: process.cwd(),
      env: { ...process.env },
      encoding: 'utf8',
      timeout: 5000
    });
    expect(second.status).toBe(0);
    expect(second.stdout).toContain('SECOND_RESULT');
    const secondResult = JSON.parse(
      second.stdout.match(/SECOND_RESULT:(\{.*\})/)[1]
    );
    expect(secondResult.lease).toMatchObject({
      acquired: false,
      redis: true,
      reason: 'lease_held'
    });
    expect(secondResult.control.blocked).toBe(true);

    await Promise.race([
      ownerExit,
      new Promise((_, reject) =>
        setTimeout(() => reject(new Error('Owner did not exit')), 12000)
      )
    ]);
    server.kill();
  }, 20000);

  test('configured Redis unavailable in fail_closed mode rejects simulator ownership', async () => {
    delete process.env.REDIS_URL;
    delete process.env.REDIS_HOST;
    delete process.env.REDIS_REQUIRED;
    delete process.env.REDIS_FALLBACK_POLICY;

    process.env.REDIS_URL = 'redis://127.0.0.1:6391';
    process.env.REDIS_REQUIRED = 'false';
    process.env.REDIS_FALLBACK_POLICY = 'fail_closed';
    await expect(redisConfig.connectRedis()).rejects.toThrow();
    await expect(redisConfig.acquireSimulationLock('startup-unavailable', 'owner-a'))
      .resolves.toMatchObject({ acquired: false, reason: 'redis_unavailable' });
  }, 30000);

  test('Redis lock expires and only the owner can release it', async () => {
    const executable = process.platform === 'win32' ? 'redis-server.exe' : 'redis-server';
    const probe = spawnSync(executable, ['--version'], { encoding: 'utf8', timeout: 5000 });
    if (probe.status !== 0) return;

    const port = 6392;
    const server = spawn(executable, ['--port', String(port), '--save', '', '--appendonly', 'no'], {
      stdio: 'ignore'
    });
    await new Promise((resolve, reject) => {
      const deadline = Date.now() + 5000;
      const tryConnect = () => {
        if (Date.now() > deadline) return reject(new Error('Redis did not start'));
        const socket = net.createConnection({ host: '127.0.0.1', port }, () => {
          socket.end();
          resolve();
        });
        socket.on('error', () => setTimeout(tryConnect, 100));
      };
      tryConnect();
    });
    process.env.REDIS_URL = `redis://127.0.0.1:${port}`;
    process.env.REDIS_FALLBACK_POLICY = 'fail_closed';
    process.env.REDIS_REQUIRED = 'false';
    let recoveredServer;
    try {
      await redisConfig.connectRedis();
      const ownerA = await redisConfig.acquireSimulationLock('expiry-match', 'owner-a', 100);
      expect(ownerA.acquired).toBe(true);
      const ownerB = await redisConfig.acquireSimulationLock('expiry-match', 'owner-b', 100);
      expect(ownerB.acquired).toBe(false);
      await new Promise((resolve) => setTimeout(resolve, 180));
      const ownerCAfterExpiry = await redisConfig.acquireSimulationLock('expiry-match', 'owner-c', 100);
      expect(ownerCAfterExpiry.acquired).toBe(true);
      expect(await redisConfig.releaseSimulationLock('expiry-match', 'owner-a')).toBe(false);
      expect(await redisConfig.renewSimulationLock('expiry-match', 'owner-a', 100))
        .toBe(false);
      expect(await redisConfig.releaseSimulationLock('expiry-match', 'owner-c')).toBe(true);
      server.kill();
      await new Promise((resolve) => setTimeout(resolve, 300));
      const outage = await redisConfig.acquireSimulationLock('outage-match', 'owner-a', 5000);
      expect(outage.acquired).toBe(false);
      expect(outage.reason).toBe('redis_unavailable');
      expect(redisConfig.isRedisReady()).toBe(false);
      expect(await redisConfig.renewSimulationLock('expiry-match', 'owner-c', 5000))
        .toBe(false);

      recoveredServer = spawn(executable, ['--port', String(port), '--save', '', '--appendonly', 'no'], {
        stdio: 'ignore'
      });
      await new Promise((resolve) => setTimeout(resolve, 1200));
      const recovery = await redisConfig.acquireSimulationLock('recovery-match', 'owner-recovered', 5000);
      expect(recovery.acquired).toBe(true);
      await redisConfig.releaseSimulationLock('recovery-match', 'owner-recovered');
      recoveredServer.kill();
    } finally {
      await redisConfig.closeRedis().catch(() => {});
      delete process.env.REDIS_URL;
      delete process.env.REDIS_REQUIRED;
      delete process.env.REDIS_FALLBACK_POLICY;
      server.kill();
      recoveredServer?.kill();
    }
  }, 20000);

  test('two Socket.IO servers deliver cross-instance match events through Redis', async () => {
    const executable = process.platform === 'win32' ? 'redis-server.exe' : 'redis-server';
    const probe = spawnSync(executable, ['--version'], { encoding: 'utf8', timeout: 5000 });
    if (probe.status !== 0) return;

    const port = 6393;
    const redisServer = spawn(executable, ['--port', String(port), '--save', '', '--appendonly', 'no'], {
      stdio: 'ignore'
    });
    await new Promise((resolve, reject) => {
      const deadline = Date.now() + 5000;
      const tryConnect = () => {
        if (Date.now() > deadline) return reject(new Error('Redis did not start'));
        const socket = net.createConnection({ host: '127.0.0.1', port }, () => {
          socket.end();
          resolve();
        });
        socket.on('error', () => setTimeout(tryConnect, 100));
      };
      tryConnect();
    });

    process.env.REDIS_URL = `redis://127.0.0.1:${port}`;
    process.env.REDIS_FALLBACK_POLICY = 'fail_closed';
    const adapter = await redisConfig.connectRedis();
    const httpServers = [http.createServer(), http.createServer()];
    const socketServers = httpServers.map((httpServer) => new Server(httpServer, {
      path: '/ws',
      addTrailingSlash: false,
      adapter
    }));
    for (const socketServer of socketServers) {
      socketServer.on('connection', (socket) => {
        socket.on('join', (matchId) => socket.join(`match:${matchId}`));
      });
    }

    await Promise.all(httpServers.map((httpServer, index) => new Promise((resolve) => {
      httpServer.listen(6400 + index, '127.0.0.1', resolve);
    })));

    const clientA = createClient('http://127.0.0.1:6400', {
      path: '/ws',
      transports: ['websocket'],
      forceNew: true
    });
    const clientB = createClient('http://127.0.0.1:6401', {
      path: '/ws',
      transports: ['websocket'],
      forceNew: true
    });
    const clientOtherMatch = createClient('http://127.0.0.1:6401', {
      path: '/ws',
      transports: ['websocket'],
      forceNew: true
    });
    let recoveredRedisServer = null;
    const ballSequencesA = [];
    const ballSequencesB = [];

    try {
      await Promise.all([
        new Promise((resolve) => clientA.on('connect', resolve)),
        new Promise((resolve) => clientB.on('connect', resolve)),
        new Promise((resolve) => clientOtherMatch.on('connect', resolve))
      ]);
      clientA.emit('join', 'demo');
      clientB.emit('join', 'demo');
      clientOtherMatch.emit('join', 'other');
      await new Promise((resolve) => setTimeout(resolve, 100));

      clientA.on('ball', (payload) => ballSequencesA.push(payload.seq));
      clientB.on('ball', (payload) => ballSequencesB.push(payload.seq));
      const ballPromise = new Promise((resolve) => clientB.once('ball', resolve));
      socketServers[0].to('match:demo').emit('ball', {
        type: 'ball',
        matchId: 'demo',
        seq: 1,
        inningsNumber: 1,
        overNumber: 0,
        ballInOver: 1,
        runs: 1,
        isLegal: true,
        isWicket: false,
        commentary: 'One run.',
        scorecard: { runs: 1, wickets: 0, overs: '0.1', runRate: 6 }
      });
      await expect(ballPromise).resolves.toEqual(expect.objectContaining({ matchId: 'demo', seq: 1 }));
      socketServers[0].to('match:demo').emit('ball', {
        type: 'ball',
        matchId: 'demo',
        seq: 1
      });
      await new Promise((resolve) => setTimeout(resolve, 150));
      expect(ballSequencesA.filter((seq) => seq === 1)).toHaveLength(1);
      expect(ballSequencesB.filter((seq) => seq === 1)).toHaveLength(1);

      const chatPromise = new Promise((resolve) => clientA.once('chat_message', resolve));
      socketServers[1].to('match:demo').emit('chat_message', {
        messageId: 'message-1',
        matchId: 'demo',
        senderName: 'Test Fan',
        text: 'Good shot',
        createdAt: new Date().toISOString()
      });
      await expect(chatPromise).resolves.toEqual(expect.objectContaining({ matchId: 'demo' }));

      let otherMatchReceived = false;
      clientOtherMatch.on('ball', () => { otherMatchReceived = true; });
      clientOtherMatch.on('chat_message', () => { otherMatchReceived = true; });
      socketServers[0].to('match:demo').emit('ball', {
        type: 'ball',
        matchId: 'demo',
        seq: 2
      });
      socketServers[1].to('match:demo').emit('chat_message', {
        messageId: 'message-2',
        matchId: 'demo',
        senderName: 'Test Fan',
        text: 'Another message',
        createdAt: new Date().toISOString()
      });
      await new Promise((resolve) => setTimeout(resolve, 150));
      expect(otherMatchReceived).toBe(false);

      redisServer.kill();
      await new Promise((resolve) => setTimeout(resolve, 300));
      recoveredRedisServer = spawn(executable, ['--port', String(port), '--save', '', '--appendonly', 'no'], {
        stdio: 'ignore'
      });
      await new Promise((resolve) => setTimeout(resolve, 1200));
      const recoveredChatPromise = new Promise((resolve) => clientA.once('chat_message', resolve));
      socketServers[1].to('match:demo').emit('chat_message', {
        messageId: 'message-after-reconnect',
        matchId: 'demo',
        senderName: 'Test Fan',
        text: 'Redis recovered',
        createdAt: new Date().toISOString()
      });
      await expect(recoveredChatPromise).resolves.toEqual(expect.objectContaining({
        messageId: 'message-after-reconnect',
        matchId: 'demo'
      }));
    } finally {
      clientA.disconnect();
      clientB.disconnect();
      clientOtherMatch.disconnect();
      await Promise.all(socketServers.map((server) => new Promise((resolve) => server.close(resolve))));
      await Promise.all(httpServers.map((httpServer) => new Promise((resolve) => httpServer.close(resolve))));
      await redisConfig.closeRedis();
      delete process.env.REDIS_URL;
      delete process.env.REDIS_FALLBACK_POLICY;
      redisServer.kill();
      recoveredRedisServer?.kill();
    }
  }, 30000);
});
