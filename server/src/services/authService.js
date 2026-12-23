const jwt = require('jsonwebtoken');
const User = require('../models/User');
const AppError = require('../utils/AppError');

function publicUser(user) {
  return {
    _id: user._id,
    name: user.name,
    email: user.email,
    role: user.role
  };
}

function createToken(userId) {
  return jwt.sign({ sub: userId.toString() }, process.env.JWT_SECRET, {
    expiresIn: process.env.JWT_EXPIRES_IN || '1d',
    issuer: 'krikbuzz-live'
  });
}

async function signup({ name, email, password }) {
  const user = await User.create({ name, email, password, role: 'fan' });
  return { token: createToken(user._id), user: publicUser(user) };
}

async function login({ email, password }) {
  const user = await User.findOne({ email }).select('+password');
  const valid = user ? await user.comparePassword(password) : false;
  if (!valid) throw new AppError('Invalid email or password', 401);
  return { token: createToken(user._id), user: publicUser(user) };
}

async function getCurrentUser(user) {
  return { user: publicUser(user) };
}

module.exports = { signup, login, getCurrentUser, createToken, publicUser };
