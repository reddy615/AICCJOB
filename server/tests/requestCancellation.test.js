const { EventEmitter } = require('node:events');
const { createRequestCancellation } = require('../src/utils/requestCancellation');

function requestAndResponse() {
  const req = new EventEmitter();
  const res = new EventEmitter();
  res.writableEnded = false;
  return { req, res };
}

describe('request cancellation', () => {
  test('aborts on client disconnect and removes listeners', () => {
    const { req, res } = requestAndResponse();
    const cancellation = createRequestCancellation(req, res);

    req.emit('aborted');
    expect(cancellation.signal.aborted).toBe(true);

    cancellation.cleanup();
    expect(req.listenerCount('aborted')).toBe(0);
    expect(res.listenerCount('close')).toBe(0);
    expect(res.listenerCount('finish')).toBe(0);
  });

  test('aborts on an incomplete response close', () => {
    const { req, res } = requestAndResponse();
    const cancellation = createRequestCancellation(req, res);

    res.emit('close');
    expect(cancellation.signal.aborted).toBe(true);
  });

  test('does not abort on normal response finish', () => {
    const { req, res } = requestAndResponse();
    const cancellation = createRequestCancellation(req, res);

    res.writableEnded = true;
    res.emit('finish');
    expect(cancellation.signal.aborted).toBe(false);
  });
});
