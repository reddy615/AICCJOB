import api from './api';

export async function getMatches() {
  const { data } = await api.get('/api/matches');
  return data.matches;
}
