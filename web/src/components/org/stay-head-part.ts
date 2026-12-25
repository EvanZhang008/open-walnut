/**
 * What is left for him on a card his presses hold, for its head at his press (ConversationStatus.tsx
 * useHeadStatus, through conversation-status.ts heldHeadStatus): a thin call of the one reading,
 * thread-pressed.ts leftOnPress, the thread as it will be once his presses are written, read from the one
 * status list (src/core/org/thread-status5.ts). Nothing is judged here.
 * A stay's boxes are passed on as the card gave them, each with the time it showed; none is taken apart.
 */
import type { OrgThread } from '@/api/org-threads';
import { needsHim5, type ThreadStatus5 } from '../../../../src/core/org/thread-status5';
import type { HeadStatus, ServedStatus5 } from './conversation-status';
import { leftOnPress, type Press, type Pressed } from './thread-pressed';

/** The boxes his presses greyed on a card, as its head is told them (ConversationStatus.tsx doneOn: `<box id>@<time shown>`), as presses. Pure. */
const pressedOf = (boxes: readonly string[]): Pressed => boxes.map((b) => { const i = b.lastIndexOf('@'); const at = b.slice(i + 1); return { id: b.slice(0, i), ...(at ? { at } : {}) }; });

/** The status the head of card `t` says for what his presses left on it: `boxes` as doneOn names them, `card` for the whole card by his words, `acks` by its own Acknowledge; null with none, or not known. Pure but for the clock. */
export function headLeft(t: OrgThread, boxes: readonly string[] | 'card' | 'acks' | null): HeadStatus | null {
  if (!boxes) return null;
  return leftOnPress(t, typeof boxes === 'string' ? boxes : pressedOf(boxes)).status;
}

/**
 * The status of card `t` for the count at the list's top, `pressed` the boxes his presses greyed on it: the word its head
 * says, so the two change at the same press. The served one, and while that still asks him, what his presses leave
 * (leftOnPress); not known: the served one, as the head goes on saying it. Undefined with none served. Pure.
 */
export function statusAfter(t: OrgThread & ServedStatus5, pressed: readonly Press[], now: number): ThreadStatus5 | undefined {
  const served = t.status5?.thread;
  return pressed.length && needsHim5(served) ? leftOnPress(t, pressed, now).status ?? served : served;
}
