const { createClient } = require('redis');
const { RedisAdapter } = require('@socket.io/redis-adapter');

let publisher;
let subscriber;
let status = 'disabled';
let fallbackPolicy = 'fail_closed';
let closePromise;
let publisherReady = false;
let subscriberReady = false;

function getBallSequence(packet) {
  if (packet?.data?.[0] !== 'ball') return null;
  const sequence = packet.data[1]?.seq;
  return Number.isSafeInteger(sequence) && sequence > 0 ? sequence : null;
}

class ApplicationRedisAdapter extends RedisAdapter {
  filterDuplicateBall(packet, opts, remote = false) {
    const sequence = getBallSequence(packet);
    if (sequence === null) return;
    this.apply(opts, (socket) => {
      const lastSentSeq = socket.data?.lastSentSeq;
      if (Number.isSafeInteger(lastSentSeq) && lastSentSeq >= sequence) {
        opts.except.add(socket.id);
      } else if (remote && Number.isSafeInteger(lastSentSeq) &&
                 sequence !== lastSentSeq + 1) {
        opts.except.add(socket.id);
        socket.data.onBallDelivery?.(sequence);
      } else if (socket.data) {
        socket.data.lastSentSeq = sequence;
      }
    });
  }

  broadcast(packet, opts) {
    this.filterDuplicateBall(packet, opts);
    super.broadcast(packet, opts);
  }

  onmessage(pattern, channel, msg) {
    channel = channel.toString();
    if (!channel.startsWith(this.channel)) return;
    const room = channel.slice(this.channel.length, -1);
    if (room !== '' && !this.hasRoom(room)) return;
    const [uid, packet, opts] = this.parser.decode(msg);
    if (this.uid === uid) return;
    if (packet?.nsp === undefined) packet.nsp = this.nsp.name;
    if (!packet || packet.nsp !== this.nsp.name) return;
    opts.rooms = new Set(opts.rooms);
    opts.except = new Set(opts.except);
    this.filterDuplicateBall(packet, opts, true);
    RedisAdapter.prototype.broadcast.call(this, packet, {
      ...opts,
      flags: { ...opts.flags, local: true }
    });
  }
}

function createApplicationAdapter(publisherClient, subscriberClient) {
  return function applicationAdapter(nsp) {
    return new ApplicationRedisAdapter(
      nsp,
      publisherClient,
      subscriberClient
    );
  };
}

function configured() {
  return Boolean(process.env.REDIS_URL?.trim() || process.env.REDIS_HOST?.trim());
}

function required() {
  return String(process.env.REDIS_REQUIRED || 'false').trim().toLowerCase() === 'true';
}

function getFallbackPolicy() {
  return String(process.env.REDIS_FALLBACK_POLICY || 'fail_closed').trim().toLowerCase();
}

function createRedisClient(label) {
  const redisUrl = process.env.REDIS_URL?.trim();
  const options = redisUrl
    ? {
        url: redisUrl,
        socket: {
          connectTimeout: 1000,
          reconnectStrategy: (retries) => Math.min(retries * 100, 3000)
        }
      }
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
    if (label === 'publisher') publisherReady = true;
    if (label === 'subscriber') subscriberReady = true;
    if (publisherReady && subscriberReady) status = 'ready';
    console.info(JSON.stringify({ event: 'redis_ready', role: label }));
  });
  client.on('reconnecting', () => {
    if (label === 'publisher') publisherReady = false;
    if (label === 'subscriber') subscriberReady = false;
    status = 'reconnecting';
    console.warn(JSON.stringify({ event: 'redis_reconnecting', role: label }));
  });
  client.on('end', () => {
    if (label === 'publisher') publisherReady = false;
    if (label === 'subscriber') subscriberReady = false;
    status = 'unavailable';
  });
  client.on('error', (error) => {
    if (label === 'publisher') publisherReady = false;
    if (label === 'subscriber') subscriberReady = false;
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
    if (required() || fallbackPolicy === 'fail_closed') {
      throw new Error(
        'Redis is required when REDIS_FALLBACK_POLICY=fail_closed; configure REDIS_URL or REDIS_HOST'
      );
    }
    return null;
  }

  publisher = createRedisClient('publisher');
  subscriber = publisher.duplicate();
  subscriber.on('error', (error) => {
    subscriberReady = false;
    status = 'unavailable';
    console.error(JSON.stringify({ event: 'redis_connection_error', role: 'subscriber', errorName: error?.name || 'Error' }));
  });
  subscriber.on('ready', () => {
    subscriberReady = true;
    if (publisherReady) status = 'ready';
    console.info(JSON.stringify({ event: 'redis_ready', role: 'subscriber' }));
  });
  try {
    let startupTimeout;
    await Promise.race([
      Promise.all([publisher.connect(), subscriber.connect()]),
      new Promise((_, reject) => {
        startupTimeout = setTimeout(
          () => reject(new Error('Redis startup connection timed out')),
          2000
        );
      })
    ]).finally(() => {
      clearTimeout(startupTimeout);
    });
    status = 'ready';
    return createApplicationAdapter(publisher, subscriber);
  } catch (error) {
    status = 'unavailable';
    await closeRedis().catch(() => {});
    closePromise = undefined;
    publisher = undefined;
    subscriber = undefined;
    status = 'unavailable';
    if (required() || fallbackPolicy === 'fail_closed') {
      throw error;
    }
    console.warn(JSON.stringify({
      event: 'redis_unavailable_local_fallback',
      fallbackPolicy
    }));
    return null;
  }
}

