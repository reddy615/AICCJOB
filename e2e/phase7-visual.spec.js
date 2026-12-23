const path = require('node:path');
const fs = require('node:fs/promises');
const { test, expect } = require('@playwright/test');

const SCREENSHOT_DIRECTORY = path.resolve('test-artifacts/phase7-visual');
const VIEWPORTS = [
  { name: '360x800', width: 360, height: 800 },
  { name: '390x844', width: 390, height: 844 },
  { name: '768x1024', width: 768, height: 1024 },
  { name: '1024x768', width: 1024, height: 768 },
  { name: '1440x900', width: 1440, height: 900 }
];

test('authenticates and visually verifies the match centre at target viewports', async ({ page, browser }) => {
  const consoleErrors = [];
  const failedResponses = [];
  page.on('console', (message) => {
    if (message.type() === 'error') {
      consoleErrors.push({ text: message.text(), url: message.location().url });
    }
  });
  page.on('pageerror', (error) => consoleErrors.push(error.message));
  page.on('response', (response) => {
    if (response.status() >= 400) failedResponses.push(`${response.status()} ${response.url()}`);
  });
  await fs.mkdir(SCREENSHOT_DIRECTORY, { recursive: true });

  await page.goto('/login');
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  await page.getByRole('link', { name: 'Create an account' }).click();
  await expect(page).toHaveURL(/\/signup$/);
  await expect(page.getByRole('heading', { name: 'Create your account' })).toBeVisible();

  await page.getByLabel('Full name').fill('Playwright Fan');
  await page.getByLabel('Email address').fill('pw-fan@example.test');
  await page.getByLabel('Password', { exact: true }).fill('PlaywrightFan123!');
  await page.getByLabel('Confirm password').fill('PlaywrightFan123!');
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page).toHaveURL(/\/dashboard$/);
  await expect(page.getByRole('heading', { name: 'Welcome back, Playwright Fan' })).toBeVisible();

  await page.getByLabel('Open account details').click();
  await page.getByRole('button', { name: 'Log out' }).click();
  await expect(page).toHaveURL(/\/login$/);
  await page.getByLabel('Email address').fill('pw-fan@example.test');
  await page.getByLabel('Password', { exact: true }).fill('PlaywrightFan123!');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/dashboard$/);

  const matchSelector = page.getByRole('combobox', { name: 'Select match' });
  await expect(matchSelector.locator('option')).toHaveCount(2);
  await matchSelector.selectOption('pw-fixture');
  await expect(page.getByRole('heading', { name: 'Playwright Fixture Match' })).toBeVisible();
  await expect(page.getByLabel('Match status: Scheduled')).toBeVisible();
  await matchSelector.selectOption('demo');
  await expect(page.getByRole('heading', { name: 'Krikbuzz Live Demo Match' })).toBeVisible();

  await expect(page.getByRole('button', { name: '0-5' })).toBeVisible();
  await page.getByRole('button', { name: '0-5' }).click();
  const predictionResponsePromise = page.waitForResponse((response) =>
    response.url().includes('/predictions') && response.request().method() === 'POST'
  );
  await page.getByRole('button', { name: 'Submit prediction' }).click();
  const predictionResponse = await predictionResponsePromise;
  expect(predictionResponse.status(), await predictionResponse.text()).toBe(201);
  await expect(page.getByRole('status').filter({ hasText: 'Your prediction is in' })).toBeVisible();

  const adminContext = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const adminPage = await adminContext.newPage();
  const adminErrors = [];
  adminPage.on('console', (message) => {
    if (message.type() === 'error') adminErrors.push(message.text());
  });
  adminPage.on('pageerror', (error) => adminErrors.push(error.message));
  await adminPage.goto('/login');
  await adminPage.getByLabel('Email address').fill('pw-admin@example.test');
  await adminPage.getByLabel('Password', { exact: true }).fill('BrowserAdmin123!');
  await adminPage.getByRole('button', { name: 'Sign in' }).click();
  await expect(adminPage).toHaveURL(/\/dashboard$/);
  const simulation = await adminPage.evaluate(async () => {
    const token = sessionStorage.getItem('krikbuzz_token');
    const response = await fetch('http://127.0.0.1:5125/api/matches/demo/simulate', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` }
    });
    return { status: response.status, body: await response.json() };
  });
  expect(simulation.status).toBe(201);
  expect(simulation.body.ball.seq).toBeGreaterThan(0);

  await expect(page.getByRole('list', { name: 'Recent live deliveries, newest first' })
    .getByText(`Innings 1 · Over ${simulation.body.ball.overNumber}.${simulation.body.ball.ballInOver}`))
    .toBeVisible({ timeout: 15000 });
  const scoreboard = page.locator('#live-match');
  await expect(scoreboard.getByText(/^\d+\/\d+$/).first()).toBeVisible();
  await expect(page.getByText('AI commentary is unavailable for this delivery.')).toBeVisible({ timeout: 15000 });

  await page.getByRole('button', { name: 'What is the current score?' }).click();
  await page.getByRole('button', { name: 'Ask', exact: true }).click();
  await expect(page.getByText('Calculated from persisted match data')).toBeVisible();
  await expect(page.getByRole('region', { name: 'Ask the Match answer' })).toBeVisible();

  await expect(page.getByRole('heading', { name: 'Match leaderboard' })).toBeVisible();
  await expect(page.getByRole('listitem').filter({ hasText: 'Playwright Fan' }))
    .toContainText('0 pts');
  await expect(page.getByRole('listitem').filter({ hasText: 'Playwright Fan' }))
    .toContainText('0/1 correct');

  await page.getByLabel('Write a chat message').fill('A browser test message');
  const chatResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith('/api/matches/demo/chat') && response.request().method() === 'POST'
  );
  await page.getByRole('button', { name: 'Send message' }).click();
  expect((await chatResponsePromise).status()).toBe(503);
  await expect(page.getByRole('alert').filter({
    hasText: /moderation is temporarily unavailable/i
  })).toBeVisible();
  await expect(page.getByLabel('Chat messages').getByText('A browser test message')).toHaveCount(0);

  for (const viewport of VIEWPORTS) {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await expect(page.getByRole('heading', { name: 'Krikbuzz Live Demo Match' })).toBeVisible();
    const widths = await page.evaluate(() => ({
      document: document.documentElement.scrollWidth,
      body: document.body.scrollWidth
    }));
    expect(widths.document, `${viewport.name} document horizontal overflow`).toBeLessThanOrEqual(viewport.width);
    expect(widths.body, `${viewport.name} body horizontal overflow`).toBeLessThanOrEqual(viewport.width);

    await page.evaluate(() => window.scrollTo(0, 0));
    await page.screenshot({
      path: path.join(SCREENSHOT_DIRECTORY, `${viewport.name}-dashboard.png`),
      fullPage: true
    });
    await scoreboard.screenshot({
      path: path.join(SCREENSHOT_DIRECTORY, `${viewport.name}-live-match.png`)
    });

    if (viewport.width < 1024) {
      await expect(page.getByRole('button', { name: 'Open navigation' })).toBeVisible();
      await page.getByRole('button', { name: 'Open navigation' }).click();
      await expect(page.getByRole('navigation', { name: 'Mobile navigation' })).toBeVisible();
      await page.getByRole('navigation', { name: 'Mobile navigation' }).getByRole('link', { name: 'Live match' }).click();
      await expect(page.getByRole('button', { name: 'Open navigation' })).toBeVisible();
    } else {
      await expect(page.getByRole('navigation', { name: 'Main navigation' })).toBeVisible();
    }
  }

  await page.context().setOffline(true);
  await expect(page.getByRole('status').filter({
    hasText: /reconnecting|disconnected|connection error/i
  })).toBeVisible({ timeout: 10000 });
  await page.context().setOffline(false);
  await expect(page.getByRole('status').filter({ hasText: 'Connected' })).toBeVisible({ timeout: 20000 });

  await page.getByLabel('Open account details').click();
  await page.getByRole('button', { name: 'Log out' }).click();
  await expect(page).toHaveURL(/\/login$/);

  const unexpectedConsoleErrors = consoleErrors.filter(({ text, url }) =>
    !(url === 'http://127.0.0.1:5125/api/matches/demo/chat' &&
      text.includes('503 (Service Unavailable)'))
  );
  expect(unexpectedConsoleErrors, `failed responses: ${failedResponses.join(', ')}`).toEqual([]);
  expect(failedResponses).toEqual(['503 http://127.0.0.1:5125/api/matches/demo/chat']);
  expect(adminErrors, 'admin browser console errors').toEqual([]);
  await adminContext.close();
});
