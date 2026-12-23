const authService = require('../services/authService');
const asyncHandler = require('../utils/asyncHandler');

exports.signup = asyncHandler(async (req, res) => {
  const result = await authService.signup(req.body);
  res.status(201).json(result);
});

exports.login = asyncHandler(async (req, res) => {
  const result = await authService.login(req.body);
  res.status(200).json(result);
});

exports.me = asyncHandler(async (req, res) => {
  res.status(200).json(await authService.getCurrentUser(req.user));
});
