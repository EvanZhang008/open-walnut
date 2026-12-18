/**
 * The person is typing: from a key pressed in a text box until they pause or leave the text.
 *
 * What it is for (2026-12-17, task 9bceb9f2): what the page draws in the background for a server
 * write (the task list lands in a transition, useTasks.ts) is dropped by React when a key is
 * typed and started again once the key is on screen, so each key of a burst runs the bodies of
 * the list's readers once more, ahead of the frame that shows the key. Shown in vitest on a
 * stand-in page, not in a browser: one write, five keys, and the stand-in page's body ran five
 * times (tests/web/typing-holds-list-writes.test.ts). In real use the keys over their budget came
 * while the server wrote the task list, each naming the scheduler's callback and Home's largest
 * components. So what the list shows waits for the typing to end (hooks/useHeldWhileTyping.ts);
 * nothing is dropped, only shown a moment later.
 *
 * Typing starts with a key the person pressed (trusted) in a box that takes text, other than a
 * modifier alone. A phone's keyboard and an input method count (their keys come as keydown too);
 * a paste from a menu and dictation send no key, so they are as before. It ends:
 *  - `paused`: no such key for TYPING_QUIET_MS, or they left the text: Escape or Tab, an Enter or a
 *    shortcut the page took for itself, a press of the pointer outside the box that has the caret,
 *    that box losing the caret, the page hidden. Leaving ends it after the frame that follows (a
 *    key typed before then goes on), so what waited is not drawn in the frame of the press that
 *    left; a press of the pointer leaves once the press is over, however long it is held, so the
 *    row under the pointer is still the one he pressed when its click or its drop is handled;
 *  - `bound`: the burst is TYPING_HOLD_MAX_MS old. What waited shows once, after the frame of the
 *    key that reached it, and the burst goes on from there. So a list is never older than the
 *    bound while someone types without a pause, at the price of one draw between two keys.
 */
import { afterPaintOrSoon } from './after-paint';
import { isTypingField } from './focus-unless-typing';
import { log } from './log';

/**
 * Keys closer together than this are one burst. A decision, not a measure (first planned at
 * 400 ms): what waited is drawn right after the gap, its largest pieces cannot give way partway,
 * and a key typed just then waits for one. The longer the gap, the more surely a release comes at
 * a real stop and not between two words. Its price: once he stops, every reader of the task list
 * stays as it was for this long (another task's row follows up to a second after his last key),
 * unless he leaves the text first. Pinned by tests/web/typing-now.test.ts.
 */
export const TYPING_QUIET_MS = 1_000;
/**
 * The longest what waits for a burst waits. A decision as well (first planned at 10 s). At the
 * bound all that waited is drawn in one go between two keys, and a key typed before that draw
 * ends waits for it: a slow key by construction, so the bound is long. Its price: while he types
 * without ever stopping for TYPING_QUIET_MS, a row of the list can be this old. In the model
 * (vitest, a stand-in page whose bodies are busy waits, no browser:
 * tests/web/typing-burst-key-times.test.ts) a burst that passes the bound draws what waited once,
 * between two keys; how many keys that makes slow is in that file's header, run by run. Pinned by
 * tests/web/typing-now.test.ts.
 */
export const TYPING_HOLD_MAX_MS = 30_000;
/**
 * The longest a press of the pointer that is still down keeps the burst going. Only for a press
 * whose end the page never hears (a menu of the system's that took the pointer, a release the
 * engine did not report): while the pointer is down nothing that waited may be drawn, because the
 * row under it would change in the middle of a drag or a long press (review r2 R2-1: with the
 * quiet gap as this limit, a press held for more than a second let the rows go under the pointer,
 * and a long press on a ring could open again a task its agent had just completed). Ten times the
 * quiet gap: longer than a drag or a long press takes, and short for the one case it is for, where
 * the list would otherwise stay as it was until his next press or key. A real press held longer
 * than this gets what waited drawn under it, as every press did before the list was held at all.
 * Pinned by tests/web/typing-now.test.ts.
 */
