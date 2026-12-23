const mongoose = require('mongoose');

const chatMessageSchema = new mongoose.Schema({
  matchId: { type: String, required: true, trim: true },
  userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  text: { type: String, required: true, trim: true, maxlength: 500 },
  moderationStatus: {
    type: String,
    enum: ['approved'],
    required: true
  }
}, { timestamps: { createdAt: true, updatedAt: false } });

chatMessageSchema.index({ matchId: 1, createdAt: -1, _id: -1 });

module.exports = mongoose.models.ChatMessage ||
  mongoose.model('ChatMessage', chatMessageSchema);
