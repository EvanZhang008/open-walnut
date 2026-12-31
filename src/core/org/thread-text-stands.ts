/**
 * Whether one text stands in another, word for word, as whole sentences: what tells a part of a message
 * from the fuller message (thread-requests-replies.ts, THE ONE RULE). "No" does not stand in "Nothing
 * changed" nor in "No frost yet"; it does in "No. The bed is dry." Pure, with no imports but the cut and the one rule for a question's words.
 */
import { askedInWords } from '../same-ask.js';
import { isCutShortOf } from './thread-answer-max.js';

/** A text the store cut short is known by its first words, at least this many characters of them. */
export const CUT_MIN = 40;

/** A text with each run of spaces and line breaks one space. */
export const norm = (s: string): string => s.replace(/\s+/g, ' ').trim();

/** A text without the marks of its look: an agent writes the question in bold where its explanation follows it. */
export const bare = (s: string): string => s.replace(/[*_`]+/g, '');

/** `words` without each paragraph that only says the question `ask`, in bold or not: its card says it already. */
export const withoutAsk = (words: string, ask: string | undefined): string =>
  !ask?.trim() ? words : words.split(/\n\s*\n/).filter((p) => norm(bare(p)) !== norm(bare(ask))).join('\n\n').trim();

/** `words` say nothing beside the question `ask`: none, that question alone, or the words the card shows already (`shown`). */
export const saysOnlyAsk = (words: string | undefined, ask: string | undefined, shown: string | undefined): boolean =>
  !withoutAsk(words ?? '', ask).trim() || norm(words ?? '') === norm(shown ?? '');

/** `now` puts the question of `r` again, word for word, by the one rule for a question's words (same-ask.ts askedInWords). */
export const sameQuestionText = (r: { ask?: string }, now: { ask?: string }): boolean => askedInWords(r.ask, now.ask);

/** So much of a text's beginning tells it from nearly every other text of its card. */
const GLANCE = 80;
/**
 * False when `part` cannot stand in `whole`, whatever their spaces: a run of characters it begins with is nowhere there. A card
 * compares each of its texts with every other one, nearly none the same, and reading both whole for each pair held the server for a
 * quarter of a second in one write of a thread (2026-12-27); this reads neither.
 */
const mayStandIn = (part: string, whole: string): boolean => part.trimStart().slice(0, GLANCE).split(/\s+/).every((run) => whole.includes(run));

/** `words` are `text`, or the whole that `text` is the store's own cut of. */
export const says = (words: string, text: string): boolean =>
  (mayStandIn(words, text) && norm(words) === norm(text)) || isCutShortOf(text, words, CUT_MIN);

// A sentence ends at a Western mark before a space, or at a Chinese one (it takes no space); a closing quote, bracket or emphasis goes with it.
const CLOSE = '["\'\\u201d\\u2019)\\]*_\\u300d\\u300f\\uff09]*';
const WEST = '[.!?\\u2026]+';
const EAST = '[\\u3002\\uff01\\uff1f]+';
/** The text before a sentence that starts here. */
const ENDED_BEFORE = new RegExp(`(?:${WEST}${CLOSE}\\s|${EAST}${CLOSE}\\s?)$`);
/** A sentence's own last characters. */
const ENDS_WEST = new RegExp(`${WEST}${CLOSE}$`);
const ENDS_EAST = new RegExp(`${EAST}${CLOSE}$`);
/** The mark that ends the sentence right after these words (a part given without it). */
const END_NEXT = new RegExp(`^(?:${WEST}${CLOSE}(?:\\s|$)|${EAST})`);
/** All that stands on a line before its words: a bullet, a number, a tick box. */
const BULLET = /^(?:[-*+\u2022]|\d{1,3}[.)])\s+(?:\[[ xX]\]\s+)?$/;
/** Characters enough for any mark and what closes it. */
const NEAR = 12;

/** `part` stands in `whole`: the same words, starting at a line, a bullet or a sentence, and stopping where one ends. */
export function standsIn(part: string, whole: string): boolean {
  if (isCutShortOf(part, whole, CUT_MIN)) return true;
  if (!mayStandIn(part, whole)) return false;
  const p = norm(part), w = norm(whole);
  if (p === w) return true;
  // The lines below, joined, are `w`: words that are nowhere in it stand on no line of it. Nearly every pair a card compares ends here.
  if (!p || !w.includes(p)) return false;
  const lines = whole.split(/\s*\n\s*/).map(norm).filter(Boolean);
  const text = lines.join(' ');
  const starts: number[] = [];
  let n = 0;
  for (const l of lines) { starts.push(n); n += l.length + 1; }
  const lineAt = new Set(starts);
  for (let at = text.indexOf(p); at >= 0; at = text.indexOf(p, at + 1)) {
    const end = at + p.length;
    const line = starts.filter((s) => s <= at).pop() ?? 0;
    const starting = lineAt.has(at) || BULLET.test(text.slice(line, at)) || ENDED_BEFORE.test(text.slice(Math.max(0, at - NEAR), at));
    const ending = end === text.length || lineAt.has(end + 1) || ENDS_EAST.test(p) || (ENDS_WEST.test(p) && text[end] === ' ') || END_NEXT.test(text.slice(end, end + NEAR));
    if (starting && ending) return true;
  }
  return false;
}
