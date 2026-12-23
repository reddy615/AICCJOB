const AppError = require('../utils/AppError');
const { createChatRateLimiter } = require('../services/chatRateLimiter');

const limiter = createChatRateLimiter();

function chatRateLimit(req, res, next) {
  try {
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
