/**
 * The words a greyed card or box says while it stays in place (ack-stay.ts, leave-motion-stay.ts):
 * what he did on it, or where the node took it. English UI text; a group's name is read from
 * core/org/thread-groups.ts groupLabel, a thread's title is its own.
 */

/** His Acknowledge of the card or the box. */
export const ACK_WORD = 'Acknowledged';
/** A box his Follow up from its own field read (threads_box_input). */
export const FOLLOWED_WORD = 'Followed up';
/** The node moved the card to another group: "Moved to <group>". */
export const MOVED_WORD = 'Moved to';
/** The node merged the thread into another: "Merged into <title>". */
export const MERGED_WORD = 'Merged into';
/** The node closed the thread. */
export const CLOSED_WORD = 'Closed';
/** A choice he clicked on a decision, or words he typed in its field: "Chose <the option's label>", else "Replied". */
export const CHOSE_WORD = 'Chose';
/** His new answer to a decision he answered before (Change answer): "Changed to <the option or his words>". */
export const CHANGED_WORD = 'Changed to';
/** His words typed in a decision's own field. */
export const REPLIED_WORD = 'Replied';
/** His Approve of an approval on the card (a list that holds every press keeps the card in place, greyed: useAckStay `every`). */
export const APPROVED_WORD = 'Approved';
/** His Deny of an approval on the card. */
export const DENIED_WORD = 'Denied';
/** His Snooze of the thread (a list that holds every press keeps the card in place, greyed, till the stay ends). */
export const SNOOZED_WORD = 'Snoozed';
/** A card his × folds to one line, greyed in place till the stay ends (the new Threads screen's old cards). */
export const FOLDED_WORD = 'Folded';
/** His Branch out from a reply card, once the sub-thread it made is here (the new Threads screen). */
export const BRANCHED_WORD = 'Branched out';
/** His Branch out from a reply card, sent, the sub-thread not here yet. */
export const BRANCHING_WORD = 'Branching out';
/** The key beside the word of a card or box his Acknowledge greyed: it takes that press back. */
export const UNDO_WORD = 'Undo';
/** Where the Undo would be, on a greyed card or box whose press no Undo takes back (ack-stay-place.ts pressFinal): his choice, his Follow up, his answer to an approval. */
export const NO_UNDO_WORDS = "Can't be undone";
/** The key after Undo on every greyed card or box (threads_ack_clear): every greyed card and box of the list leaves now. */
export const CLEAR_ALL_WORD = 'Clear all';
/** Its name for a screen reader: the visible words first (said aloud, "click Clear all" finds it), then how many it lets go. Pure. */
export const clearAllName = (n: number): string => `${CLEAR_ALL_WORD}: ${n} greyed card${n === 1 ? '' : 's'} of this list`;
/** What a screen reader hears once his Undo put the card back live (no visible word: the card's keys keep their places). */
export const UNDONE_WORD = 'Undone';
/** The key beside the words of a card its node closed while it stays greyed: it opens the thread again. */
export const REOPEN_WORD = 'Reopen';
/** The ring's hover text on a group's greyed count says when they leave: timed from his last Acknowledge (each press starts the clock again), */
export const RING_AFTER_ACK = 'after your last Acknowledge';
/** or from his last action when a press of his other than Acknowledge is among them (the group's head says "handled": ThreadGroupHead.tsx groupStayed), */
export const RING_AFTER_PRESS = 'after your last action';
/** or, with no press of his in the list, from the first close (a node's close joins a running clock: node-close-stay.ts). */
export const RING_AFTER_CLOSE = 'after the first close';

/** The longest option label a stay says whole; a longer one is cut. */
export const CHOSE_LABEL_MAX = 40;

/**
 * The card's state word for his choice (ThreadState.tsx): "Chose" alone, since the option's label is on the
 * card where the choices were and the state's box is only as wide as the group's word; "Replied" as it is. Pure.
 */
export function stateWordOf(word: string): string {
  return word === CHOSE_WORD || word.startsWith(`${CHOSE_WORD} `) ? CHOSE_WORD : word;
}

/** What a card greyed by his choice says: "Chose <label>", the label cut at CHOSE_LABEL_MAX with an ellipsis. Pure. */
export function choseWord(label: string): string {
  const t = label.trim().replace(/\s+/g, ' ');
  if (!t) return CHOSE_WORD;
  return `${CHOSE_WORD} ${t.length <= CHOSE_LABEL_MAX ? t : `${t.slice(0, CHOSE_LABEL_MAX - 1).trimEnd()}\u2026`}`;
}

/** What a decision greyed by his Change answer says: "Changed to <label or his words>", cut as choseWord cuts. Pure. */
export function changedWord(words: string): string {
  const t = words.trim().replace(/\s+/g, ' ');
  if (!t) return CHANGED_WORD;
  return `${CHANGED_WORD} ${t.length <= CHOSE_LABEL_MAX ? t : `${t.slice(0, CHOSE_LABEL_MAX - 1).trimEnd()}\u2026`}`;
}