export const PRESS_HELD_MAX_MS = 10_000;

const LEAVES_TEXT = new Set(['Escape', 'Tab']);
const MODIFIERS = new Set(['Shift', 'Control', 'Alt', 'Meta', 'CapsLock', 'Fn', 'AltGraph', 'OS']);

/** `typing`: with every typed key. `paused` and `bound`: once, as typing ends or reaches its bound. */
export type TypingNews = 'typing' | 'paused' | 'bound';
type Listener = (news: TypingNews) => void;

const listeners = new Set<Listener>();
/** When the burst began, or its last bound was told (null: not typing), and when its last key came. */
let burstSince: number | null = null;
let lastKeyAt = 0;
let burstBegan = 0;
/** They left the text: the burst ends after the next frame unless a key comes first. */
let leaving = false;
/** The bound was reached: told after the next frame. */
let boundDue = false;
/** When a press of the pointer outside the text began (null: none is down). The burst lasts as
 *  long as the press, PRESS_HELD_MAX_MS at most should its end never be heard. */
let pressedAt: number | null = null;
let quietTimer: ReturnType<typeof setTimeout> | undefined;
let installed = false;

const now = () => performance.now();

/** Whether the person is typing now. */
export function typingNow(): boolean {
  return burstSince !== null;
}

/** When the burst under way, or the last one, began (performance.now()), 0 when none has. A
 *  bound does not move it. */
export function typingBeganAt(): number {
  return burstBegan;
}

/** Hears the typing's news (TypingNews). Every key, not only the first: a listener that let
 *  something through meanwhile holds again. The way back it returns is final: a listener taken
 *  off hears nothing more, not even news that is being told as it is taken off (tell). */
export function onTyping(listener: Listener): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/**
 * Tells every listener, in the order they came. It walks a copy (a listener may take itself off,
 * or add one), and asks before each call whether that listener is still on: one that an earlier
 * listener of the same news took off is not called. That happens for real at the bound: the first
 * listener is the hold's release (hooks/useHeldWhileTyping.ts), which draws at once, the draw
 * runs effect cleanups, and a cleanup drops what its effect had left waiting here (review r4 B1:
 * dropped one line earlier, the list's old order still landed, and the task list drew once more
 * between two keys).
 */
function tell(news: TypingNews): void {
  for (const listener of [...listeners]) {
    if (!listeners.has(listener)) continue;
    try { listener(news); } catch (err) { log.warn('typing', 'a typing listener threw', { error: String(err) }); }
  }
}

/**
 * `land` once the person is not typing: now when they are not, else with the news that ends the
 * burst or tells its bound, never between two of its keys. Returns the way to drop it while it
 * waits. Dropped is final: it never lands after that, whoever dropped it and whenever (`waiting`
 * says so here as well, so it does not rest on how the news is told).
 */
export function whenNotTyping(land: () => void): () => void {
  if (burstSince === null) { land(); return () => {}; }
  let waiting = true;
  const stop = onTyping((news) => {
    if (!waiting || news === 'typing') return;
    waiting = false;
    stop();
    land();
  });
  return () => { waiting = false; stop(); };
}

/**
 * A timer for what draws the page: `land` runs `ms` from now, or, when that moment falls inside a
 * burst of typing, once the burst ends or reaches its bound (whenNotTyping). Returns the way to
 * drop it, before it is due and while it waits.
 *
 * Why (2026-12-18): what a timer sets is drawn when the timer is due, whatever he is doing then.
 * The task list's new order lands 3 s after a change of order (TodoPanel.tsx), and the list held
 * for his typing is let go a second after his last key: in the typing spec's rounds in a browser
 * the order then landed 0.9 s into the next burst and drew the whole list between two keys, the
 * draw the hold is there to keep away. The timers of Home and its task list that draw them are
 * listed, each with what it does when it is due while he types
 * (tests/web/key-draws-registry.json `timers`).
 */
