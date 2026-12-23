const AppError = require('../utils/AppError');

function requireObjectBody(req, _res, next) {
  if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
    return next(new AppError('Request body must be a JSON object', 400));
  }
  next();
}

function validateSignup(req, _res, next) {
  const { name, email, password } = req.body;
  if (typeof name !== 'string' || name.trim().length < 2 || name.trim().length > 80) {
    return next(new AppError('Name must be between 2 and 80 characters', 400));
  }
  if (typeof email !== 'string' || email.trim().length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
    return next(new AppError('A valid email address is required', 400));
  }
  if (typeof password !== 'string' || password.length < 8 || Buffer.byteLength(password, 'utf8') > 72) {
    return next(new AppError('Password must be at least 8 characters and no more than 72 UTF-8 bytes', 400));
  }
  req.body.name = name.trim();
  req.body.email = email.trim().toLowerCase();
  next();
}

function validateLogin(req, _res, next) {
  const { email, password } = req.body;
  if (typeof email !== 'string' || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim()) ||
      typeof password !== 'string' || password.length === 0 || Buffer.byteLength(password, 'utf8') > 72) {
    return next(new AppError('Email and password are required', 400));
  }
  req.body.email = email.trim().toLowerCase();
  next();
}

module.exports = { requireObjectBody, validateSignup, validateLogin };
