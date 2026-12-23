/**
 * A floating card (ThreadFloat.tsx) that waits on his decision opens at what he decides: his old
 * messages and answers stand over it, and the card opened on them with the question and its choices
 * past its end (2026-12-23, his own data at 1440 x 900: a 630 px card, the question 1043 px down). The
 * old talk gives way first, a scroll up from it. It lands again while the card still settles (a picture
 * above it loads), until his first input.
 */
import { jumpTo, untilHisInput } from '@/hooks/scroll-jump';
import { frameLater } from '@/utils/frame-later';
import { pinnedOf } from './keys-below';

const DECISION = '.org-thread-box[data-kind="decision"]';
/** The float's own edge over its card (top-thread-row.css .top-row-float). */
const EDGE = 6;

/** The card just put in `box` starts at its top, or, waiting on him, with its decision in sight, kept there until he does something. Answers its stop. */
export function landOnDecision(box: HTMLElement): () => void {
  const land = () => {
    const card = box.querySelector<HTMLElement>('.org-thread'), decision = box.querySelector(DECISION);
    if (!card || !decision) return;
    // The card's head and its last rows stay pinned over its words: what they cover is not in sight.
    const { head, foot } = pinnedOf(card), view = box.getBoundingClientRect(), d = decision.getBoundingClientRect();
    box.style.scrollPaddingTop = `${head + EDGE}px`;
    if (d.top < view.top + head - 1 || d.bottom > Math.min(view.bottom, foot) + 1) jumpTo(decision, { block: 'start' });
  };
  box.style.scrollPaddingTop = `${EDGE}px`;
  if (box.firstElementChild) jumpTo(box.firstElementChild, { block: 'start' });
  land();
  const again = frameLater(land);
  const settling = new ResizeObserver(again);
  for (const el of [box, ...box.children]) settling.observe(el);
  const stop = () => { settling.disconnect(); again.cancel(); };
  const input = untilHisInput(stop);
  return () => { stop(); input.stop(); };
}
