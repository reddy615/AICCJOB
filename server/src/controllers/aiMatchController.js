const asyncHandler = require('../utils/asyncHandler');
const { askMatch } = require('../services/askMatchService');
const { getCommentaryHistory } = require('../services/commentaryService');
const Match = require('../models/Match');
const AppError = require('../utils/AppError');
const { createRequestCancellation } = require('../utils/requestCancellation');

exports.ask = asyncHandler(async (req, res) => {
  const cancellation = createRequestCancellation(req, res);
  try {
    const result = await askMatch({
      matchId: req.params.id,
      question: req.body.question,
      match: req.match,
      signal: cancellation.signal
    });
    res.status(200).json(result);
  } finally {
    cancellation.cleanup();
  }
});

exports.getCommentary = asyncHandler(async (req, res) => {
  const result = await getCommentaryHistory({
    matchId: req.params.id,
    ...req.commentaryPagination
  });
  res.status(200).json(result);
});

exports.ensureMatchExists = asyncHandler(async (req, _res, next) => {
  const match = await Match.findOne({ matchId: req.params.id }).lean();
  if (!match) {
    throw new AppError('Match not found', 404);
  }
  req.match = match;
  next();
});
