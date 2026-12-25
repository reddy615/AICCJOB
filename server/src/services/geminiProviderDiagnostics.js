const API_VERSION = 'v1beta';
const ENDPOINT_HOSTNAME = 'generativelanguage.googleapis.com';
const MAX_GEMINI_ATTEMPTS = 3;
const RETRY_BASE_DELAY_MS = 250;
const RETRY_MAX_DELAY_MS = 2000;
const RETRY_JITTER_MS = 100;
const RETRY_AFTER_MAX_MS = 2000;
const COMMENTARY_COOLDOWN_MAX_MS = 86400000;
const DEFAULT_GEMINI_TIMEOUT_MS = 8000;

function sanitizeDiagnosticValue(value) {
  if (typeof value !== 'string') return value;
  return value
    .replace(/AIza[0-9A-Za-z_-]+/g, '[REDACTED]')
    .replace(/((?:x-goog-api-key|authorization|api[_-]?key|key)\s*[:=]\s*)[^,\s;]+/gi,
      '$1[REDACTED]');
}

function sanitizeDiagnosticDetails(details) {
  if (Array.isArray(details)) {
    return details.map(sanitizeDiagnosticDetails);
  }
  if (details && typeof details === 'object') {
    return Object.fromEntries(
      Object.entries(details).map(([key, value]) => [
        key,
        sanitizeDiagnosticDetails(value)
      ])
    );
  }
  return sanitizeDiagnosticValue(details);
}

function extractGoogleApiError(payload) {
  const error = payload?.error;
  if (!error || typeof error !== 'object') return {};

  const details = Array.isArray(error.details)
    ? sanitizeDiagnosticDetails(error.details)
    : undefined;
  const reason = details?.find((detail) =>
    typeof detail?.reason === 'string'
  )?.reason;

  return {
    googleApiErrorCode: error.code,
    googleApiErrorStatus: typeof error.status === 'string'
      ? error.status
      : undefined,
    googleApiErrorMessage: sanitizeDiagnosticValue(error.message),
    googleApiErrorReason: reason,
    googleApiErrorDetails: details
  };
}

async function readProviderResponse(response) {
  if (typeof response?.text === 'function') {
    const text = await response.text();
    if (!text) return {};
    try {
      return JSON.parse(text);
    } catch (_error) {
      return {};
    }
  }
  if (typeof response?.json === 'function') {
    try {
      return await response.json();
    } catch (error) {
      if (error instanceof SyntaxError) return {};
      throw error;
    }
  }
  return {};
}

function getSafeNetworkDetails(error) {
  const cause = error?.cause;
  return {
    networkErrorName: error?.name,
    networkErrorCode: typeof error?.code === 'string'
      ? error.code
      : undefined,
    networkCauseName: cause?.name,
    networkCauseCode: typeof cause?.code === 'string'
      ? cause.code
      : undefined
  };
}

function parseRetryAfterMs(
  headers,
  nowMs = Date.now(),
  maximumMs = RETRY_AFTER_MAX_MS
) {
  const retryAfter = headers?.get?.('retry-after');
  if (typeof retryAfter !== 'string' || !retryAfter.trim()) return undefined;
  const seconds = Number(retryAfter);
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.min(seconds * 1000, maximumMs);
  }
  const retryAt = Date.parse(retryAfter);
  if (!Number.isFinite(retryAt)) return undefined;
  return Math.min(Math.max(0, retryAt - nowMs), maximumMs);
}

function parseGoogleRetryAfterMs(details, maximumMs = COMMENTARY_COOLDOWN_MAX_MS) {
  const retryInfo = details?.find((detail) =>
    typeof detail?.['@type'] === 'string' &&
    detail['@type'].endsWith('RetryInfo')
  );
  const retryDelay = retryInfo?.retryDelay;
  if (typeof retryDelay !== 'string') return undefined;
  const seconds = Number(retryDelay.replace(/s$/i, ''));
  if (!Number.isFinite(seconds) || seconds < 0) return undefined;
  return Math.min(seconds * 1000, maximumMs);
}

function getGeminiRetryDelayMs(attempt, random = Math.random) {
  const exponentialDelay = RETRY_BASE_DELAY_MS * (2 ** (attempt - 1));
  const jitter = Math.floor(random() * RETRY_JITTER_MS);
  return Math.min(exponentialDelay + jitter, RETRY_MAX_DELAY_MS);
}

function isRetryableGeminiError(error) {
  const diagnostics = error?.geminiDiagnostics;
  return diagnostics?.httpStatusCode === 503 ||
    diagnostics?.googleApiErrorStatus === 'UNAVAILABLE';
}

