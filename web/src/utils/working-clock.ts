/**
 * One clock for every working line's seconds ("12s · 3k tokens"): each line is told when its own
 * second turns, in a frame of its own.
 *
 * Why (2026-12-11, task 9bceb9f2): each working line kept its own one-second interval from when it
 * mounted. Home's columns mount together, so their intervals ran in step and all four lines changed
 * their text in the same frame. In WebKit, the Mac app's engine, a page lays out one layout root at
 * a time (styles/layout-roots.css): four dirty columns in one frame made it lay out the whole page,
 * about 30 ms every second, where one column alone costs 3 ms.
 *
 * Here each line is due at its own second (its start plus whole seconds, so lines whose turns
 * started apart tick apart) and is told in a frame's callback, one line a frame. The line commits
 * its change there and then (WorkingIndicator flushes it), so React cannot fold two lines into one
 * frame, and the next line waits for the next frame. Told after its second turned, a line always
 * shows the right second and never repeats one (told on a shared tick at a varying delay, a line
 * could be told twice in one second and skip the next).
 *
 * A frame that does not come within NEXT_MS (WebKit slows a window's frames down when it is out of
 * sight) holds no line back: the next line is told then. Below four frames a second two lines may
 * then share a frame; making the next line wait a frame more there made the last column miss
 * seconds (a page drawn twice a second), and a page drawn that seldom lays out that seldom. One timer, armed for the next line due; a frame asked for only while a line waits its turn;
 * nothing once the last line leaves; asleep while the tab is hidden, and every line due is told
 * once when it is shown again. Guards: tests/web/working-clock.test.ts and
 * tests/e2e/browser/at-rest-main-thread.spec.ts (no frame changes two columns' clocks).
 */
import { isPageHidden, onPageVisible } from './page-visibility';

/** The longest a line due waits for the frame after the previous line's. */
export const NEXT_MS = 250;

interface Line { start: number; cb: () => void; due: number }

const lines = new Set<Line>();
let queue: Line[] = [];
let timer: ReturnType<typeof setTimeout> | null = null;
let frame = 0;
let fallback: ReturnType<typeof setTimeout> | null = null;
let missed = false;
let offVisible: (() => void) | null = null;

/** The line's next whole second after `now`. */
const nextDue = (l: Line, now: number) => l.start + (Math.floor((now - l.start) / 1000) + 1) * 1000;

function cancelWait(): void {
  if (frame) cancelAnimationFrame(frame);
  if (fallback !== null) clearTimeout(fallback);
  frame = 0;
  fallback = null;
}

/** Waits for the next frame (or NEXT_MS without one) to tell the next line. */
function waitTurn(): void {
  frame = requestAnimationFrame(step);
  fallback = setTimeout(step, NEXT_MS);
}

/** Arms the one timer for the next line due that is not already waiting its turn. */
function arm(): void {
  if (timer !== null) clearTimeout(timer);
  timer = null;
  let soonest = Infinity;
  for (const l of lines) if (!queue.includes(l)) soonest = Math.min(soonest, l.due);
  // At most a second: a clock set back would otherwise hold every line for as long as the jump.
  if (soonest !== Infinity) timer = setTimeout(onDue, Math.min(1000, Math.max(0, soonest - Date.now())));
}

function onDue(): void {
  if (timer !== null) clearTimeout(timer);
  timer = null;
  if (isPageHidden()) { missed = true; return; }
  const now = Date.now();
  for (const l of lines) {
    // A clock set back: the line's next second is again the one after now.
    if (l.due - now > 1000) l.due = nextDue(l, now);
    if (l.due <= now && !queue.includes(l)) queue.push(l);
  }
  if (queue.length > 0 && !frame && fallback === null) waitTurn();
  arm();
}

/**
 * Tells the next line waiting, in a frame's callback: the line draws its change at once (the caller
 * flushes it), so this frame holds that line's change alone, and the next line waits for the next.
 */
function step(): void {
  cancelWait();
  if (isPageHidden()) { missed = true; return; }
  let next = queue.shift();
  while (next && !lines.has(next)) next = queue.shift();
  if (next) {
    next.due = nextDue(next, Date.now());
    try { next.cb(); } catch { /* one line must not stop the others */ }
  }
  if (queue.length > 0) waitTurn();
  arm();
}

/**
 * Subscribe a working line that counts from `start` (epoch ms) to its seconds; `cb` commits the
 * line's new second at once (flushSync), inside the frame it is told in. Returns unsubscribe.
 */
export function subscribeWorkingSecond(start: number, cb: () => void): () => void {
  const line: Line = { start, cb, due: 0 };
  line.due = nextDue(line, Date.now());
  lines.add(line);
  if (!offVisible) offVisible = onPageVisible(() => { if (missed) { missed = false; onDue(); } });
  arm();
  return () => {
    lines.delete(line);
    queue = queue.filter((l) => l !== line);
    if (queue.length === 0) cancelWait();
    if (lines.size > 0) { arm(); return; }
    if (timer !== null) clearTimeout(timer);
    timer = null;
    queue = [];
    missed = false;
    offVisible?.();
    offVisible = null;
  };
}
