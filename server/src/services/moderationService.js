const AppError = require('../utils/AppError');
const geminiModerationProvider = require('./geminiModerationProvider');

const CATEGORIES = new Set([
  'safe',
  'hate_speech',
  'harassment',
  'violence',
  'sexual_content',
  'spam',
  'malicious'
]);

function isValidDecision(decision) {
  if (!decision || typeof decision !== 'object' || Array.isArray(decision)) return false;
  const keys = Object.keys(decision).sort();
  if (keys.join(',') !== 'allowed,category,reason') return false;
  if (typeof decision.allowed !== 'boolean' || !CATEGORIES.has(decision.category) ||
      typeof decision.reason !== 'string' || !decision.reason.trim() ||
      decision.reason.length > 300) {
    return false;
  }
  return decision.allowed === (decision.category === 'safe');
}

async function moderateMessage(text) {
  try {
    const decision = await geminiModerationProvider.classifyMessage(text);
    if (!isValidDecision(decision)) {
      throw new Error('Moderation provider returned an invalid decision');
    }
    return decision;
  } catch (error) {
    console.warn(JSON.stringify({
      event: 'chat_moderation_unavailable',
      geminiDiagnostics: error?.geminiDiagnostics
    }));
    throw new AppError('Chat moderation is temporarily unavailable', 503);
  }
}

module.exports = { moderateMessage, isValidDecision };
