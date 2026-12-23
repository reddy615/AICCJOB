const matchService = require('../services/matchService');
const asyncHandler = require('../utils/asyncHandler');

exports.getHistory = asyncHandler(async (req, res) => {
  res.status(200).json(await matchService.getBallHistory(req.params.id, req.query));
});
