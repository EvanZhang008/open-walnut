/**
 * His next input in a Threads list, the one release of what a list keeps in place for him: the head's
 * room and a card's group past its turn (thread-fold.tsx, turn-groups.ts), and a card he pressed that
 * holds only its place once news ended its grey (useAckStay.tsx, ack-stay-draw.ts letPlacesGo).
 */
import { useEffect } from 'react';
import { useLeanCallback } from '@/hooks/useLeanCallback';

/**
 * The inputs of his that let a kept room go, in a Threads list: the END of a press and of a key, the
 * wheel, a finger's scroll. Never a press's start: what moves then moves under his pointer before his
 * click lands (2026-12-12 review: the held card's buttons moved 21 px between his pointerdown and the click).
 * The click itself is an end too: a finger's tap leaves the field only after its pointerup (the focus
 * goes at the mouse press the engine makes of the tap), so the frame after the click is the first that
 * reads the page as his tap left it.
 */
const AT_END = ['pointerup', 'pointercancel', 'click'] as const;
const AT_ONCE = ['wheel', 'touchmove', 'keyup'] as const;
const THREADS_LIST = '[data-testid="org-threads"]';
const THREAD_CARD = '[data-testid="org-thread"]';
const NOWHERE: ReadonlySet<string> = new Set();
const ALWAYS = () => true;

/**
 * The presses of his that have not ended, page wide (a mouse button, a finger, a pen), kept while any
 * list listens (useLetGoOnInput). A press ends when its click is delivered (its target is set then:
 * nothing drawn after moves it from under his pointer) or, when it makes none (a drag let go
 * elsewhere), the frame after it went up. A press that can no longer end here is dropped: the window
 * lost the focus, a menu of the system took it (contextmenu), or the mouse moves with no button down.
 */
const down = new Set<number>();
let settling = 0;
let watchers = 0;
const settled = () => { if (settling) { cancelAnimationFrame(settling); settling = 0; } };
const pressed = (e: Event) => { down.add((e as PointerEvent).pointerId ?? 0); };
const released = (e: Event) => {
  if (!down.delete((e as PointerEvent).pointerId ?? 0) || down.size) return;
  settled();
  // A frame that runs at once (a page with no frames of its own) leaves nothing to wait for.
  let ran = false;
  const id = requestAnimationFrame(() => { ran = true; settling = 0; });
  settling = ran ? 0 : id;
};
const dropped = () => { down.clear(); settled(); };
const moved = (e: Event) => { if (down.size && (e as PointerEvent).pointerType === 'mouse' && !(e as PointerEvent).buttons) down.clear(); };
const PRESS: readonly (readonly [() => EventTarget, string, (e: Event) => void])[] = [
  [() => document, 'pointerdown', pressed], [() => document, 'pointerup', released], [() => document, 'pointercancel', released],
  [() => document, 'click', settled], [() => document, 'pointermove', moved], [() => document, 'contextmenu', dropped], [() => window, 'blur', dropped],
];
/** Follows his presses on the page till the end this returns: pressPending knows of none else. */
export function watchPresses(): () => void {
  if (!watchers++) for (const [on, type, fn] of PRESS) on().addEventListener(type, fn, { capture: true, passive: true });
  return () => {
    if (--watchers) return;
    for (const [on, type, fn] of PRESS) on().removeEventListener(type, fn, true);
    dropped();
  };
}
/** A press of his has not ended: what moves now moves under his pointer before his click lands. */
export const pressPending = (): boolean => down.size > 0 || settling !== 0;

/** The threads whose cards hold `target` (a card nested in another counts for both). */
export function cardsHolding(target: Partial<Element> | null): ReadonlySet<string> {
  const out = new Set<string>();
  for (let el = target?.closest?.(THREAD_CARD) ?? null; el; el = el.parentElement?.closest(THREAD_CARD) ?? null) {
    const id = el.getAttribute('data-thread-id');
    if (id) out.add(id);
  }
  return out;
}

/** A box's scroll offsets as last seen (at arming, then at each of its scroll events). */
type Seen = WeakMap<Element, { top: number; left: number }>;
const offsets = (el: Element) => ({ top: el.scrollTop || 0, left: el.scrollLeft || 0 });
/** What a scroll event scrolled: the element, or the page's own scroller for the document. */
const scrolledBy = (t: EventTarget | null): Element | null =>
  (t as Partial<Document> | null)?.scrollingElement ?? ((t as Partial<Element> | null)?.getBoundingClientRect ? (t as Element) : null);
