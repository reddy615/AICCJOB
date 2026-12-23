const AppError = require('../utils/AppError');
const { PREDICTION_BUCKETS } = require('../utils/predictionConstants');

function validatePredictionSubmission(req, _res, next) {
  const body = req.body;
  const allowedKeys = ['innings', 'over', 'bucket'];
  if (!body || typeof body !== 'object' || Array.isArray(body) ||
      Object.keys(body).some((key) => !allowedKeys.includes(key)) ||
      Object.keys(body).length !== allowedKeys.length) {
    return next(new AppError('Provide only innings, over, and bucket', 400));
  }
  if (!Number.isSafeInteger(body.innings) || body.innings < 1) {
    return next(new AppError('innings must be a positive integer', 400));
  }
  if (!Number.isSafeInteger(body.over) || body.over < 0) {
    return next(new AppError('over must be a non-negative integer', 400));
  }
  if (!PREDICTION_BUCKETS.includes(body.bucket)) {
    return next(new AppError('bucket must be one of 0-5, 6-10, or 11+', 400));
  }
  next();
}

function validatePaginationQuery(req, _res, next) {
  for (const name of ['page', 'limit']) {
    const value = req.query[name];
    if (value !== undefined &&
        (typeof value !== 'string' || !/^[1-9]\d*$/.test(value) ||
          !Number.isSafeInteger(Number(value)))) {
      return next(new AppError(`${name} must be a positive integer`, 400));
    }
  }
  next();
}

module.exports = { validatePredictionSubmission, validatePaginationQuery };
