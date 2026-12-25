const API_VERSION = 'v1beta';
const ENDPOINT_HOSTNAME = 'generativelanguage.googleapis.com';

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

function createGeminiDiagnostics({
  model,
  httpStatusCode,
  requestReachedProvider,
  providerResponseReceived,
  googleApiError,
  error,
  timeoutMs,
  timeoutPhase
}) {
  const networkDetails = getSafeNetworkDetails(error);
  const isTimeout = error?.name === 'TimeoutError';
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
  const error = new Error('Gemini returned an unsuccessful response');
  error.name = 'GeminiProviderError';
  error.geminiDiagnostics = createGeminiDiagnostics({
    model,
    httpStatusCode: response.status,
    requestReachedProvider: true,
    providerResponseReceived: true,
    googleApiError: extractGoogleApiError(payload)
  });
  return error;
}

module.exports = {
  API_VERSION,
  ENDPOINT_HOSTNAME,
  attachGeminiDiagnostics,
  createGeminiHttpError,
  readGeminiJsonResponse
};
