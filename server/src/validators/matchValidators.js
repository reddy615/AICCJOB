const AppError = require('../utils/AppError');

function validateBallHistoryQuery(req, _res, next) {
  const { since, before, limit } = req.query;
  for (const [name, value] of Object.entries({ since, before, limit })) {
    if (value !== undefined &&
        (typeof value !== 'string' || !/^(0|[1-9]\d*)$/.test(value) ||
          !Number.isSafeInteger(Number(value)))) {
      return next(new AppError(`${name} must be a non-negative safe integer`, 400));
    }
  }
  next();
}

function rejectSimulationInput(req, _res, next) {
  const body = req.body;
  const contentType = req.get('content-type');
  const isJson = !contentType || /^application\/json(?:\s*;|$)/i.test(contentType);
  const hasUnparsedBody = Number(req.get('content-length') || 0) > 0 ||
    Boolean(req.get('transfer-encoding'));
  if ((!isJson && (body !== undefined || hasUnparsedBody)) ||
      (body === undefined && hasUnparsedBody) ||
      (body !== undefined &&
        (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).length))) {
    return next(new AppError('Simulation input is not accepted; delivery outcomes are server-generated', 400));
  }
  next();
}

module.exports = { validateBallHistoryQuery, rejectSimulationInput };
