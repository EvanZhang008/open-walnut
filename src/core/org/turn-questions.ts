/**
 * A question the turn put to the user that is on no card once its lines are written. A turn is one line per card, its last one's:
 * a decision said before more work, then a line of that card that says it is done, or at work, or asks something else, took the
 * question off with nobody told, and the user was never asked (2027-01-01). Whether it still stands is read off the card as it is
 * after the writes, so a decision that waits there beside the later line is told of by nobody. Pure.
 */
import type { CardTag } from '../../lib/card-tag.js';
import { closesNow } from '../../lib/card-turn.js';
import { decisionsAsked, threadWords } from './ask-alike.js';
import type { LineRefusal } from './reply-card-told.js';
import { refusal } from './reply-card-told.js';
import { norm } from './thread-text-stands.js';
import type { OrgThread } from './threads-model.js';

const asks = (c: CardTag): boolean => c.state === 'needs' && !c.noAsk && !!c.ask?.trim();
/**
 * The decision lines of `reads` (the turn's, in order) a later line of their card came after; not where one of those closes the card or answers on his
 * words, nor where the card's next decision line says it is the same one in other words: that question is judged by that line.
 */
export const askedBefore = (reads: ReadonlyArray<{ cards: readonly CardTag[] }>): CardTag[] => {
  const lines = reads.flatMap((r) => r.cards.filter((c) => !c.merge));
  return lines.filter((c, i) => {
    const later = asks(c) ? lines.slice(i + 1).filter((y) => y.thread === c.thread) : [], next = later.find((y) => y.state === 'needs');
    return later.length > 0 && !later.some((y) => closesNow(y) || !!y.words) && !(next && asks(next) && next.decision === 'same');
  });
};

/** What the session is told of those of them (`asked`) no card of `threads` asks now, each once. */
export function questionsGone(asked: readonly CardTag[], threads: readonly OrgThread[]): LineRefusal[] {
  const gone = asked.filter((c) => {
    const t = threads.find((x) => x.id === c.thread || x.was?.includes(c.thread));
    return !!t && !t.closed && !decisionsAsked(t).some((d) => norm(threadWords(d).ask ?? '') === norm(c.ask!));
  });
  return [...new Map(gone.map((c) => [`${c.thread} ${norm(c.ask!)}`, refusal.askGone(c)])).values()];
}
