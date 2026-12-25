const mongoose = require('mongoose');

const simulatorFenceSchema = new mongoose.Schema({
  matchId: { type: String, required: true, unique: true, trim: true },
  generation: {
    type: Number,
    required: true,
    min: 0,
    validate: Number.isSafeInteger
  },
  ownerToken: { type: String, default: null },
  deliverySerial: { type: Number, required: true, min: 0, default: 0 }
}, { timestamps: true });

module.exports = mongoose.models.SimulatorFence ||
  mongoose.model('SimulatorFence', simulatorFenceSchema);
