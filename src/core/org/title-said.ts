/**
 * Whether a line under a title only says the title again, read by whole words: the one rule of a card's head line, of a
 * decision's question under its card's title (web thread-tldr.ts, thread-decision-words.ts) and of the line about a
 * Request (request-heads.ts), so the web and what the server serves the phone leave out the same lines. Pure, browser-safe.
 */
import { withoutCredentials } from '../credential-text.js';

/**
 * Whether a thread's title already says its held ask's question, as Walnut titles the thread it opens
 * for a question (threads-store.ts openAskThreadIn: the question, trimmed): then the held ask under
 * the title draws its detail, choices and box without saying the question again. A title cut short
 * (it ends in an ellipsis) says less than the question, and one of an older thread its own subject:
 * both lines show. Pure.
 */
export function titleSaysQuestion(title: string, question: string): boolean {
  const norm = (s: string) => s.replace(/\s+/g, ' ').trim();
  const q = norm(question);
  return !!q && norm(title) === q;
}

const flat = (s: string | undefined): string => (s ?? '').replace(/\s+/g, ' ').trim().toLowerCase();
/** The words that carry a sentence's meaning: four letters or more, a few common ones aside. */
const COMMON = new Set(['about', 'after', 'also', 'before', 'could', 'does', 'from', 'have', 'into', 'just', 'more', 'next', 'only', 'should', 'that', 'their', 'them', 'then', 'there', 'they', 'this', 'what', 'when', 'which', 'will', 'with', 'would', 'your'])
const wordsOf = (s: string): Set<string> => new Set((flat(s).match(/[\p{L}\p{N}]{4,}/gu) ?? []).filter((w) => !COMMON.has(w)));
/** What of `part` that `whole` must hold for one to say the other (at least this share of its words). */
const SAYS_SHARE = 0.75;
const share = (part: Set<string>, whole: Set<string>): number => (part.size ? [...part].filter((w) => whole.has(w)).length / part.size : 0);

/**
 * The title says the decision's question: the same words, the words the task first asked it in
 * (Walnut titles the thread with them), or the question in other words (most of each one's words
 * in the other, three of them at least). Pure.
 */
export function questionSaidByTitle(title: string, question: string, firstAsked?: string): boolean {
  if (!question.trim()) return true;
  if (titleSaysQuestion(title, question) || (!!firstAsked?.trim() && flat(title) === flat(firstAsked))) return true;
  // Reworded: a title that asks too (a subject of its own, with no question mark, keeps the question line).
  if (!/\?\s*$/.test(title.trim())) return false;
  const a = wordsOf(title), b = wordsOf(question);
  return a.size >= 3 && b.size >= 3 && share(b, a) >= SAYS_SHARE && share(a, b) >= SAYS_SHARE;
}

/**
 * Words as a repeat is read: a credential masked as on the TLDR, a link's target, Markdown's leading
 * and emphasis marks off, case aside; newlines kept (a line ends a sentence).
 */
