const mongoose = require('mongoose');
const ChatMessage = require('../src/models/ChatMessage');

describe('ChatMessage model moderation status', () => {
  test('requires callers to explicitly mark a message approved', async () => {
    const message = new ChatMessage({
      matchId: 'demo',
      userId: new mongoose.Types.ObjectId(),
      text: 'Great shot!'
    });

    expect(message.moderationStatus).toBeUndefined();
    await expect(message.validate()).rejects.toHaveProperty('errors.moderationStatus');
  });

  test('accepts only an explicitly approved message', async () => {
    const message = new ChatMessage({
      matchId: 'demo',
      userId: new mongoose.Types.ObjectId(),
      text: 'Great shot!',
      moderationStatus: 'approved'
    });

    await expect(message.validate()).resolves.toBeUndefined();
  });
});
