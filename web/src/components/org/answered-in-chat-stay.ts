/**
 * A decision card in the chat whose question ended while it was drawn, by what he wrote in the chat: the turn's end files his words
 * as his answer. They are his answer on this card too, so it stands as his press on it would leave it (ack-stay.ts stayChose): its
 * question, its choices and its height as he saw them, greyed. With no such stay the box drew the thread as it is now, a later reply
 * in it and the question's own words out of it, and the card he read grew by 253 px (2026-12-29). Pure.
 */
import type { OrgThread } from '@/api/org-threads';
import { rowOf, stayChose, type AckStays } from './ack-stay';
import { ACK_WORD, REPLIED_WORD, choseWord } from './stay-words';
import { decidedOn } from './request-decided';

/**
 * `m` with each card whose question his words in the chat ended between two reads (`was`, `now`) held as his answer leaves it. Read off
 * the question, never off who wrote the row last: his words and the turn's own line are two writes, and one read may bring either first.
 * One a press here holds already keeps that.
 */
export function stayAnsweredInChat(m: AckStays, was: readonly OrgThread[] | null, now: readonly OrgThread[] | null, at: number = Date.now()): AckStays {
  if (!was || !now || was === now) return m;
  return was.reduce((held, row) => {
    const t = row.ask && !row.closed && !held.stays.has(row.id) ? rowOf(now, row) : undefined;
    const done = t && t !== row ? decidedOn(t, row.ask, { from: 0 }) : undefined;
    if (!done) return held;
    const pick = done.ended.pick, next = stayChose(held, row, at, pick ? choseWord(pick) : done.ended.acked ? ACK_WORD : REPLIED_WORD, false), stay = next.stays.get(row.id)!;
    // No press of his on this card: nothing is counted, and the chat goes on following its end.
    return { ...next, presses: held.presses, deadline: held.deadline, stays: new Map(next.stays).set(row.id, { ...stay, there: true as const }) };
  }, m);
}