const cleaned = (s: string): string => withoutCredentials(s).replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/^[ \t]*[#>*-]+[ \t]*/gm, '').replace(/\*\*|__|`/g, '').toLowerCase();

/** Han, kana: a script written without spaces, where each character is read as a word of its own. */
const CJK = '\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}';
/** One word: a CJK character, or a run of letters and digits (an apostrophe inside it kept: "don't"). */
const WORD = new RegExp(`[${CJK}]|(?:(?![${CJK}])[\\p{L}\\p{N}])+(?:['\u2019](?:(?![${CJK}])[\\p{L}\\p{N}])+)*`, 'gu');
const CJK_CHAR = new RegExp(`^[${CJK}]$`, 'u');

/** A text's words, in order, punctuation and spaces aside. */
export const wordsIn = (s: string): string[] => cleaned(s).match(WORD) ?? [];

/** How many words they count for: a CJK character half of one (about two make a word). */
export const weight = (w: readonly string[]): number => w.reduce((n, x) => n + (CJK_CHAR.test(x) ? 0.5 : 1), 0);

/** A text's sentences, each as its words: a sentence ends at an end mark before a space or the end, a CJK end mark, or a line end. */
const sentencesIn = (s: string): string[][] => cleaned(s).split(/[.!?;:]+(?=\s|$)|[\u3002\uff01\uff1f\uff1b\uff1a]+|\n+/u).map((x) => x.match(WORD) ?? []).filter((w) => w.length > 0);

export const same = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((x, i) => x === b[i]);

/** Where `part` stands as a run of whole words inside `whole`, or -1. */
function runAt(whole: readonly string[], part: readonly string[]): number {
  if (!part.length) return -1;
  for (let i = 0; i + part.length <= whole.length; i++) if (part.every((x, j) => whole[i + j] === x)) return i;
  return -1;
}

/** A TLDR found inside a longer text repeats it from this many words on (shorter, it is a word the text happens to use, not its sentence). */
export const HELD_WORDS = 3;

/**
 * The text says the TLDR's words: the same sentence (one of its sentences, or the whole of it), or, a
 * TLDR of HELD_WORDS words or more, the same words in a row inside it. A short TLDR ("No.", "Done.")
 * is never said by a longer sentence that only uses its word ("Cover the beds now", "Two rows are done").
 */
function says(text: string, tldr: readonly string[]): boolean {
  const all = wordsIn(text);
  if (same(all, tldr) || sentencesIn(text).some((s) => same(s, tldr))) return true;
  return weight(tldr) >= HELD_WORDS && runAt(all, tldr) >= 0;
}

/**
 * Words that turn a title into a question or a request and say nothing of their own ("Should we order
 * compost for the bed?" under "Order compost for the bed"). A CJK TLDR around its title keeps its words.
 */
export const FILLER = new Set(['should', 'shall', 'we', 'i', 'you', 'do', 'does', 'can', 'could', 'will', 'would', 'is', 'are', 'it', 'please', 'the', 'a', 'an', 'so', 'ok', 'okay', 'then', 'just']);
/** At most this many filler words around a title held inside the TLDR. */
const FILLER_AROUND = 2;

/**
 * The title held inside the TLDR says it only when the TLDR adds nothing: a few filler words around it
 * at most. "Order compost for the bed before Friday?" keeps "before Friday" under "Order compost for
 * the bed". A title cut short (an ellipsis) says the words the TLDR starts with up to its cut.
 */
function titleHeld(tldr: readonly string[], named: readonly string[], cut: boolean): boolean {
  if (weight(named) < HELD_WORDS) return false;
  if (cut && runAt(tldr, named) === 0) return true;
  return fillerAround(tldr, named);
}

/** `named` stands inside `x` with at most FILLER_AROUND filler words around it, and nothing else. */
export function fillerAround(x: readonly string[], named: readonly string[]): boolean {
  const at = runAt(x, named);
  if (at < 0) return false;
  const around = [...x.slice(0, at), ...x.slice(at + named.length)];
  return around.length <= FILLER_AROUND && around.every((w) => FILLER.has(w));
}

/** A title cut short ends in an ellipsis: it says the words before it. */
export const ELLIPSIS = /(\u2026|\.\.\.)\s*$/u;

/**
 * The TLDR says what the card already draws, read by whole words (says): its title (the same words,
 * the TLDR inside the title, the title inside the TLDR with only filler around it, or the same question
 * reworded: questionSaidByTitle), or a whole text it draws holds it (its summary, its question row, a
 * box's words). Pure.
 */
export function tldrSaid(tldr: string, title: string, drawn: readonly (string | null | undefined)[] = []): boolean {
  const x = wordsIn(tldr);
  if (!x.length) return false;
  const cut = ELLIPSIS.test(title);
  const bare = title.replace(ELLIPSIS, '');
  const named = wordsIn(bare);
  if (named.length && (says(bare, x) || titleHeld(x, named, cut) || questionSaidByTitle(title, tldr))) return true;
  return drawn.some((d) => !!d && says(d, x));
}
