/**
 * One chat's window growth step at a time, for the whole page (SessionChatHistory: a chat whose
 * window owes rows above draws them a step a frame).
 *
 * Each chat timed its own steps, so on a page of several chats (Org: the node's chat and the two
 * pinned beside it) they all stepped in the same frame: React drew their steps as one commit and
 * each chat's place restore laid the page out again, one long task a frame for seconds after Home
 * to Org on the user's page weight (2026-12-10, app-responsiveness-budget.spec.ts). Now a chat waits
 * its turn: a turn starts in the frame after the last holder let go (its step's rows were drawn, or
 * it gave up the step), so each frame draws at most one chat's step. A turn due while a press is
 * being served waits for it (press-served.ts): a step reads its chat's place, and one run between
 * a page switch's commit and its first frame laid the whole new page out there (2026-12-14).
 *
 * A turn belongs to its chat (`owner`) and the step it is for (`key`). The chat's step effect runs
 * again for more than its step being drawn (a row finished, new parts came in), and its cleanup lets
 * go: a let-go waits for the end of the task, so the effect taking the same step again keeps the
 * turn it holds (nothing runs twice) or its place in the queue. A chat that held the turn and asks
 * for its next step goes to the back. A chat that gave its turn up unstarted (the person scrolling
 * it) goes first when it asks again, its effect run again meanwhile or not.
 */
import { pressServing, whenPressServed } from '@/utils/press-served';

interface Turn { owner: object; key: string; run: () => boolean; leaving: boolean }

const waiting: Turn[] = [];
let holder: Turn | null = null;
let frame = 0;
let timer: ReturnType<typeof setTimeout> | undefined;
let stuck: ReturnType<typeof setTimeout> | undefined;
/** The next turn waits for a press to be served. */
let pressHeld = false;
const PRESS_KEY = {};
/** Chats that gave a turn up unstarted: their next ask goes first. */
let ahead = new WeakSet<object>();
/** The step a chat held past TURN_MAX_MS: it was started, so it is not run again for that key. */
let spent = new WeakMap<object, string>();

/** A turn held longer is let go anyway: a step React set aside for good must not stop the page.
 *  One step is 0.7 to 0.9 s on a slow machine (SessionChatHistory), and React can restart it. */
export const TURN_MAX_MS = 4_000;

/**
 * Waits for the page's next free turn, then calls `run` (after the next frame, as a timer task).
 * `run` says whether it started the step: false (it waits for the person to stop scrolling) lets the
 * turn go at once. The returned function lets the turn go, or leaves the queue: call it from the
 * step effect's cleanup and when the chat goes. `first`: ahead of the others (the chat being read,
 * back from a pause).
 */
export function takeGrowthTurn(owner: object, key: string, run: () => boolean, opts: { first?: boolean } = {}): () => void {
  if (spent.get(owner) === key) return () => {};
  const first = ahead.delete(owner) || !!opts.first;
  let turn: Turn;
  if (holder && holder.owner === owner && holder.key === key) {
    // Its step is being drawn: it keeps the turn, and nothing runs again.
    turn = holder;
  } else {
    if (holder && holder.owner === owner) letGo();
    const queued = waiting.find((t) => t.owner === owner);
    if (queued) {
      turn = queued;
      turn.key = key;
      turn.run = run;
      if (first) { waiting.splice(waiting.indexOf(turn), 1); waiting.unshift(turn); }
    } else {
      turn = { owner, key, run, leaving: false };
      if (first) waiting.unshift(turn); else waiting.push(turn);
    }
  }
  turn.leaving = false;
  next();
  return () => {
    if (turn.leaving) return;
    turn.leaving = true;
    queueMicrotask(() => { if (turn.leaving) drop(turn); });
  };
}

function drop(turn: Turn): void {
  const at = waiting.indexOf(turn);
  if (at >= 0) waiting.splice(at, 1);
  if (holder === turn) letGo();
}

function letGo(): void {
  holder = null;
  clearTimeout(stuck);
  next();
}

function next(): void {
  if (holder || frame || timer !== undefined || pressHeld || waiting.length === 0) return;
  frame = requestAnimationFrame(() => {
    frame = 0;
    timer = setTimeout(() => {
      timer = undefined;
      if (pressServing()) {
        // Its wait ends where a step may read (the task after a frame's paint): it starts there.
        pressHeld = true;
        whenPressServed('growth turn', PRESS_KEY, () => { pressHeld = false; start(); });
        return;
      }
      start();
    }, 0);
  });
}

/** The next chat's step, now. */
function start(): void {
  const turn = waiting.shift();
  if (!turn) return;
  holder = turn;
  stuck = setTimeout(() => {
    if (holder !== turn) return;
    spent.set(turn.owner, turn.key);
    letGo();
  }, TURN_MAX_MS);
  if (!turn.run()) {
    ahead.add(turn.owner);
    if (holder === turn) letGo();
  }
}

/** Tests only: a test that ends with a frame or a timer of this queue pending must not stop the next. */
export function resetGrowthTurnsForTests(): void {
  if (frame) cancelAnimationFrame(frame);
  clearTimeout(timer);
  clearTimeout(stuck);
  frame = 0;
  timer = undefined;
  stuck = undefined;
  holder = null;
  pressHeld = false;
  waiting.length = 0;
  ahead = new WeakSet();
  spent = new WeakMap();
}
