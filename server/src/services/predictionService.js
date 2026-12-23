const mongoose = require('mongoose');
const Match = require('../models/Match');
const Innings = require('../models/Innings');
const Ball = require('../models/Ball');
const Prediction = require('../models/Prediction');
const AppError = require('../utils/AppError');

async function submitPrediction({ matchId, userId, inningsNumber, overNumber, bucket }) {
  const session = await mongoose.startSession();
  let createdPrediction;
  try {
    await session.withTransaction(async () => {
      const match = await Match.findOne({ matchId }).session(session);
      if (!match) throw new AppError('Match not found', 404);
      if (match.status !== 'live' || match.currentInnings !== inningsNumber) {
        throw new AppError('The requested innings is not the active innings', 409);
      }

      const innings = await Innings.findOne({
        matchId,
        cycleNumber: match.cycleNumber,
        inningsNumber
      }).session(session);
      if (!innings || innings.status !== 'live') {
        throw new AppError('Predictions are unavailable for a completed innings', 409);
      }

      const nextOver = Math.floor(innings.legalBalls / 6);
      if (overNumber >= match.totalOvers) {
        throw new AppError('over is outside this match innings', 400);
      }
      if (overNumber < nextOver) {
        throw new AppError('Predictions are locked for this over', 409);
      }
      if (overNumber > nextOver) {
        throw new AppError('Predictions can only be submitted for the next over', 400);
      }

      const overHasStarted = await Ball.exists({
        matchId,
        cycleNumber: match.cycleNumber,
        inningsNumber,
        overNumber
      }).session(session);
      if (overHasStarted) {
        throw new AppError('Predictions are locked for this over', 409);
      }

      const revision = await Match.updateOne(
        {
          matchId,
          cycleNumber: match.cycleNumber,
          currentInnings: match.currentInnings,
          status: 'live'
        },
        { $inc: { predictionRevision: 1 } },
        { session }
      );
      if (revision.matchedCount !== 1) throw new AppError('Match state changed; retry prediction', 409);

      [createdPrediction] = await Prediction.create([{
        matchId,
        cycleNumber: match.cycleNumber,
        inningsNumber,
        overNumber,
        userId,
        bucket,
        status: 'open'
      }], { session });
    });
  } catch (error) {
    if (error.code === 11000) {
      throw new AppError('A prediction has already been submitted for this over', 409);
    }
    throw error;
  } finally {
    await session.endSession();
  }

  return createdPrediction;
}

function parsePagination(query) {
  const parse = (value, name, fallback, max) => {
    if (value === undefined) return fallback;
    if (typeof value !== 'string' || !/^[1-9]\d*$/.test(value) ||
        !Number.isSafeInteger(Number(value)) || Number(value) > max) {
      throw new AppError(`${name} must be an integer between 1 and ${max}`, 400);
    }
    return Number(value);
  };
  return {
    page: parse(query.page, 'page', 1, 1000000),
    limit: parse(query.limit, 'limit', 20, 100)
  };
}

async function getPredictionHistory({ matchId, userId, query }) {
  if (!await Match.exists({ matchId })) throw new AppError('Match not found', 404);
  const { page, limit } = parsePagination(query);
  const filter = { matchId, userId };
  const [predictions, total] = await Promise.all([
    Prediction.find(filter)
      .select('cycleNumber inningsNumber overNumber bucket status actualRuns pointsAwarded createdAt')
      .sort({ cycleNumber: -1, inningsNumber: -1, overNumber: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .lean(),
    Prediction.countDocuments(filter)
  ]);
  return {
    matchId,
    predictions: predictions.map((prediction) => ({
      cycleNumber: prediction.cycleNumber,
      inningsNumber: prediction.inningsNumber,
      overNumber: prediction.overNumber,
      bucket: prediction.bucket,
      status: prediction.status,
      actualRuns: prediction.actualRuns,
      pointsAwarded: prediction.pointsAwarded,
      submittedAt: prediction.createdAt
    })),
    pagination: { page, limit, total, totalPages: Math.ceil(total / limit) }
  };
}

module.exports = { submitPrediction, getPredictionHistory, parsePagination };
