const mongoose = require('mongoose');
const ChatMessage = require('../models/ChatMessage');
const Match = require('../models/Match');
const AppError = require('../utils/AppError');

const DEFAULT_PAGE_SIZE = 50;
const MAX_PAGE_SIZE = 100;
const CURSOR_PATTERN = /^[A-Za-z0-9_-]{1,256}$/;

function encodeCursor(message) {
  return Buffer.from(JSON.stringify({
    createdAt: message.createdAt.toISOString(),
    id: String(message._id)
  })).toString('base64url');
}

function decodeCursor(value) {
  if (typeof value !== 'string' || !CURSOR_PATTERN.test(value)) {
    throw new AppError('Invalid chat cursor', 400);
  }
  try {
    const cursor = JSON.parse(Buffer.from(value, 'base64url').toString('utf8'));
    const keys = Object.keys(cursor).sort();
    const createdAt = new Date(cursor.createdAt);
    if (keys.join(',') !== 'createdAt,id' ||
        Number.isNaN(createdAt.getTime()) ||
        typeof cursor.id !== 'string' || !/^[a-f\d]{24}$/i.test(cursor.id)) {
      throw new Error('Invalid cursor fields');
    }
    return { createdAt, id: new mongoose.Types.ObjectId(cursor.id) };
  } catch (_error) {
    throw new AppError('Invalid chat cursor', 400);
  }
}

function mapMessage(message, fallbackName = 'Fan') {
  const sender = message.userId && typeof message.userId === 'object'
    ? message.userId
    : null;
  return {
    messageId: String(message._id),
    matchId: message.matchId,
    senderName: sender?.name || fallbackName,
    text: message.text,
    moderationStatus: message.moderationStatus,
    createdAt: new Date(message.createdAt).toISOString()
  };
}

async function matchExists(matchId) {
  if (!await Match.exists({ matchId })) throw new AppError('Match not found', 404);
}

async function getChatHistory({ matchId, limit = DEFAULT_PAGE_SIZE, before }) {
  await matchExists(matchId);
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_PAGE_SIZE) {
    throw new AppError(`limit must be an integer between 1 and ${MAX_PAGE_SIZE}`, 400);
  }

  const filter = { matchId, moderationStatus: 'approved' };
  if (before !== undefined) {
    const cursor = decodeCursor(before);
    filter.$or = [
      { createdAt: { $lt: cursor.createdAt } },
      { createdAt: cursor.createdAt, _id: { $lt: cursor.id } }
    ];
  }

  const fetched = await ChatMessage.find(filter)
    .select('_id matchId userId text moderationStatus createdAt')
    .sort({ createdAt: -1, _id: -1 })
    .limit(limit + 1)
    .populate('userId', 'name')
    .lean();
  const hasMore = fetched.length > limit;
  const messages = fetched.slice(0, limit).reverse();

  return {
    matchId,
    messages: messages.map((message) => mapMessage(message)),
    pagination: {
      limit,
      hasMore,
      nextCursor: hasMore && messages.length ? encodeCursor(messages[0]) : null
    }
  };
}

async function saveApprovedMessage({ matchId, userId, text }) {
  const [message] = await ChatMessage.create([{
    matchId,
    userId,
    text,
    moderationStatus: 'approved'
  }]);
  return message;
}

module.exports = {
  DEFAULT_PAGE_SIZE,
  MAX_PAGE_SIZE,
  decodeCursor,
  getChatHistory,
  mapMessage,
  matchExists,
  saveApprovedMessage
};
