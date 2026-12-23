const mongoose = require('mongoose');

const inningsSchema = new mongoose.Schema({
  matchId: { type: String, required: true, index: true },
  inningsNumber: { type: Number, required: true, min: 1 },
  cycleNumber: { type: Number, required: true, min: 1, default: 1 },
  battingTeam: { type: String, required: true },
  bowlingTeam: { type: String, required: true },
  totalRuns: { type: Number, required: true, min: 0, default: 0 },
  wickets: { type: Number, required: true, min: 0, max: 10, default: 0 },
  legalBalls: { type: Number, required: true, min: 0, default: 0 },
  totalBalls: { type: Number, required: true, min: 0, default: 0 },
  wides: { type: Number, required: true, min: 0, default: 0 },
  noBalls: { type: Number, required: true, min: 0, default: 0 },
  byes: { type: Number, required: true, min: 0, default: 0 },
  legByes: { type: Number, required: true, min: 0, default: 0 },
  penaltyRuns: { type: Number, required: true, min: 0, default: 0 },
  extras: { type: Number, required: true, min: 0, default: 0 },
  runRate: { type: Number, required: true, min: 0, default: 0 },
  status: { type: String, enum: ['live', 'completed'], default: 'live', required: true },
  battingOrder: { type: [String], required: true },
  bowlingOrder: { type: [String], required: true },
  onStrike: { type: String, required: true },
  offStrike: { type: String, required: true },
  nextBatterIndex: { type: Number, required: true, min: 2, default: 2 },
  currentBowler: { type: String, required: true }
}, { timestamps: true });

inningsSchema.index(
  { matchId: 1, cycleNumber: 1, inningsNumber: 1 },
  { unique: true }
);
inningsSchema.index({ matchId: 1, status: 1, cycleNumber: -1, inningsNumber: 1 });

module.exports = mongoose.models.Innings || mongoose.model('Innings', inningsSchema);
