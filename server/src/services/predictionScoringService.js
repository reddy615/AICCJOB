const Prediction = require('../models/Prediction');
const Ball = require('../models/Ball');

const BUCKETS = ['0-5', '6-10', '11+'];

function classifyRuns(actualRuns) {
  if (!Number.isSafeInteger(actualRuns) || actualRuns < 0) {
    throw new TypeError('actualRuns must be a non-negative safe integer');
  }
  if (actualRuns <= 5) return '0-5';
  if (actualRuns <= 10) return '6-10';
  return '11+';
}

function scoreBucket(predictionBucket, actualRuns) {
  const actualBucket = classifyRuns(actualRuns);
  if (!BUCKETS.includes(predictionBucket)) {
    throw new TypeError('predictionBucket is invalid');
  }
  if (predictionBucket === actualBucket) return 10;
  return Math.abs(BUCKETS.indexOf(predictionBucket) - BUCKETS.indexOf(actualBucket)) === 1
    ? 3
    : 0;
}

function predictionScope({ matchId, cycleNumber, inningsNumber, overNumber }) {
  return { matchId, cycleNumber, inningsNumber, overNumber };
}

async function lockOverPredictions(scope, session) {
  return Prediction.updateMany(
    { ...predictionScope(scope), status: 'open' },
    { $set: { status: 'locked' } },
    { session }
  );
}

async function scoreCompletedOver(scope, session) {
  const deliveries = await Ball.find(predictionScope(scope))
    .select('runs')
    .session(session)
    .lean();
  const actualRuns = deliveries.reduce((total, delivery) => total + delivery.runs, 0);
  const eligible = await Prediction.find({
    ...predictionScope(scope),
    status: { $in: ['open', 'locked'] }
  }).select('_id bucket').session(session).lean();

  if (eligible.length) {
    await Prediction.bulkWrite(eligible.map((prediction) => ({
      updateOne: {
        filter: {
          _id: prediction._id,
          status: { $in: ['open', 'locked'] }
        },
        update: {
          $set: {
            status: 'scored',
            actualRuns,
            pointsAwarded: scoreBucket(prediction.bucket, actualRuns)
          }
        }
      }
    })), { session, ordered: true });
  }

  return { actualRuns, scoredCount: eligible.length };
}

module.exports = {
  classifyRuns,
  scoreBucket,
  lockOverPredictions,
  scoreCompletedOver
};
