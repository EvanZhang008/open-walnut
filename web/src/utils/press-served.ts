/**
 * A press being served: from a trusted press (pointerdown, click) or key (keydown) until the page
 * has drawn what it did, the task after the paint of a frame that began after the last press; a
 * page switch it made holds it on until the switch commits (page-switch-latency.ts switchMoving),
 * and a switch committed holds from its commit until its page is drawn (switchCommittedAt).
 * Bounded: PRESS_HOLD_MAX_MS, a press's from its first press, a switch's from its commit, so a switch
 * that never commits or never draws, or a window whose frames stopped, starves nothing for longer.
 * "Painted" is after-paint.ts: a frame, then a task.
 *
 * Work in the background that reads the page's layout waits for it (whenPressServed, pressServed):
 * nothing is dropped, only run later. A read of a box made while the page holds the change a press
 * made lays that page out right then, before the frame that draws it (2026-12-14, WebKit, Org >
 * Home on a 29,000 node page, about 1 to 2 switches in 30: the page vitals layer census, a chat's
 * window growth step reading its place, the release-offscreen-layers pass, each a timer set before
 * the press that came due inside it; tests/e2e/browser/home-to-org-commit-reads.ts). Each such pass
 * is in BACKGROUND_PASSES, and a timer in web/src whose callback reads layout goes through the wait
 * or is listed with why: tests/web/background-pass-waits-ratchet.test.ts.
 *
 * A clock that tells its labels waits for a page switch alone (whenSwitchOver): the router renders
 * a switch in a transition, and React starts that render again for any update of higher priority
 * that lands in it, which a label committed at once (flushSync) and a store's telling
 * (useSyncExternalStore) both are. Measured in the lab (2026-12-21, WebKit, the heavy page with its
 * four chats working, Home > Org, 8 switches): the two rendered again each had a working line's
 * second commit in it and mounted at 822 and 890 ms; the six with none were rendered once and
 * mounted at 598 to 733 ms.
 */
import { log } from '@/utils/log';
import { afterPaint } from './after-paint';
import { inputPressedAt } from './input-time';
import { switchCommittedAt, switchMovedAt, switchMoving } from './page-switch-latency';

/** The background passes that read layout, each waiting for a press to be served: the files that
 *  wait for it, and what reads. */
export const BACKGROUND_PASSES = {
  'still watch': {
    files: ['web/src/utils/still-watch.ts'],
    reads: 'the line at the middle of a scroll box, once the box went quiet',
  },
  'layer census': {
    files: ['web/src/utils/page-vitals.ts', 'web/src/utils/page-layer-candidates.ts'],
    reads: 'the page vitals sample, and each chunk of its pass over every element',
  },
  'reader at rest': {
    files: ['web/src/components/sessions/reader-anchor.ts'],
    reads: 'the line at the middle of a chat, once its scroll is over',
  },
  'growth turn': {
    files: ['web/src/components/sessions/growth-turns.ts'],
    // Not covered: the step's own commit puts the place back in a layout effect, which a step started
    // just before a press can run inside it (not seen yet).
    reads: 'a chat\'s window growth step, which reads its place (reader-row.ts placeIn)',
  },
  'card left': {
    files: ['web/src/components/org/on-card.ts'],
    reads: 'whether he is still on a card that holds back what came (drawn, under his pointer), every 400 ms while it does',
  },
  'layer release': {
    files: ['web/src/components/sessions/release-offscreen-layers.ts'],
    reads: 'planning a pass over a chat\'s rows, each batch it takes out, and the reader\'s place held after one comes back',
  },
  'update notice': {
    files: ['web/src/components/common/update-notice-float.ts'],
    reads: 'the floating update notice\'s place above the composers on screen, read again after the page changed (the phone layout)',
  },
  'voice keys': {
    files: ['web/src/voice/voice-keys-seen.ts'],
    reads: 'whether a press would land on the composer\'s voice keys, about once a second and after each press, only while a voice conversation is open',
  },
  'watched card': {
    files: ['web/src/components/org/WatchedCard.tsx'],
    reads: 'which of the new words of a watched thread\'s open card are in sight, once the card stands still',
  },
  'stay minute': {
    files: ['web/src/components/org/stay-minute.ts'],
    reads: 'which greyed cards whose minute is over he is still in, and whether the line he reads can be held as they leave',
  },
  'answers in sight': {
    files: ['web/src/components/org/had-on-screen.ts'],
    reads: 'whether an answer that came into sight a quarter of a second ago is still in sight, so it counts as had',
  },
} as const;
export type BackgroundPass = keyof typeof BACKGROUND_PASSES;

