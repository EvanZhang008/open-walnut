/**
 * The card check's words to a writer (card-whole.ts reads the card, these say what to do): how each
 * door's refusal opens, where its writer puts the content and what its card shows, which refusal in a
 * row this is, and what the card holds (DOOR_ROOM): a refusal never asks for words its field cannot
 * hold (2026-12-17). card-whole.ts re-exports every name here. Pure but for the reply-is-card switch.
 */
import { THREAD_ANSWER_MAX, THREAD_REPLY_MAX } from './thread-answer-max.js';
import { replyIsCardNow } from './reply-is-card-switch.js';
import type { WholeDoor } from './card-whole.js';

/** Refusals of one card in a row after which its next hand-ins go as written. */
export const LET_THROUGH_AFTER = 2;

/**
 * Where else the card has room, as the door knows it: `opening`, the card is a thread this write opens
 * (thread_create: its first post is the writer's to fill); `posts`, the card draws the writer's posts
 * whole (card-face.ts postsOnCard found some). A refusal names a place only when it is one.
 */
export interface CardPlaces { opening?: boolean; posts?: boolean }

/** Where each door's writer puts the content, and how its refusal opens. */
const DOOR: Record<WholeDoor, { lead: string; into: string; shows: string }> = {
  thread: { lead: 'Not handed to the user', into: 'the summary (reply)', shows: 'its title, question, summary and buttons' },
  report: { lead: 'Not put on the user', into: 'ask_more', shows: 'its task\'s title, the ask, ask_more and the buttons' },
  letter: { lead: 'Not sent to the user', into: 'the letter\'s body', shows: 'its subject, body and buttons' },
  choice: { lead: 'Not added', into: 'the choice\'s title or its options', shows: 'its title and options' },
};

/**
 * The refusal for a card that refers to `missing`, which is not on it. It says which refusal in a
 * row this is and when the card goes as written, so a writer whose card is right is never left
 * guessing how often to send it. Pure.
 */
export function notWholeRefusal(door: WholeDoor, missing: string, refusals = 1, full = false, card: CardPlaces = {}): string {
  const d = DOOR[door];
  const next = refusalCountLine(refusals);
  return `${d.lead}: ${notWholeGap(door, missing, full, card)}, and send it again. `
    + (full
      ? `${pathFullLine(door, card)} ${next}`
      : `A file or page named by its absolute path or link is on the card. If everything it names is on it, hand it in again as it is. ${next}`);
}

/** A door's own words: how its refusal opens, where its writer puts the content, and what its card shows. */
export function doorWords(door: WholeDoor): { lead: string; into: string; shows: string } { return DOOR[door]; }

/** Which refusal in the card's row this is, and when its hand-ins go as written (every read's refusal ends with it). Pure. */
export function refusalCountLine(refusals: number): string {
  return Math.max(0, LET_THROUGH_AFTER - refusals)
    ? `This is refusal ${refusals} of ${LET_THROUGH_AFTER} for this card: after refusal ${LET_THROUGH_AFTER} its next hand-in goes as written, reworded or not.`
    : `This is refusal ${refusals} of ${LET_THROUGH_AFTER} for this card: its next hand-in goes as written, reworded or not.`;
}

/** threads_card_full (card-full.ts FULL_ASK_RULES): a path never stands for the text he sends. */
const PATH_FULL = 'A long document or evidence named by its absolute path or link is on the card; a short text he is asked to send, approve, '
  + 'post or sign is on it only when its words are written out in full.';

/**
 * The most characters of its writer's words each door's card holds in the field its refusal names
 * (DOOR `into`): a thread's summary (THREAD_REPLY_MAX), a task's ask_more (user-status.ts ASK_MORE_MAX),
 * and a letter's body or a Board choice's title and options, which have no smaller cap than the card
 * read takes whole (card-whole.ts FACE_MAX keeps THREAD_ANSWER_MAX of them and the other parts). What a
 * refusal asks to be written out fits there or goes by a way it names (2026-12-17: a 3,000-character reply he was asked to approve was refused twice for
 * not being in a summary of at most 2,000, then told the same by the card check). Guard:
 * tests/core/org/card-room-guard.test.ts reads each cap from its source.
 */
export const DOOR_ROOM: Readonly<Record<WholeDoor, number>> = { thread: THREAD_REPLY_MAX, report: 2000, letter: THREAD_ANSWER_MAX, choice: THREAD_ANSWER_MAX };

/**
 * What a text too long for the card's field does, said in the full rules' refusal: the field's room, on a
 * thread the first post that holds more (drawn whole while threads_reply_is_card is in force), and past
 * every room its path or link with the card saying it is too long to show (FULL_ASK_RULES reads that as
 * on the card). Pure but for the switch.
 */
export function roomLine(door: WholeDoor, card: CardPlaces = {}): string {
  const into = DOOR[door].into;
  // Only a thread this write opens has a first post its writer still fills, and only while the card draws it.
  const first = door === 'thread' && card.opening && replyIsCardNow()
    ? ` A longer text he is asked to approve goes whole into the first post of the thread you open (thread_create text, at most ${THREAD_ANSWER_MAX.toLocaleString('en-US')} characters): his card draws it in full until he reads it.`
    : '';
  return `On this card, ${into} holds at most ${DOOR_ROOM[door].toLocaleString('en-US')} characters.${first} `
    + `${TOO_LONG_LINE}`;
}

/** Past every room the card has: what makes a long text he sends on the card all the same, the writer's form of card-full-rules.ts TOO_LONG. */
export const TOO_LONG_LINE = `A text longer than ${THREAD_REPLY_MAX.toLocaleString('en-US')} characters that does not fit on the card is on it by its absolute path or link when the card says it is too long to show there and how many characters it has.`;

/** The full rules' path line with the door's room (notWholeRefusal, card-owed.ts). Pure but for the switch. */
export function pathFullLine(door: WholeDoor, card: CardPlaces = {}): string { return `${PATH_FULL} ${roomLine(door, card)}`; }

/**
 * The door's own words for a card's gap: what is missing, what he sees, and where its writer puts
 * the content (notWholeRefusal; card-owed.ts tells them to the writer of a card already up). Pure.
 */
export function notWholeGap(door: WholeDoor, missing: string, full = false, card: CardPlaces = {}): string {
  const d = DOOR[door];
  const gap = full ? `read alone, the card leaves unsaid: ${missing.replace(/[.\s]+$/, '')}` : `the card refers to ${missing.replace(/[.\s]+$/, '')}, which is not written on it`;
  // The card draws its first post whole until he reads it, said only when the read saw it there (card-face.ts postsOnCard).
  const seen = door === 'thread' && card.posts
    ? `${d.shows}, and your first post until he reads it); your chat and other cards are not on it`
    : `${d.shows}); the opener, your chat and other cards are not on it`;
  return `${gap}. He sees only this card (${seen}. Write that content into ${d.into}, each item on its own line`;
}

/** What a path on the card stands for, under the rules it was read with (notWholeRefusal's own line). Pure but for the switch. */
export function notWholePathLine(full: boolean, door: WholeDoor, card: CardPlaces = {}): string {
  return full ? pathFullLine(door, card) : 'A file or page named by its absolute path or link is on the card.';
}
