function createRequestCancellation(req, res) {
  const controller = new AbortController();
  let cleanedUp = false;

  function abort() {
    if (!controller.signal.aborted) controller.abort();
  }

  function cleanup() {
    if (cleanedUp) return;
    cleanedUp = true;
    req.off('aborted', abort);
    res.off('close', onClose);
    res.off('finish', cleanup);
  }

  function onClose() {
    if (!res.writableEnded) abort();
    cleanup();
  }

  req.once('aborted', abort);
  res.once('close', onClose);
  res.once('finish', cleanup);

  return {
    signal: controller.signal,
    cleanup
  };
}

module.exports = { createRequestCancellation };
