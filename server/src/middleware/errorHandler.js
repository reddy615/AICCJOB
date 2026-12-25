const { safeErrorDiagnostics } = require('../utils/safeErrorDiagnostics');

module.exports = (error, req, res, _next) => {
  let statusCode = error.statusCode || 500;
  let message = statusCode === 500 ? 'Internal server error' : error.message;

  if (error.code === 11000) {
    statusCode = 409;
    message = 'An account with this email already exists';
  } else if (error.name === 'ValidationError') {
    statusCode = 400;
    message = Object.values(error.errors).map((item) => item.message).join(', ');
  } else if (error.type === 'entity.too.large') {
    statusCode = 413;
    message = 'Request body is too large';
  } else if (error.type === 'entity.parse.failed') {
    statusCode = 400;
    message = 'Request body contains invalid JSON';
  }

  if (statusCode === 500) {
    console.error(JSON.stringify(safeErrorDiagnostics(error, {
      event: 'http_unexpected_error',
      requestId: req?.id,
      route: req?.route?.path || req?.originalUrl?.split('?')[0],
      method: req?.method
    })));
  }
  res.status(statusCode).json({ error: { message } });
};
