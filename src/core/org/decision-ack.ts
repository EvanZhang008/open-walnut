/**
 * The user's Acknowledge on a decision that waits on him: he closes the question and picks nothing. It is no yes to any of
 * its options, the recommended one included, and never counts as his words for a step that needs his consent.
 *
 * It goes as one fixed message through the door his typed answer to that decision takes, so every place a decision waits (a
 * thread, a question kept open beside it, a letter, a Board choice, the card of a task below) ends it the way it ends one he
 * answered, the task that asked is told, and a server or a client from before this reads plain words that say the same. Only
 * his press on that decision writes it: "Acknowledge all" and his words in the chat never settle a decision. Pure, browser-safe.
 */
import { cardAnswerReadings } from '../user-status.js';

/** What his press sends. The task that asked reads it as it stands. Never reworded without the old text kept in READ_AS. */
export const DECISION_ACK_TEXT = 'I acknowledged this question and closed it without choosing. This approves none of its options, the recommended one included. Ask me again only if you still need it and have something new to say.';
/** Every wording a stored message may hold. */
const READ_AS: ReadonlySet<string> = new Set([DECISION_ACK_TEXT]);

/** What a letter's or a Board choice's card says it ended with. */
export const DECISION_ACK_OUTCOME = 'You acknowledged this without choosing.';

/** What the task that asked is to make of it, beside the press itself. */
export const DECISION_ACK_NEXT = 'That approves no option: take no step that needed this answer. Go on with whatever does not need it, and ask again only when you still need it and have something new.';
/** The same, before the words that say what to do on a Board. */
export const DECISION_ACK_BOARD = `${DECISION_ACK_NEXT} Update that section`;

const flat = (s: string): string => s.replace(/\s+/g, ' ').trim();

/** `text` is that press, bare or in the frame a card's answer is sent in (user-status.ts askAnswerText). Pure. */
export const isDecisionAck = (text: string | undefined): boolean =>
  !!text && text.length >= DECISION_ACK_TEXT.length && (READ_AS.has(flat(text)) || cardAnswerReadings(text).some((r) => READ_AS.has(flat(r.words))));
