/**
 * The page's one second clock: every label that moves each second (a working line's "12s · 3k
 * tokens", a background task's elapsed time, a countdown, "3 s ago") is told when its own second
 * turns, in a frame of its own. `useSecondNow` is the hook for a label; tests/web/second-clock-
 * ratchet.test.ts refuses a new one-second interval anywhere else in web/src.
 *
 * Why (2026-12-11, task 9bceb9f2): each working line kept its own one-second interval from when it
 * mounted. Home's columns mount together, so their intervals ran in step and all four lines changed
 * their text in the same frame. In WebKit, the Mac app's engine, a page lays out one layout root at
 * a time (styles/layout-roots.css): four dirty columns in one frame made it lay out the whole page,
 * about 30 ms every second, where one column alone costs 3 ms.
 *
 * Here each line is due at its own second (its start plus whole seconds, so lines whose turns
 * started apart tick apart) and is told in a frame's callback, one line a frame. The line draws
 * its change there and then (a working line writes its own text, a `useSecondNow` label commits at
 * once), so React cannot fold two lines into one frame, and the next line waits for the next frame.
 * Told after its second turned, a line always shows the right second and never repeats one (told on
 * a shared tick at a varying delay, a line could be told twice in one second and skip the next).
 *
 * A frame that does not come within NEXT_MS (WebKit slows a window's frames down when it is out of
 * sight) holds no line back: the next line is told then. Below four frames a second two lines may
 * then share a frame; making the next line wait a frame more there made the last column miss
 * seconds (a page drawn twice a second), and a page drawn that seldom lays out that seldom. A line
 * LATE_MS past its second goes with the line told before it, so no label falls behind for good.
 * One timer, armed for the next line due; a frame asked for only while a line waits its turn;
 * nothing once the last line leaves; asleep while the tab is hidden, and every line due is told
 * once when it is shown again. Guards: tests/web/working-clock.test.ts and
 * tests/e2e/browser/at-rest-main-thread.spec.ts (no frame changes two columns' clocks).
 *
 * Asleep too while a page switch is in flight (press-served.ts whenSwitchOver), and every line due
 * is told once when it is over: a label that commits its second at once (flushSync, what
 * `useSecondNow` does) starts the switch's render again, the whole route a second time.
 * That sleep is bounded and best effort, nothing for a label to rely on: a switch counts as in
 * flight (press-served.ts switchInFlight) from the task after the press that moved the address,
 * for PRESS_HOLD_MAX_MS to its commit and as long again to its drawn frame. Before that task, past
 * either bound, and in a move no press or Back made, the clock is awake and a label that commits
 * at once still lands in the render.
 */
import { useLayoutEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { isPageHidden, onPageVisible } from './page-visibility';
import { switchInFlight, whenSwitchOver } from './press-served';

/** The longest a line due waits for the frame after the previous line's. */
export const NEXT_MS = 250;
/**
 * A line this late past its second is told with the next one: one line a frame or a NEXT_MS tells
 * only four a second when frames are rare, and the page's other second labels would then fall
 * behind for good (a window drawn twice a second with ten labels).
 */
export const LATE_MS = 500;

/** `queued`: when it began to wait its turn (LATE_MS counts from there). */
interface Line { start: number; cb: () => void; due: number; queued: number }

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

/** Every line due while the clock slept (a hidden tab, a page switch) is told once, a frame each as ever. */
function wake(): void {
  if (!missed) return;
  missed = false;
  for (const l of queue) l.queued = Date.now();
  onDue();
}

/** Whether the clock sleeps now; a switch in flight wakes it by itself when it is over. */
function asleep(): boolean {
  if (isPageHidden()) { missed = true; return true; }
  if (!switchInFlight()) return false;
  missed = true;
  whenSwitchOver(wake);
  return true;
}

function onDue(): void {
  if (timer !== null) clearTimeout(timer);
  timer = null;
  if (asleep()) return;
  const now = Date.now();
  for (const l of lines) {
    // A clock set back: the line's next second is again the one after now.
    if (l.due - now > 1000) l.due = nextDue(l, now);
    if (l.due <= now && !queue.includes(l)) { l.queued = now; queue.push(l); }
  }
  if (queue.length > 0 && !frame && fallback === null) waitTurn();
  arm();
}

/**
 * Tells the next line waiting, in a frame's callback: the line draws its change at once (it writes
 * its text or commits its state there), so this frame holds that line's change alone, and the next
 * line waits for the next.
 */
function step(): void {
  cancelWait();
  if (asleep()) return;
  const now = Date.now();
  let first = true;
  while (queue.length > 0 && (first || now - queue[0]!.queued >= LATE_MS)) {
    const next = queue.shift()!;
    if (!lines.has(next)) continue;
    first = false;
    next.due = nextDue(next, now);
    try { next.cb(); } catch { /* one line must not stop the others */ }
  }
  if (queue.length > 0) waitTurn();
  arm();
}

/**
 * Subscribe a working line that counts from `start` (epoch ms) to its seconds; `cb` draws the
 * line's new second at once (its text written, or its state committed with flushSync), inside the
 * frame it is told in. Returns unsubscribe.
 */
export function subscribeWorkingSecond(start: number, cb: () => void): () => void {
  const line: Line = { start, cb, due: 0, queued: 0 };
  line.due = nextDue(line, Date.now());
  lines.add(line);
  // Shown again: the lines that waited while hidden take their frames one by one again, not all at once.
  if (!offVisible) offVisible = onPageVisible(wake);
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

const readNow = () => Date.now();

/**
 * The clock's reading each second while `on`, for a component that shows a time that moves each
 * second: it draws again in a frame of its own when its second turns, never in step with the page's
 * other second labels. `start` (epoch ms) is where the label's own seconds turn (a countdown's end,
 * a code's issue time), so it is told just after its number changes; without one, from when it
 * turned on. A new `start` reads the clock again at once. `read` gives the time to show (serverNow
 * for a server's clock). Off: the last reading, and no timer; turned on, it reads the clock before
 * the frame is drawn, so no frame shows the old reading.
 */
export function useSecondNow(on = true, read: () => number = readNow, start?: number): number {
  const [now, setNow] = useState(read);
  const readRef = useRef(read);
  readRef.current = read;
  // The reading useState just made is fresh: the first subscription needs no second one.
  const fresh = useRef(true);
  useLayoutEffect(() => {
    if (!on) { fresh.current = false; return; }
    if (!fresh.current) setNow(readRef.current());
    fresh.current = false;
    return subscribeWorkingSecond(start ?? Date.now(), () => { flushSync(() => setNow(readRef.current())); });
  }, [on, start]);
  return now;
}
