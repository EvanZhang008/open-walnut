/**
 * The clock of a stay (a greyed card or box, ack-stay.ts; a card the node moved under his eyes,
 * leave-motion-stay.ts): one timeout to its end, read again when the page is shown again.
 */

/**
 * Past the end by more than this when it is seen (a sleep): it goes at once, no motion. Long, so a page
 * whose main thread held a few seconds still plays the leave he can see (2026-12-08 review M2: at 1 s a
 * loaded page dropped a greyed card with no fade); a hidden page is late whatever the gap.
 */
export const LATE_MS = 10_000;

/**
 * Calls `fire` once at `deadline` (Date.now() ms): one timeout, no work in between. The time is read
 * again when it fires and when the page is shown again (a timeout is held back in a hidden tab and
 * across a sleep): before the end it waits for the rest; past it, `fire(late)` at once, `late` when
 * it is seen more than LATE_MS after the end or the page is hidden (nothing to watch leave). The
 * returned stop cancels it.
 */
export function armDeadline(deadline: number, fire: (late: boolean) => void): () => void {
  const doc = typeof document === 'undefined' ? null : document;
  let id: ReturnType<typeof setTimeout> | undefined;
  let on = true;
  const stop = () => { on = false; clearTimeout(id); doc?.removeEventListener('visibilitychange', shown); };
  const check = () => {
    if (!on) return;
    clearTimeout(id);
    const now = Date.now();
    if (now < deadline) { id = setTimeout(check, deadline - now); return; }
    stop();
    fire(now - deadline > LATE_MS || doc?.visibilityState === 'hidden');
  };
  const shown = () => { if (doc?.visibilityState !== 'hidden') check(); };
  doc?.addEventListener('visibilitychange', shown);
  check();
  return stop;
}
