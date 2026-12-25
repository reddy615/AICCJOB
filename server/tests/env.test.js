const { validateEnvironment } = require('../src/config/env');

const environmentKeys = [
  'MONGO_URI',
  'JWT_SECRET',
  'JWT_EXPIRES_IN',
  'PORT',
  'SIMULATION_ENABLED',
  'SIMULATION_INTERVAL_MS',
  'REDIS_URL',
  'REDIS_HOST',
  'REDIS_PORT',
  'REDIS_DB',
  'REDIS_REQUIRED',
  'REDIS_TLS',
  'REDIS_FALLBACK_POLICY',
  'MONGO_SERVER_SELECTION_TIMEOUT_MS',
  'MONGO_SOCKET_TIMEOUT_MS',
  'MONGO_MAX_POOL_SIZE',
  'MONGO_MIN_POOL_SIZE',
  'GEMINI_TIMEOUT_MS'
];
const originalEnvironment = Object.fromEntries(
  environmentKeys.map((key) => [key, process.env[key]])
);

beforeEach(() => {
  for (const key of environmentKeys) delete process.env[key];
  process.env.MONGO_URI = 'mongodb://localhost/krikbuzz';
  process.env.JWT_SECRET = 'environment-test-secret-with-at-least-32-chars';
  process.env.REDIS_FALLBACK_POLICY = 'local';
});

afterAll(() => {
  for (const key of environmentKeys) {
    if (originalEnvironment[key] === undefined) delete process.env[key];
    else process.env[key] = originalEnvironment[key];
  }
});

describe('environment validation', () => {
  test('accepts documented defaults and valid local configurations with simulation disabled', () => {
    process.env.SIMULATION_ENABLED = 'false';
    process.env.REDIS_FALLBACK_POLICY = 'local';
    process.env.MONGO_SERVER_SELECTION_TIMEOUT_MS = '10000';
    process.env.MONGO_SOCKET_TIMEOUT_MS = '45000';
    process.env.GEMINI_TIMEOUT_MS = '8000';
    process.env.JWT_EXPIRES_IN = '1d';
    expect(() => validateEnvironment()).not.toThrow();
  });

  test.each([
    ['unconfigured fail_closed, not required', false, 'fail_closed', false],
    ['unconfigured fail_closed, required', false, 'fail_closed', false, true],
    ['unconfigured local, not required', false, 'local', true],
    ['unconfigured local, required', false, 'local', false, true],
    ['configured fail_closed, not required', true, 'fail_closed', true],
    ['configured fail_closed, required', true, 'fail_closed', true, true],
    ['configured local, not required', true, 'local', true],
    ['configured local, required', true, 'local', true, true]
  ])('validates Redis configuration combination: %s', (
    _label, configured, fallbackPolicy, expectedValid, required = false
  ) => {
    if (configured) process.env.REDIS_URL = 'redis://localhost:6379';
    process.env.REDIS_FALLBACK_POLICY = fallbackPolicy;
    process.env.REDIS_REQUIRED = String(required);
    if (expectedValid) {
      expect(() => validateEnvironment()).not.toThrow();
    } else {
      expect(() => validateEnvironment()).toThrow(/REDIS_URL or REDIS_HOST/);
    }
  });

  test('treats empty optional Redis URL and host placeholders as unconfigured', () => {
    process.env.REDIS_URL = '';
    process.env.REDIS_HOST = '';
    expect(() => validateEnvironment()).not.toThrow();
  });

  test.each([
    ['Redis URL', 'REDIS_URL', 'http://redis.example.com', /REDIS_URL/],
    ['Redis port', 'REDIS_PORT', '65536', /REDIS_PORT/],
    ['Redis database', 'REDIS_DB', '-1', /REDIS_DB/],
    ['Redis required flag', 'REDIS_REQUIRED', 'yes', /REDIS_REQUIRED/],
    ['Redis fallback policy', 'REDIS_FALLBACK_POLICY', 'silent', /REDIS_FALLBACK_POLICY/],
    ['Mongo selection timeout', 'MONGO_SERVER_SELECTION_TIMEOUT_MS', '0', /MONGO_SERVER_SELECTION_TIMEOUT_MS/],
    ['Mongo socket timeout', 'MONGO_SOCKET_TIMEOUT_MS', '-1', /MONGO_SOCKET_TIMEOUT_MS/],
    ['Mongo pool size', 'MONGO_MAX_POOL_SIZE', '0', /MONGO_MAX_POOL_SIZE/],
    ['Gemini timeout', 'GEMINI_TIMEOUT_MS', '99', /GEMINI_TIMEOUT_MS/],
    ['JWT expiry', 'JWT_EXPIRES_IN', 'not-a-duration', /JWT_EXPIRES_IN/],
    ['Simulator interval', 'SIMULATION_INTERVAL_MS', '3001', /SIMULATION_INTERVAL_MS/]
  ])('rejects an invalid %s even when simulation is disabled', (_label, name, value, message) => {
    process.env.SIMULATION_ENABLED = 'false';
    process.env[name] = value;
    expect(() => validateEnvironment()).toThrow(message);
  });

  test('rejects minimum Mongo pool size above maximum', () => {
    process.env.MONGO_MAX_POOL_SIZE = '3';
    process.env.MONGO_MIN_POOL_SIZE = '4';
    expect(() => validateEnvironment()).toThrow(/MONGO_MIN_POOL_SIZE/);
  });
});
