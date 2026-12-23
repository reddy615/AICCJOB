const leaderboardService = require('../services/leaderboardService');
const asyncHandler = require('../utils/asyncHandler');

exports.getMatchLeaderboard = asyncHandler(async (req, res) => {
  res.status(200).json(await leaderboardService.getMatchLeaderboard(
    req.params.id,
    req.query
  ));
});
