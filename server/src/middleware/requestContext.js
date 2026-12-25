const { randomUUID } = require('node:crypto');

module.exports = function requestContext(req, res, next) {
  const requestId = randomUUID();
  req.id = requestId;
  res.setHeader('X-Request-ID', requestId);
  next();
};
