const jwt = require('jsonwebtoken');

const REQUIRED_ENV = ['MONGO_URI', 'JWT_SECRET'];

function validateEnvironment() {
  const missing = REQUIRED_ENV.filter((key) => !process.env[key]?.trim());
  if (missing.length) {
    throw new Error(`Missing required environment variables: ${missing.join(', ')}`);
  }
  if (process.env.JWT_SECRET.length < 32) {
    throw new Error('JWT_SECRET must be at least 32 characters long');
  }
  if (process.env.JWT_EXPIRES_IN !== undefined) {
    try {
      jwt.sign(
        { purpose: 'environment-validation' },
        'environment-validation-secret-with-at-least-32-chars',
        { expiresIn: process.env.JWT_EXPIRES_IN }
      );
    } catch (_error) {
      throw new Error('JWT_EXPIRES_IN must be a valid jsonwebtoken duration');
    }
  }
  if (process.env.PORT && (!Number.isInteger(Number(process.env.PORT)) || Number(process.env.PORT) < 1 || Number(process.env.PORT) > 65535)) {
    throw new Error('PORT must be a valid TCP port');
  }
  if (process.env.SIMULATION_ENABLED !== undefined &&
      !['true', 'false'].includes(process.env.SIMULATION_ENABLED.toLowerCase())) {
    throw new Error('SIMULATION_ENABLED must be true or false');
  }
  if (process.env.SIMULATION_INTERVAL_MS !== undefined) {
    const interval = Number(process.env.SIMULATION_INTERVAL_MS);
    if (!Number.isInteger(interval) || interval < 1 || interval > 3000) {
      throw new Error('SIMULATION_INTERVAL_MS must be an integer between 1 and 3000');
    }
  }

  for (const name of ['REDIS_REQUIRED', 'REDIS_TLS']) {
    if (process.env[name] !== undefined &&
        !['true', 'false'].includes(process.env[name].toLowerCase())) {
      throw new Error(`${name} must be true or false`);
    }
  }
  if (process.env.REDIS_FALLBACK_POLICY !== undefined &&
      !['fail_closed', 'local'].includes(process.env.REDIS_FALLBACK_POLICY.toLowerCase())) {
    throw new Error('REDIS_FALLBACK_POLICY must be fail_closed or local');
  }
  const redisConfigured = Boolean(process.env.REDIS_URL?.trim() || process.env.REDIS_HOST?.trim());
  const redisRequired = String(process.env.REDIS_REQUIRED || 'false').toLowerCase() === 'true';
  const redisFallbackPolicy = String(
    process.env.REDIS_FALLBACK_POLICY || 'fail_closed'
  ).toLowerCase();
  if (!redisConfigured && (redisRequired || redisFallbackPolicy === 'fail_closed')) {
    throw new Error(
      'Configure REDIS_URL or REDIS_HOST, or explicitly set REDIS_FALLBACK_POLICY=local for single-instance mode'
    );
  }
  if (process.env.REDIS_URL?.trim()) {
    let redisUrl;
    try {
      redisUrl = new URL(process.env.REDIS_URL);
    } catch (_error) {
      throw new Error('REDIS_URL must be a valid redis or rediss URL');
    }
    if (!['redis:', 'rediss:'].includes(redisUrl.protocol) || !redisUrl.hostname) {
      throw new Error('REDIS_URL must be a valid redis or rediss URL');
    }
  }
  if (process.env.REDIS_PORT?.trim()) {
    const port = Number(process.env.REDIS_PORT);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      throw new Error('REDIS_PORT must be an integer between 1 and 65535');
    }
  }
  if (process.env.REDIS_DB?.trim()) {
    const database = Number(process.env.REDIS_DB);
    if (!Number.isSafeInteger(database) || database < 0) {
      throw new Error('REDIS_DB must be a non-negative integer');
    }
  }

  const mongoRanges = [
    ['MONGO_SERVER_SELECTION_TIMEOUT_MS', 1],
    ['MONGO_SOCKET_TIMEOUT_MS', 0],
    ['MONGO_MAX_POOL_SIZE', 1],
    ['MONGO_MIN_POOL_SIZE', 0]
  ];
  for (const [name, minimum] of mongoRanges) {
    if (process.env[name] !== undefined) {
      const value = Number(process.env[name]);
      if (!Number.isSafeInteger(value) || value < minimum) {
        throw new Error(`${name} must be an integer greater than or equal to ${minimum}`);
      }
    }
  }
  const maxPoolSize = Number(process.env.MONGO_MAX_POOL_SIZE || 20);
  const minPoolSize = Number(process.env.MONGO_MIN_POOL_SIZE || 0);
  if (minPoolSize > maxPoolSize) {
    throw new Error('MONGO_MIN_POOL_SIZE must not exceed MONGO_MAX_POOL_SIZE');
  }
  if (process.env.GEMINI_TIMEOUT_MS !== undefined) {
    const timeout = Number(process.env.GEMINI_TIMEOUT_MS);
    if (!Number.isSafeInteger(timeout) || timeout < 100 || timeout > 60000) {
      throw new Error('GEMINI_TIMEOUT_MS must be an integer between 100 and 60000');
    }
  }
}

module.exports = { validateEnvironment };
