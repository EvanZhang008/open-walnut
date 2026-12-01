/**
 * The mark a status line leaves when it writes its words above a result he has not read
 * (experiment threads_line_words_current, sessions/status-thread-line.ts): that result, kept so the
 * next line puts its own words above the SAME result instead of nesting the card under itself.
 *
 * It holds only while the card is the write that left it: `at` equals the card's `replyAt` and the
 * card still shows the result whole. Any other write of the summary moves `replyAt` (or drops the
 * result), so the mark goes stale by itself and nothing has to clear it; an older build keeps it
 * unread (normalizeThread spreads unknown fields), and a stale mark reads as none. Types only from
 * the model, so the model can import this.
 */

/** On the card: the result he has not read that a line's words went above, and the write that put it there. */
export interface ThreadWordsOver {
  result: string;
  /** The `replyAt` of that write. */
  at: string;
}

const isStr = (v: unknown): v is string => typeof v === 'string' && v.length > 0;
const flat = (s: string): string => s.replace(/\s+/g, ' ').trim();

/** The field as read from disk: kept only whole, else dropped. Pure. */
export function normalizeWordsOver(v: unknown): ThreadWordsOver | undefined {
  const x = v as Partial<ThreadWordsOver> | undefined;
  if (!x || typeof x !== 'object' || !isStr(x.result) || !x.result.trim() || !isStr(x.at) || !Number.isFinite(Date.parse(x.at))) return undefined;
  return { result: x.result, at: x.at };
}

/** The result the mark keeps, while it holds (see the header); undefined when it is missing or stale. Pure. */
export function wordsOverResult(t: { reply?: string; replyAt?: string; wordsOver?: ThreadWordsOver }): string | undefined {
  const m = t.wordsOver;
  if (!m || !t.replyAt || m.at !== t.replyAt) return undefined;
  return flat(t.reply ?? '').includes(flat(m.result)) ? m.result : undefined;
}
