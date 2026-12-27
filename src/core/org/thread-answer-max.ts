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

/** The most a cut takes back from the room it has, to end on a word (card-turn-join.ts cutTo) with its mark. */
const CUT_BACK = 90;
/** A summary as long as the card's room for one: only such a text can have lost words to a cut. Pure. */
export const fillsRoom = (text: string): boolean => [THREAD_REPLY_MAX, THREAD_ANSWER_MAX].some((max) => text.length <= max && text.length > max - CUT_BACK);

/**
 * Every cap the store cuts words with (clipTo; threads-model.ts clip, and the held, choice and letter
 * threads): the summary, an answer, a message, an opener, a title, an ask, a label, a quoted answer,
 * a stand-in title, and the earlier note's head (reply-earlier-of.ts cuts it the same way, from the
 * words as one note, oneNote; before 2026-12-23 from the flattened words). Guard: tests/core/org/store-cut-caps.test.ts reads the callers from the source and
 * fails on a cap not listed here.
 */
export const STORE_CUT_CAPS: readonly number[] = [
  80, // threads-model.ts fallbackTitle
  120, // THREAD_TITLE_MAX, LETTER_THREAD_TITLE_MAX, a choice's title, a question quoted in a refusal
  200, // a choice's option label
  300, // a choice's answer quoted
  EARLIER_MAX, // 400: THREAD_ASK_MAX, a letter's ask, the earlier note
  THREAD_REPLY_MAX, // 2000: the summary, a held or letter thread's reply
  8000, // THREAD_DESCRIPTION_MAX, and his messages stored before 2026-12-26
  THREAD_ANSWER_MAX, // 16_000: a whole summary, his message, an opener, a letter's text
];

const flat = (s: string) => s.replace(/\s+/gu, ' ').trim();

/**
 * `s` as one note: its lines as written, each run of empty lines one line that holds a space. Markdown reads
 * that as an empty line (a sentence after a table is no row of it), and the readers that end a note at an
 * empty line do not. How the earlier note keeps words (reply-earlier-of.ts). Pure.
 */
export const oneNote = (s: string): string => s.trim().replace(/\r?\n(?:[ \t]*\r?\n)+/g, '\n \n');

/**
 * The forms the store's cut can give of `whole`, spaces flattened: clipTo at every cap of
 * STORE_CUT_CAPS it is longer than, of the words as written, as one note and flattened (the
 * earlier note's cut, now and before 2026-12-23); only those keeping at least `min` characters before the mark, so a few
 * shared opening words are never the same words. Computed once per part, then looked up per box. Pure.
 */
export function cutFormsOf(whole: string, min: number): ReadonlySet<string> {
  const out = new Set<string>();
  const forms = new Set([whole, oneNote(whole), flat(whole)]);
  for (const cap of STORE_CUT_CAPS) {
    for (const w of forms) {
      if (w.trim().length <= cap) continue;
      const cut = flat(clipTo(w, cap));
      if (cut.length - CUT_MARK.length >= min) out.add(cut);
    }
  }
  return out;
}

/**
 * `stored` is `whole` cut short by the store's own cut: clipTo(whole, cap) for a cap the store cuts
 * with (STORE_CUT_CAPS) is the stored text, spaces flattened on both sides; at least `min` characters
 * before the mark. Pure.
 */
export function isCutShortOf(stored: string, whole: string, min: number): boolean {
  // Nearly every text ends another way: told by its last characters, before a word of either is read.
  if (!stored.trimEnd().endsWith(CUT_MARK)) return false;
  const s = flat(stored);
  return s.length <= flat(whole).length && cutFormsOf(whole, min).has(s);
}
