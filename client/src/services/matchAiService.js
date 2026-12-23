import api, { getApiError } from './api';

export function createMatchAiService(client) {
  return {
    async getCommentary(matchId, { limit = 50, before } = {}) {
      const params = new URLSearchParams({ limit: String(limit) });
      if (before !== undefined) params.set('before', String(before));
      const { data } = await client.get(
        `/api/matches/${matchId}/commentary?${params}`
      );
      return data;
    },
    async ask(matchId, question, { signal } = {}) {
      const { data } = await client.post(
        `/api/matches/${matchId}/ask`,
        { question: question.trim() },
        { signal }
      );
      return data;
    }
  };
}

export const matchAiService = createMatchAiService(api);

export function canAskQuestion(question) {
  if (typeof question !== 'string') return false;
  const normalized = question.trim();
  return normalized.length > 0 && normalized.length <= 500;
}

export function mergeCommentary(existing, incoming, expectedMatchId) {
  const recordsByBall = new Map();
  const matchId = expectedMatchId || [...existing, ...incoming].find((record) =>
    typeof record?.matchId === 'string'
  )?.matchId;
  const statusPriority = { pending: 0, failed: 1, generated: 2 };
  for (const record of [...existing, ...incoming]) {
    if (record?.matchId !== matchId ||
        typeof record.ballId !== 'string' || record.ballId.length === 0 ||
        !Number.isSafeInteger(record.seq) || record.seq < 1 ||
        !Object.hasOwn(statusPriority, record.status)) continue;
    const previous = recordsByBall.get(record.ballId);
    if (previous && statusPriority[previous.status] > statusPriority[record.status]) {
      continue;
    }
    recordsByBall.set(record.ballId, record);
  }
  return [...recordsByBall.values()]
    .sort((left, right) => left.seq - right.seq)
    .slice(-100);
}

export function getAskError(error) {
  switch (error.response?.status) {
    case 400:
      return 'Please enter a valid question (up to 500 characters).';
    case 404:
      return 'This match is no longer available.';
    case 429:
      return 'You have asked too many questions. Please wait before trying again.';
    case 503:
      return 'Ask the Match is temporarily unavailable. Please try again later.';
    default:
      return getApiError(error);
  }
}