const inRect = (r: DOMRect, x: number, y: number) => x >= r.left && x < r.right && y >= r.top && y < r.bottom;

/**
 * The threads whose cards held the point where his wheel began, before it scrolled anything. Chromium
 * reads a wheel's target once the list has scrolled under the pointer (the compositor scrolls first), so
 * a wheel that starts just above a held card was read inside it, which keeps it (2026-12-12, every-press
 * news case at 800 px: 36 px above the card, a 40 px wheel). How far each box above the target scrolled
 * since its last scroll event is this wheel's own scroll (its scroll event comes after the input); the
 * point moved back by it is where he began. Null when that point was outside the Threads list.
 */
function cardsWhereWheelBegan(e: Event, list: Element, seen: Seen): ReadonlySet<string> | null {
  let dx = 0, dy = 0;
  for (let el: Element | null = e.target as Element; el; el = el.parentElement) {
    const was = seen.get(el);
    if (was) { const now = offsets(el); dx += now.left - was.left; dy += now.top - was.top; }
  }
  if (!dx && !dy) return cardsHolding(e.target as Element);
  const { clientX, clientY } = e as Partial<MouseEvent>;
  if (typeof clientX !== 'number' || typeof clientY !== 'number') return cardsHolding(e.target as Element);
  const x = clientX - dx, y = clientY - dy;
  if (!inRect(list.getBoundingClientRect(), x, y)) return null;
  const out = new Set<string>();
  for (const card of list.querySelectorAll(THREAD_CARD)) {
    const id = card.getAttribute('data-thread-id');
    if (id && inRect(card.getBoundingClientRect(), x, y)) out.add(id);
  }
  return out;
}

/**
 * One who waits for his next input: `cards`, told of an input in a Threads list with the cards it was in; else of any input on
 * the page, and of no card. `may`: an input could let something of it go now; while none could, his wheel is not looked at.
 */
interface Waiter { cards: boolean; go: (inside: ReadonlySet<string>) => void; may: () => boolean }
/** An input told to those who waited when it came (`to`): one who began to wait since never hears of it. `inside`: null, in no Threads list. */
interface Told { inside: ReadonlySet<string> | null; to: readonly Waiter[] }

/**
 * Everyone on the page who waits, on ONE set of listeners: an input looks at the page once at most,
 * however many wait, and only while one of them keeps a card (`cards`). 2026-12-28: each had listeners of
 * its own, and at every wheel each read the offset of every box over the list, which lays the page out,
 * and the place of every card, the rule of the very top too, which waits all the time and reads no card
 * (tests/web/let-go-one-look.test.ts).
 */
const waiters = new Set<Waiter>();
let stop: (() => void) | null = null;
/** Each box over a Threads list as last seen, so a wheel is judged where it began (cardsWhereWheelBegan); kept only while a waiter keeps a card. */
let seen: Seen = new WeakMap();
let keepers = 0;
const scrolled = (e: Event) => { const el = scrolledBy(e.target); if (el) seen.set(el, offsets(el)); };
function keepSeen(): () => void {
  for (const list of document.querySelectorAll(THREADS_LIST)) {
    for (let el: Element | null = list; el; el = el.parentElement) seen.set(el, offsets(el));
  }
  if (!keepers++) document.addEventListener('scroll', scrolled, { capture: true, passive: true });
  return () => {
    if (--keepers) return;
    document.removeEventListener('scroll', scrolled, true);
    seen = new WeakMap();
  };
}

/**
 * Where the input `e` was, read once for all who wait. By shape, not instanceof: a target from another window (a popped-out list)
 * counts too. Only a wheel reads the page for it (where it began), so only when it could let something go: at once, or, with a
 * press of his down, once that press ends. A key and a press ask their target alone.
 */
function toldOf(e: Event): Told {
  const to = [...waiters], el = e.target as Partial<Element> | null;
  const asks = e.type !== 'wheel' || pressPending() ? (w: Waiter) => w.cards : (w: Waiter) => w.cards && w.may();
  const list = to.some(asks) ? el?.closest?.(THREADS_LIST) : null;
  return { to, inside: !list ? null : e.type === 'wheel' ? cardsWhereWheelBegan(e, list, seen) : cardsHolding(el) };
}
/** Someone hears of it. */
const heard = ({ inside, to }: Told): boolean => !!inside || to.some((w) => !w.cards);
/** Tells them; one that stopped waiting since is not told. */
function tell({ inside, to }: Told, who: (w: Waiter) => boolean = () => true): void {
  for (const w of to) if (waiters.has(w) && who(w) && (!w.cards || inside)) w.go(w.cards ? inside! : NOWHERE);
}

