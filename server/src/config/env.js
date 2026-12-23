const REQUIRED_ENV = ['MONGO_URI', 'JWT_SECRET'];

function validateEnvironment() {
  const missing = REQUIRED_ENV.filter((key) => !process.env[key]?.trim());
  if (missing.length) {
    throw new Error(`Missing required environment variables: ${missing.join(', ')}`);
  }
  if (process.env.JWT_SECRET.length < 32) {
    throw new Error('JWT_SECRET must be at least 32 characters long');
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
    for (const name of [
      'MONGO_SERVER_SELECTION_TIMEOUT_MS',
      'MONGO_SOCKET_TIMEOUT_MS',
      'MONGO_MAX_POOL_SIZE',
      'MONGO_MIN_POOL_SIZE'
    ]) {
      if (process.env[name] !== undefined) {
        const value = Number(process.env[name]);
        if (!Number.isSafeInteger(value) || value < 0) {
          throw new Error(`${name} must be a non-negative integer`);
        }
      }
    }
    if (process.env.REDIS_REQUIRED !== undefined &&
        !['true', 'false'].includes(process.env.REDIS_REQUIRED.toLowerCase())) {
      throw new Error('REDIS_REQUIRED must be true or false');
    }
    if (process.env.REDIS_FALLBACK_POLICY !== undefined &&
        !['fail_closed', 'local'].includes(process.env.REDIS_FALLBACK_POLICY.toLowerCase())) {
      throw new Error('REDIS_FALLBACK_POLICY must be fail_closed or local');
    }
    if (process.env.GEMINI_TIMEOUT_MS !== undefined) {
      const timeout = Number(process.env.GEMINI_TIMEOUT_MS);
      if (!Number.isSafeInteger(timeout) || timeout < 100 || timeout > 60000) {
        throw new Error('GEMINI_TIMEOUT_MS must be an integer between 100 and 60000');
      }
    }
  }
}

module.exports = { validateEnvironment };
