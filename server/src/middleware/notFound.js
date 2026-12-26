const AppError = require('../utils/AppError');

module.exports = (req, _res, next) => {
  next(new AppError(`Route not found: ${req.method} ${req.baseUrl}${req.path}`, 404));
};
