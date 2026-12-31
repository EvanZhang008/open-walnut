/**
 * His older messages on a card that are in no Request, told to the agent as it is about to write there (2026-12-30: a card
 * of many messages with one title over a few of them, the rest in boxes that said only "Message"). A few by number and first words,
 * and the one call that places them (request-call.ts); said once, and again when the list is another. Nothing is placed here.
 * What was told is kept in memory: a restart tells it once more.
 */
import { saidOf } from './thread-chat-first.js';
import type { RequestNote } from './request-place.js';

/** At most this many are named at a time. */
export const LOOSE_MAX = 5;
const told = new Map<string, string>();
const keyOf = (loose: NonNullable<RequestNote['loose']>): string => loose.map((m) => m.id).join(' ');

/** `note` without its loose messages where the agent of `taskId` was told of these very ones on `thread`. */
export function looseNews(taskId: string, thread: string, note: RequestNote): RequestNote {
  if (!note.loose || told.get(`${taskId} ${thread}`) !== keyOf(note.loose)) return note;
  const { loose: _told, ...rest } = note;
  return rest;
}

/** That note went out. */
export function noteLooseTold(taskId: string, thread: string, note: RequestNote | undefined): void {
  if (note?.loose) told.set(`${taskId} ${thread}`, keyOf(note.loose));
}

/** The words of it in the note on his message; '' for none. Pure. */
export function looseWords(thread: string, note: RequestNote): string {
  if (!note.loose?.length) return '';
  const named = note.loose.slice(0, LOOSE_MAX).map((m) => (m.no === undefined ? m.id : `#${m.no}`)), call = (request: object): string => JSON.stringify({ id: thread, request });
  return ` In no Request there: ${saidOf(note.loose.map((m) => ({ ...(m.no === undefined ? {} : { req: m.no }), text: m.text })), LOOSE_MAX)}. Place them: thread_update ${call({ title: '...', about: '...', messages: named.slice(0, 2) })}${note.others.length || note.now?.no !== undefined ? `, or in an older one ${call({ in: `#${note.others[0]?.no ?? note.now!.no}`, messages: named.slice(0, 1) })}` : ''}.`;
}

/** Tests only. */
export const resetLooseTold = (): void => told.clear();
