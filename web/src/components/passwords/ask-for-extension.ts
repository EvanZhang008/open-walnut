/**
 * The connect page asks the extension to show itself (pages/ConnectExtensionPage.tsx): at once,
 * every half second for the first 20 s (its script may load after the page), then every 2 s for
 * as long as the page still waits for one.
 *
 * 2026-12-22, Safari: the page stopped asking after 20 s, so an extension whose background
 * answered later than that (Safari had unloaded it) was never found, and the page showed the
 * install steps to someone who had it installed, until they reloaded.
 */
export const ASK_TICK_MS = 500;
/** With no answer after this many ticks (3 s), the page shows how to install one. */
export const MISSING_AFTER_TICKS = 6;
/** Every tick asks for this many ticks (20 s), then one in ASK_SLOW_EVERY does. */
export const ASK_FAST_TICKS = 40;
export const ASK_SLOW_EVERY = 4;

/**
 * `hello` now and on the ticks above, while `waiting()` says no extension answered yet;
 * `onMissing` once, MISSING_AFTER_TICKS in. Its stop.
 */
export function askForExtension(hello: () => void, waiting: () => boolean, onMissing: () => void): () => void {
  let n = 0;
  hello();
  const t = setInterval(() => {
    if (!waiting()) { clearInterval(t); return; }
    n += 1;
    if (n === MISSING_AFTER_TICKS) onMissing();
    if (n <= ASK_FAST_TICKS || n % ASK_SLOW_EVERY === 0) hello();
  }, ASK_TICK_MS);
  return () => clearInterval(t);
}
