import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { build, loadEnv } from 'vite';

const clientDirectory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const repositoryRoot = path.resolve(clientDirectory, '..');
const sensitiveEnvironmentKeys = [
  'MONGO_URI',
  'JWT_SECRET',
  'ADMIN_PASSWORD',
  'REDIS_URL',
  'REDIS_PASSWORD',
  'GEMINI_API_KEY'
];

function listFiles(directory) {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const entryPath = path.join(directory, entry.name);
    return entry.isDirectory() ? listFiles(entryPath) : [entryPath];
  });
}

test('production builds use the site origin without leaking development origins or backend secrets', {
  timeout: 180000
}, async () => {
  const outputDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'krikbuzz-production-'));
  const originalDirectory = process.cwd();
  const originalNodeEnv = process.env.NODE_ENV;
  const existingEnvironment = loadEnv('development', repositoryRoot, '');
  const developmentEnvironment = loadEnv('development', repositoryRoot, 'VITE_');
  const existingNodeEnv = existingEnvironment.NODE_ENV || 'development';

  async function buildAssets({ name, mode, nodeEnv }) {
    const directory = path.join(outputDirectory, name);
    process.env.NODE_ENV = nodeEnv;
    await build({
      configFile: path.join(clientDirectory, 'vite.config.js'),
      root: clientDirectory,
      mode,
      logLevel: 'silent',
      build: {
        outDir: directory,
        emptyOutDir: true
      }
    });
    return listFiles(directory)
      .filter((file) => /\.(?:html|js|css|svg)$/i.test(file))
      .map((file) => fs.readFileSync(file, 'utf8'))
      .join('\n');
  }

  function assertProductionAssets(builtText, buildName, environment) {
    const developmentApiUrl = developmentEnvironment.VITE_API_URL || 'http://localhost:5000';
    const developmentSocketUrl = developmentEnvironment.VITE_SOCKET_URL ||
      developmentEnvironment.VITE_API_URL ||
      'http://localhost:5000';
    for (const [service, configuredUrl] of [
      ['API', developmentApiUrl],
      ['Socket.IO', developmentSocketUrl]
    ]) {
      const configuredOrigin = new URL(configuredUrl).origin;
      if (/^(?:localhost|127\.0\.0\.1)$/i.test(new URL(configuredUrl).hostname)) {
        assert.ok(
          !builtText.includes(configuredOrigin),
          `${buildName} assets contain the configured localhost ${service} URL`
        );
      }
    }
    assert.ok(
      (builtText.match(/window\.location\.origin/g) || []).length >= 2,
      `${buildName} assets should use the browser origin for both API and Socket.IO`
    );

    for (const key of sensitiveEnvironmentKeys) {
      const value = environment[key];
      if (value && value.length >= 12) {
        assert.ok(!builtText.includes(value), `${key} must not be embedded in frontend assets`);
      }
    }
  }

  try {
    process.chdir(clientDirectory);
    const renderProductionAssets = await buildAssets({
      name: 'render-production',
      mode: 'production',
      nodeEnv: 'production'
    });
    assert.ok(
      fs.existsSync(path.join(outputDirectory, 'render-production', 'index.html')),
      'Render production build should emit index.html'
    );
    assertProductionAssets(
      renderProductionAssets,
      'Render production',
      loadEnv('production', repositoryRoot, '')
    );

    const localEnvironmentProductionAssets = await buildAssets({
      name: 'local-environment-production',
      mode: 'production',
      nodeEnv: existingNodeEnv
    });
    assertProductionAssets(
      localEnvironmentProductionAssets,
      'Production with the existing root environment',
      existingEnvironment
    );

    const developmentAssets = await buildAssets({
      name: 'development',
      mode: 'development',
      nodeEnv: existingNodeEnv
    });
    const developmentApiUrl = developmentEnvironment.VITE_API_URL || 'http://localhost:5000';
    const developmentSocketUrl = developmentEnvironment.VITE_SOCKET_URL ||
      developmentEnvironment.VITE_API_URL ||
      'http://localhost:5000';
    assert.ok(developmentAssets.includes(developmentApiUrl), 'Development API configuration should remain active');
    assert.ok(developmentAssets.includes(developmentSocketUrl), 'Development Socket.IO configuration should remain active');
  } finally {
    process.chdir(originalDirectory);
    if (originalNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = originalNodeEnv;
    fs.rmSync(outputDirectory, { recursive: true, force: true });
  }
});
