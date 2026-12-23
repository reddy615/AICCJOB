const { simulateOneDelivery } = require('../services/ballSimulatorService');
const asyncHandler = require('../utils/asyncHandler');

exports.simulate = asyncHandler(async (req, res) => {
  const ball = await simulateOneDelivery(req.params.id);
  res.status(201).json({
    ball: {
      seq: ball.seq,
      inningsNumber: ball.inningsNumber,
      cycleNumber: ball.cycleNumber,
      overNumber: ball.overNumber,
      ballInOver: ball.ballInOver,
      batter: ball.batter,
      bowler: ball.bowler,
      runs: ball.runs,
      batsmanRuns: ball.batsmanRuns,
      extras: ball.extras,
      wides: ball.wides ?? 0,
      noBalls: ball.noBalls ?? 0,
      byes: ball.byes ?? 0,
      legByes: ball.legByes ?? 0,
      penaltyRuns: ball.penaltyRuns,
      completedRuns: ball.completedRuns,
      extraType: ball.extraType,
      isLegal: ball.isLegal,
      isWicket: ball.isWicket,
      wicketType: ball.wicketType,
      dismissedPlayer: ball.dismissedPlayer,
      commentary: ball.commentary,
      createdAt: ball.createdAt
    }
  });
});
