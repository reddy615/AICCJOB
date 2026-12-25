const {
  fetchGeminiWithRetry,
  getGeminiRetryDelayMs,
  parseRetryAfterMs,
  parseGoogleRetryAfterMs
} = require('../src/services/geminiProviderDiagnostics');

function googleError(status, payloadStatus = status === 503 ? 'UNAVAILABLE' : status) {
  return {
    ok: false,
    status,
    headers: { get: () => null },
    json: async () => ({
      error: {
        code: status,
        status: payloadStatus,
        message: 'Provider unavailable'
      }
    })
  };
}

function successResponse() {
  return {
    ok: true,
    status: 200,
    json: async () => ({ candidates: [] })
  };
}

describe('Gemini retry policy', () => {
  test('retries HTTP 503 and recovers on a later attempt', async () => {
    const fetchImpl = jest.fn()
      .mockResolvedValueOnce(googleError(503, 'UNAVAILABLE'))
      .mockResolvedValueOnce(successResponse());
    const wait = jest.fn().mockResolvedValue();

    await expect(fetchGeminiWithRetry({
      endpoint: 'https://example.test/generate',
      options: { method: 'POST' },
      model: 'test-model',
      timeoutMs: 15000,
      fetchImpl,
      wait,
      random: () => 0.5
    })).resolves.toMatchObject({ ok: true, status: 200 });

    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(wait).toHaveBeenCalledWith(300);
  });

  test('honors Retry-After instead of exponential backoff', async () => {
    const fetchImpl = jest.fn()
      .mockResolvedValueOnce({
        ...googleError(503),
        headers: { get: () => '2' }
      })
      .mockResolvedValueOnce(successResponse());
    const wait = jest.fn().mockResolvedValue();

    await fetchGeminiWithRetry({
      endpoint: 'https://example.test/generate',
      options: { method: 'POST' },
      model: 'test-model',
      timeoutMs: 15000,
      fetchImpl,
      wait,
      random: () => 0
    });

    expect(wait).toHaveBeenCalledWith(2000);
  });

  test('retries Google UNAVAILABLE even when HTTP status is 500', async () => {
    const fetchImpl = jest.fn()
      .mockResolvedValueOnce(googleError(500, 'UNAVAILABLE'))
      .mockResolvedValueOnce(successResponse());
    const wait = jest.fn().mockResolvedValue();

    await fetchGeminiWithRetry({
      endpoint: 'https://example.test/generate',
      options: { method: 'POST' },
      model: 'test-model',
      timeoutMs: 15000,
      fetchImpl,
      wait,
      random: () => 0
    });

    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(wait).toHaveBeenCalledWith(250);
  });

  test('stops after three attempts and preserves exhausted retry diagnostics', async () => {
    const fetchImpl = jest.fn().mockResolvedValue(googleError(503));
    const wait = jest.fn().mockResolvedValue();

    let providerError;
    try {
      await fetchGeminiWithRetry({
        endpoint: 'https://example.test/generate',
        options: { method: 'POST' },
        model: 'test-model',
        timeoutMs: 15000,
        fetchImpl,
        wait,
        random: () => 0
      });
    } catch (error) {
      providerError = error;
    }

    expect(fetchImpl).toHaveBeenCalledTimes(3);
    expect(wait).toHaveBeenCalledTimes(2);
    expect(providerError).toMatchObject({
      name: 'GeminiProviderError',
      geminiDiagnostics: {
        httpStatusCode: 503,
        googleApiErrorStatus: 'UNAVAILABLE',
        retryAttempts: 3
      }
    });
  });

  test.each([
    ['HTTP 429 quota', 429, 'RESOURCE_EXHAUSTED'],
    ['HTTP 401 authentication', 401, 'UNAUTHENTICATED'],
    ['HTTP 400 validation', 400, 'INVALID_ARGUMENT']
  ])('does not retry %s', async (_label, status, googleStatus) => {
    const fetchImpl = jest.fn().mockResolvedValue(googleError(status, googleStatus));

    await expect(fetchGeminiWithRetry({
      endpoint: 'https://example.test/generate',
      options: { method: 'POST' },
      model: 'test-model',
      timeoutMs: 15000,
      fetchImpl,
      wait: jest.fn(),
      random: () => 0
    })).rejects.toMatchObject({
      geminiDiagnostics: {
        httpStatusCode: status,
        googleApiErrorStatus: googleStatus,
        retryAttempts: 1
      }
    });

    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  test('does not retry an externally aborted provider request', async () => {
    const controller = new AbortController();
    const fetchImpl = jest.fn().mockRejectedValue(
      Object.assign(new Error('request aborted'), { name: 'AbortError' })
    );

    await expect(fetchGeminiWithRetry({
      endpoint: 'https://example.test/generate',
      options: { method: 'POST' },
      model: 'test-model',
      timeoutMs: 15000,
      signal: controller.signal,
      fetchImpl,
      wait: jest.fn(),
      random: () => 0
    })).rejects.toMatchObject({
      name: 'AbortError',
      geminiDiagnostics: {
        requestedModel: 'test-model',
        timeoutMs: 15000
      }
    });

    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  test('cancels a retry wait without starting another request', async () => {
    const controller = new AbortController();
    const fetchImpl = jest.fn().mockResolvedValue(googleError(503));
    const wait = jest.fn((_, signal) => {
      signal.addEventListener('abort', () => {}, { once: true });
      controller.abort();
      return Promise.reject(
        Object.assign(new Error('request aborted'), { name: 'AbortError' })
      );
    });

    await expect(fetchGeminiWithRetry({
      endpoint: 'https://example.test/generate',
      options: { method: 'POST' },
      model: 'test-model',
      timeoutMs: 15000,
      signal: controller.signal,
      fetchImpl,
      wait,
      random: () => 0
    })).rejects.toMatchObject({
      name: 'AbortError',
      geminiDiagnostics: {
        cancelled: true,
        timeoutPhase: 'retry_wait'
      }
    });

    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  test('uses bounded exponential backoff with jitter', () => {
    expect(getGeminiRetryDelayMs(1, () => 0)).toBe(250);
    expect(getGeminiRetryDelayMs(2, () => 0.5)).toBe(550);
    expect(getGeminiRetryDelayMs(10, () => 1)).toBe(2000);
  });

  test('parses Retry-After seconds and HTTP dates', () => {
    const headers = {
      get: (name) => name === 'retry-after' ? '2' : null
    };
    expect(parseRetryAfterMs(headers, 1000, 10000)).toBe(2000);

    headers.get = () => 'Thu, 01 Jan 1970 00:00:05 GMT';
    expect(parseRetryAfterMs(headers, 1000, 10000)).toBe(4000);
  });

  test('parses Google RetryInfo delay for 429 cooldown', () => {
    expect(parseGoogleRetryAfterMs([{
      '@type': 'type.googleapis.com/google.rpc.RetryInfo',
      retryDelay: '6377s'
    }])).toBe(6377000);
  });
});
