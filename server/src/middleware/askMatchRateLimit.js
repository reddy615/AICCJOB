const { createChatRateLimiter } = require('../services/chatRateLimiter');

const limiter = createChatRateLimiter({
  maxMessages: 5,
  windowMs: 10_000,
  errorMessage: 'Ask the Match rate limit exceeded; wait before asking again'
});

module.exports = limiter.middleware;
