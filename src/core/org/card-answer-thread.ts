/**
 * His answer from a card goes to the thread that asked. He taps an option on the report's ask, or on a
 * row of Needs you; that answer reaches the session as a chat message (`Answer to "<ask>": <words>`,
 * user-status.ts askAnswerText) naming no thread, so filed as it is it would open a new thread beside
 * the one that asked.
 *
 * Here the answer finds its thread, by the question it quotes alone: a thread of this one task that
 * asks it word for word (same-ask.ts exactWords, or cut the way a button quotes a long one), whatever he
 * answered. A question in other words, with detail added or left out, is another one, also when his pick
 * is one of its options: his words stay in the chat, where the session reads them with the question they
 * answer, and it says itself which card they end (`words=` on a card line, answer-said.ts). No thread
 * ends on a guess.
 *
 * A thread still waiting on him comes first, and one already answered takes a resend of the same
 * answer. Two that fit alike are no answer (null): the message is filed as any other. An ask that holds
 * `": ` itself reads more than one way (user-status.ts cardAnswerReadings): each reading is tried, and
 * his words are what follows the ask the thread asks (readingFor).
 *
 * Readers: thread-capture.ts (the message is filed under it, never a new thread) and the send routes
 * (cardAnswerLetter: a live decision letter that thread holds is answered with his words, once,
 * through letter-follow-up.ts; only for a task that keeps Threads). Pure but for cardAnswerLetter's reads.
 */
import { askFormFrom, cardAnswerReadings, type CardAnswer } from '../user-status.js';
import { exactWords } from '../same-ask.js';
import { decisionsAsked } from './ask-alike.js';
import { holdsDecisionId } from './ask-id-words.js';
import { threadAskText } from './thread-task-ask.js';
import { liveLetter } from './letter-thread-model.js';
import type { OrgThread } from './threads-model.js';
import { repliesOn } from './thread-return.js';
import { asksDecision } from './undecided.js';

type AskingThread = Pick<OrgThread, 'id' | 'state' | 'closed' | 'movedTo' | 'ask' | 'reply' | 'title' | 'options' | 'letter' | 'reportAsk' | 'opener' | 'updatedAt'> & Partial<Pick<OrgThread, 'messages'>>;

/** The card as it asks each decision that waits on it (ask-alike.ts), one it keeps under newer words too; as it stands when none does: he may resend an answer. */
const asking = (t: AskingThread): AskingThread[] => { const of = decisionsAsked({ ...t, messages: t.messages ?? [] } as OrgThread); return of.length ? of : [t]; };

/** A question as a card answer can quote it: whole, and as a button quotes a long one (askFormFrom's summary). */
const asQuoted = (ask: string): string[] => [exactWords(ask), exactWords(askFormFrom(ask).summary)].filter(Boolean);

/**
 * The questions a thread asks him, as a card answer can quote them: its ask or summary, its report's ask, the node's first
 * post, its letter's subject (the title). Read once a
 * thread, as one card answer is held against every open thread of a node.
 */
function asked(t: AskingThread): ReadonlySet<string> {
  const asks = [...asking(t).map(threadAskText), t.reportAsk?.ask, t.opener?.text, t.letter ? t.title : undefined].filter((a): a is string => !!a?.trim());
  return new Set(asks.flatMap(asQuoted));
}

/**
 * The reading of the message whose ask is one the thread asks, or null. The longest one: the writer quotes the ask whole, so
 * a shorter one that fits too is a piece of it, with the rest of the ask read as his words.
 */
const readingFor = (asks: ReadonlySet<string>, readings: readonly CardAnswer[]): CardAnswer | undefined =>
  readings.filter((r) => asks.has(exactWords(r.ask))).at(-1);

/** Whether the message is a card answer that quotes the question `ask`. Pure. */
export const quotesAsk = (ask: string, text: string): boolean => !!readingFor(new Set(asQuoted(ask)), cardAnswerReadings(text));

/**
 * The thread a card answer goes to with the reading of the message it asks (the ask he answered and
 * his words), or null (not a card answer, no thread asks it, or two do). Among several, the one alone
 * with the longest quoted ask wins (one thread's ask can be the piece of another's before its inner `": `). Pure.
 */
export function cardAnswerFit<T extends AskingThread>(threads: readonly T[], text: string): { thread: T; card: CardAnswer } | null {
  const readings = cardAnswerReadings(text);
  if (!readings.length) return null;
  const hits = threads.filter((t) => !t.closed && !t.movedTo).flatMap((thread) => { const card = readingFor(asked(thread), readings); return card ? [{ thread, card }] : []; });
  const waiting = hits.filter((h) => asksDecision({ ...h.thread, messages: h.thread.messages ?? [] }) || liveLetter(h.thread));
  const pool = waiting.length ? waiting : hits;
  const longest = Math.max(...pool.map((h) => h.card.ask.length));
  const top = pool.filter((h) => h.card.ask.length === longest);
  return top.length === 1 ? top[0]! : null;
}

/** The thread a card answer goes to, or null (cardAnswerFit). Pure. */
export function cardAnswerThread<T extends AskingThread>(threads: readonly T[], text: string): T | null {
  return cardAnswerFit(threads, text)?.thread ?? null;
}

/**
 * For a send that names no thread: the thread holding a decision letter that this card answer
 * answers, and his words for it (the letter's answer is what he said, never the quoted ask). Null
 * when the send is no card answer, the task keeps no Threads or its thread holds no letter. Never throws.
 */
export async function cardAnswerLetter(taskId: string, text: string): Promise<{ threadId: string; words: string } | null> {
  if (!cardAnswerReadings(text).length) return null;
  try {
    // A task with Threads turned off keeps its file: nothing in it takes his answer.
    const [{ getTask }, { keepsThreads }, { readThreads }] = await Promise.all([import('../task-manager.js'), import('./keeps-threads.js'), import('./threads-store.js')]);
    if (!keepsThreads(await getTask(taskId).catch(() => null))) return null;
    const fit = cardAnswerFit((await readThreads(taskId)).threads, text);
    return fit?.thread.letter && !fit.thread.letter.off ? { threadId: fit.thread.id, words: fit.card.words } : null;
  } catch {
    return null;
  }
}

/** Another question than `id`, asked in the very words `text` quotes, waits on a card of `threads`: which of the two he answers, `text` does not say. Pure. */
export const anotherQuoted = (threads: readonly OrgThread[], id: string, text: string): boolean => threads.some((t) => !t.closed && !t.movedTo
  && repliesOn(t).some((q) => q.kind === 'ask' && !q.acted && !q.voidWhy && !holdsDecisionId(q, id) && quotesAsk(q.ask ?? '', text)));