export function laterWhenNotTyping(land: () => void, ms: number): () => void {
  let drop: (() => void) | null = null;
  const timer = setTimeout(() => { drop = whenNotTyping(land); }, ms);
  return () => { clearTimeout(timer); drop?.(); };
}

function end(): void {
  clearTimeout(quietTimer);
  quietTimer = undefined;
  burstSince = null;
  leaving = false;
  boundDue = false;
  pressedAt = null;
  tell('paused');
}

/** The quiet look: the burst ends once no key came for TYPING_QUIET_MS and no press is down
 *  (PRESS_HELD_MAX_MS for one whose end was never heard), else it looks again then. */
function look(): void {
  quietTimer = undefined;
  if (burstSince === null) return;
  const quiet = lastKeyAt + TYPING_QUIET_MS;
  const left = (pressedAt === null ? quiet : Math.max(quiet, pressedAt + PRESS_HELD_MAX_MS)) - now();
  if (left > 0) quietTimer = setTimeout(look, left);
  else end();
}

/** A typed key. Exported for tests (the page's keys come through installTypingWatch). */
export function typed(): void {
  const t = now();
  if (burstSince === null) burstSince = burstBegan = t;
  lastKeyAt = t;
  leaving = false;
  if (!quietTimer) quietTimer = setTimeout(look, TYPING_QUIET_MS);
  tell('typing');
  if (boundDue || t - burstSince < TYPING_HOLD_MAX_MS) return;
  boundDue = true;
  afterPaintOrSoon(() => {
    if (!boundDue) return;
    boundDue = false;
    if (burstSince === null) return;
    log.info('typing', 'a typing burst reached its bound: what waited for it shows now', { ms: Math.round(now() - burstSince) });
    burstSince = now();
    tell('bound');
  });
}

function endIfLeft(): void {
  if (leaving && pressedAt === null && burstSince !== null) end();
}

/** They left the text. Exported for tests. */
export function leftText(): void {
  if (burstSince === null || leaving) return;
  leaving = true;
  if (pressedAt === null) afterPaintOrSoon(endIfLeft);
}

/**
 * The pointer went down outside the text, and (`pressOver`) came up again. The press leaves the
 * text, but only once it is over: what waited is a draw of whole lists, and one that landed between
 * a press and its click would put another row, or the same row in another state, under the pointer
 * (review r1 N1: a Complete pressed on a row its agent had just completed opened it again).
 * Exported for tests.
 */
export function pressed(): void {
  if (burstSince === null) return;
  pressedAt = now();
  leaving = true;
}

export function pressOver(): void {
  if (pressedAt === null) return;
  pressedAt = null;
  if (leaving) { afterPaintOrSoon(endIfLeft); return; }
  // A key came during the press, so he types on: the quiet gap counts from that key, not from the press.
  clearTimeout(quietTimer);
  quietTimer = setTimeout(look, Math.max(0, lastKeyAt + TYPING_QUIET_MS - now()));
}

type Key = Pick<KeyboardEvent, 'isTrusted' | 'key' | 'target' | 'shiftKey' | 'altKey' | 'ctrlKey' | 'metaKey' | 'isComposing' | 'keyCode'>;

/** A box of several lines: Enter adds one unless the page takes it. */
function manyLines(el: EventTarget | null): boolean {
  const box = el as HTMLElement | null;
  return box?.tagName === 'TEXTAREA' || box?.isContentEditable === true;
}

/** An editor with a keymap of its own (TipTap's ProseMirror, CodeMirror): it takes a plain Enter
 *  for itself and prevents the default, and that Enter is a new line of the text all the same
 *  (review r2 R2-4: read as a key the page took, every new line of a note let go of what waited). */
function ownKeymap(el: EventTarget | null): boolean {
  const box = el as Element | null;
  return typeof box?.closest === 'function' && box.closest('.ProseMirror, .cm-editor') !== null;
}

