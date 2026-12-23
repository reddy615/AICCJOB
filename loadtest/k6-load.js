import http from 'k6/http';
import { check, sleep } from 'k6';

export const options = {
  stages: [
    { duration: '30s', target: 10 },
    { duration: '30s', target: 50 },
    { duration: '30s', target: 100 }
  ],
  thresholds: {
    http_req_failed: ['rate<0.01'],
    http_req_duration: ['p(95)<1000']
  }
};

const baseUrl = __ENV.LOADTEST_BASE_URL || 'http://127.0.0.1:5000';

export default function () {
  const health = http.get(`${baseUrl}/api/health`);
  check(health, { 'health is 200': (response) => response.status === 200 });

  const matches = http.get(`${baseUrl}/api/matches`);
  check(matches, { 'matches is 200': (response) => response.status === 200 });
  sleep(1);
}
