/**
 * Whether he is on a card: his pointer rests on it, his caret is in it, or words he has not sent, a picture or a recording stand in it.
 * What comes then waits behind a key and never takes the card's place (top-stays.ts, actions/ask-pages.ts); once he left it, it comes
 * forward by itself. A touch screen has no pointer that rests: there a card on the page is one he may be about to press, until he
 * touches something else.
 */
import { useEffect } from 'react';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import { fieldEmpty } from './open-reply';
import { MIC_AT_WORK } from './stay-writing';
import { whenPressServed } from '@/utils/press-served';

/** How often a card that holds something back is asked whether he is on it. Off it at two looks in a row, he left. */
const LOOK_MS = 400;
// Held weakly: the last press may be on a column's Close, and that button, held, keeps the whole closed column in memory.
let down: { on: WeakRef<Node> | null; at: number } | null = null;
if (typeof document !== 'undefined') document.addEventListener('pointerdown', (e) => { down = { on: e.target instanceof Node ? new WeakRef(e.target) : null, at: performance.now() }; }, true);
const noHover = (): boolean => typeof matchMedia === 'function' && matchMedia('(hover: none)').matches;

/** `since`: when what waits came (performance.now); none: it comes now. */
export function isOnCard(root: Element | null | undefined, since = Infinity): boolean {
  if (!root?.isConnected || !root.getClientRects().length) return false;
  const active = document.activeElement;
  if (active && root.contains(active) && (active.matches('textarea, input, [contenteditable="true"]') || active.matches(':focus-visible'))) return true;
  for (const f of root.querySelectorAll('textarea')) { const frame = f.closest('.wn-input, .chat-input-box'); if (f.value.trim() || (frame && !fieldEmpty(frame))) return true; }
  if (root.querySelector(`[data-at-work], ${MIC_AT_WORK}`)) return true;
  if (!noHover()) return root.matches(':hover');
  return document.visibilityState === 'visible' && !(down && down.at > since && !root.contains(down.on?.deref() ?? null));
}

/** While `holds`, tells `left` once he is off the card `root` gives. */
export function useLeftCard(holds: boolean, root: () => Element | null | undefined, left: (since: number) => void): void {
  const card = useLeanCallback(root, []), tell = useLeanCallback(left, []);
  useEffect(() => {
    if (!holds) return undefined;
    const since = performance.now();
    let off = 0, over = false;
    const look = () => { if (over) return; off = isOnCard(card(), since) ? 0 : off + 1; if (off > 1) { off = 0; tell(since); } };
    const id = setInterval(() => whenPressServed('card left', look, look), LOOK_MS);
    return () => { over = true; clearInterval(id); };
  }, [holds]); // eslint-disable-line react-hooks/exhaustive-deps -- the two are stable
}
