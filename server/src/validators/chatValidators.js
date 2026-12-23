const AppError = require('../utils/AppError');
const { MAX_PAGE_SIZE } = require('../services/chatService');

function validateChatSubmission(req, _res, next) {
  const body = req.body;
  if (!body || typeof body !== 'object' || Array.isArray(body) ||
      Object.keys(body).length !== 1 || !Object.hasOwn(body, 'text')) {
    return next(new AppError('Provide only a text field', 400));
  }
  if (typeof body.text !== 'string') {
    return next(new AppError('text must be a string', 400));
  }

  const text = body.text.trim();
  if (!text) return next(new AppError('Message cannot be empty', 400));
  if (text.length > 500) {
    return next(new AppError('Message cannot exceed 500 characters', 400));
  }
  req.body.text = text;
  return next();
}

function validateChatHistoryQuery(req, _res, next) {
  const allowedKeys = ['limit', 'before'];
  if (Object.keys(req.query).some((key) => !allowedKeys.includes(key))) {
    return next(new AppError('Only limit and before are supported', 400));
  }

  const { limit, before } = req.query;
  if (limit !== undefined &&
      (!/^[1-9]\d*$/.test(limit) || !Number.isSafeInteger(Number(limit)) ||
        Number(limit) > MAX_PAGE_SIZE)) {
    return next(new AppError(`limit must be an integer between 1 and ${MAX_PAGE_SIZE}`, 400));
  }
  if (before !== undefined &&
      (typeof before !== 'string' || before.length > 256 ||
        !/^[A-Za-z0-9_-]+$/.test(before))) {
    return next(new AppError('Invalid chat cursor', 400));
  }
  req.chatPagination = {
    limit: limit === undefined ? undefined : Number(limit),
    before
  };
  return next();
}

module.exports = { validateChatSubmission, validateChatHistoryQuery };
