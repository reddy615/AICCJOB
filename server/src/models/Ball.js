const mongoose = require('mongoose');

const scorecardSchema = new mongoose.Schema({
  runs: { type: Number, required: true, min: 0 },
  wickets: { type: Number, required: true, min: 0, max: 10 },
  overs: { type: String, required: true },
  runRate: { type: Number, required: true, min: 0 }
}, { _id: false });

const ballSchema = new mongoose.Schema({
  matchId: { type: String, required: true },
  inningsId: { type: mongoose.Schema.Types.ObjectId, ref: 'Innings', required: true },
  inningsNumber: { type: Number, required: true, min: 1 },
  cycleNumber: { type: Number, required: true, min: 1, default: 1 },
  seq: { type: Number, required: true, min: 1, validate: Number.isInteger },
  overNumber: { type: Number, required: true, min: 0, validate: Number.isInteger },
  ballInOver: { type: Number, required: true, min: 1, max: 6, validate: Number.isInteger },
  batter: { type: String, required: true },
  bowler: { type: String, required: true },
  runs: { type: Number, required: true, min: 0, validate: Number.isInteger },
  batsmanRuns: { type: Number, required: true, min: 0, validate: Number.isInteger },
  extras: { type: Number, required: true, min: 0, validate: Number.isInteger },
  wides: { type: Number, required: true, min: 0, default: 0, validate: Number.isInteger },
  noBalls: { type: Number, required: true, min: 0, default: 0, validate: Number.isInteger },
  byes: { type: Number, required: true, min: 0, default: 0, validate: Number.isInteger },
  legByes: { type: Number, required: true, min: 0, default: 0, validate: Number.isInteger },
  penaltyRuns: { type: Number, required: true, min: 0, default: 0, validate: Number.isInteger },
  completedRuns: { type: Number, required: true, min: 0, default: 0, validate: Number.isInteger },
  extraType: {
    type: String,
    enum: ['none', 'wide', 'no-ball', 'bye', 'leg-bye'],
    default: 'none',
    required: true
  },
  isLegal: { type: Boolean, required: true },
  isWicket: { type: Boolean, required: true, default: false },
  scorecard: { type: scorecardSchema, default: undefined },
  wicketType: {
    type: String,
    enum: ['bowled', 'caught', 'lbw', 'run out', 'stumped', null],
    default: null
  },
  dismissedPlayer: { type: String, default: null },
  commentary: { type: String, required: true, maxlength: 240 }
}, { timestamps: { createdAt: true, updatedAt: false } });

ballSchema.index({ matchId: 1, seq: 1 }, { unique: true });
ballSchema.index({ matchId: 1, cycleNumber: 1, inningsNumber: 1, seq: 1 });
ballSchema.index({ matchId: 1, inningsNumber: 1, seq: 1 });

module.exports = mongoose.models.Ball || mongoose.model('Ball', ballSchema);
