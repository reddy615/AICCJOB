const AppError = require('../utils/AppError');

function createChatRateLimiter({
  maxMessages = 5,
  windowMs = 10_000,
  cleanupIntervalMs = 1_000,
  now = Date.now,
  errorMessage = 'Chat rate limit exceeded; wait before sending again'
} = {}) {
  const timestampsByUser = new Map();

  function removeExpiredTimestamps(cutoff) {
    for (const [userId, timestamps] of timestampsByUser) {
      let firstValidIndex = 0;
      while (firstValidIndex < timestamps.length && timestamps[firstValidIndex] <= cutoff) {
        firstValidIndex += 1;
      }
      if (firstValidIndex === timestamps.length) {
        timestampsByUser.delete(userId);
      } else if (firstValidIndex > 0) {
        timestampsByUser.set(userId, timestamps.slice(firstValidIndex));
      }
    }
  }

  const cleanupTimer = setInterval(
    () => removeExpiredTimestamps(now() - windowMs),
    cleanupIntervalMs
  );
  cleanupTimer.unref?.();

  function consume(userId) {
    const key = String(userId);
    if (!key || key === 'undefined' || key === 'null') {
      throw new AppError('Authentication required', 401);
    }

    const currentTime = now();
    const cutoff = currentTime - windowMs;
    const timestamps = timestampsByUser.get(key) || [];
    while (timestamps.length && timestamps[0] <= cutoff) timestamps.shift();

    if (timestamps.length >= maxMessages) {
      return {
        allowed: false,
        retryAfterSeconds: Math.max(
          1,
          Math.ceil((timestamps[0] + windowMs - currentTime) / 1000)
        )
      };
    }

    timestamps.push(currentTime);
    timestampsByUser.set(key, timestamps);
    return { allowed: true, retryAfterSeconds: 0 };
  }

  function middleware(req, res, next) {
    try {
      const result = consume(req.user?._id);
      if (!result.allowed) {
        res.set('Retry-After', String(result.retryAfterSeconds));
        return next(new AppError(errorMessage, 429));
      }
      return next();
    } catch (error) {
      return next(error);
    }
  }

  function close() {
    clearInterval(cleanupTimer);
    timestampsByUser.clear();
  }

  return { middleware, consume, close };
}

module.exports = { createChatRateLimiter };
