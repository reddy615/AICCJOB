const mongoose = require('mongoose');
const { PREDICTION_BUCKETS } = require('../utils/predictionConstants');

const PREDICTION_STATUSES = ['open', 'locked', 'scored'];

const predictionSchema = new mongoose.Schema({
  matchId: { type: String, required: true, trim: true },
  cycleNumber: { type: Number, required: true, min: 1, default: 1 },
  inningsNumber: { type: Number, required: true, min: 1, validate: Number.isInteger },
  overNumber: { type: Number, required: true, min: 0, validate: Number.isInteger },
  userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  bucket: { type: String, enum: PREDICTION_BUCKETS, required: true },
  status: { type: String, enum: PREDICTION_STATUSES, default: 'open', required: true },
  actualRuns: {
    type: Number,
    validate: (value) => value === null || (Number.isInteger(value) && value >= 0),
    default: null
  },
  pointsAwarded: { type: Number, min: 0, validate: Number.isInteger, default: 0 }
}, { timestamps: true });

predictionSchema.index(
  { matchId: 1, cycleNumber: 1, inningsNumber: 1, overNumber: 1, userId: 1 },
  { unique: true }
);
predictionSchema.index({ matchId: 1, cycleNumber: 1, inningsNumber: 1 });
predictionSchema.index({ matchId: 1, cycleNumber: 1, inningsNumber: 1, overNumber: 1 });
predictionSchema.index({ userId: 1, matchId: 1 });
predictionSchema.index({ status: 1 });

predictionSchema.statics.PREDICTION_BUCKETS = PREDICTION_BUCKETS;

module.exports = mongoose.models.Prediction || mongoose.model('Prediction', predictionSchema);
