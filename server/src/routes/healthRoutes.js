const express = require('express');
const mongoose = require('mongoose');
const { getRedisStatus } = require('../config/redis');
const router = express.Router();

router.get('/health', (_req, res) => {
  res.status(200).json({ status: 'ok' });
});

router.get('/ready', (_req, res) => {
  const mongoReady = mongoose.connection.readyState === 1;
  const redis = getRedisStatus();
  const redisRequired = redis.required;
  const redisConnected = redis.configured && redis.ready;
  const localFallbackAllowed = !redisRequired && redis.fallbackPolicy === 'local';
  const redisReady = redisConnected || localFallbackAllowed;
  const ready = mongoReady && redisReady;
  res.status(ready ? 200 : 503).json({
    status: ready ? 'ready' : 'not_ready',
    dependencies: {
      mongodb: mongoReady ? 'ready' : 'unavailable',
      redis: !redis.configured
        ? localFallbackAllowed
          ? 'local_fallback'
          : 'disabled'
        : redisConnected
          ? 'ready'
          : localFallbackAllowed
            ? 'local_fallback'
            : redis.status,
      distributedProtections: redisConnected ? 'available' : 'unavailable'
    }
  });
});

module.exports = router;
