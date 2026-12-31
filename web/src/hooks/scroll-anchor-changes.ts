/**
 * What changed in a scroll box since its keeper last held its rows (useScrollAnchor.ts), judged as it
 * comes against the row that keep held: only a change at or above that row can move it. A row after
 * it in the box's order drawn again, or a row added or taken past the row after it, is laid out below
 * it; and with no row held at the very top, no change can move what the keeper holds (the box stays
 * at its top, where nothing is held). Nothing here reads the layout: the records and the order of the
 * nodes only. The row after the held one is the keeper's too: it tells a held row that moved in the
 * list by it (scroll-anchor-rows.ts stillInOrder), so a row added or taken between them, or that row
 * taken, is a change to keep for. The mark of held motion (utils/hidden-motion.ts: an attribute
 * written as Home hides and taken off as it shows) moves no box wherever it is, so it is no change.
 *
 * It holds while the box's order is the order its rows are laid out in, top to bottom: no
 * column-reverse and no `order` across rows (tests/web/scroll-anchor-order-ratchet.test.ts reads
 * every stylesheet's rules for these boxes and rows), and no rule set on a later node that moves an
 * earlier one (a `:has()` of a later node restyling an earlier one: the same test lists each, none
 * moving a row).
 *
 * Why: the keeper corrected on every commit of its owner, and the read it made there laid the whole
 * page out inside the commit, before the frame did. On a heavy page in WebKit that cost lands inside a
 * view switch: a task:updated push that arrives during the switch from Home to Org redraws the home
 * list and reads its scroll, possibly more than once. A commit that changed nothing that can move the
 * row held has nothing to put back, so the keeper skips its keep there.
 */
import { isTypingField } from '@/utils/focus-unless-typing';
import { isMotionMark } from '@/utils/hidden-motion';
import { SCROLLING_KEYS } from './scroll-anchor';
import { pressOnScrollbar } from '@/utils/scrollbar-press';

export interface RowChanges {
  /** Whether a change since the last keep may have moved the row held then. */
  moved(): boolean;
  /** A keep ran: what changed before it is held from here. `top`: it held no row, at the very top. */
  kept(top: boolean): void;
  /** Something no record shows may have moved the rows (a jump the page made): the next look says so. */
  stir(): void;
  stop(): void;
}

/** The row a keep held, and the row after it then (null: the last). */
export interface HeldRow { el: Element; next: Element | null }

/** Null where there is no MutationObserver: the keeper then keeps on every commit, as before. */
export function watchRowChanges(box: HTMLElement, held: () => HeldRow | null): RowChanges | null {
  if (typeof MutationObserver === 'undefined') return null;
  // Until the first keep, anything may have moved.
  let moved = true;
  let top = false;
  // After `a` in the box's order, not inside it.
  const after = (a: Node, n: Node) => {
    const at = a.compareDocumentPosition(n);
    return !!(at & Node.DOCUMENT_POSITION_FOLLOWING) && !(at & (Node.DOCUMENT_POSITION_CONTAINED_BY | Node.DOCUMENT_POSITION_DISCONNECTED));
  };
  // `a` itself, inside it, or after it.
  const from = (a: Node, n: Node) => n === a || (a.compareDocumentPosition(n) & (Node.DOCUMENT_POSITION_FOLLOWING | Node.DOCUMENT_POSITION_DISCONNECTED)) === Node.DOCUMENT_POSITION_FOLLOWING;
  const movesHeld = (r: MutationRecord): boolean => {
    if (isMotionMark(r)) return false;
    const h = held();
    if (!h) return !top;
    const { el, next } = h;
    // What changes in a node after the row held is laid out below it.
    if (r.type !== 'childList') return !after(el, r.target);
    // The row after it gone (taken, or drawn anew): it is no longer the one to tell a move by.
    if (next && !next.isConnected) return true;
    // Nodes added or taken: past the row after the held one (in it, or after what holds it). With
    // none after it, only strictly after the held row and what holds it: a row added right after
    // it is its next one now.
    const at = r.previousSibling;
    if (next) {
      if (from(next, r.target)) return false;
      return !(at?.isConnected && (at === next || at.contains(next) || after(next, at)));
    }
    if (after(el, r.target)) return false;
    return !(at?.isConnected && after(el, at));
  };
  const note = (records: MutationRecord[]) => { if (!moved && records.some(movesHeld)) moved = true; };
  const changes = new MutationObserver(note);
  changes.observe(box, { subtree: true, childList: true, attributes: true, characterData: true });
  return {
    moved: () => { note(changes.takeRecords()); return moved; },
    kept: (atTop) => { changes.takeRecords(); moved = false; top = atTop; },
    stir: () => { moved = true; },
    stop: () => { changes.disconnect(); },
  };
}

