/**
 * The splitter: chunks whose boundaries depend on the text near them (2026-12-24).
 *
 * A vector is kept by the hash of its passage's text (vector-reuse.ts), so a change costs one
 * inference for each chunk whose text moved a boundary. Packed greedily from the start of the text
 * (split-from-start.ts), a turn gone off the front of a session's window, or a line added near the top
 * of a note, moved every boundary after it until two packings happened to meet again.
 *
 * Here a chunk is forced to start at each ANCHOR, and packing starts over there. A unit (a paragraph,
 * or a line of a paragraph too long for one chunk) is an anchor when nothing within ANCHOR_WINDOW_CHARS
 * before or after it ranks lower. The rank reads the unit alone: a heading (a session's "## Turn", a
 * note's section) before a paragraph before a line, then a hash of its first characters. So whether a
 * unit is an anchor depends on the text within one window of it, and a change moves boundaries only
 * between the anchors around it.
 *
 * Text is never clipped: the chunks hold every non-whitespace character of the input (COVER, chunk.ts).
 */

import {
  budgetedEnd, charCounts, isAscii, PASSAGE_MAX_CHARS, PASSAGE_TOKEN_BUDGET, tokensOf, type CharCounts,
} from './passage-budget.js';

/**
 * How far an anchor looks to each side. Anchors sit about two windows apart, and each stretch between
 * two ends in a chunk that is not full, so a small window keeps a change small and makes more, shorter
 * chunks. On made-up sessions (tests/lib/passage-day-sim.ts), passages embedded a write and mean
 * length: 2,800 gave 3.1 and 1,080 characters, 4,200 gave 3.2 and 1,107, 5,600 gave 3.35 and 1,121;
 * packed from the start, 4.5 and 1,171.
 */
export const ANCHOR_WINDOW_CHARS = 4_200;

/** A chunk shorter than this says little: the last one of a stretch takes text from the one before
 *  it, and an anchor this near the start of the text starts none. */
export const SMALL_CHUNK_CHARS = 350;

/** Characters of a unit its rank reads: enough to tell two turns or two log lines apart, and few
 *  enough that an edit further on leaves the anchor where it is. */
const RANK_CHARS = 80;

/** The text's units, one array a field: a note can hold 12,000 paragraphs, and this runs inside an
 *  upsert on the host's event loop (vector-reuse.ts), so a unit is no object of its own. */
interface Units {
  text: string[];
  /** What stood between it and the unit before it. */
  sep: string[];
  cjk: number[];
  other: number[];
  /** Characters of the units before it. */
  at: number[];
  /** Lower starts a chunk rather: see rankOf. Infinity: a piece of a cut line, never an anchor. */
  rank: number[];
}

/** FNV-1a over the first RANK_CHARS characters. */
export function textRank(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0, n = Math.min(text.length, RANK_CHARS); i < n; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  // The low bits of FNV-1a mix well and the high ones lag: fold them before they decide an order.
  h ^= h >>> 15;
  return Math.imul(h, 0x2c1b3c6d) >>> 0;
}

