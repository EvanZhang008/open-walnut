/**
 * An opening line written inline (experiment threads_card_stream; 2026-12-05 14:37Z, the first real
 * turn that opened a thread wrote `<walnut-card open="th-..."/>` and its first sentence on one line,
 * and no reader took it: the reply went whole on the card, the tag at its head). The one rule every
 * reader of card lines goes through first (card-tag.ts readCardTags and stripCardTags, card-stream.ts,
 * the Brief), so each takes what sessions write, not only what the rule says.
 *
 * Outside a code fence and inline code, an opening tag written on one line (`open`, no `thread`)
 * with anything else on its line goes on a line of its own:
 *  - the words after it start the next line: they are the first of that thread's words;
 *  - the words before it (a tag mid-sentence) stay on their line: they belong to what came before
 *    (a list or quote mark alone before it goes with the words after it instead).
 * Whether the tag then reads as an opening (one attribute, an id Walnut gave) is still
 * card-pairs.ts openingOf's to say. A line indented as code (four spaces, a tab) keeps its tag.
 * Pure: imports only the fence rule (message-about.ts imports nothing).
 */
import { outsideFence } from '../core/org/message-about.js';

/** A card tag on one line, self-closing, its values quoted. */
const ONE_LINE_TAG = /<walnut-card(?:\s+[a-z_]+="[^"\n]*")+\s*\/>/gu;
const OPEN_ATTR = /\sopen="([^"]*)"/u;
const HAS_THREAD = /\sthread="/u;
const THREAD_ID = /^th-[0-9a-f]{6,32}$/u;
/** What may stand before a card tag that has its line alone: at most three spaces. */
const LEAD = /^ {0,3}$/u;
/** A list item's or a quote's mark, alone before the tag: it marks the words after it. */
const MARK = /^ {0,3}(?:[-*+]|\d{1,9}[.)]|>)\s*$/u;
const bare = (l: string) => l.replace(/\r$/u, '');

/** An opening tag's place in one line: from its `<` to its `>`, and the id it names ('' for none). */
export interface InlineOpening { start: number; end: number; id: string }

/** The opening tags of one line outside inline code, in order (for a reader that keeps each line's place: the Brief). Pure. */
export function openingsIn(line: string): InlineOpening[] {
  if (!line.includes('open="')) return [];
  const out: InlineOpening[] = [];
  for (const m of line.matchAll(ONE_LINE_TAG)) {
    const tag = m[0];
    const value = OPEN_ATTR.exec(tag)?.[1];
    if (value === undefined || HAS_THREAD.test(tag)) continue;
    // Inside inline code it is an example of the tag, shown as written.
    if ((line.slice(0, m.index).split('`').length - 1) % 2 === 1) continue;
    out.push({ start: m.index, end: m.index + tag.length, id: THREAD_ID.test(value) ? value : '' });
  }
  return out;
}

/** The text with each opening tag on a line of its own, and the ids of the ones moved there ('' for a tag naming no id). */
export interface OpeningsAlone { text: string; inline: string[] }

/** Every opening tag on a line of its own (the comment above). The text itself when none moved. Pure. */
export function openingsAlone(text: string): OpeningsAlone {
  if (!text.includes('open="') || !text.includes('<walnut-card')) return { text, inline: [] };
  const lines = text.split('\n');
  const outside = outsideFence(lines.map(bare));
  const inline: string[] = [];
  const out = lines.flatMap((line, i) => {
    if (!outside[i]) return [line];
    const found = openingsIn(line);
    if (!found.length) return [line];
    const pieces: string[] = [];
    let at = 0;
    let carried = '';
    for (const o of found) {
      const before = line.slice(at, o.start);
      const tag = line.slice(o.start, o.end);
      // A tag at the start of a line indented as code stays code.
      if (at === 0 && !before.trim() && !LEAD.test(before)) return [line];
      // Between two tags, the words start the line: no space carried in from the tag before.
      const words = (carried + (at > 0 ? before.trimStart() : before)).trimEnd();
      const moved = at > 0 || !LEAD.test(before) || bare(line.slice(o.end)).trim() !== '';
      if (!moved) return [line];
      inline.push(o.id);
      carried = '';
      if (at === 0 && MARK.test(before)) carried = before.trim() + ' ';
      else if (words.trim()) pieces.push(words);
      pieces.push(tag);
      at = o.end;
    }
    const rest = line.slice(at).replace(/^[ \t]+/u, '');
    if (bare(rest).trim()) pieces.push(carried + rest);
    return pieces;
  });
  return inline.length ? { text: out.join('\n'), inline } : { text, inline: [] };
}

/** An opening tag alone on a line (after openingsAlone), in any of its shapes (card-pairs.ts openingOf reads which). */
const OPENING_ALONE = /^ {0,3}<walnut-card(?:\s+[a-z_]+="[^"\n]*")*\s+open="[^"\n]*"(?:\s+[a-z_]+="[^"\n]*")*\s*\/>\s*$/u;

/**
 * Stored text with no opening tag left in it, written in any shape (inline, mid-line, alone): what
 * a thread's summary, answer or latest line kept before the readers took inline openings (2026-12-05,
 * a summary that began with the tag). Read where the text is read, never written back by itself. A
 * blank line the tag left at the head or doubled goes too. The text itself when it held none. Pure.
 */
export function withoutOpeningTags(text: string): string {
  if (!text.includes('open="') || !text.includes('<walnut-card')) return text;
  const lines = openingsAlone(text).text.split('\n');
  const outside = outsideFence(lines.map(bare));
  const gone = lines.map((l, i) => outside[i] && OPENING_ALONE.test(bare(l)) && !HAS_THREAD.test(l));
  if (!gone.includes(true)) return text;
  const kept: string[] = [];
  let after = false;
  lines.forEach((l, i) => {
    if (gone[i]) { after = true; return; }
    if (after && !l.trim() && !(kept[kept.length - 1] ?? '').trim()) return;
    after = false;
    kept.push(l);
  });
  return kept.join('\n').trim();
}

/** The start of an opening tag still being written at the end of a line, mid-line. */
const OPENING_SO_FAR = /^<walnut-card\s+open="[^"\n]*(?:"\s*\/?)?$/u;
const OPEN_HEAD = '<walnut-card open="';

/**
 * While a reply streams in: where the last line's opening tag, still being written after other words
 * on it, starts (its `<`), or -1. Any start of one counts ("<", "<walnut-ca", `<walnut-card open="th-1`),
 * outside inline code; a start at the line's own start is card-tag.ts stripCardTags' to hold. Pure.
 */
export function openingStartsAt(line: string): number {
  const at = line.lastIndexOf('<');
  if (at <= 0 || !line.slice(0, at).trim()) return -1;
  const tail = bare(line.slice(at));
  if (!(OPEN_HEAD.startsWith(tail) || OPENING_SO_FAR.test(tail) || /^<walnut-card\s+(?:o(?:p(?:e(?:n=?)?)?)?)?$/u.test(tail))) return -1;
  if ((line.slice(0, at).split('`').length - 1) % 2 === 1) return -1;
  return at;
}