/** How long after a scroll of the box (by wheel, touch or key, or with no input) a commit of the owner still keeps. */
export const SCROLL_INPUT_MS = 200;
/** The keys that scroll a box; in a text field, only those that move its caret by lines or pages (SCROLLING_KEYS). */
const SCROLL_KEYS: ReadonlySet<string> = new Set([...SCROLLING_KEYS, ' ']);
/** The input that moves the box's offset: a wheel, a finger that moves (a tap moves nothing). */
const SCROLL_EVENTS = ['wheel', 'touchmove'] as const;
/** A focus this soon after a press in the box, on the element pressed or one that held it then, or on
 *  the control of a label pressed, is the press's own: a tap, which moves nothing. */
const PRESS_FOCUS_MS = 500;
/** The longest a press held on the box's own scrollbar (the thumb held still before a drag, the track
 *  held, its steps repeating) counts as a scroll going on; its release ends it sooner. */
const BOX_PRESS_MAX_MS = 5_000;
/** What ends a press held on the scrollbar: its release, or a move with no button down (an engine that
 *  sends no pointerup after a scrollbar drag). */
const RELEASE_EVENTS = ['pointerup', 'pointercancel', 'pointermove'] as const;
/** The native controls that take Space for themselves (press, tick, open) instead of scrolling. */
const SPACE_TAKEN = ['button', 'summary', 'select', ...['checkbox', 'radio', 'button', 'submit', 'reset', 'file', 'color', 'image'].map((type) => `input[type="${type}"]`)].join(', ');
/** ...and the arrows, Home and End (pick a value); a closed select and a slider take the paging keys too. */
const ARROWS_TAKEN = 'select, input[type="radio"], input[type="range"]';
const PAGING_TAKEN = 'select, input[type="range"]';

/**
 * Whether a key from the focused element can scroll the box: one inside it (or from the page itself,
 * whose keys scroll the box last scrolled) that its native control does not take, in a text field
 * only the caret's lines and pages. A widget of the page's own that takes a key cancels it
 * (preventDefault), and that is looked at by the commit (`recent`): a commit before a later handler
 * cancels it (one flushed inside a handler) sees it not cancelled, and keeps.
 */
function keyScrolls(box: HTMLElement, e: KeyboardEvent): boolean {
  if (!SCROLL_KEYS.has(e.key)) return false;
  const at = e.target instanceof Element ? e.target : null;
  if (!at || at === document.body || at === document.documentElement) return true;
  if (at.matches(e.key === ' ' ? SPACE_TAKEN : e.key === 'PageUp' || e.key === 'PageDown' ? PAGING_TAKEN : ARROWS_TAKEN)) return false;
  if (!box.contains(at)) return false;
  return !isTypingField(at) || SCROLLING_KEYS.has(e.key);
}

/**
 * A scroll moves the box before its scroll event picks the row afresh: by wheel, touch or key, and
 * with scrolling off the main thread its offset can land a frame or two after the input; or with no
 * input at all (a fling's momentum after the finger lifts, a scrollbar dragged, a smooth scroll),
 * its scroll events coming a frame after each move. A commit that soon after such input, or after a
 * scroll event of the box that is not its keeper's own correction (the keeper `mark`s those), keeps
 * (`recent`), as every commit did before. No record shows it. So do the two scrolls that come with
 * no wheel, finger or key and whose scroll event is still to come: a focus moved into the box by the
 * page (focus() with no preventScroll, or Tab, brings the element into view) and a press on the box's
 * own scrollbar (utils/scrollbar-press.ts), for as long as it is held (2026-12-15, review of the
 * keeper's quiet commits: a commit between such a scroll and its event held the row from before it,
 * and a row added under the new top moved it). A tap, a press on the box's padding or the room below
 * its rows, the focus a tap gives (to the element pressed, one that held it as it was pressed, or the
 * control of a label pressed), a typed key and a key a control takes for itself (Space on a button,
 * an arrow a handler cancelled) mark nothing: that press's commit stays free of a keep. A focus with
 * preventScroll marks too: nothing in its event tells it from one that scrolls, and telling them by
 * the box's offset would read the layout the keep reads.
 */