/**
 * The most a hold lasts: a press's from its first press, a switch's from its commit. A switch that
 * never commits, or never draws, starves nothing longer; a slow one is held to its commit, then from
 * its commit to its drawn frame. Measured (2026-12-14, WebKit on a loaded Linux dev host, a 29,000
 * node page, 30 rounds each way, tests/e2e/browser/home-to-org-commit-reads.ts): from the commit to
 * the drawn frame at most 499 ms Home > Org (332 on average) and 109 ms Org > Home, well inside the
 * bound; from the press to the commit up to 2.2 s Home > Org and 1.9 s Org > Home, so a slow
 * transition may let a pass run before its commit, on the page still shown, and its commit holds it
 * again. A bound much past 2 s would hold a stuck switch's passes for as long.
 */
export const PRESS_HOLD_MAX_MS = 2_000;

/** A press hold: from its first press until a frame asked for after the last press was painted. */
let holding = false;
let heldSince = 0;
/** Presses so far, and how many there were when the frame watched for was asked for. */
let presses = 0;
let pressesAtAsk = 0;
let watching = false;
let bound: ReturnType<typeof setTimeout> | undefined;
/** The commit whose bound already ran out (it is told once, and holds nothing more). */
let ranOutCommit: number | null = null;
/** With waiters left and no bound: the most it waits for a frame (a window whose frames stopped). */
const NO_FRAME_MS = 1_000;
/** What waits, one per key (the last asked), in the order first asked: one runs a frame. */
const waiting = new Map<unknown, { pass: BackgroundPass; run: () => void }>();
/** A waiter running now: its own pass goes on (it does not wait behind the others). */
let inTurn = false;
/** What waits for a page switch to be over (whenSwitchOver), in the order asked, each once. */
const afterSwitch = new Set<() => void>();
let installed = false;

const now = () => performance.now();

/** A switch committed and not drawn yet, within the bound from its commit. */
function switchHeld(t: number): boolean {
  const since = switchCommittedAt();
  return since !== null && t - since < PRESS_HOLD_MAX_MS;
}

/** Whether a press or a switch holds now (not counting passes that waited and still run). */
export function pressOrSwitchHeld(): boolean {
  const t = now();
  return (holding && t - heldSince < PRESS_HOLD_MAX_MS) || switchHeld(t);
}

/** Whether a page switch is in flight now: its move not committed yet, within the bound from the
 *  press that made it, or committed and its page not drawn yet, within the bound from its commit (no
 *  press alone counts: the chat's load-window bottom pin, load-bottom-pin.ts, skips its frames
 *  meanwhile, not on every key). */
export function switchInFlight(): boolean {
  const t = now();
  const moved = switchMovedAt(t);
  return (moved !== null && t - moved < PRESS_HOLD_MAX_MS) || switchHeld(t);
}

/** Whether a pass must wait now: a press or a switch holds, or passes that waited for one still run
 *  (a pass asking now goes behind them). */
export function pressServing(): boolean {
  if (inTurn) return false;
  return pressOrSwitchHeld() || waiting.size > 0;
}

/**
 * Runs `run` now if no press is being served, else once one is, in its turn: one run per `key` (the
 * last asked; a pass that asks again while it waits is not run twice), in the order first asked, one
 * a frame. It runs where reading the layout is safe: what it runs need not ask again. `pass` names
 * it (BACKGROUND_PASSES): a bound that ran out logs the passes it let go.
 */
export function whenPressServed(pass: BackgroundPass, key: unknown, run: () => void): void {
  if (!pressServing()) { run(); return; }
  waiting.set(key, { pass, run });
  keepWatching();
}

/**
 * Runs `run` now if no page switch is in flight (switchInFlight), else once it is over: in the task
 * after its page's first painted frame, at its bound, or when the window is hidden; in the order
 * asked, each `run` once however often it was asked, all in that one task. A press alone holds
 * nothing here: a label may move while a key is served.
 */
export function whenSwitchOver(run: () => void): void {
  if (!switchInFlight()) { run(); return; }
  afterSwitch.add(run);
  keepWatching();
}

/** What waited for a switch runs once none is in flight (or the window is hidden: no frame will say so). */
function settleSwitch(): void {
  if (afterSwitch.size === 0) return;
  if (switchInFlight() && !(typeof document !== 'undefined' && document.hidden)) return;
  const due = [...afterSwitch];
  afterSwitch.clear();
  for (const run of due) {
    try { run(); } catch (err) {
      log.warn('press-served', 'what waited for a page switch threw', { error: String(err) });
    }
  }
}

/** Resolves at once if no press is being served, else once one is. */
export function pressServed(pass: BackgroundPass): Promise<void> {
  if (!pressServing()) return Promise.resolve();
  return new Promise((resolve) => { whenPressServed(pass, {}, resolve); });
}

/** The listeners (main.tsx, once). */
export function installPressServed(): void {
  if (installed || typeof document === 'undefined') return;
  installed = true;
  // The press's own time (input-time.ts): its bound counts from when he pressed, not from when a
  // busy page got to its handler.
  const onPress = (e: Event) => { if (e.isTrusted) pressed(inputPressedAt(e)); };
  for (const type of ['pointerdown', 'click', 'keydown']) document.addEventListener(type, onPress, true);
  // Hidden while passes still wait their turn: no frame comes to space them by, so they run now.
  document.addEventListener('visibilitychange', () => { if (document.hidden && waiting.size + afterSwitch.size > 0) settle(); });
}