/** A key pressed by the person in a box that takes text. */
function inTextBox(e: Pick<KeyboardEvent, 'isTrusted' | 'target'>): boolean {
  if (e.isTrusted !== true) return false;
  const el = e.target as Element | null;
  return !!el && typeof el.tagName === 'string' && el.tagName !== 'SELECT' && isTypingField(el);
}

/**
 * What a keydown is to the typing: a typed key, one that leaves the text, neither (null), or
 * `asked`: a key the page may take for itself, known only once its handlers ran (`askedKind`).
 * Those are a plain Enter in a box of several lines (a plain note takes it as a new line, a chat
 * box sends) and any key with Ctrl or Cmd held (Cmd+V is text, Cmd+N is the page's). A plain Enter
 * in an editor with its own keymap is typed: the editor's taking it says nothing (ownKeymap).
 */
export function keyKind(e: Key): 'typed' | 'left' | 'asked' | null {
  if (e.isTrusted !== true || MODIFIERS.has(e.key)) return null;
  if (!inTextBox(e)) return 'left';
  // An input method's own keys (its Enter picks a candidate) are text.
  if (e.isComposing || e.keyCode === 229) return 'typed';
  if (e.ctrlKey || e.metaKey) return 'asked';
  if (e.key === 'Enter') return e.shiftKey || e.altKey || ownKeymap(e.target) ? 'typed' : manyLines(e.target) ? 'asked' : 'left';
  return LEAVES_TEXT.has(e.key) ? 'left' : 'typed';
}

/** An `asked` key once the page's handlers ran: one the page took (its default prevented) left
 *  the text, one that reached the box is text. */
export function askedKind(e: Pick<KeyboardEvent, 'defaultPrevented'>): 'typed' | 'left' {
  return e.defaultPrevented ? 'left' : 'typed';
}

/** Whether a press landed in the box that has the caret: placing the caret or selecting text there
 *  is part of the typing. */
function inCaretBox(target: EventTarget | null): boolean {
  const box = document.activeElement;
  if (!box || box.tagName === 'SELECT' || !isTypingField(box)) return false;
  return box === target || (typeof box.contains === 'function' && box.contains(target as Node | null));
}

/** The listeners (main.tsx, once): capture, so they run before any of the app's handlers. */
export function installTypingWatch(): void {
  if (installed || typeof document === 'undefined') return;
  installed = true;
  const heard = (kind: 'typed' | 'left') => { if (kind === 'typed') typed(); else leftText(); };
  document.addEventListener('keydown', (e) => {
    const kind = keyKind(e);
    // After the key's own handlers: a timer runs once the whole dispatch is over.
    if (kind === 'asked') setTimeout(() => heard(askedKind(e)), 0);
    else if (kind) heard(kind);
  }, true);
  document.addEventListener('pointerdown', (e) => { if (e.isTrusted && !inCaretBox(e.target)) pressed(); }, true);
  const up = (e: Event) => { if (e.isTrusted) pressOver(); };
  document.addEventListener('pointerup', up, true);
  document.addEventListener('pointercancel', up, true);
  // The system's menu takes the release of the press that opened it (a right press outside the
  // text on macOS): no pointerup comes, and what waited stayed back for PRESS_HELD_MAX_MS. The
  // menu ends the press; where the release does come first, there is no press left to end.
  document.addEventListener('contextmenu', up, true);
  document.addEventListener('focusout', (e) => { if (inTextBox(e)) leftText(); }, true);
  document.addEventListener('visibilitychange', () => { if (document.hidden) leftText(); });
}

/** Tests only: no burst, nobody listening. */
export function resetTypingForTests(): void {
  clearTimeout(quietTimer);
  quietTimer = undefined;
  burstSince = null;
  lastKeyAt = 0;
  burstBegan = 0;
  leaving = false;
  boundDue = false;
  pressedAt = null;
  listeners.clear();
}