export function watchScrollInput(box: HTMLElement): { recent(): boolean; mark(): void; stop(): void } {
  let at = -Infinity;
  // The last key that can scroll the box, its cancel looked at by the commit; one before it that no
  // handler cancelled is in `at`.
  let key: { at: number; e: KeyboardEvent } | null = null;
  // The last press inside the box: the node pressed and every node that held it then, up to the box
  // (a node drawn anew since still has its row there, and a press on a row of a focusable box gives
  // the box its focus).
  let pressed: { at: number; path: Node[] } | null = null;
  // When a press on the box's scrollbar began, while it is held.
  let boxHeld = -Infinity;
  const mark = () => { at = performance.now(); };
  const unlisten = () => { for (const t of RELEASE_EVENTS) window.removeEventListener(t, release, true); };
  const release = (e: Event) => {
    if (e.type === 'pointermove' && (e as PointerEvent).buttons !== 0) return;
    boxHeld = -Infinity;
    unlisten();
  };
  const press = (e: Event) => {
    if (pressOnScrollbar(e, box)) {
      mark();
      boxHeld = performance.now();
      unlisten();
      for (const t of RELEASE_EVENTS) window.addEventListener(t, release, { capture: true, passive: true });
      return;
    }
    const path: Node[] = [];
    for (let n = e.target instanceof Node ? e.target : null; n; n = n === box ? null : n.parentNode) path.push(n);
    pressed = { at: performance.now(), path };
  };
  const tapsOn = (to: EventTarget | null) => !!pressed && performance.now() - pressed.at < PRESS_FOCUS_MS && to instanceof Node
    && pressed.path.some((n) => n === to || (n as Partial<HTMLLabelElement>).control === to);
  const focus = (e: Event) => { if (!tapsOn(e.target)) mark(); };
  const input = (e: Event) => {
    if (e.type !== 'keydown') { mark(); return; }
    if (!keyScrolls(box, e as KeyboardEvent)) return;
    if (key && !key.e.defaultPrevented) at = Math.max(at, key.at);
    key = { at: performance.now(), e: e as KeyboardEvent };
  };
  for (const t of SCROLL_EVENTS) box.addEventListener(t, input, { passive: true });
  window.addEventListener('keydown', input, { capture: true, passive: true });
  box.addEventListener('pointerdown', press, { capture: true, passive: true });
  box.addEventListener('focusin', focus, { capture: true, passive: true });
  return {
    recent: () => {
      const now = performance.now();
      // A key past its time goes (and with it the row it was pressed on).
      if (key && now - key.at >= SCROLL_INPUT_MS) key = null;
      return now - at < SCROLL_INPUT_MS || now - boxHeld < BOX_PRESS_MAX_MS || (!!key && !key.e.defaultPrevented);
    },
    mark,
    stop: () => {
      for (const t of SCROLL_EVENTS) box.removeEventListener(t, input);
      window.removeEventListener('keydown', input, true);
      box.removeEventListener('pointerdown', press, true);
      box.removeEventListener('focusin', focus, true);
      unlisten();
    },
  };
}

/** The window events that end an act of his on the page: a press let go, its click, a key down (Space on a key acts as it goes up, through its click). */
export const HIS_ACT_EVENTS = ['pointerup', 'click', 'keydown'] as const;

/** Keys that act on nothing by themselves. */
const BARE_KEYS: ReadonlySet<string> = new Set(['Shift', 'Control', 'Alt', 'Meta', 'CapsLock', 'Fn', 'Dead', 'Process']);

/** Whether `e` acts on the page: any press; a key, except a modifier alone and one typed into a field (its letters change what he types, Enter sends it). Pure. */
export const actsOnPage = (e: { type: string; key?: string; inField?: boolean }): boolean =>
  e.type !== 'keydown' || (!BARE_KEYS.has(e.key ?? '') && (!e.inField || e.key === 'Enter'));

