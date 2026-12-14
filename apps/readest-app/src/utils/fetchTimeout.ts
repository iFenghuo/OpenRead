/** Keep a fetch deadline active until the response body has been consumed. */
export function createFetchTimeout(milliseconds: number) {
  if (typeof AbortSignal.timeout === 'function') {
    return { signal: AbortSignal.timeout(milliseconds), dispose: () => {} };
  }
  const controller = new AbortController();
  const timer = setTimeout(
    () => controller.abort(new DOMException('Fetch timed out', 'TimeoutError')),
    milliseconds,
  );
  return { signal: controller.signal, dispose: () => clearTimeout(timer) };
}
