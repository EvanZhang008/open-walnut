/**
 * The page's work on thread lists that is still out: a read of a node's threads, a write of his on a
 * card, his words on their way (useOrgThreads.ts). Each one redraws every list of its node when it
 * lands, and in a list of 40 long cards that redraw holds the main thread for 100 ms and more
 * (2026-12-04, measured at density: thread-close-motion-density.spec.ts). The close motion
 * (leave-motion.ts) reads this so that the redraws his action brings land while his card is a still
 * grey box, never while it fades or the cards below glide: a fade about to start while work is out
 * waits until that work has landed and was painted (close-motion.ts SETTLE_GUARD_MS, SETTLE_MAX_MS).
 */

/** A piece of work no one ended counts this long at most (a send whose answer never came back). */
const WORK_MAX_MS = 15_000;

let out = 0;
const onStart = new Set<() => void>();
const onIdle = new Set<() => void>();

/** Work on threads starts now; call what it returns once it landed (its redraw done). Ending twice ends once. */
export function threadsWorkBegin(maxMs = WORK_MAX_MS): () => void {
  out += 1;
  for (const fn of [...onStart]) fn();
  let ended = false;
  const timer = setTimeout(() => end(), maxMs);
  function end(): void {
    if (ended) return;
    ended = true;
    clearTimeout(timer);
    out -= 1;
    if (out === 0) for (const fn of [...onIdle]) fn();
  }
  return end;
}

/** How much work on threads is out now. */
export const threadsWorkOut = (): number => out;

/** Told each time work starts, until the returned stop is called. */
export function onThreadsWorkStart(fn: () => void): () => void {
  onStart.add(fn);
  return () => { onStart.delete(fn); };
}

/** Told once when no work is out (at once, in a microtask, when none is out now); the returned stop drops it. */
export function whenThreadsIdle(fn: () => void): () => void {
  let done = false;
  const once = () => { if (done) return; done = true; onIdle.delete(once); fn(); };
  if (out === 0) queueMicrotask(once);
  else onIdle.add(once);
  return () => { done = true; onIdle.delete(once); };
}
