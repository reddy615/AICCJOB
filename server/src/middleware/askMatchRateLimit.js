const { createChatRateLimiter } = require('../services/chatRateLimiter');
const { consumeRollingLimit, getRedisStatus } = require('../config/redis');
const AppError = require('../utils/AppError');

const limiter = createChatRateLimiter({
  maxMessages: 5,
  windowMs: 10_000,
  errorMessage: 'Ask the Match rate limit exceeded; wait before asking again'
});

async function askMatchRateLimit(req, res, next) {
  try {
    const redis = getRedisStatus();
    if (redis.configured) {
      const result = await consumeRollingLimit('ask', req.user?._id, 5, 10_000);
      if (result) {
        if (!result.allowed) {
          res.set('Retry-After', String(result.retryAfterSeconds));
          return next(new AppError('Ask the Match rate limit exceeded; wait before asking again', 429));
        }
        return next();
      }
      if (redis.fallbackPolicy === 'fail_closed') {
        return next(new AppError('Ask the Match rate limiting is temporarily unavailable', 503));
      }
      if (redis.fallbackPolicy !== 'local') {
        return next(new AppError('Ask the Match rate limiting policy is invalid', 500));
      }
    }
    return limiter.middleware(req, res, next);
  } catch (error) {
    return next(error);
  }
}

module.exports = askMatchRateLimit;