const CLASS = 2 ** 32;
const HASH = 35;
function rankOf(text: string, line: boolean): number {
  return (text.charCodeAt(0) === HASH && /^#{1,6} /.test(text) ? 0 : line ? 2 : 1) * CLASS + textRank(text);
}

const fits = (chars: number, counts: CharCounts): boolean => chars <= PASSAGE_MAX_CHARS && tokensOf(counts) <= PASSAGE_TOKEN_BUDGET;
/** Nothing but whitespace: told by the first character for almost every paragraph. */
const blank = (t: string): boolean => !(t.charCodeAt(0) > 32) && !t.trim();

/** The text's paragraphs, a paragraph past the budget as its lines, a line past it as pieces. */
function unitsOf(text: string): Units {
  const u: Units = { text: [], sep: [], cjk: [], other: [], at: [], rank: [] };
  let at = 0;
  const push = (t: string, sep: string, counts: CharCounts, rank: number): void => {
    u.text.push(t);
    u.sep.push(sep);
    u.cjk.push(counts.cjk);
    u.other.push(counts.other);
    u.at.push(at);
    u.rank.push(rank);
    at += t.length;
  };
  const ascii = isAscii(text);
  // The paragraphs of text.split(/\n{2,}/), at a third of its time.
  for (let from = 0; from < text.length;) {
    let end = text.indexOf('\n\n', from);
    if (end < 0) end = text.length;
    const para = text.slice(from, end);
    from = end + 2;
    while (text.charCodeAt(from) === 10) from++;
    if (blank(para)) continue;
    const counts = charCounts(para, ascii);
    if (fits(para.length, counts)) { push(para, '\n\n', counts, rankOf(para, false)); continue; }
    let first = true;
    for (const line of para.split('\n')) {
      if (blank(line)) continue;
      const sep = first ? '\n\n' : '\n';
      const rank = rankOf(line, !first);
      first = false;
      const lineCounts = charCounts(line, ascii);
      if (fits(line.length, lineCounts)) { push(line, sep, lineCounts, rank); continue; }
      // An unbroken wall (a transcript's, a tool's output) is cut from its own start.
      for (let cut = 0; cut < line.length;) {
        const stop = budgetedEnd(line, cut, PASSAGE_TOKEN_BUDGET, PASSAGE_MAX_CHARS);
        // Guard against a zero-width step on a pathological budget.
        const piece = line.slice(cut, stop > cut ? stop : cut + 1);
        push(piece, cut === 0 ? sep : '', charCounts(piece, ascii), cut === 0 ? rank : Infinity);
        cut += piece.length;
      }
    }
  }
  return u;
}

/**
 * The indexes of the anchors: the units no other within ANCHOR_WINDOW_CHARS ranks below (of equal
 * ones, the first). One pass with a stack of the ranks still open to the right, so a note of 20,000
 * tiny paragraphs costs no more than its length.
 */
function anchorsOf({ at, rank }: Units): number[] {
  const n = rank.length;
  const blocked = new Uint8Array(n);
  const open = new Int32Array(n);
  let top = -1;
  for (let i = 0; i < n; i++) {
    const r = rank[i]!;
    const near = at[i]! - ANCHOR_WINDOW_CHARS;
    while (top >= 0 && rank[open[top]!]! > r) {
      const j = open[top--]!;
      if (at[j]! >= near) blocked[j] = 1;
    }
    if (top >= 0 && at[open[top]!]! >= near) blocked[i] = 1;
    open[++top] = i;
  }
  const out: number[] = [];
  for (let i = 0; i < n; i++) if (!blocked[i] && rank[i] !== Infinity && at[i]! >= SMALL_CHUNK_CHARS) out.push(i);
  return out;
}

/** Units [from, to) as one chunk, and its characters. */
interface Run { from: number; to: number; chars: number }

/** The longest run of units from `from`, up to `end`, that both budgets hold (at least one unit). The
 *  estimate of a join is the estimate of its summed counts, so no text is counted twice. */
function runFrom(u: Units, from: number, end: number): Run {
  let chars = u.text[from]!.length;
  let cjk = u.cjk[from]!;
  let other = u.other[from]!;
  let to = from + 1;
  for (; to < end; to++) {
    const sep = u.sep[to]!.length;
    chars += sep + u.text[to]!.length;
    cjk += u.cjk[to]!;
    other += sep + u.other[to]!;
    if (fits(chars, { cjk, other })) continue;
    chars -= sep + u.text[to]!.length;
    break;
  }
  return { from, to, chars };
}

/** Packs units [from, to) greedily from `from`. `closed`: an anchor ends the stretch, so what it holds
 *  is settled and a small last chunk is evened out with the one before it (at the text's own end the
 *  last chunk still grows, and evening it out would change the one before it too). */
function pack(u: Units, from: number, to: number, closed: boolean): Run[] {
  const runs: Run[] = [];
  for (let at = from; at < to;) {
    const run = runFrom(u, at, to);
    runs.push(run);
    at = run.to;
  }
  const last = runs[runs.length - 1];
  const prev = runs[runs.length - 2];
  if (!closed || !last || !prev || last.chars >= SMALL_CHUNK_CHARS) return runs;
  let best: [Run, Run] | null = null;
  for (let cut = prev.to - 1; cut > prev.from; cut--) {
    const right = runFrom(u, cut, last.to);
    if (right.to < last.to) break;
    const left = runFrom(u, prev.from, cut);
    if (best && Math.abs(left.chars - right.chars) >= Math.abs(best[0].chars - best[1].chars)) break;
    best = [left, right];
  }
  if (best) runs.splice(-2, 2, ...best);
  return runs;
}

/** Split `text` into budget-sized chunks at boundaries the text near them decides. */
export function splitAtAnchors(text: string): string[] {
  const units = unitsOf(text);
  const n = units.text.length;
  if (n === 0) return [];
  const starts = [0, ...anchorsOf(units), n];
  const chunks: string[] = [];
  for (let s = 0; s + 1 < starts.length; s++) {
    for (const run of pack(units, starts[s]!, starts[s + 1]!, s + 2 < starts.length)) {
      let chunk = units.text[run.from]!;
      for (let i = run.from + 1; i < run.to; i++) chunk += units.sep[i]! + units.text[i]!;
      chunks.push(chunk);
    }
  }
  return chunks;
}
