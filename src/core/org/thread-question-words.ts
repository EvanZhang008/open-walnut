/**
 * Step `question_words`: a question that waits for his choice, stored before a write kept all the words its card shows in the message that asks
 * it (thread-requests-replies.ts withShown, ask-words.ts oneQuestion), gets those no other message holds. What it said stays in it, word for
 * word, and no message is read or unread by it: nothing but that text changes. A question he has answered, or one that ends by an item of its own
 * (a letter, a Board choice, a task's report), is left. One stays as it is, named with why, where
 * the card's words are older than its asking and it was a message to him before (they were not said for it), where he would see anything else change, now or
 * after the next ordinary write (thread-step-check.ts), where both texts together are too long for one message, or where it is stored with no id. Pure.
 */
import { oneQuestion } from './ask-words.js';
import { liveHeld } from './held-marks.js';
import { isRaw, repliesIn, withHeads, type Raw } from './thread-one-shape.js';
import type { ReadBy } from './thread-one-shape-once.js';
import { saysToHim, SHOWN_MAX, wordsThenAsk, withShown } from './thread-requests-replies.js';
import { carriesWords, validReplies, type ThreadReply } from './thread-requests.js';
import { outlastsNextWrite, seenAlike, seesOf } from './thread-step-check.js';
import { norm } from './thread-text-stands.js';
import type { OrgThread } from './threads-model.js';

type Why = 'not_its_words' | 'would_change' | 'next_write' | 'too_long' | 'no_id';
/**
 * `characters`: how many more its message holds. `older`: the card's words were written before the question. `fewer`: 1 where the page counted those
 * words as an unread of their own, beside the question; they are in it now, and it still waits for him.
 */
interface Put { reply: string; characters: number; older: boolean; fewer: 0 | 1 }
export interface QuestionWords { made: Raw; put?: Put; stays?: { reply: string; why: Why } }

const messagesOn = (t: OrgThread): ThreadReply[] => [t.opener, ...t.messages].flatMap((h) => validReplies((h as { replies?: unknown } | undefined)?.replies));
/** The texts of the card but those of the message `id`. */
const othersOf = (t: OrgThread, id: string): string[] =>
  [(t.opener as { text?: string } | undefined)?.text, ...t.messages.map((m) => (m as { answer?: { text?: string } }).answer?.text), ...messagesOn(t).filter((r) => r.id !== id && saysToHim(r)).map((r) => r.text)].filter((x): x is string => !!x);

/** The question of `t` whose message lacks words of its card, with its text as a write would keep it now. */
function wanting(t: OrgThread): { r: ThreadReply; text: string } | null {
  const one = messagesOn(oneQuestion(t));
  for (const r of messagesOn(t).filter((x) => x.id && x.kind === 'ask' && !x.acted)) {
    const text = withShown(t, r, one.find((x) => x.id === r.id)?.text ?? r.text, othersOf(t, r.id!), Infinity);
    // A question kept as its message's text alone goes to no field of its own here, so it stays in the text.
    if (text !== r.text) return { r, text: r.ask && norm(r.ask) === norm(r.text) ? text : wordsThenAsk(r.text, text) };
  }
  return null;
}

export function questionWords(kept: Raw, read: ReadBy, now: number): QuestionWords {
  const t = read(kept), out: QuestionWords = { made: kept };
  if (!t || t.closed || t.state !== 'needs' || t.movedTo || t.mergedInto || t.reportAsk || liveHeld(t, 'letter') || liveHeld(t, 'choice')) return out;
  const it = wanting(t);
  if (!it) return out;
  const reply = it.r.id!;
  if (carriesWords(it.r) && (t.replyAt ?? '') < (t.needsAt ?? '')) return { ...out, stays: { reply, why: 'not_its_words' } };
  if (it.text.length > SHOWN_MAX) return { ...out, stays: { reply, why: 'too_long' } };
  const of = (r: unknown): r is Raw => isRaw(r) && r.id === reply;
  // Stored with no id, it is not one this step can name (the step message_ids gives it one).
  let found = false;
  const made = withHeads(kept, (h) => (repliesIn(h).some(of) && (found = true) ? { ...h, replies: (h.replies as unknown[]).map((r) => (of(r) ? { ...r, text: it.text } : r)) } : h)), is = read(made);
  if (!found) return { ...out, stays: { reply, why: 'no_id' } };
  const before = seesOf(t, now), after = is && seesOf(is, now), fewer = after && before.unread - after.unread === 1 ? 1 : 0;
  if (!is || !after || !seenAlike(before, after, fewer)) return { ...out, stays: { reply, why: 'would_change' } };
  if (!outlastsNextWrite(t, is, now)) return { ...out, stays: { reply, why: 'next_write' } };
  return { made, put: { reply, characters: it.text.length - it.r.text.length, older: !!t.replyAt && t.replyAt < it.r.at, fewer } };
}

type On = { node: string; thread: string };
export interface QuestionWordsReport {
  /** Questions given words of their card, and how many characters in all; `older`: those whose card's words were written before the question. */
  put: { questions: number; characters: number; older: number; /** Unread counted beside their question before. */ fewer: number; by_thread: Array<On & Put> };
  stays: Array<On & { reply: string; why: Why }>;
}
export function questionWordsReportOf<T extends On>(threads: ReadonlyArray<{ at: T; is: { question?: QuestionWords } }>): QuestionWordsReport {
  const its = threads.map(({ at, is }) => ({ on: { node: at.node, thread: at.thread }, q: is.question }));
  const put = its.flatMap(({ on, q }) => (q?.put ? [{ ...on, ...q.put }] : []));
  return {
    put: { questions: put.length, characters: put.reduce((n, x) => n + x.characters, 0), older: put.filter((x) => x.older).length, fewer: put.filter((x) => x.fewer).length, by_thread: put },
    stays: its.flatMap(({ on, q }) => (q?.stays ? [{ ...on, ...q.stays }] : [])),
  };
}
