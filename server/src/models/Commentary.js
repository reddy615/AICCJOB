const mongoose = require('mongoose');

const commentarySchema = new mongoose.Schema({
  matchId: { type: String, required: true, trim: true },
  ballId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Ball',
    required: true,
    unique: true
  },
  seq: { type: Number, required: true, min: 1, validate: Number.isInteger },
  status: {
    type: String,
    enum: ['pending', 'generated', 'failed'],
    required: true
  },
  text: { type: String, trim: true, maxlength: 500, default: null },
  provider: { type: String, required: true, enum: ['gemini'] },
  model: { type: String, required: true, maxlength: 100 },
  attemptCount: { type: Number, required: true, min: 1, max: 1, default: 1 },
  publishedAt: { type: Date, default: null }
}, { timestamps: true });

commentarySchema.index({ matchId: 1, seq: -1 });

module.exports = mongoose.models.Commentary ||
  mongoose.model('Commentary', commentarySchema);
