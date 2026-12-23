const AppError = require('../utils/AppError');

module.exports = (req, _res, next) => {
  if (!/^[a-zA-Z0-9_-]{1,64}$/.test(req.params.id || '')) {
    return next(new AppError('Invalid match ID', 400));
  }
  next();
};
