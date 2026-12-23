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
  const redisReady = !redisRequired
    ? (!redis.configured || redis.status === 'ready')
    : redis.status === 'ready';
  const ready = mongoReady && (redisRequired ? redisReady : true);
  res.status(ready ? 200 : 503).json({
    status: ready ? 'ready' : 'not_ready',
    dependencies: {
      mongodb: mongoReady ? 'ready' : 'unavailable',
      redis: !redis.configured
        ? 'disabled'
        : redis.status === 'ready'
          ? 'ready'
          : redis.status
    }
  });
});

module.exports = router;
