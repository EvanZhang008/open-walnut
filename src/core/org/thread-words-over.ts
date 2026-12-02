/**
 * The mark a status line leaves when it writes its words above a result he has not read
 * (experiment threads_line_words_current, sessions/status-thread-line.ts): that result, kept so the
 * next line puts its own words above the SAME result instead of nesting the card under itself.
 *
 * It holds only while the card is the write that left it: `at` equals the card's `replyAt` and the
 * card still shows the result whole. Any other write of the summary moves `replyAt` (or drops the
 * result), so the mark goes stale by itself and nothing has to clear it; an older build keeps it
 * unread (normalizeThread spreads unknown fields), and a stale mark reads as none. Nothing from
 * the model, so the model can import this.
 *
 * Every rule that keeps a card's earlier result when it rewrites the card (a node's thread_update
 * over a result he has not read, a merge carrying a summary, a decision fold) reads that result
 * through heldResult: on a card this rule composed, the result is the mark's, never the line's
 * progress words above it, with the switch on or off. With no valid mark: undefined, and each rule
 * reads the card as before.
 */
import { experimentCache } from '../experimental-cache.js';

const flag = experimentCache('threads_line_words_current');
/** The experiment as last read (user-status-sync.ts sets it from a real config). */
export const setLineWordsCurrent = flag.set;
export const lineWordsCurrentNow = flag.now;

/** On the card: the result he has not read that a line's words went above, and the write that put it there. */
export interface ThreadWordsOver {
  result: string;
  /** The `replyAt` of that write. */
  at: string;
  /**
   * The result's own time: the `replyAt` of the write that put the result there (review r1). The card
   * is dated by the line's words; every rule that asks when he could have seen the result reads this.
   */
  resultAt?: string;
  /** That result was itself a status line's summary (`lineReplyAt` equal to its `replyAt`), never the node's own answer. */
  resultLine?: true;
}

const isStr = (v: unknown): v is string => typeof v === 'string' && v.length > 0;
const flat = (s: string): string => s.replace(/\s+/g, ' ').trim();

/** The field as read from disk: kept only whole, else dropped. Pure. */
export function normalizeWordsOver(v: unknown): ThreadWordsOver | undefined {
  const x = v as Partial<ThreadWordsOver> | undefined;
  if (!x || typeof x !== 'object' || !isStr(x.result) || !x.result.trim() || !isStr(x.at) || !Number.isFinite(Date.parse(x.at))) return undefined;
  const resultAt = isStr(x.resultAt) && Number.isFinite(Date.parse(x.resultAt)) ? x.resultAt : undefined;
  return { result: x.result, at: x.at, ...(resultAt ? { resultAt } : {}), ...(x.resultLine === true ? { resultLine: true as const } : {}) };
}

type MarkedCard = { reply?: string; replyAt?: string; lineReplyAt?: string; wordsOver?: ThreadWordsOver };

/**
 * The mark a line's write over `cur` leaves at `at` for `result`: the result's own time carried from
 * the mark it replaces when that held the same result, else the card's summary time before this
 * write (the result is that summary). Pure.
 */
export function wordsOverMark(cur: MarkedCard, result: string, at: string): ThreadWordsOver {
  const held = wordsOverResult(cur) === result ? cur.wordsOver : undefined;
  const resultAt = held ? held.resultAt : cur.replyAt;
  const line = held ? held.resultLine : (cur.lineReplyAt !== undefined && cur.lineReplyAt === cur.replyAt ? true : undefined);
  return { result, at, ...(resultAt ? { resultAt } : {}), ...(line ? { resultLine: true as const } : {}) };
}

/**
 * When the result a valid mark keeps was written, and whether it was a line's summary; undefined with
 * no valid mark. `at` is '' for a mark that does not know it (a build before resultAt): no time, so
 * no rule reads it as seen. Pure.
 */
export function wordsOverOrigin(t: MarkedCard): { at: string; line: boolean } | undefined {
  if (wordsOverResult(t) === undefined) return undefined;
  return { at: t.wordsOver!.resultAt ?? '', line: !!t.wordsOver!.resultLine };
}

/**
 * The card's standing result is the node's own answer, never a status line's summary: the result a
 * line's words went above (a valid mark, by its origin), else the summary itself while no line
 * wrote it (`lineReplyAt` other than its `replyAt`). Answers its time (undefined for a mark that
 * does not know it), or undefined for none. thread-ended.ts reads an answer of the node by it, and
 * sessions/status-thread-line.ts puts a later line's words above it. Pure.
 */
export function ownResult(t: MarkedCard): { at?: string } | undefined {
  const kept = wordsOverOrigin(t);
  if (kept) return kept.line ? undefined : kept.at ? { at: kept.at } : {};
  return t.reply?.trim() && t.replyAt && t.lineReplyAt !== t.replyAt ? { at: t.replyAt } : undefined;
}

/** The result the mark keeps, while it holds (see the header); undefined when it is missing or stale. Pure. */
export function wordsOverResult(t: { reply?: string; replyAt?: string; wordsOver?: ThreadWordsOver }): string | undefined {
  const m = t.wordsOver;
  if (!m || !t.replyAt || m.at !== t.replyAt) return undefined;
  return flat(t.reply ?? '').includes(flat(m.result)) ? m.result : undefined;
}

/**
 * The result a card this rule composed holds under the line's words, while the mark is valid;
 * undefined otherwise. Read whatever the switch says (review r1): only composing needs it, and a card
 * composed while it was on keeps its result after it goes off. A user who never turned it on has no
 * mark, so every reader is today's for them. An older release reads no mark and still loses it. Pure.
 */
export function heldResult(t: { reply?: string; replyAt?: string; wordsOver?: ThreadWordsOver }): string | undefined {
  return wordsOverResult(t);
}
