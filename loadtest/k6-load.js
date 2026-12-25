import http from 'k6/http';
import { check, sleep } from 'k6';

const concurrency = __ENV.LOADTEST_CONCURRENCY === undefined
  ? 10
  : Number(__ENV.LOADTEST_CONCURRENCY);
if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 1000) {
  throw new Error('LOADTEST_CONCURRENCY must be an integer from 1 to 1000');
}

export const options = {
  vus: concurrency,
  duration: __ENV.LOADTEST_DURATION || '30s',
  thresholds: {
    http_req_failed: ['rate<0.01'],
    http_req_duration: ['p(95)<1000']
  }
};

const baseUrl = __ENV.LOADTEST_BASE_URL || 'http://127.0.0.1:5000';
const target = new URL(baseUrl);
const localHosts = ['localhost', '127.0.0.1', '::1'];
if (!localHosts.includes(target.hostname) && __ENV.LOADTEST_ALLOW_REMOTE !== 'true') {
  throw new Error('Remote load targets require LOADTEST_ALLOW_REMOTE=true');
}
if ((__ENV.LOADTEST_CHAT_RATE_LIMIT === 'true' ||
    __ENV.LOADTEST_ASK_RATE_LIMIT === 'true') && !__ENV.LOADTEST_BEARER_TOKEN) {
  throw new Error('LOADTEST_BEARER_TOKEN is required for chat or Ask the Match probes');
}

export default function () {
  const health = http.get(`${baseUrl}/api/health`);
  check(health, { 'health is 200': (response) => response.status === 200 });

  const matches = http.get(`${baseUrl}/api/matches`);
  check(matches, { 'matches is 200': (response) => response.status === 200 });

  const matchId = __ENV.LOADTEST_MATCH_ID || 'demo';
  const ballHistory = http.get(`${baseUrl}/api/matches/${matchId}/balls?limit=30`);
  check(ballHistory, { 'ball history is 200': (response) => response.status === 200 });

  const token = __ENV.LOADTEST_BEARER_TOKEN;
  if (token) {
    const headers = { Authorization: `Bearer ${token}` };
    const predicted = http.get(`${baseUrl}/api/matches/${matchId}/predictions/me?limit=20`, { headers });
    check(predicted, { 'authenticated API is allowed': (response) => response.status === 200 });

    if (__ENV.LOADTEST_CHAT_RATE_LIMIT === 'true') {
      const chat = http.post(`${baseUrl}/api/matches/${matchId}/chat`, JSON.stringify({
        text: __ENV.LOADTEST_CHAT_MESSAGE || `k6 message ${__VU}-${__ITER}`
      }), { headers: { ...headers, 'Content-Type': 'application/json' } });
      check(chat, {
        'chat accepted or rate limited': (response) => [201, 429].includes(response.status)
      });
    }

    if (__ENV.LOADTEST_ASK_RATE_LIMIT === 'true') {
      const answer = http.post(`${baseUrl}/api/matches/${matchId}/ask`, JSON.stringify({
        question: __ENV.LOADTEST_ASK_QUESTION || 'What is the current score?'
      }), { headers: { ...headers, 'Content-Type': 'application/json' } });
      check(answer, {
        'Ask the Match accepted or rate limited': (response) => [200, 429].includes(response.status)
      });
    }
  }
  sleep(1);
}
