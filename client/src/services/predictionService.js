import api from './api';

export async function getPredictionContext(matchId) {
  const [matchResult, historyResult, ballsResult] = await Promise.allSettled([
    api.get(`/api/matches/${matchId}`),
    api.get(`/api/matches/${matchId}/predictions/me?limit=100`),
    api.get(`/api/matches/${matchId}/balls?limit=30`)
  ]);
  if (matchResult.status === 'rejected') throw matchResult.reason;
  const balls = ballsResult.status === 'fulfilled'
    ? ballsResult.value.data.balls || []
    : [];
  return {
    match: matchResult.value.data,
    predictions: historyResult.status === 'fulfilled'
      ? historyResult.value.data.predictions
      : [],
    predictionsError: historyResult.status === 'rejected'
      ? historyResult.reason
      : null,
    ballsError: ballsResult.status === 'rejected' ? ballsResult.reason : null,
    balls,
    latestBall: balls.at(-1) || null
  };
}

export async function submitPrediction(matchId, prediction) {
  const { data } = await api.post(`/api/matches/${matchId}/predictions`, prediction);
  return data.prediction;
}

export async function getLeaderboard(matchId, page, limit = 10) {
  const { data } = await api.get(
    `/api/matches/${matchId}/leaderboard?page=${page}&limit=${limit}`
  );
  return data;
}
