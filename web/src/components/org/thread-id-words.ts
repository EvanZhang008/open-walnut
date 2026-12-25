/**
 * A thread card's face never shows an internal thread id as text (QA round 2 of 2026-12-20; the user's
 * rule: he never reads an internal id). The words a node or Walnut wrote name other threads by id:
 * Walnut's own line on a card replaced before 2026-12-25 ("Asked now in "X" (th-...)", core/org/thread-ended.ts
 * askedNowOn), a node's "the hedge part waits on th-...". Those words are stored as written (the
 * server reads them back: thread-ended.ts REPLACED_LINE_RE, ask-taken.ts); only what the card draws
 * changes, so every comparison of words (the head's line against the body, sameWords) still reads
 * the stored text. Under the one-card switch only (card-id-words.tsx); his own messages never.
 *
 * One id shape, the one the links use (src/lib/thread-id-shape.ts THREAD_ID_SRC: 12 or 24 hex,
 * bounded): a shorter run is too often a word (`th-facade`). What is code or a link's target is never
 * touched: a fenced block, an inline code span other than one that is exactly an id, a markdown link's
 * destination (`](thread:th-...)`), an href, an autolink, a `thread:th-...` target. An id is taken out
 * with the words that name it: a pair of backticks around it whole, "thread " (and its article) before
 * it, brackets around it. A line that is only a pointer to a thread says nothing once its id is gone,
 * so it goes. The card's own id reads "this thread", another's "another thread".
 * Guard: tests/web/thread-card-face-round2.test.ts (1), tests/web/thread-id-words.test.ts. Pure.
 */
import { THREAD_ID_SRC } from '../../../../src/lib/thread-id-shape';

const ID = THREAD_ID_SRC;
const ANY_ID = new RegExp(ID);
/** One id as the words name it: "the thread th-..." / "thread th-..." / "`th-...`" / "th-...". */
const NAMED = `(?:\\b(?:[Tt]he|[Tt]his|[Tt]hat)\\s+(?=[Tt]hread\\s))?(?:\\b[Tt]hread\\s+)?(?:\`${ID}\`|${ID})`;
const NAMED_RE = new RegExp(NAMED, 'g');
/** An id in brackets, with the space before it: "(th-...)", full-width brackets, "(thread th-...)". */
const BRACKETED = new RegExp(`\\s*[(\\uff08]\\s*${NAMED}\\s*[)\\uff09]`, 'g');
/** What on one line is a link's target: never touched. */
const TARGET = new RegExp([
  '\\]\\([^)\\n]*\\)',
  `\\bhref\\s*=\\s*(?:"[^"]*"|'[^']*')`,
  '<[a-zA-Z][\\w+.-]*:[^>\\s]*>',
  `\\bthread:${ID}`,
].join('|'), 'g');
/** A code span's words that are exactly one id: the id, named in words like any other. */
const EXACT = new RegExp(`^${ID}$`);
/** What a line holds besides its ids when it is only a pointer: bullets, ticks, punctuation, the words thread/card/id. */
const POINTER_REST = /[\s`*_\-\u2022\u00b7:,;.()\uff08\uff09[\]>#]|\b(?:thread|card|id)\b/gi;
const FENCE = /^\s*(```|~~~)/;

interface Part { kept: boolean; s: string }

/** The end of the run of backticks that closes one of `run` ticks from `from` on, or -1. */
function closingTicks(line: string, from: number, run: number): number {
  for (let k = from; k < line.length;) {
    if (line[k] !== '`') { k++; continue; }
    let e = k;
    while (line[e] === '`') e++;
    if (e - k === run) return k;
    k = e;
  }
  return -1;
}

/** `line` as what is code or a link's target (kept) and the words between (free), adjacent words joined. */
function partsOf(line: string): Part[] {
  const out: Part[] = [];
  const put = (p: Part) => { const last = out[out.length - 1]; if (last && !last.kept && !p.kept) last.s += p.s; else if (p.s) out.push(p); };
  const words = (s: string) => {
    let at = 0;
    for (const m of s.matchAll(TARGET)) {
      put({ kept: false, s: s.slice(at, m.index) });
      put({ kept: true, s: m[0] });
      at = m.index! + m[0].length;
    }
    put({ kept: false, s: s.slice(at) });
  };
  // Code spans as markdown pairs them: a run of ticks closed by the next run of the same length.
  let start = 0;
  for (let i = 0; i < line.length;) {
    if (line[i] !== '`') { i++; continue; }
    let j = i;
    while (line[j] === '`') j++;
    const close = closingTicks(line, j, j - i);
    if (close < 0) { i = j; continue; }
    const end = close + (j - i);
    words(line.slice(start, i));
    put({ kept: !EXACT.test(line.slice(j, close).trim()), s: line.slice(i, end) });
    start = i = end;
  }
  words(line.slice(start));
  return out;
}

function lineWithout(line: string, own: string | undefined): string | null {
  const parts = partsOf(line);
  const free = parts.filter((p) => !p.kept).map((p) => p.s).join('');
  if (!ANY_ID.test(free)) return line;
  // Only a pointer: nothing kept, nothing said besides the ids.
  if (parts.every((p) => !p.kept) && !free.replace(NAMED_RE, '').replace(POINTER_REST, '')) return null;
  return parts.map((p, i) => {
    if (p.kept) return p.s;
    const said = p.s.replace(BRACKETED, '').replace(NAMED_RE, (m: string, offset: number, whole: string) => {
      const name = own && m.match(ANY_ID)?.[0] === own ? 'this thread' : 'another thread';
      const before = whole.slice(0, offset);
      const starts = (i === 0 && /^\s*(?:[-*+]\s+|\d+\.\s+)?$/.test(before)) || /[.!?]\s+$/.test(before);
      return starts ? name[0]!.toUpperCase() + name.slice(1) : name;
    });
    // Only the gaps an id left: a line's indentation and a two-space hard break stay (review r2, L6).
    return said.replace(/(\S) +([.,;:!?])/g, '$1$2').replace(/(\S) {2,}(?=\S)/g, '$1 ');
  }).join('');
}

/** `text` with every thread id taken out of what it says. `own`: the card's own id ("this thread"). */
export function withoutThreadIds(text: string, own?: string): string {
  if (!text || !ANY_ID.test(text)) return text;
  let fence: string | null = null;
  const out: string[] = [];
  for (const line of text.split('\n')) {
    const mark = FENCE.exec(line)?.[1] ?? null;
    if (fence) { out.push(line); if (mark === fence) fence = null; continue; }
    if (mark) { fence = mark; out.push(line); continue; }
    const kept = lineWithout(line, own);
    if (kept !== null) out.push(kept);
  }
  return out.join('\n');
}
