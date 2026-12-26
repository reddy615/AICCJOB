const fs = require('fs');
const os = require('os');
const path = require('path');
const request = require('supertest');
const app = require('../src/app');

const { createApp } = app;
const fixtureRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'krikbuzz-frontend-'));
const frontendBuildPath = path.join(fixtureRoot, 'dist');
const indexHtml = '<!doctype html><html><head><title>Krikbuzz Live</title></head><body><div id="root"></div></body></html>';

fs.mkdirSync(path.join(frontendBuildPath, 'assets'), { recursive: true });
fs.writeFileSync(path.join(frontendBuildPath, 'index.html'), indexHtml);
fs.writeFileSync(path.join(frontendBuildPath, 'assets', 'app.js'), 'window.krikbuzzLoaded = true;');
fs.writeFileSync(path.join(frontendBuildPath, 'assets', 'app.css'), 'body { color: rgb(1, 2, 3); }');

const frontendApp = createApp({ frontendBuildPath });
const missingBuildApp = createApp({
  frontendBuildPath: path.join(fixtureRoot, 'missing-dist')
});

afterAll(() => {
  fs.rmSync(fixtureRoot, { recursive: true, force: true });
});

describe('frontend and API routing', () => {
  test('serves the React entry document at the root URL', async () => {
    const response = await request(frontendApp).get('/').expect(200);

    expect(response.headers['content-type']).toMatch(/text\/html/);
    expect(response.text).toContain('<div id="root"></div>');
  });

  test('serves built JavaScript assets', async () => {
    const response = await request(frontendApp)
      .get('/assets/app.js')
      .expect(200);

    expect(response.headers['content-type']).toMatch(/javascript/);
    expect(response.text).toContain('window.krikbuzzLoaded = true');
  });

  test('serves built CSS assets', async () => {
    const response = await request(frontendApp)
      .get('/assets/app.css')
      .expect(200);

    expect(response.headers['content-type']).toMatch(/text\/css/);
    expect(response.text).toContain('color: rgb(1, 2, 3)');
  });

  test('serves the SPA entry document for direct route navigation and refresh', async () => {
    const firstLoad = await request(frontendApp).get('/dashboard').expect(200);
    const refresh = await request(frontendApp).get('/dashboard').expect(200);

    expect(firstLoad.text).toContain('<div id="root"></div>');
    expect(refresh.text).toBe(firstLoad.text);
  });

  test('keeps unknown API routes as JSON 404 responses', async () => {
    const response = await request(frontendApp)
      .get('/api/not-a-route')
      .expect(404);

    expect(response.headers['content-type']).toMatch(/application\/json/);
    expect(response.body).toEqual({
      error: { message: 'Route not found: GET /api/not-a-route' }
    });
  });

  test('keeps the health endpoint available', async () => {
    await request(frontendApp)
      .get('/api/health')
      .expect(200, { status: 'ok' });
  });

  test('does not route WebSocket paths through the SPA fallback', async () => {
    const response = await request(frontendApp).get('/ws').expect(404);

    expect(response.headers['content-type']).toMatch(/application\/json/);
  });

  test('returns an explicit unavailable response when the frontend build is missing', async () => {
    await request(missingBuildApp)
      .get('/')
      .expect(503, {
        error: { message: 'Frontend build is unavailable' }
      });
  });
});
