/**
 * A question the turn put to the user that is on no card once its lines are written. A turn is one line per card, its last one's:
 * a decision said before more work, then a line of that card that says it is done, or at work, or asks something else, took the
 * question off with nobody told, and the user was never asked (2027-01-01). Whether it still stands is read off the card as it is
 * after the writes, so a decision that waits there beside the later line is told of by nobody.
 */
import type { CardTag } from '../../lib/card-tag.js';
import { closesNow } from '../../lib/card-turn.js';
import { decisionsAsked, sameDecisionExactly, threadWords } from './ask-alike.js';
import type { LineRefusal } from './reply-card-told.js';
import { refusal } from './reply-card-told.js';
import { readChatKept } from './thread-chat-kept.js';
import { personsReply, type OrgThread, type ThreadMessage } from './threads-model.js';
import type { Arrived } from './turn-arrivals.js';

const asks = (c: CardTag): boolean => c.state === 'needs' && !c.noAsk && !!c.ask?.trim();
/** A decision line, and which of the turn's messages it stood in. */
export interface PutAside { card: CardTag; msg: number }
/** A message of his: the number the agent names it by, and how many of the turn's messages were written before it came (turn-arrivals.ts). */
export interface HisSince { no?: number; after: number }

/**
 * The decision lines of `reads` (the turn's, in order) a later line of their card came after; not where one of those closes the card or answers on his
 * words, nor where the card's next decision line says it is the same one in other words: that question is judged by that line.
 */
export const askedBefore = (reads: ReadonlyArray<{ cards: readonly CardTag[] }>, of: readonly number[] = []): PutAside[] => {
  const at = reads.flatMap((r, i) => r.cards.filter((c) => !c.merge).map((card) => ({ card, msg: of[i] ?? i }))), lines = at.map((x) => x.card);
  return at.filter(({ card: c }, i) => {
    const later = asks(c) ? lines.slice(i + 1).filter((y) => y.thread === c.thread) : [], next = later.find((y) => y.state === 'needs');
    return later.length > 0 && !later.some((y) => closesNow(y) || !!y.words) && !(next && asks(next) && next.decision === 'same');
  });
};

/** His messages that came while the turn went on: on a card (`threads`), or in the chat alone. */
export async function hisSince(taskId: string, sid: string, threads: readonly OrgThread[], arrived: Arrived): Promise<HisSince[]> {
  const kept = (await readChatKept(taskId)).filter((k) => k.sid === sid), all = [...threads.flatMap((t) => t.messages.filter(personsReply)), ...kept];
  return [...new Map(all.map((m) => [m.id, { ...(m.req !== undefined ? { no: m.req } : {}), after: arrived(m as ThreadMessage) }])).values()].filter((m) => m.after > 0);
}

/**
 * What the session is told of those of them (`asked`) no card of `threads` asks now, each once. He may have answered one before the later line came
 * (`his`, anywhere in this chat): then it is told that he wrote, never to ask him again what he just said.
 */
export function questionsGone(asked: readonly PutAside[], threads: readonly OrgThread[], his: readonly HisSince[] = []): LineRefusal[] {
  const gone = asked.filter(({ card: c }) => {
    const t = threads.find((x) => x.id === c.thread || x.was?.includes(c.thread));
    return !!t && !t.closed && !decisionsAsked(t).some((d) => sameDecisionExactly({ ask: threadWords(d).ask }, { ask: c.ask }));
  });
  return [...new Map(gone.map(({ card: c, msg }) => {
    const since = his.filter((m) => m.after > msg);
    return [`${c.thread} ${c.ask!}`, refusal.askGone(c, since.length ? since.flatMap((m) => m.no ?? []) : undefined)];
  })).values()];
}
