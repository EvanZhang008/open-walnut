/**
 * The words a greyed card or box says while it stays in place (ack-stay.ts, leave-motion-stay.ts):
 * what he did on it, or where the node took it. English UI text; a group's name is read from
 * core/org/thread-groups.ts groupLabel, a thread's title is its own.
 */
import { STATUS5_WORDS } from '../../../../src/core/org/thread-status5';

/** His Acknowledge of the card or the box. */
export const ACK_WORD = STATUS5_WORDS.acknowledged;
/** His Acknowledge of a decision (src/core/org/decision-ack.ts), where only a line says it: a toast, his own row in the chat. */
export const ACK_NOTHING_CHOSEN = `${ACK_WORD}, nothing chosen`;
/** The node moved the card to another group: "Moved to <group>". */
export const MOVED_WORD = 'Moved to';
/** The node merged the thread into another: "Merged into <title>". */
export const MERGED_WORD = 'Merged into';
/** The node closed the thread. */
export const CLOSED_WORD = 'Closed';
/** A choice he clicked on a decision, or words he typed in its field: "Chose <the option's label>", else "Replied". */
export const CHOSE_WORD = 'Chose';
/** His words typed in a decision's own field, or in a box's (threads_box_input). */
export const REPLIED_WORD = 'Replied';
/** His Approve of an approval on the card (a list that holds every press keeps the card in place, greyed: useAckStay `every`). */
export const APPROVED_WORD = 'Approved';
/** His Deny of an approval on the card. */
export const DENIED_WORD = 'Denied';
/** His Snooze of the thread (a list that holds every press keeps the card in place, greyed, till the stay ends). */
export const SNOOZED_WORD = STATUS5_WORDS.wait;
/** A card his × folds to one line, greyed in place till the stay ends. */
export const FOLDED_WORD = 'Folded';
/** The key beside the word of a card or box his Acknowledge greyed: it takes that press back. */
export const UNDO_WORD = 'Undo';
/** Where the Undo would be, on a greyed card or box whose press no Undo takes back (ack-stay-place.ts pressFinal): his choice, his Follow up, his answer to an approval. */
export const NO_UNDO_WORDS = "Can't be undone";
/** It says what it hides (2026-12-28, the user: "can we change it to hide all acknowledged"; before, "Clear all" beside "Chose Saturday" read as taking his choice back). The key after Undo on every greyed card or box (threads_ack_clear): every greyed card and box of the list leaves now. */
/** Its two parts: in a narrow card only the first is seen (thread-ack-stay.css .thread-ack-stay-more), its name still says both. */
export const CLEAR_ALL_PARTS = ['Hide all', ' acknowledged'] as const;
export const CLEAR_ALL_WORD = CLEAR_ALL_PARTS.join('');
/** Its name for a screen reader: the visible words first (said aloud, "click Hide all" finds it), then how many it lets go. Pure. */
export const clearAllName = (n: number): string => `${CLEAR_ALL_WORD}: ${n} card${n === 1 ? '' : 's'} of this list`;
/** What a screen reader hears once his Undo put the card back live (no visible word: the card's keys keep their places). */
export const UNDONE_WORD = 'Undone';
/** The key beside the words of a card another's write took out of the list (gone-stay.ts goneKey): it opens the closed thread again, */
export const REOPEN_WORD = 'Reopen';
/** ends the snooze it was given, */
export const UNSNOOZE_WORD = 'Unsnooze';
/** or goes to the thread it was merged into, or to where it moved. */
export const SHOW_WORD = 'Show';
/** What such a card says while nothing says yet where it went. */
export const GONE_WORD = 'No longer in this list';
/** The one word a narrow row of the Tree says of a card another's write took (gone-stay.ts goneShort); the whole sentence is its label's hover and name. */
export const MERGED_SHORT = 'Merged';
export const MOVED_SHORT = 'Moved';
export const GONE_SHORT = 'Gone';
/** The hover text of the ring beside a greyed card's word (stay-ring.tsx): the time it has left, */
export const hidesInWords = (seconds: number): string => `Hides by itself in ${seconds} s`;
/** or, its minute over while he is still in it, what lets it go. */
export const HIDES_AS_YOU_LEAVE = 'Hides once you leave this card';
/** The same while words of his not sent yet stand on it. */
export const HIDES_AS_WORDS_GO = 'Hides once you send or clear your words';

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
