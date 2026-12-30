/**
 * Run once the browser has nothing to do; answers how to call it off. Safari (the Mac app's WKWebView) has no
 * requestIdleCallback: there it runs `fallbackMs` later, whatever the page is doing then. `timeoutMs`: run by
 * then on a page that is never idle; left out, such a page is not made to do it.
 */
export function whenIdle(run: () => void, { fallbackMs, timeoutMs }: { fallbackMs: number; timeoutMs?: number }): () => void {
  const w = window as Window & { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number; cancelIdleCallback?: (id: number) => void };
  if (w.requestIdleCallback) {
    const id = w.requestIdleCallback(run, timeoutMs === undefined ? undefined : { timeout: timeoutMs });
    return () => w.cancelIdleCallback?.(id);
  }
  const t = setTimeout(run, fallbackMs);
  return () => clearTimeout(t);
}
