const { createClient } = require('redis');
const { createAdapter } = require('@socket.io/redis-adapter');

let publisher;
let subscriber;
let status = 'disabled';
let fallbackPolicy = 'fail_closed';
let closePromise;

function configured() {
  return Boolean(process.env.REDIS_URL || process.env.REDIS_HOST);
}

function required() {
  return String(process.env.REDIS_REQUIRED || 'false').toLowerCase() === 'true';
}

function getFallbackPolicy() {
  return String(process.env.REDIS_FALLBACK_POLICY || 'fail_closed').toLowerCase();
}

function createRedisClient(label) {
  const options = process.env.REDIS_URL
    ? { url: process.env.REDIS_URL }
    : {
        socket: {
          host: process.env.REDIS_HOST || '127.0.0.1',
          port: Number(process.env.REDIS_PORT) || 6379,
          tls: String(process.env.REDIS_TLS || 'false').toLowerCase() === 'true',
          reconnectStrategy: (retries) => Math.min(retries * 100, 3000)
        },
        username: process.env.REDIS_USERNAME || undefined,
        password: process.env.REDIS_PASSWORD || undefined,
        database: Number(process.env.REDIS_DB) || 0
      };
  const client = createClient(options);
  client.on('ready', () => {
    status = 'ready';
    console.info(JSON.stringify({ event: 'redis_ready', role: label }));
  });
  client.on('reconnecting', () => {
    status = 'reconnecting';
    console.warn(JSON.stringify({ event: 'redis_reconnecting', role: label }));
  });
  client.on('error', (error) => {
    status = 'unavailable';
    console.error(JSON.stringify({
      event: 'redis_connection_error',
      role: label,
      errorName: error?.name || 'Error'
    }));
  });
  return client;
}

async function connectRedis() {
  fallbackPolicy = getFallbackPolicy();
  if (!['fail_closed', 'local'].includes(fallbackPolicy)) {
    throw new Error('REDIS_FALLBACK_POLICY must be fail_closed or local');
  }
  if (!configured()) {
    status = 'disabled';
    if (required()) throw new Error('Redis is required but REDIS_URL or REDIS_HOST is not configured');
    return null;
  }

  publisher = createRedisClient('publisher');
  subscriber = publisher.duplicate();
  subscriber.on('error', (error) => {
    status = 'unavailable';
    console.error(JSON.stringify({ event: 'redis_connection_error', role: 'subscriber', errorName: error?.name || 'Error' }));
  });
  subscriber.on('ready', () => {
    status = 'ready';
    console.info(JSON.stringify({ event: 'redis_ready', role: 'subscriber' }));
  });
  await Promise.all([publisher.connect(), subscriber.connect()]);
  status = 'ready';
  return createAdapter(publisher, subscriber);
}

function isRedisReady() {
  return status === 'ready' && publisher?.isReady && subscriber?.isReady;
}

function getRedisStatus() {
  return {
    configured: configured(),
    required: required(),
    status,
    fallbackPolicy
  };
}

async function consumeRollingLimit(namespace, identifier, limit, windowMs) {
  if (!isRedisReady()) return null;
  const now = Date.now();
  const key = `krikbuzz:${namespace}:${String(identifier)}`;
  const result = await publisher.eval(
    `local key=KEYS[1]
     redis.call('ZREMRANGEBYSCORE', key, '-inf', ARGV[1])
     local count=redis.call('ZCARD', key)
     if count >= tonumber(ARGV[2]) then
       local oldest=redis.call('ZRANGE', key, 0, 0, 'WITHSCORES')
       return {0, oldest[2] and oldest[2] or ARGV[3]}
     end
     redis.call('ZADD', key, ARGV[3], ARGV[4])
     redis.call('PEXPIRE', key, ARGV[5])
     return {1, ARGV[3]}
    `,
    { keys: [key], arguments: [String(now - windowMs), String(limit), String(now), `${now}:${Math.random()}`, String(windowMs)] }
  );
  const allowed = Number(result[0]) === 1;
  const oldestOrNow = Number(result[1]);
  return {
    allowed,
    retryAfterSeconds: allowed ? 0 : Math.max(1, Math.ceil((oldestOrNow + windowMs - now) / 1000))
  };
}

async function acquireSimulationLock(matchId, token, ttlMs = 30000) {
  if (!isRedisReady()) return { acquired: true, redis: false, token };
  const acquired = await publisher.set(`krikbuzz:simulation-owner:${matchId}`, token, {
    NX: true,
    PX: ttlMs
  });
  return { acquired: acquired === 'OK', redis: true, token };
}

async function renewSimulationLock(matchId, token, ttlMs = 30000) {
  if (!isRedisReady()) return false;
  return await publisher.eval(
    `if redis.call('GET', KEYS[1]) == ARGV[1] then
       return redis.call('PEXPIRE', KEYS[1], ARGV[2])
     end
     return 0`,
    { keys: [`krikbuzz:simulation-owner:${matchId}`], arguments: [token, String(ttlMs)] }
  ) === 1;
}

async function releaseSimulationLock(matchId, token) {
  if (!isRedisReady()) return false;
  return await publisher.eval(
    `if redis.call('GET', KEYS[1]) == ARGV[1] then
       return redis.call('DEL', KEYS[1])
     end
     return 0`,
    { keys: [`krikbuzz:simulation-owner:${matchId}`], arguments: [token] }
  ) === 1;
}

async function closeRedis() {
  if (closePromise) return closePromise;
  closePromise = (async () => {
    const clients = [subscriber, publisher].filter(Boolean);
    await Promise.all(clients.map(async (client) => {
      if (client.isOpen) await client.quit();
    }));
  })();
  return closePromise;
}

module.exports = {
  acquireSimulationLock,
  renewSimulationLock,
  releaseSimulationLock,
  closeRedis,
  configured,
  connectRedis,
  consumeRollingLimit,
  getRedisStatus,
  isRedisReady
};
