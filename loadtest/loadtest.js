const { performance } = require('node:perf_hooks');

const baseUrl = process.env.LOADTEST_BASE_URL || 'http://127.0.0.1:5000';
const concurrency = Number(process.env.LOADTEST_CONCURRENT_USERS) || 10;
const iterations = Number(process.env.LOADTEST_ITERATIONS) || 100;

async function run() {
  const latencies = [];
  let failures = 0;
  let completed = 0;

  await Promise.all(Array.from({ length: concurrency }, async () => {
    for (let index = 0; index < Math.ceil(iterations / concurrency); index += 1) {
      const started = performance.now();
      try {
        const response = await fetch(`${baseUrl}/api/health`);
        if (!response.ok) failures += 1;
      } catch (_error) {
        failures += 1;
      } finally {
        latencies.push(performance.now() - started);
        completed += 1;
      }
    }
  }));

  latencies.sort((left, right) => left - right);
  const percentile = (value) => latencies[
    Math.min(latencies.length - 1, Math.floor(latencies.length * value))
  ] || 0;

  console.log(JSON.stringify({
    baseUrl,
    concurrency,
    requests: completed,
    failures,
    errorPercent: Number(((failures / Math.max(1, completed)) * 100).toFixed(2)),
    p50Ms: Number(percentile(0.50).toFixed(2)),
    p95Ms: Number(percentile(0.95).toFixed(2)),
    p99Ms: Number(percentile(0.99).toFixed(2))
  }));
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
