const request = require('supertest');
const mongoose = require('mongoose');

let mockRedisStatus;

jest.mock('../src/config/redis', () => ({
  getRedisStatus: () => mockRedisStatus
}));

const app = require('../src/app');

describe('health and readiness policy', () => {
  const originalReadyState = mongoose.connection.readyState;

  beforeEach(() => {
    mongoose.connection.readyState = 1;
    mockRedisStatus = {
      configured: false,
      required: false,
      status: 'disabled',
      ready: false,
      fallbackPolicy: 'fail_closed'
    };
  });

  afterAll(() => {
    mongoose.connection.readyState = originalReadyState;
  });

  test('health remains liveness-only when MongoDB and Redis are unavailable', async () => {
    mongoose.connection.readyState = 0;
    mockRedisStatus = { ...mockRedisStatus, configured: true, status: 'unavailable' };
    await request(app).get('/api/health').expect(200, { status: 'ok' });
  });

  test('fail-closed readiness requires Redis even when Redis is unconfigured', async () => {
    await request(app).get('/api/ready').expect(503, {
      status: 'not_ready',
      dependencies: {
        mongodb: 'ready',
        redis: 'disabled',
        distributedProtections: 'unavailable'
      }
    });
    mockRedisStatus.fallbackPolicy = 'local';
    await request(app).get('/api/ready').expect(200, {
      status: 'ready',
      dependencies: {
        mongodb: 'ready',
        redis: 'local_fallback',
        distributedProtections: 'unavailable'
      }
    });
    mongoose.connection.readyState = 0;
    await request(app).get('/api/ready').expect(503);
  });

  test.each([
    ['required Redis', { configured: true, required: true, ready: false, fallbackPolicy: 'local' }],
    ['required but unconfigured Redis', { configured: false, required: true, ready: false, fallbackPolicy: 'local' }],
    ['fail-closed Redis', { configured: true, required: false, ready: false, fallbackPolicy: 'fail_closed' }],
    ['status-ready but disconnected Redis', { configured: true, required: false, ready: false, status: 'ready', fallbackPolicy: 'fail_closed' }]
  ])('requires available Redis for %s', async (_label, options) => {
    mockRedisStatus = { ...mockRedisStatus, ...options, status: 'unavailable' };
    await request(app).get('/api/ready').expect(503);
  });

  test('reports degraded but ready when non-required Redis uses explicit local fallback', async () => {
    mockRedisStatus = {
      configured: true,
      required: false,
      status: 'unavailable',
      ready: false,
      fallbackPolicy: 'local'
    };
    await request(app).get('/api/ready').expect(200, {
      status: 'ready',
      dependencies: {
        mongodb: 'ready',
        redis: 'local_fallback',
        distributedProtections: 'unavailable'
      }
    });
  });

  test('reports distributed protections available only when Redis is ready', async () => {
    mockRedisStatus = { ...mockRedisStatus, configured: true, status: 'ready', ready: true };
    await request(app).get('/api/ready').expect(200, {
      status: 'ready',
      dependencies: {
        mongodb: 'ready',
        redis: 'ready',
        distributedProtections: 'available'
      }
    });
  });
});