function isRedisReady() {
  return status === 'ready' &&
    publisherReady &&
    subscriberReady &&
    publisher?.isReady &&
    subscriber?.isReady;
}

function getRedisStatus() {
  return {
    configured: configured(),
    required: required(),
    status,
    ready: Boolean(isRedisReady()),
    fallbackPolicy
  };
}

async function consumeRollingLimit(namespace, identifier, limit, windowMs) {
  if (!isRedisReady()) {
    if (configured() && fallbackPolicy === 'fail_closed') return null;
    if (configured() && fallbackPolicy === 'local') return null;
    return null;
  }
  const now = Date.now();
  const key = `krikbuzz:${namespace}:${String(identifier)}`;
  try {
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
  } catch (error) {
    status = 'unavailable';
    console.error(JSON.stringify({
      event: 'redis_rate_limit_error',
      namespace,
      errorName: error?.name || 'Error'
    }));
    return null;
  }
}

async function acquireSimulationLock(matchId, token, ttlMs = 30000) {
  fallbackPolicy = getFallbackPolicy();
  if (!['fail_closed', 'local'].includes(fallbackPolicy)) {
    throw new Error('REDIS_FALLBACK_POLICY must be fail_closed or local');
  }
  if (!configured()) {
    if (fallbackPolicy === 'local' && !required()) {
      return { acquired: true, redis: false, token, reason: 'local_only' };
    }
    return { acquired: false, redis: false, token, reason: 'redis_unconfigured' };
  }
  if (!isRedisReady()) {
    if (fallbackPolicy === 'local' && !required()) {
      return {
        acquired: true,
        redis: false,
        token,
        reason: 'redis_local_fallback'
      };
    }
    return { acquired: false, redis: true, token, reason: 'redis_unavailable' };
  }
  try {
    const result = await publisher.eval(
      `local lock=redis.call('SET', KEYS[1], ARGV[1], 'NX', 'PX', ARGV[2])
       if not lock then return 0 end
       return 1`,
      {
        keys: [`krikbuzz:simulation-owner:${matchId}`],
        arguments: [token, String(ttlMs)]
      }
    );
    const acquired = Number(result) === 1;
    return {
      acquired,
      redis: true,
      token,
      reason: acquired ? 'acquired' : 'lock_held'
    };
  } catch (error) {
    status = 'unavailable';
    console.error(JSON.stringify({
      event: 'redis_simulation_lock_error',
      matchId,
      errorName: error?.name || 'Error'
    }));
    if (fallbackPolicy === 'local' && !required()) {
      return { acquired: true, redis: false, token, reason: 'redis_local_fallback' };
    }
    return { acquired: false, redis: true, token, reason: 'redis_unavailable' };
  }
}

async function renewSimulationLock(matchId, token, ttlMs = 30000) {
  if (!isRedisReady()) return false;
  try {
    return await publisher.eval(
      `if redis.call('GET', KEYS[1]) == ARGV[1] then
         return redis.call('PEXPIRE', KEYS[1], ARGV[2])
       end
       return 0`,
      { keys: [`krikbuzz:simulation-owner:${matchId}`], arguments: [token, String(ttlMs)] }
    ) === 1;
  } catch (error) {
    status = 'unavailable';
    console.error(JSON.stringify({
      event: 'redis_simulation_renew_error',
      matchId,
      errorName: error?.name || 'Error'
    }));
    return false;
  }
}

async function releaseSimulationLock(matchId, token) {
  if (!isRedisReady()) return false;
  try {
    return await publisher.eval(
      `if redis.call('GET', KEYS[1]) == ARGV[1] then
         return redis.call('DEL', KEYS[1])
       end
       return 0`,
      { keys: [`krikbuzz:simulation-owner:${matchId}`], arguments: [token] }
    ) === 1;
  } catch (error) {
    status = 'unavailable';
    console.error(JSON.stringify({
      event: 'redis_simulation_release_error',
      matchId,
      errorName: error?.name || 'Error'
    }));
    return false;
  }
}

async function closeRedis() {
  if (closePromise) return closePromise;
  closePromise = (async () => {
    const clients = [subscriber, publisher].filter(Boolean);
    await Promise.all(clients.map(async (client) => {
      if (client.isOpen) {
        if (client.isReady) await client.quit().catch(() => client.destroy());
        else client.destroy();
      }
    }));
    publisherReady = false;
    subscriberReady = false;
    status = 'disabled';
  })();
  try {
    return await closePromise;
  } finally {
    closePromise = undefined;
  }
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
