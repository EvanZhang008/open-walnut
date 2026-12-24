/**
 * The card checks' words to a writer (card-whole.ts and card-kind-read.ts read the card, these say what
 * to do): where each door's writer puts the content, what its card shows and holds (DOOR_ROOM: no note
 * asks for words its field cannot hold, 2026-12-17), and the one line a gap is told in. card-whole.ts
 * re-exports every name here. Pure.
 */
import { THREAD_ANSWER_MAX, THREAD_REPLY_MAX } from './thread-answer-max.js';
import type { WholeDoor } from './card-whole.js';

/** Where each door's writer puts the content, how its refusal opens (card-kind-read.ts), and what its card shows. */
const DOOR: Record<WholeDoor, { lead: string; into: string; shows: string }> = {
  thread: { lead: 'Not handed to the user', into: 'the summary (reply)', shows: 'its title, question, summary and buttons' },
  report: { lead: 'Not put on the user', into: 'ask_more', shows: 'its task\'s title, the ask, ask_more and the buttons' },
  letter: { lead: 'Not sent to the user', into: 'the letter\'s body', shows: 'its subject, body and buttons' },
  choice: { lead: 'Not added', into: 'the choice\'s title or its options', shows: 'its title and options' },
};

/** A door's own words: how its refusal opens, where its writer puts the content, and what its card shows. */
export function doorWords(door: WholeDoor): { lead: string; into: string; shows: string } { return DOOR[door]; }

/**
 * The most characters of its writer's words each door's card holds in the field its words name (DOOR
 * `into`): a thread's summary (THREAD_REPLY_MAX), a task's ask_more (user-status.ts ASK_MORE_MAX), and a
 * letter's body or a Board choice's title and options, which have no smaller cap than the card read takes
 * whole (card-whole.ts FACE_MAX). Guard: tests/core/org/card-room-guard.test.ts reads each cap from its source.
 */
export const DOOR_ROOM: Readonly<Record<WholeDoor, number>> = { thread: THREAD_REPLY_MAX, report: 2000, letter: THREAD_ANSWER_MAX, choice: THREAD_ANSWER_MAX };

/** Past the room the card has: what makes a long text he sends on the card all the same, the writer's form of card-full-rules.ts TOO_LONG. */
export const TOO_LONG_LINE = `A text longer than ${THREAD_REPLY_MAX.toLocaleString('en-US')} characters that does not fit on the card is on it by its absolute path or link when the card says it is too long to show there and how many characters it has.`;

/** What the card's field holds, and what a text too long for it does. Pure. */
export const roomLine = (door: WholeDoor): string => `On this card, ${DOOR[door].into} holds at most ${DOOR_ROOM[door].toLocaleString('en-US')} characters. ${TOO_LONG_LINE}`;

/** The one line a gap is told in, on the write's own answer (`to_fix`) and later (card-owed.ts): the card stands as written. A letter cannot be edited, so it names no fix. Pure. */
export const gapLine = (door: WholeDoor, missing: string): string =>
  `his card shows ${DOOR[door].shows}, and read alone it leaves unsaid: ${missing.replace(/[.\s]+$/, '')}.${door === 'letter' ? '' : ` Write that in ${DOOR[door].into} (at most ${DOOR_ROOM[door].toLocaleString('en-US')} characters), a long text by its absolute path or link.`}`;
