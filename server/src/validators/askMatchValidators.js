const AppError = require('../utils/AppError');
const { MAX_QUESTION_LENGTH } = require('../services/askMatchService');
const { MAX_PAGE_SIZE } = require('../services/commentaryService');

function validateAskQuestion(req, _res, next) {
  const body = req.body;
  if (!body || typeof body !== 'object' || Array.isArray(body) ||
      Object.keys(body).length !== 1 || !Object.hasOwn(body, 'question')) {
    return next(new AppError('Provide only a question field', 400));
  }
  if (typeof body.question !== 'string' || !body.question.trim()) {
    return next(new AppError('Question cannot be empty', 400));
  }
  if (body.question.trim().length > MAX_QUESTION_LENGTH) {
    return next(new AppError(
      `Question cannot exceed ${MAX_QUESTION_LENGTH} characters`,
      400
    ));
  }
  req.body.question = body.question.trim();
  return next();
}

function validateCommentaryHistoryQuery(req, _res, next) {
  const allowedKeys = ['limit', 'before'];
  if (Object.keys(req.query).some((key) => !allowedKeys.includes(key))) {
    return next(new AppError('Only limit and before are supported', 400));
  }

  const { limit, before } = req.query;
  if (limit !== undefined &&
      (!/^[1-9]\d*$/.test(limit) || !Number.isSafeInteger(Number(limit)) ||
        Number(limit) > MAX_PAGE_SIZE)) {
    return next(new AppError(
      `limit must be an integer between 1 and ${MAX_PAGE_SIZE}`,
      400
    ));
  }
  if (before !== undefined &&
      (!/^[1-9]\d*$/.test(before) || !Number.isSafeInteger(Number(before)))) {
    return next(new AppError('before must be a positive safe integer', 400));
  }
  req.commentaryPagination = {
    limit: limit === undefined ? undefined : Number(limit),
    before: before === undefined ? undefined : Number(before)
  };
  return next();
}

module.exports = { validateAskQuestion, validateCommentaryHistoryQuery };
