const mongoose = require('mongoose');

const teamSchema = new mongoose.Schema({
  name: { type: String, required: true, trim: true },
  shortName: { type: String, required: true, trim: true, uppercase: true }
}, { _id: false });

const matchSchema = new mongoose.Schema({
  matchId: { type: String, required: true, unique: true, trim: true },
  title: { type: String, required: true, trim: true },
  format: { type: String, required: true, trim: true },
  status: {
    type: String,
    enum: ['scheduled', 'live', 'innings_break', 'completed'],
    required: true,
    default: 'scheduled'
  },
  currentInnings: { type: Number, required: true, min: 1, default: 1 },
  cycleNumber: { type: Number, required: true, min: 1, default: 1 },
  teamA: { type: teamSchema, required: true },
  teamB: { type: teamSchema, required: true },
  battingTeam: { type: String, required: true },
  bowlingTeam: { type: String, required: true },
  totalOvers: { type: Number, required: true, min: 1 },
  lastSeq: { type: Number, required: true, min: 0, default: 0 },
  simulatorFenceGeneration: { type: Number, required: true, min: 0, default: 0 },
  simulatorFenceOwner: { type: String, default: null },
  predictionRevision: { type: Number, required: true, min: 0, default: 0 }
}, { timestamps: true });

matchSchema.index({ status: 1, updatedAt: -1 });

module.exports = mongoose.models.Match || mongoose.model('Match', matchSchema);
