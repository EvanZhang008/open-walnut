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
    // Read by shape, not instanceof: a target from another window (a popped-out list) counts too.
    const listed = (e: Event) => { const el = e.target as Partial<Element> | null; return el?.closest?.(THREADS_LIST) ? cardsHolding(el) : null; };
    const now = (e: Event) => { const inside = listed(e); if (inside) go(inside); };
    const after = (e: Event) => {
      const inside = listed(e);
      if (!inside) return;
      if (frame) cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => { frame = 0; go(inside); });
    };
    for (const x of AT_END) document.addEventListener(x, after, { capture: true, passive: true });
    for (const x of AT_ONCE) document.addEventListener(x, now, { capture: true, passive: true });
    // Only a frame asked for is cancelled: a list whose hold ends before any press asks none (a DOM with no frames too).
    return () => {
      if (frame) cancelAnimationFrame(frame);
      for (const x of AT_END) document.removeEventListener(x, after, true);
      for (const x of AT_ONCE) document.removeEventListener(x, now, true);
    };
  }, [on, go]);
}
