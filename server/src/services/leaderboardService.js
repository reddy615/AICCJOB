const Match = require('../models/Match');
const Prediction = require('../models/Prediction');
const User = require('../models/User');
const AppError = require('../utils/AppError');
const { parsePagination } = require('./predictionService');

async function getMatchLeaderboard(matchId, query) {
  if (!await Match.exists({ matchId })) throw new AppError('Match not found', 404);
  const { page, limit } = parsePagination(query);
  const [result = { entries: [], total: [] }] = await Prediction.aggregate([
    { $match: { matchId } },
    {
      $group: {
        _id: '$userId',
        totalPoints: { $sum: '$pointsAwarded' },
        correctPredictions: {
          $sum: {
            $cond: [
              { $and: [{ $eq: ['$status', 'scored'] }, { $eq: ['$pointsAwarded', 10] }] },
              1,
              0
            ]
          }
        },
        totalPredictions: { $sum: 1 }
      }
    },
    {
      $lookup: {
        from: User.collection.name,
        localField: '_id',
        foreignField: '_id',
        as: 'user'
      }
    },
    { $unwind: '$user' },
    {
      $project: {
        _id: 0,
        userId: { $toString: '$_id' },
        name: '$user.name',
        totalPoints: 1,
        correctPredictions: 1,
        totalPredictions: 1
      }
    },
    { $sort: { totalPoints: -1, correctPredictions: -1, totalPredictions: -1, name: 1, userId: 1 } },
    {
      $facet: {
        entries: [{ $skip: (page - 1) * limit }, { $limit: limit }],
        total: [{ $count: 'count' }]
      }
    }
  ]).exec();

  const total = result.total[0]?.count || 0;
  return {
    matchId,
    leaderboard: result.entries.map((entry, index) => ({
      rank: ((page - 1) * limit) + index + 1,
      userId: entry.userId,
      name: entry.name,
      totalPoints: entry.totalPoints,
      correctPredictions: entry.correctPredictions,
      totalPredictions: entry.totalPredictions
    })),
    pagination: { page, limit, total, totalPages: Math.ceil(total / limit) }
  };
}

module.exports = { getMatchLeaderboard };
