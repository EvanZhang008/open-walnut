/**
 * Whether his own send takes a conversation to its end (experiment chat_send_keeps_place).
 *
 * 2026-12-15, the user: "walnut shouldn't auto go to bottom if user is reply not at bottom, most of
 * the time I want to discuss at a point, and then I send message it directly go to bottom". He reads
 * a point earlier in a conversation, writes about it, and the send threw him to the newest message.
 *
 * One rule for every conversation with a box to write in (tests/web/send-keeps-place-guard.test.ts
 * lists them): a send goes to the end only when he is there already. "There" is following the end,
 * or the place his words land being in what he sees or just under it. Anywhere else the conversation
 * stays where he reads, and the way down is his own (the arrow, a scroll).
 */

/** How far under what he sees the end may be and still count as where he is (the follow band's width). */
export const SEND_NEAR_PX = 80;

export interface SendLook {
  /** The experiment is on. Off: every send goes to the end, as before. */
  keepsPlace: boolean;
  /** The conversation follows its end now. */
  following: boolean;
  /** How far under what he sees his words land, in px (0 or less: in view); null: not drawn here. */
  gapPx: number | null;
}

/** Pure. */
export function sendGoesToEnd(look: SendLook): boolean {
  if (!look.keepsPlace || look.following) return true;
  return look.gapPx !== null && look.gapPx <= SEND_NEAR_PX;
}

/** How far a box that scrolls by itself is from its end. */
export function endGapOf(box: HTMLElement): number {
  return box.scrollHeight - box.scrollTop - box.clientHeight;
}

/**
 * How far under what he sees the row `selector` names starts in `box` (null: the row is not drawn).
 * `seenBottom`: where what he sees of the box ends, in viewport px (a box that runs on under a glass
 * composer ends above its own edge: chat-room.ts); left out: the box's own bottom edge.
 */
export function rowGapOf(box: HTMLElement | null, selector: string, seenBottom?: number): number | null {
  const row = box?.querySelector<HTMLElement>(selector);
  if (!box || !row) return null;
  return row.getBoundingClientRect().top - (seenBottom ?? box.getBoundingClientRect().bottom);
}
