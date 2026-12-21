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
 * A key counts only when it went down after the hold began: Enter on a button clicks at its keydown, so
 * the keyup of the very key that made the hold is not a next input (2026-12-20 review: the Clear all
 * bar's height let go about 100 ms after his Enter on it, a second move).
 */
const AT_END = ['pointerup', 'pointercancel'] as const;
const AT_ONCE = ['wheel', 'touchmove', 'keyup'] as const;
const THREADS_LIST = '[data-testid="org-threads"]';
const THREAD_CARD = '[data-testid="org-thread"]';

/** The threads whose cards hold `target` (a card nested in another counts for both). */
function cardsHolding(target: Partial<Element> | null): ReadonlySet<string> {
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
 * nothing of the card he acts in goes (his Acknowledge, Reply or Show on the held card).
 */
export function useLetGoOnInput(on: boolean, letGo: (inside: ReadonlySet<string>) => void): void {
  const go = useLeanCallback(letGo, []);
  useEffect(() => {
    if (!on) return;
    let frame = 0;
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
      if (!list) return null;
      return e.type === 'wheel' ? cardsWhereWheelBegan(e, list, seen) : cardsHolding(el);
    };
    // The keys that went down since the hold began (a keyup of any other is the end of the key that made it).
    const down = new Set<string>();
    // By the physical key: `key` can differ between its down and up (Shift+A goes down 'A', comes up 'a').
    const keyOf = (e: Event) => { const k = e as Partial<KeyboardEvent>; return k.code || k.key || ''; };
    const keyDown = (e: Event) => { down.add(keyOf(e)); };
    const now = (e: Event) => {
      if (e.type === 'keyup' && !down.delete(keyOf(e))) return;
      const inside = listed(e);
      if (inside) go(inside);
    };
    const after = (e: Event) => {
      const inside = listed(e);
      if (!inside) return;
      if (frame) cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => { frame = 0; go(inside); });
    };
    document.addEventListener('scroll', scrolled, { capture: true, passive: true });
    document.addEventListener('keydown', keyDown, { capture: true, passive: true });
    for (const x of AT_END) document.addEventListener(x, after, { capture: true, passive: true });
    for (const x of AT_ONCE) document.addEventListener(x, now, { capture: true, passive: true });
    // Only a frame asked for is cancelled: a list whose hold ends before any press asks none (a DOM with no frames too).
    return () => {
      if (frame) cancelAnimationFrame(frame);
      document.removeEventListener('scroll', scrolled, true);
      document.removeEventListener('keydown', keyDown, true);
      for (const x of AT_END) document.removeEventListener(x, after, true);
      for (const x of AT_ONCE) document.removeEventListener(x, now, true);
    };
  }, [on, go]);
}
