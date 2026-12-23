const AppError = require('../utils/AppError');
const asyncHandler = require('../utils/asyncHandler');
const { publishChatMessage } = require('../services/socketService');
const {
  getChatHistory,
  mapMessage,
  matchExists,
  saveApprovedMessage
} = require('../services/chatService');
const { moderateMessage } = require('../services/moderationService');

exports.getHistory = asyncHandler(async (req, res) => {
  const result = await getChatHistory({
    matchId: req.params.id,
    ...req.chatPagination
  });
  res.status(200).json(result);
});

exports.submit = asyncHandler(async (req, res) => {
  const matchId = req.params.id;
  const decision = await moderateMessage(req.body.text);
  if (!decision.allowed) {
    throw new AppError('Message was rejected by chat moderation', 422);
  }

  const saved = await saveApprovedMessage({
    matchId,
    userId: req.user._id,
    text: req.body.text
  });
  const message = mapMessage({
    ...saved.toObject(),
    userId: { _id: req.user._id, name: req.user.name }
  });

  try {
    if (!publishChatMessage(message)) {
      console.warn(JSON.stringify({
        event: 'chat_message_not_broadcast',
        matchId,
        messageId: message.messageId
      }));
    }
  } catch (error) {
    console.error(JSON.stringify({
      event: 'chat_message_broadcast_failed',
      matchId,
      messageId: message.messageId,
      errorName: error?.name || 'Error'
    }));
  }

  res.status(201).json({ success: true, message });
});

exports.ensureMatchExists = asyncHandler(async (req, _res, next) => {
  await matchExists(req.params.id);
  next();
});