/** The longest an act counts as still being laid out when no frame comes (a window hidden or minimized draws none). */
export const HIS_ACT_MAX_MS = 250;

/** The last act's number on this page (watchHisAct). */
let lastAct = 0;

/**
 * Whether a keep of the row he reads is his own doing. `since`: input of his since the row was read
 * (hisSince). Else it is his while an act of his is being laid out (`live`, watchHisAct), and only
 * with no part of a row pressed (`pressed`, how many): a part he pressed in holds to the pixel through
 * every step. The act alone decides, whatever its first keep read: Enter on a key is no input that
 * scrolls, so a keep by the keys reads no input of his at its first step either (2026-12-21: carrying
 * the first keep's verdict held the card for the mouse and let it jump 32 px for the keys). Pure.
 */
export const hisActKeep = (since: boolean, live: boolean, pressed: number): boolean => since || (live && pressed === 0);

/**
 * An act of his whose change is still being laid out. One press lays out in more than one step: the
 * commit his press made, then what a child drew after it (a card's box he cleared goes, and the card's
 * Earlier line comes in a render of its own). The keeper's keep at the commit reads the row again, so
 * the next step, a resize in the same frame, read as news with no input of his since and held the part
 * in the middle of his view: the Earlier line drawn above that part pushed the card up by its height
 * (2026-12-21, a real list at 1256 px with motion off: Clear all moved the first card 32 px, three
 * fixes elsewhere missed it). Each act has a number (`act`, 0 when none is being laid out): while one
 * is, a keep of the row he reads is his own doing (hisActKeep, read by useScrollAnchor.ts hisStill). A wheel or a pointer move acts on nothing, and a pointer still held
 * down is his already (hisSince). A press and its click, or two keys with no frame drawn between them,
 * are one act: it is over once a frame is drawn after its last event, and as the page is hidden. With
 * no frame drawn (a window hidden or minimized draws none, where news would count as his for as long
 * as it stays so) it ends HIS_ACT_MAX_MS after the task of that event: counted from the event itself,
 * a commit that took longer than the bound ended the act before its own frame.
 * Numbers are the page's, not the watcher's: a list drawn again never meets a number it judged before.
 * `sends`: that act is Enter in a field he writes in, and nothing else: it opens nothing under his finger.
 * `frame`, `later` and `timer`: the page's frame callback, a task after it, and a timer (tests pass their own).
 */
export function watchHisAct(
  frame: (run: () => void) => void = (run) => { if (typeof requestAnimationFrame === 'function') requestAnimationFrame(run); else run(); },
  later: (run: () => void) => void = (run) => { setTimeout(run, 0); },
  timer: (run: () => void, ms: number) => void = (run, ms) => { setTimeout(run, ms); },
): { act(): number; sends(): boolean; stop(): void } {
  let live = 0;
  let events = 0;
  let sent = false;
  let stopped = false;
  const on = (e: Event) => {
    // The node the event began on: at the window a target inside a shadow tree reads as its host.
    const first = typeof e.composedPath === 'function' ? e.composedPath()[0] : e.target;
    const el = first instanceof Element ? first : e.target instanceof Element ? e.target : null;
    if (!actsOnPage({ type: e.type, key: (e as KeyboardEvent).key, inField: !!el && isTypingField(el) })) return;
    const send = e.type === 'keydown' && !!el && isTypingField(el);
    sent = live ? sent && send : send;
    if (!live) live = ++lastAct;
    const mine = ++events;
    // Only the act's last event ends it: an earlier one's frame comes while the later one is laid out.
    const over = () => { if (events === mine) live = 0; };
    // A frame callback runs before its frame's layout and its resize observers; the task after it runs once the frame is drawn.
    frame(() => later(over));
    later(() => timer(over, HIS_ACT_MAX_MS));
  };
  const hidden = () => { if (document.visibilityState === 'hidden') live = 0; };
  for (const t of HIS_ACT_EVENTS) window.addEventListener(t, on, { capture: true, passive: true });
  document.addEventListener('visibilitychange', hidden);
  return {
    act: () => (stopped ? 0 : live),
    sends: () => !stopped && !!live && sent,
    stop: () => {
      stopped = true;
      for (const t of HIS_ACT_EVENTS) window.removeEventListener(t, on, true);
      document.removeEventListener('visibilitychange', hidden);
    },
  };
}
