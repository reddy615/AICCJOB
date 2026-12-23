const matchService = require('../services/matchService');
const asyncHandler = require('../utils/asyncHandler');

exports.listMatches = asyncHandler(async (_req, res) => {
  res.status(200).json(await matchService.listMatches());
});

exports.getMatch = asyncHandler(async (req, res) => {
  res.status(200).json(await matchService.getMatchDetails(req.params.id));
});

