import api, { getApiError } from './api';

export function createChatService(client) {
  return {
    async getHistory(matchId, { limit = 50, before } = {}) {
      const params = new URLSearchParams({ limit: String(limit) });
      if (before) params.set('before', before);
      const { data } = await client.get(`/api/matches/${matchId}/chat?${params}`);
      return data;
    },
    async sendMessage(matchId, text, { signal } = {}) {
      const { data } = await client.post(`/api/matches/${matchId}/chat`, {
        text: text.trim()
      }, { signal });
      return data.message;
    }
  };
}

export const chatService = createChatService(api);

export function canSendChatText(text) {
  if (typeof text !== 'string') return false;
  const normalized = text.trim();
  return normalized.length > 0 && normalized.length <= 500;
}

export function mergeChatMessages(existing, incoming) {
  const messagesById = new Map();
  for (const message of [...existing, ...incoming]) {
    if (typeof message?.messageId === 'string' && message.messageId.length > 0) {
      messagesById.set(message.messageId, message);
    }
  }
  return [...messagesById.values()].sort((left, right) => {
    const timeDifference = Date.parse(left.createdAt) - Date.parse(right.createdAt);
    return timeDifference || left.messageId.localeCompare(right.messageId);
  });
}

export function getChatSubmissionError(error) {
  switch (error.response?.status) {
    case 422:
      return 'Your message was blocked by chat moderation. Please rephrase it.';
    case 429:
      return 'You have sent too many messages. Please wait before trying again.';
    case 503:
      return 'Chat moderation is temporarily unavailable. Your message was not sent.';
    default:
      return getApiError(error);
  }
}
