/**
 * Step `asks_nothing`: a message of his that only thanks or agrees ("ok, thanks") waits for no reply, and a reader knows it by its words
 * alone (plain-reaction.ts). Words are to be read by the agent, not by a rule (2026-12-28), so each one stored holds that fact itself
 * (ThreadMessage.asksNothing), and a reader can go by the mark. Nothing else is written, and nothing he sees changes: proven on each
 * card, now and after the next ordinary write (thread-step-check.ts), else the card stays as it is and is named.
 *
 * Made again whenever there are more: messages written before the readers go by the mark alone. Ids in the report, never a word. Pure.
 */
import { withHeads, type Raw } from './thread-one-shape.js';
import type { ReadBy } from './thread-one-shape-once.js';
import { readsAsPlainReaction } from './plain-reaction.js';
import { outlastsNextWrite, seenAlike, sees } from './thread-step-check.js';
import { actMarked, asksAnswer } from './thread-answer-facts.js';
import type { OrgThread, ThreadMessage } from './threads-model.js';

/** Whether a message of his asks for an answer, by what is stored of it and never by its words. */
export const asksByMarks = (m: Pick<ThreadMessage, 'via' | 'act' | 'asksNothing'>): boolean => m.via !== 'letter' && !actMarked(m) && m.asksNothing !== true;

export const NOT_MARKED = ['would_change', 'next_write'] as const;
export interface NothingAsked {
  made: Raw; /** The messages that got the mark, by id. */ marked: string[]; left?: (typeof NOT_MARKED)[number];
  /** Messages the mark reads otherwise than the words do, with the step's change: marked by a list (thread-answered-list.ts), of one id with a question, or on a card that stays. */
  otherwise: string[];
}

export function marksNothingAsked(kept: Raw, read: ReadBy, now: number): NothingAsked {
  const t = read(kept), otherwise = (x: OrgThread): string[] => x.messages.filter((m) => asksByMarks(m) !== asksAnswer(m)).map((m) => m.id);
  if (!t) return { made: kept, marked: [], otherwise: [] };
  // The mark goes on by id, so where two messages of his share one, a real question among them keeps it off both.
  const asking = new Set(t.messages.filter(asksAnswer).map((m) => m.id));
  const ids = new Set(t.messages.filter((m) => asksByMarks(m) && !asking.has(m.id) && readsAsPlainReaction(m.text ?? '')).map((m) => m.id));
  if (!ids.size) return { made: kept, marked: [], otherwise: otherwise(t) };
  const made = withHeads(kept, (h) => (h !== kept.opener && ids.has(h.id as string) ? { ...h, asksNothing: true } : h)), is = read(made)!;
  const left = !seenAlike(sees(kept, read, now), sees(made, read, now)) ? 'would_change' : !outlastsNextWrite(t, is, now) ? 'next_write' : undefined;
  return left ? { made: kept, marked: [], left, otherwise: otherwise(t) } : { made, marked: [...ids], otherwise: otherwise(is) };
}