/** The page's one set of listeners, on while anyone waits. */
function listen(): () => void {
  const unwatch = watchPresses();
  let frame = 0;
  // What waits for the frame after a press's end: the inputs told while it was down, then its own end.
  let waits: Told[] = [];
  let end: Told | null = null;
  const now = (e: Event) => {
    const told = toldOf(e);
    if (!heard(told)) return;
    if (pressPending()) waits.push(told); else tell(told);
  };
  const after = (e: Event) => {
    // A click the page made itself (el.click()) is no input of his.
    if (e.type === 'click' && e.isTrusted === false) return;
    const told = toldOf(e);
    // Told of his inputs anywhere, a click is told at once: its target is set, so nothing drawn
    // now moves it from under his pointer, and what his own click draws (his Send moving the
    // card he wrote in) is drawn by a list that already knows this input has ended.
    if (e.type === 'click' && !pressPending()) tell(told, (w) => !w.cards);
    if (heard(told)) {
      // An end in no list never takes the place of one in a list for those who keep a card (let go in a list, its click elsewhere).
      if (end?.inside && !told.inside) waits.push(end);
      end = told;
    }
    if (!end && !waits.length) return;
    if (frame) cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => {
      frame = 0;
      const all = end ? [...waits, end] : waits;
      waits = []; end = null;
      for (const x of all) tell(x);
    });
  };
  for (const x of AT_END) document.addEventListener(x, after, { capture: true, passive: true });
  for (const x of AT_ONCE) document.addEventListener(x, now, { capture: true, passive: true });
  // Only a frame asked for is cancelled: a list whose hold ends before any press asks none (a DOM with no frames too).
  return () => {
    unwatch();
    if (frame) cancelAnimationFrame(frame);
    for (const x of AT_END) document.removeEventListener(x, after, true);
    for (const x of AT_ONCE) document.removeEventListener(x, now, true);
  };
}

function waitWith(w: Waiter): () => void {
  const unkeep = w.cards ? keepSeen() : null;
  waiters.add(w);
  stop ??= listen();
  return () => {
    waiters.delete(w);
    unkeep?.();
    if (!waiters.size) { stop?.(); stop = null; }
  };
}

/**
 * Calls `letGo` at his next input in a Threads list (AT_END, AT_ONCE) while `on`, with the threads
 * whose cards the input was in (`inside`): what the list keeps past a turn so nothing moves at its end
 * (the head's room here, a card's group: turn-groups.ts) moves at his own action, never by itself,
 * and never under it: a press lets go the frame after it ends, once its click was delivered, and
 * nothing of the card he acts in goes (his Acknowledge, Reply or Show on the held card). While a
 * press is down nothing lets go: a key released or a wheel turned then (the last key he typed, let
 * up after he pressed a button) goes with that press, the frame after it ends.
 * `letGo` runs at every key he types in a list: one that has nothing to let go sets no state, so it draws nothing.
 * `may`: whether an input could let anything go now, for a caller that also waits while none could (turn-groups.ts:
 * a card still in its turn): his wheel is looked at only while it says so. None: always.
 */
export function useLetGoOnInput(on: boolean, letGo: (inside: ReadonlySet<string>) => void, may: () => boolean = ALWAYS): void {
  const go = useLeanCallback(letGo, []);
  const could = useLeanCallback(may, []);
  useEffect(() => (on ? waitWith({ cards: true, go, may: could }) : undefined), [on, go, could]);
}

/**
 * Calls `ended` when ANY input of his ends while `on`, wherever on the page (a Threads list, the chat,
 * the sidebar, another pane), of no card: a click as it is delivered, before its own handlers draw, and
 * the frame after (shows-new-at-top.ts).
 */
export function useInputEnded(on: boolean, ended: () => void): void {
  const go = useLeanCallback(ended, []);
  useEffect(() => (on ? waitWith({ cards: false, go, may: ALWAYS }) : undefined), [on, go]);
}
