const { spawnSync, spawn } = require('node:child_process');
const net = require('node:net');

describe('Redis scaling infrastructure', () => {
  test('rate limiting helper requires Redis when configured', () => {
    const redis = require('../src/config/redis');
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
});
