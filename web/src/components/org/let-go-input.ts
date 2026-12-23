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
function watchPresses(): () => void {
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
 * Calls `letGo` at his next input in a Threads list (AT_END, AT_ONCE) while `on`, with the threads
 * whose cards the input was in (`inside`): what the list keeps past a turn so nothing moves at its end
 * (the head's room here, a card's group: turn-groups.ts) moves at his own action, never by itself,
 * and never under it: a press lets go the frame after it ends, once its click was delivered, and
 * nothing of the card he acts in goes (his Acknowledge, Reply or Show on the held card). While a
 * press is down nothing lets go: a key released or a wheel turned then (the last key he typed, let
 * up after he pressed a button) goes with that press, the frame after it ends.
 * `anywhere`: his inputs outside every Threads list count too (the chat, the sidebar, another pane),
 * told with no card (an empty `inside`), and a click is told as it is delivered, before its own
 * handlers draw, as well as the frame after: for what ends at ANY input of his (shows-new-at-top.ts).
 */
export function useLetGoOnInput(on: boolean, letGo: (inside: ReadonlySet<string>) => void, anywhere = false): void {
  const go = useLeanCallback(letGo, []);
  useEffect(() => {
    if (!on) return;
    const unwatch = watchPresses();
    let frame = 0;
    // What waits for the frame after a press's end: the inputs told while it was down, then its own end.
    let waits: ReadonlySet<string>[] = [];
    let end: ReadonlySet<string> | null = null;
    // Each box over a Threads list as last seen, so a wheel is judged where it began (cardsWhereWheelBegan).
    const seen: Seen = new WeakMap();
    for (const list of document.querySelectorAll(THREADS_LIST)) {
      for (let el: Element | null = list; el; el = el.parentElement) seen.set(el, offsets(el));
    }
    const scrolled = (e: Event) => { const el = scrolledBy(e.target); if (el) seen.set(el, offsets(el)); };
    // Read by shape, not instanceof: a target from another window (a popped-out list) counts too.
    const listed = (e: Event) => {
      const el = e.target as Partial<Element> | null;
      const list = el?.closest?.(THREADS_LIST);
      if (!list) return anywhere ? NOWHERE : null;
      return (e.type === 'wheel' ? cardsWhereWheelBegan(e, list, seen) : cardsHolding(el)) ?? (anywhere ? NOWHERE : null);
    };
    const now = (e: Event) => {
      const inside = listed(e);
      if (!inside) return;
      if (pressPending()) waits.push(inside); else go(inside);
    };
    const after = (e: Event) => {
      // A click the page made itself (el.click()) is no input of his.
      if (e.type === 'click' && e.isTrusted === false) return;
      const inside = listed(e);
      // Told of his inputs anywhere, a click is told at once: its target is set, so nothing drawn
      // now moves it from under his pointer, and what his own click draws (his Send moving the
      // card he wrote in) is drawn by a list that already knows this input has ended.
      if (anywhere && e.type === 'click' && inside && !pressPending()) go(inside);
      if (inside) end = inside;
      if (!end && !waits.length) return;
      if (frame) cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        frame = 0;
        const all = end ? [...waits, end] : waits;
        waits = []; end = null;
        for (const x of all) go(x);
      });
    };
    document.addEventListener('scroll', scrolled, { capture: true, passive: true });
    for (const x of AT_END) document.addEventListener(x, after, { capture: true, passive: true });
    for (const x of AT_ONCE) document.addEventListener(x, now, { capture: true, passive: true });
    // Only a frame asked for is cancelled: a list whose hold ends before any press asks none (a DOM with no frames too).
    return () => {
      unwatch();
      if (frame) cancelAnimationFrame(frame);
      document.removeEventListener('scroll', scrolled, true);
      for (const x of AT_END) document.removeEventListener(x, after, true);
      for (const x of AT_ONCE) document.removeEventListener(x, now, true);
    };
  }, [on, go, anywhere]);
}
