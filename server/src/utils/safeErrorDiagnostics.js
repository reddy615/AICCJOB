function sanitizeMessage(message) {
  if (typeof message !== 'string') return undefined;
  return message
    .replace(/AIza[0-9A-Za-z_-]+/g, '[REDACTED]')
    .replace(/eyJ[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+){1,2}/g, '[REDACTED]')
    .replace(/(mongodb(?:\+srv)?|redis(?:s)?):\/\/[^@\s]+@/gi, '$1://[REDACTED]@')
    .replace(/((?:authorization|x-goog-api-key|api[_-]?key|password|secret|token)\s*[:=]\s*)[^,\s;]+/gi,
      '$1[REDACTED]')
    .slice(0, 500);
}

function safeErrorDiagnostics(error, context = {}) {
  const code = typeof error?.code === 'string' || typeof error?.code === 'number'
    ? error.code
    : undefined;
  return {
    event: context.event || 'unexpected_error',
    errorName: typeof error?.name === 'string' ? error.name : 'Error',
    errorCode: code,
    errorMessage: sanitizeMessage(error?.message),
    requestId: context.requestId,
    route: context.route,
    method: context.method,
    matchId: context.matchId,
    sequence: context.sequence,
    predictionEvent: context.predictionEvent,
    socketId: context.socketId
  };
}

module.exports = { safeErrorDiagnostics, sanitizeMessage };
