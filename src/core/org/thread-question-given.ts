/**
 * The question of a decision that waits on him, stored where only its words said it (step `question_given` of
 * thread-one-shape-run.ts): each named one by one, with the sentence a reader found in it. A card from before decisions
 * kept their question has it in its text alone, and a later write that asks it again could not know it for the same one
 * (2026-12-29: 23 of his waiting decisions; the words he decides by went from over 17 of them).
 *
 * Written is that sentence as the question (`ask`) of its message, and of the card where the card asks that decision now, and
 * on the message that its words hold it (`askSaid`), for a client draws a question on a line of its own and he would read it twice. Nothing else: no word, no id, no time, no act or read mark, and what waits on him and what he has not read is the same
 * after it, and after the next ordinary write (thread-step-check.ts). Pure.
 *
 * Refused, and named with why: a message that is not there, one that asks him nothing any more, one that keeps a question,
 * a sentence that does not stand in it letter for letter, one with no room, and a card that asks another question already.
 */
import { isRaw, repliesIn, storedReplies, withHeads, type Raw } from './thread-one-shape.js';
import type { ReadBy } from './thread-one-shape-once.js';
import { askSaidKey } from './ask-in-words.js';
import { askStands, type RequestThread, type ThreadReply } from './thread-requests.js';
import { outlastsNextWrite, seenAlike, sees } from './thread-step-check.js';
import { THREAD_ASK_MAX } from './threads-model.js';

export interface GivenItem {
  thread: string;
  reply: string;
  /** The question, letter for letter as it stands in that message. */
  ask: string;
}
export const NOT_GIVEN = ['reply_not_found', 'not_waiting', 'has_question', 'not_there', 'no_room', 'card_asks_another', 'would_change_more', 'next_write'] as const;
type Why = (typeof NOT_GIVEN)[number];
export interface QuestionsGiven { made: Raw; /** `card`: the card took it too. */ done: Array<{ reply: string; card: boolean }>; refused: Array<{ reply: string; why: Why }>; /** How many characters the questions stored now hold. */ characters: number }

const has = (x: unknown): x is string => typeof x === 'string' && !!x.trim();

export function questionsGiven(kept: Raw, items: ReadonlyArray<Omit<GivenItem, 'thread'>>, read: ReadBy, now: number): QuestionsGiven {
  const out: QuestionsGiven = { made: kept, done: [], refused: [], characters: 0 };
  for (const x of items) {
    const one = given(out.made, x, read, now);
    if (typeof one === 'string') { out.refused.push({ reply: x.reply, why: one }); continue; }
    out.made = one.made; out.characters += x.ask.length * (one.card ? 2 : 1); out.done.push({ reply: x.reply, card: one.card });
  }
  return out;
}

function given(kept: Raw, { reply, ask }: Omit<GivenItem, 'thread'>, read: ReadBy, now: number): { made: Raw; card: boolean } | Why {
  const t = read(kept), r = storedReplies(kept).find((x) => x.id === reply);
  if (!t || !r) return 'reply_not_found';
  const waiting = storedReplies(kept).filter((x) => askStands(x as unknown as ThreadReply, t as unknown as RequestThread));
  if (!waiting.includes(r)) return 'not_waiting';
  if (has(r.ask)) return 'has_question';
  if (ask !== ask.trim() || !String(r.text ?? '').includes(ask)) return 'not_there';
  if (ask.length > THREAD_ASK_MAX) return 'no_room';
  // The decision the card itself asks: by the id both keep, else the only one that waits, where the card shows its words or its time: one only the card keeps is no message yet, and an older one left open is not that one.
  const its = kept.state === 'needs' && (has(kept.askId) && has(r.askId) ? kept.askId === r.askId : waiting.length === 1 && (kept.needsAt === r.at || String(kept.reply ?? '').trim() === String(r.text ?? '').trim()));
  if (its && has(kept.ask) && kept.ask !== ask) return 'card_asks_another';
  const card = its && !has(kept.ask);
  const made: Raw = { ...withHeads(kept, (h) => (repliesIn(h).some((x) => x.id === reply) ? { ...h, replies: (h.replies as unknown[]).map((x) => (isRaw(x) && x.id === reply ? { ...x, ask, askSaid: askSaidKey(ask, String(x.text)) } : x)) } : h)), ...(card ? { ask } : {}) };
  if (!seenAlike(sees(kept, read, now), sees(made, read, now))) return 'would_change_more';
  return outlastsNextWrite(t, read(made)!, now) ? { made, card } : 'next_write';
}