/** The chats a page load brought back show their first content (session-open-latency.ts). */
let loadShown = false;
/** True the first time: what waited for the load's order may go ahead from now on. */
export function noteLoadShown(): boolean {
  const first = !loadShown;
  loadShown = true;
  return first;
}

/**
 * Whether the person waits on a chat's full read: they have pressed a key or clicked in this page, or
 * the chats its load brought back all show their first content. Until then a chat's reads are the page
 * load's, not an open of theirs, and go in the load's order: no connection past the slots for a full
 * read, no send in the caller's own task. From then on every history read goes the new way, a column
 * still loading too. 2026-12-23, three columns loaded in WebKit from a
 * server 80 ms slower, 28 rounds in turns: sent ahead there, their first content came about 160 ms
 * later. Not the browser's navigator.userActivation: that is true too for a page only a script from
 * outside has touched (Playwright's Chromium and WebKit, right after a load).
 *
 * `hadPressed`: as it stood when the read was asked for. A press during a load speaks for what it
 * opened: the load's reads still in the line would take every place beside the slots before it.
 */
export function personWaits(hadPressed = personHasPressed()): boolean {
  return hadPressed || loadShown;
}

export function personHasPressed(): boolean {
  return presses > 0;
}

/** A press: the hold starts, or goes on to a frame that begins after this one. Exported for tests. */
export function pressed(at: number = now()): void {
  presses++;
  if (!holding) { holding = true; heldSince = Math.min(at, now()); }
  keepWatching();
}

/** A frame asked for while a hold or a waiter needs one, and a timer at the nearest bound (a hidden
 *  window draws no frames). */
function keepWatching(): void {
  if (!watching) {
    watching = true;
    pressesAtAsk = presses;
    void afterPaint().then(painted);
  }
  const t = now();
  const since = switchCommittedAt();
  let ends = Math.min(holding ? heldSince + PRESS_HOLD_MAX_MS : Infinity, since !== null && switchHeld(t) ? since + PRESS_HOLD_MAX_MS : Infinity);
  // What waits for a switch alone: a move with no press behind it (a link the page followed by
  // itself) has no press hold to end at its bound.
  const moved = afterSwitch.size > 0 ? switchMovedAt(t) : null;
  if (moved !== null) ends = Math.min(ends, moved + PRESS_HOLD_MAX_MS);
  if (!Number.isFinite(ends) && waiting.size + afterSwitch.size > 0) ends = t + NO_FRAME_MS;
  clearTimeout(bound);
  bound = Number.isFinite(ends) ? setTimeout(settle, Math.max(0, ends - t)) : undefined;
}

/** In the task after a frame's paint: the press hold ends once a frame asked for after the last
 *  press (so it began after it) was painted and no switch it made waits for its commit. */
function painted(): void {
  watching = false;
  if (holding && pressesAtAsk === presses && !switchMoving()) holding = false;
  settle();
}

/**
 * Past a bound or a frame: once nothing holds, what waited runs, one a frame (each may read the
 * page's layout, and the next one's read after its writes would lay the page out again: one layout
 * per pass, in a row, in the task after the page drew); all at once in a hidden window, which draws
 * no frames to space them by. Else the watch goes on.
 */
function settle(): void {
  const t = now();
  const since = switchCommittedAt();
  const ranOut = holding && t - heldSince >= PRESS_HOLD_MAX_MS ? 'press'
    : since !== null && since !== ranOutCommit && !switchHeld(t) ? 'switch' : null;
  if (ranOut === 'press') holding = false;
  if (ranOut === 'switch') ranOutCommit = since;
  settleSwitch();
  if (holding || switchHeld(t)) { keepWatching(); return; }
  clearTimeout(bound);
  bound = undefined;
  // How often the bound decides, in real use: a press or a switch whose page did not draw in time.
  if (ranOut && waiting.size > 0) log.info('press-served', 'a hold ran out before its page was drawn', { held: ranOut, passes: [...new Set([...waiting.values()].map((w) => w.pass))] });
  const all = typeof document !== 'undefined' && document.hidden;
  do {
    const first = waiting.entries().next();
    if (first.done) break;
    const [key, { run }] = first.value;
    waiting.delete(key);
    inTurn = true;
    try { run(); } catch (err) {
      log.warn('press-served', 'a pass that waited for a press threw', { error: String(err) });
    } finally { inTurn = false; }
  } while (all);
  if (waiting.size + afterSwitch.size > 0) keepWatching();
}

/** Tests only: no hold, nothing waiting. */
export function resetPressServedForTests(): void {
  holding = false;
  watching = false;
  loadShown = false;
  presses = pressesAtAsk = 0;
  inTurn = false;
  ranOutCommit = null;
  clearTimeout(bound);
  bound = undefined;
  waiting.clear();
  afterSwitch.clear();
}
