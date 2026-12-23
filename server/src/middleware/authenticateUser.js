const jwt = require('jsonwebtoken');
const User = require('../models/User');
const AppError = require('../utils/AppError');
const asyncHandler = require('../utils/asyncHandler');

module.exports = asyncHandler(async (req, _res, next) => {
  const authorization = req.get('authorization');
  if (!authorization || !authorization.startsWith('Bearer ')) {
    throw new AppError('Authentication required', 401);
  }

  let payload;
  try {
    payload = jwt.verify(authorization.slice(7), process.env.JWT_SECRET, {
      issuer: 'krikbuzz-live'
    });
  } catch (_error) {
    throw new AppError('Invalid or expired authentication token', 401);
  }

  if (typeof payload.sub !== 'string') {
    throw new AppError('Invalid or expired authentication token', 401);
  }
  const user = await User.findById(payload.sub);
  if (!user) throw new AppError('Invalid or expired authentication token', 401);
  req.user = user;
  next();
});
