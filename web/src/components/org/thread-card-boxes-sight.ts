/**
 * The boxes' block of the compact card above a chat (thread-card-boxes.tsx, `compact`): the answer in
 * sight, and a fade at its end while more is below (2026-12-06, review of the compact card).
 *
 * The answer in sight: the newest box starts with his question, the answer under it; when the window
 * cannot show the question and two lines of the answer, the block is scrolled once so the answer's
 * first line is at the window's top (his question, and the line that opens the card whole, scrolled
 * out above). Once per card shown, card paged to or new answer
 * (`key`), after the top's room settled (two frames: useTopRoom fits on the next frame, and again
 * when the window changes size until the block has been moved once); never again on a fit, never
 * once he scrolled the block of that card himself, never while he types in that card.
 *
 * The fade: `data-more` while words are below the window, as the folded description's
 * (thread-reply-card.tsx); its style is the boxes' own (thread-card-boxes.css). No Show all.
 */
import { useEffect, useRef, type RefObject } from 'react';
import { newestAnswer } from './top-card-rows';

/** Whether focus is in a field he types in, inside `card`. */
const typingIn = (card: Element | null): boolean => {
  const a = document.activeElement;
  return !!card && !!a && card.contains(a) && (a instanceof HTMLInputElement || a instanceof HTMLTextAreaElement || (a as HTMLElement).isContentEditable);
};

/** Bring the newest answer's first line to the window's top when the question would take the window (see the file's comment); whether it moved. */
function bringAnswer(ground: HTMLElement): boolean {
  const answer = newestAnswer(ground);
  if (!answer || !ground.clientHeight) return false;
  const top = answer.el.getBoundingClientRect().top - ground.getBoundingClientRect().top - ground.clientTop + ground.scrollTop;
  // The question and two lines of the answer fit from where the block stands: nothing to move.
  if (top - ground.scrollTop + 2 * answer.line <= ground.clientHeight) return false;
  const to = Math.max(0, Math.round(top));
  if (Math.abs(ground.scrollTop - to) < 1) return false;
  ground.scrollTop = to;
  return true;
}

export function useBoxesInSight(ref: RefObject<HTMLDivElement | null>, on: boolean, thread: string, key: string): void {
  // The thread whose block he scrolled himself: left where he put it until another card shows.
  const his = useRef<string | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (!on || !el) return;
    const more = () => {
      if (el.scrollTop + el.clientHeight < el.scrollHeight - 1) el.dataset.more = 'true';
      else delete el.dataset.more;
    };
    const mine = () => { his.current = thread; };
    more();
    el.addEventListener('scroll', more, { passive: true });
    for (const e of ['wheel', 'touchmove', 'keydown', 'pointerdown'] as const) el.addEventListener(e, mine, { passive: true });
    const sized = new ResizeObserver(more);
    sized.observe(el);
    for (const c of el.children) sized.observe(c);
    return () => {
      el.removeEventListener('scroll', more);
      for (const e of ['wheel', 'touchmove', 'keydown', 'pointerdown'] as const) el.removeEventListener(e, mine);
      sized.disconnect();
    };
  }, [ref, on, thread]);
  useEffect(() => {
    const el = ref.current;
    if (!on || !el) return;
    // Armed until the block was moved once: the window may still change size after the card shows
    // (its task chips load, the top's room settles), and the first look is the one that counts.
    let armed = true;
    const bring = () => {
      if (!armed || his.current === thread || typingIn(el.closest('.org-thread'))) return;
      if (bringAnswer(el)) armed = false;
    };
    let inner = 0;
    const outer = requestAnimationFrame(() => { inner = requestAnimationFrame(bring); });
    const sized = new ResizeObserver(() => { if (armed) requestAnimationFrame(bring); });
    sized.observe(el);
    return () => { armed = false; cancelAnimationFrame(outer); cancelAnimationFrame(inner); sized.disconnect(); };
  }, [ref, on, thread, key]);
}
