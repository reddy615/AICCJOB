const AppError = require('../utils/AppError');
const { createChatRateLimiter } = require('../services/chatRateLimiter');
const { consumeRollingLimit, getRedisStatus } = require('../config/redis');

const limiter = createChatRateLimiter();

async function chatRateLimit(req, res, next) {
  try {
    const redis = getRedisStatus();
    if (redis.configured) {
      const result = await consumeRollingLimit('chat', req.user?._id, 5, 10_000);
      if (result) {
        if (!result.allowed) {
          res.set('Retry-After', String(result.retryAfterSeconds));
          return next(new AppError('Chat rate limit exceeded; wait before sending again', 429));
        }
        return next();
      }
      if (redis.fallbackPolicy === 'fail_closed') {
        return next(new AppError('Chat rate limiting is temporarily unavailable', 503));
      }
      if (redis.fallbackPolicy !== 'local') {
        return next(new AppError('Chat rate limiting policy is invalid', 500));
      }
    }
    const result = limiter.consume(req.user?._id);
    if (!result.allowed) {
      res.set('Retry-After', String(result.retryAfterSeconds));
      return next(new AppError('Chat rate limit exceeded; wait before sending again', 429));
    }
    return next();
  } catch (error) {
    return next(error);
  }
}

module.exports = chatRateLimit;