function waitForGeminiRetry(delayMs, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason || new DOMException('Aborted', 'AbortError'));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, delayMs);
    function onAbort() {
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
      reject(signal.reason || new DOMException('Aborted', 'AbortError'));
    }
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function createGeminiDiagnostics({
  model,
  httpStatusCode,
  requestReachedProvider,
  providerResponseReceived,
  googleApiError,
  error,
  timeoutMs,
  timeoutPhase,
  retryAfterMs
}) {
  const networkDetails = getSafeNetworkDetails(error);
  const isTimeout = error?.name === 'TimeoutError';
  const isCancelled = error?.name === 'AbortError';
  return {
    httpStatusCode,
    googleApiErrorCode: googleApiError?.googleApiErrorCode,
    googleApiErrorStatus: googleApiError?.googleApiErrorStatus,
    googleApiErrorMessage: googleApiError?.googleApiErrorMessage,
    googleApiErrorReason: googleApiError?.googleApiErrorReason,
    googleApiErrorDetails: googleApiError?.googleApiErrorDetails,
    requestedModel: model,
    endpointHostname: ENDPOINT_HOSTNAME,
    apiVersion: API_VERSION,
    requestReachedProvider,
    providerResponseReceived,
    timeoutMs,
    timeoutPhase,
    cancelled: isCancelled,
    retryAfterMs,
    timeoutClassification: isTimeout
      ? timeoutPhase === 'response_body'
        ? 'response_body_timeout'
        : 'connection_or_response_header_timeout'
      : undefined,
    ...networkDetails
  };
}

function attachGeminiDiagnostics(error, metadata) {
  error.geminiDiagnostics = createGeminiDiagnostics({
    ...metadata,
    error,
    requestReachedProvider: metadata.requestReachedProvider ?? 'unknown',
    providerResponseReceived: metadata.providerResponseReceived ?? false
  });
  return error;
}

async function readGeminiJsonResponse(response, model, timeoutMs) {
  try {
    return await response.json();
  } catch (error) {
    throw attachGeminiDiagnostics(error, {
      model,
      timeoutMs,
      timeoutPhase: 'response_body',
      httpStatusCode: response.status,
      requestReachedProvider: true,
      providerResponseReceived: true
    });
  }
}

async function createGeminiHttpError(response, model, timeoutMs) {
  let payload;
  try {
    payload = await readProviderResponse(response);
  } catch (error) {
    throw attachGeminiDiagnostics(error, {
      model,
      timeoutMs,
      timeoutPhase: 'response_body',
      httpStatusCode: response.status,
      requestReachedProvider: true,
      providerResponseReceived: true
    });
  }
  const googleApiError = extractGoogleApiError(payload);
  const error = new Error('Gemini returned an unsuccessful response');
  error.name = 'GeminiProviderError';
  error.geminiDiagnostics = createGeminiDiagnostics({
    model,
    httpStatusCode: response.status,
    requestReachedProvider: true,
    providerResponseReceived: true,
    retryAfterMs:
      parseRetryAfterMs(response?.headers, Date.now(), COMMENTARY_COOLDOWN_MAX_MS) ??
      parseGoogleRetryAfterMs(googleApiError.googleApiErrorDetails),
    googleApiError
  });
  return error;
}

async function fetchGeminiWithRetry({
  endpoint,
  options,
  model,
  timeoutMs,
  signal,
  fetchImpl = fetch,
  wait = waitForGeminiRetry,
  random = Math.random,
  now = Date.now
}) {
  let response;
  for (let attempt = 1; attempt <= MAX_GEMINI_ATTEMPTS; attempt += 1) {
    try {
      const timeoutSignal = AbortSignal.timeout(timeoutMs);
      const requestSignal = signal
        ? AbortSignal.any([signal, timeoutSignal])
        : timeoutSignal;
      response = await fetchImpl(endpoint, {
        ...options,
        signal: requestSignal
      });
    } catch (error) {
      throw attachGeminiDiagnostics(error, {
        model,
        timeoutMs,
        timeoutPhase: 'connection_or_response_headers'
      });
    }

    if (response.ok) return response;

    const retryAfterMs = parseRetryAfterMs(response?.headers, now());
    let error;
    try {
      error = await createGeminiHttpError(response, model, timeoutMs);
    } catch (responseError) {
      throw responseError;
    }
    error.geminiDiagnostics.retryAttempts = attempt;
    if (!isRetryableGeminiError(error) ||
        attempt === MAX_GEMINI_ATTEMPTS) {
      throw error;
    }

    const delayMs = retryAfterMs ?? getGeminiRetryDelayMs(attempt, random);
    error.geminiDiagnostics.retryDelayMs = delayMs;
    try {
      await (signal ? wait(delayMs, signal) : wait(delayMs));
    } catch (error) {
      throw attachGeminiDiagnostics(error, {
        model,
        timeoutMs,
        timeoutPhase: 'retry_wait'
      });
    }
  }
}

module.exports = {
  API_VERSION,
  ENDPOINT_HOSTNAME,
  attachGeminiDiagnostics,
  createGeminiHttpError,
  readGeminiJsonResponse,
  fetchGeminiWithRetry,
  isRetryableGeminiError,
  parseRetryAfterMs,
  parseGoogleRetryAfterMs,
  getGeminiRetryDelayMs,
  DEFAULT_GEMINI_TIMEOUT_MS
};
