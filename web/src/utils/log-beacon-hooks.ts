/**
 * What must reach the page's log before its last beacon goes (browser-logger.ts beaconFlush, at
 * pagehide and before a deliberate reload): an over-budget line still waiting for the browser's
 * report of its frames (frame-timing.ts), the count of lines a minute's cap held back
 * (client-budgets.ts). Registered here, not as pagehide listeners of their own: the logger's own
 * listener was added first, so a line written in a later one missed the beacon. No imports, so the
 * logger and those modules can each take it.
 */
const hooks: Array<() => void> = [];

/** Adds `write` (once); the function it returns takes it away again. */
export function beforeLogBeacon(write: () => void): () => void {
  if (!hooks.includes(write)) hooks.push(write);
  return () => { const i = hooks.indexOf(write); if (i >= 0) hooks.splice(i, 1); };
}

/** Called by the logger first thing in its beacon flush. */
export function runBeforeLogBeacon(): void {
  for (const write of hooks) { try { write(); } catch { /* the beacon goes all the same */ } }
}
