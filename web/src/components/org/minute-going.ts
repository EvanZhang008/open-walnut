/**
 * The commit in which cards leave by their own minute (stay-minute.ts), around the line he reads. A list's keeper holds the card
 * under the pointer or the one pressed last before the line at the middle, and after an Acknowledge both are most often the card
 * that leaves: held by it, the lines under it rose by its height a minute later. So while such cards go the keeper reads him by the
 * middle line alone (useThreadsHold.ts readCard asks `minuteGoes`), whatever the pointer rests on; only a field he types in comes first.
 */
import { flushSync } from 'react-dom';
import { SCROLL_REPICK_EVENT } from '@/hooks/scroll-anchor';
import { stayBox, unstayBox } from './leave-scroll';

let going = false;
/** Cards leave by their minute in this very commit. */
export const minuteGoes = (): boolean => going;

/** Draws `draw` at once, the keepers of `boxes` holding the middle line through it. The pointer read as on no card is no leave of his: the room at the top waits (stayBox). */
export function goAroundHisLine(boxes: Iterable<HTMLElement>, draw: () => void): void {
  const held = [...new Set(boxes)];
  going = true;
  try {
    for (const box of held) { stayBox(box); box.dispatchEvent(new (box.ownerDocument.defaultView?.Event ?? Event)(SCROLL_REPICK_EVENT)); }
    flushSync(draw);
  } finally {
    going = false;
    for (const box of held) unstayBox(box);
  }
}
