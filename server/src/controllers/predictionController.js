const predictionService = require('../services/predictionService');
const asyncHandler = require('../utils/asyncHandler');

exports.submit = asyncHandler(async (req, res) => {
  const prediction = await predictionService.submitPrediction({
    matchId: req.params.id,
    userId: req.user._id,
    inningsNumber: req.body.innings,
    overNumber: req.body.over,
    bucket: req.body.bucket
  });
  res.status(201).json({
    success: true,
    prediction: {
      matchId: prediction.matchId,
      cycleNumber: prediction.cycleNumber,
      inningsNumber: prediction.inningsNumber,
      overNumber: prediction.overNumber,
      bucket: prediction.bucket,
      status: prediction.status
    }
  });
});

exports.getMine = asyncHandler(async (req, res) => {
  res.status(200).json(await predictionService.getPredictionHistory({
    matchId: req.params.id,
    userId: req.user._id,
    query: req.query
  }));
});
