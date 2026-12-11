/**
 * The caps the reply's pure rules read (reply-part.ts, reply-earlier-of.ts), in a module with no
 * imports so the web can call those rules without the store's model (threads-model.ts).
 *
 * An answer kept whole up to this; the view folds it to a few lines. Its own module, with no imports,
 * so the web can call the reply's own rules (reply-part.ts, through web card-live-thread.ts) without
 * the store's model (threads-model.ts).
 */
export const THREAD_ANSWER_MAX = 16_000;

/** The most a thread's `reply` holds (threads-model.ts re-exports it). */
export const THREAD_REPLY_MAX = 2000;

/** The most of an earlier result its note keeps under newer words (thread-one-matter.ts re-exports it). */
export const EARLIER_MAX = 400;

/** The mark the store puts at the end of words it cut short (clipTo). */
export const CUT_MARK = '…';

/**
 * The store's one cut of a summary or a field over its cap (threads-model.ts clip): trimmed, and
 * when still longer than `max`, its first `max - 1` characters with their trailing space taken off
 * and the cut mark after them. Pure.
 */
export function clipTo(s: string, max: number): string {
  const t = s.trim();
  return t.length <= max ? t : `${t.slice(0, max - 1).trimEnd()}${CUT_MARK}`;
}

/**
 * `stored` is `whole` cut short by the store's cut (clipTo): it ends with the cut mark, and the words
 * before the mark start `whole`, spaces flattened on both sides; at least `min` characters of them,
 * so a few shared opening words are never the same words. Pure.
 */
export function isCutShortOf(stored: string, whole: string, min: number): boolean {
  const flat = (s: string) => s.replace(/\s+/gu, ' ').trim();
  const s = flat(stored);
  if (!s.endsWith(CUT_MARK)) return false;
  const head = s.slice(0, -CUT_MARK.length).trimEnd();
  const w = flat(whole);
  return head.length >= min && head.length < w.length && w.startsWith(head);
}
