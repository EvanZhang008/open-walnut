/**
 * The note's own bytes under the words of a copy (recover-unsaved.ts), where the editor that had them is gone.
 *
 * A save has the editor at hand: it loads what it made and sees that it is the document shown
 * (editor-keep-source.ts). The page that brings a copy back has three texts and nothing to load them with:
 *   normalized = serialize(parse(original))  what the editor made of the note untouched
 *   current    = serialize(document)         the same, with what was typed
 *   original                                 the bytes of the note
 *
 * So the words decide, never which blank line looks like which. First the two spellings of the one note are laid
 * side by side (`align`): they have the same words in the same order. Then what was typed, which is changes to
 * `normalized`, takes the place of the pieces it touches, and every other piece is `original`'s. The caller still
 * compares the result with `current` line by line (markdown-same-note.ts), and takes `current` when they differ.
 */
import { diffArrays } from 'diff';

/** How many lines the line diff gets at a time: its time grows with the square of those that differ. Our own choice (stepsOf cuts longer texts up). */
const MAX_DIFFED = 500;

interface Line { text: string; /** Its letters and digits, a list's own number aside: what both spellings of a line share. */ key: string; blank: boolean;
  /** What a line with no letters says (an emoji, "...", a space that is kept), its list mark aside. '' for one of marks only: a rule, a table's second row, the line under a heading. */
  sign: string;
  /** `text` with a list's number left out: the editor counts, and the mark after the numbers turns with the list above.
   *  A line in a code block is no other line, and the one that ends it stands for the whole block: else a blank
   *  line in one passes for one below it, and the end of one block for another's. */
  form: string; number?: string; /** The line that ends a code block: where the block starts. */ opened?: number }

const NUMBER = /^([\s>]*)(\d+)[.)](?=\s)/;
const TAG = /<\/?[a-z][a-z0-9-]*(?:\s[^<>]*)?\/?>/gi;
const wordsOf = (s: string): string => s.replace(/&(?:amp|lt|gt|quot|nbsp|#\d+);/g, '').replace(/[^\p{L}\p{N}]+/gu, '');

/** Marks, and nothing they are marks of. */
const MARKS_ONLY = /^(?:[-+*_=~`|:>\s]|\d+[.)](?=\s|$)|#+(?=\s|$))*$/;
function signOf(shown: string): string {
  const said = shown.replace(/&nbsp;|\u00a0/g, '\u0001').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
  return MARKS_ONLY.test(said) ? '' : said.replace(/^[\s>]*(?:(?:[-+*]|\d+[.)])\s+)*(?:\[[ xX]\](?:\s|$))?/, '').replace(/[\s\\|]+/g, '');
}
/** Nothing on it. A space that is kept (`&nbsp;`) is something: the editor has a line for it. */
const isBlank = (s: string): boolean => /^[ \t\r]*$/.test(s);

/** Lines read before that say the same wherever they stand: a note is read again for every save and copy of it, and hardly a line is new. */
const plainLines = new Map<string, Line>();
const MAX_KNOWN = 20_000; // some long notes' worth: our own choice

/**
 * The lines of a text. A line that is all comment is blank here: the editor shows and writes nothing of it.
 * `padded`: the editor's own text, which moves a list's numbers in once one of them has two digits. That is
 * left out, or the tenth line of a list would be a change to the nine above.
 */
function read(text: string, padded = false): Line[] {
  let fence: string | null = null, opened = 0;
  let comment = false;
  const all = text.split('\n');
  return all.map((line, i): Line => {
    const raw = padded && fence === null ? line.replace(/^ {1,2}(?=\d+\. )/, '') : line;
    const mark = /^[\s>]*(?:(?:[-*+]|\d+[.)])\s+)*(`{3,}|~{3,})/.exec(raw)?.[1];
    if (fence !== null) {
      const ends = mark?.startsWith(fence);
      if (ends) fence = null;
      return { text: raw, key: wordsOf(raw), sign: '', blank: raw.trim() === '', form: ends ? all.slice(opened, i + 1).join('\n') : `in code: ${raw}`, opened: ends ? opened : undefined };
    }
    if (mark && !comment) { fence = mark; opened = i; return { text: raw, key: wordsOf(raw), sign: '', blank: false, form: raw }; }
    const plain = !comment && !raw.includes('<!--');
    const known = plain ? plainLines.get(raw) : undefined;
    if (known) return known;
    let shown = '';
    for (let at = 0; at < raw.length;) {
      const next = raw.indexOf(comment ? '-->' : '<!--', at);
      if (!comment) shown += raw.slice(at, next < 0 ? undefined : next);
      if (next < 0) break;
      at = next + (comment ? 3 : 4);
      comment = !comment;
    }
    const key = wordsOf(shown.replace(NUMBER, '').replace(TAG, ''));
    const said: Line = { text: raw, key, sign: key ? '' : signOf(shown), blank: isBlank(shown), form: raw.replace(NUMBER, '$11.'), number: NUMBER.exec(raw)?.[2] };
    if (plain) {
      if (plainLines.size >= MAX_KNOWN) plainLines.clear();
      plainLines.set(raw, said);
    }
    return said;
  });
}

/** Lines `[n0, n1)` of the normalized text and `[o0, o1)` of the original say the same. `gap`: what stands between two such pieces (blank lines, comments). */
interface Piece { n0: number; n1: number; o0: number; o1: number; gap: boolean }

/** The lines two texts have once each, by what `keyOf` says of a line ('': nothing to tell it by): `[line in a, line in b]`, in the order of `a`. */
function onceInBoth<T>(a: T[], b: T[], keyOf: (line: T) => string): Array<[number, number]> {
  const once = (lines: T[]): Map<string, number> => {
    const seen = new Map<string, number>();
    lines.forEach((l, i) => { const key = keyOf(l); if (key) seen.set(key, seen.has(key) ? -1 : i); });
    return seen;
  };
  const inB = once(b);
  return [...once(a)].map(([key, n]): [number, number] => [n, inB.get(key) ?? -1]).filter(([n, m]) => n >= 0 && m >= 0).sort((x, y) => x[0] - y[0]);
}

/** The two spellings of a note side by side, in the smallest pieces that say the same words; together they are all of both. */
function align(norm: Line[], orig: Line[]): Piece[] {
  const same: Piece[] = [];
  const next = (lines: Line[], at: number): number => { while (at < lines.length && lines[at].blank) at++; return at; };
  let above = -1; // the first of the lines with no letters right above the next line of the original, that belong with it
  const add = (n0: number, n1: number, o0: number, o1: number): void => { same.push({ n0, n1, o0: above < 0 ? o0 : above, o1, gap: false }); above = -1; };
  let n = 0, o = 0; // the first line of each not placed yet
  let shared: Array<[number, number]> | undefined, from = 0;
  for (;;) {
    const a = next(norm, n), b = next(orig, o);
    // Past the last words of one, a line of marks right below them in the other is still part of them.
    const under = same.at(-1);
    if (under && above < 0 && a === norm.length && b === o && orig[b] && !orig[b].key) { under.o1 = o = b + 1; continue; }
    if (under && b === orig.length && a === n && norm[a] && !norm[a].key) { under.n1 = n = a + 1; continue; }
    if (a === norm.length || b === orig.length) break;
    if (!norm[a].key || !orig[b].key) {
      // A line of marks only: a rule, a table's second row, the end of a code block, the line under a heading.
      const last = same.at(-1);
      const nJoined = a === n && !!last, oJoined = b === o && !!last && above < 0;
      const both = !norm[a].key && !orig[b].key, sign = norm[a].sign;
      let ob = b, said = orig[b].sign;
      while (both && said && said !== sign && sign.startsWith(said) && orig[ob + 1] && !orig[ob + 1].blank && !orig[ob + 1].key) said += orig[++ob].sign;
      if (both && said === sign && (sign || nJoined === oJoined)) add(a, n = a + 1, b, o = ob + 1);
      else if (!orig[b].key && oJoined) last!.o1 = o = b + 1; // one spelling has it: part of the piece above
      else if (!norm[a].key && nJoined) last!.n1 = n = a + 1;
      else if (!orig[b].key && orig[b].sign && orig[b + 1] && !orig[b + 1].blank) { if (above < 0) above = b; o = b + 1; } // the first line of a paragraph
      else if (!orig[b].key) { above = -1; o = b + 1; } // left out by the other spelling
      else n = a + 1;
      continue;
    }
    // The fewest lines of each with the same words: a paragraph wrapped by hand is one line in the other spelling.
    let na = a, ob = b, nk = norm[a].key, ok = orig[b].key;
    while (nk !== ok) {
      if (ok.startsWith(nk)) { na = next(norm, na + 1); if (na === norm.length) break; nk += norm[na].key; }
      else if (nk.startsWith(ok)) { ob = next(orig, ob + 1); if (ob === orig.length) break; ok += orig[ob].key; }
      else break;
    }
    if (nk === ok) { add(a, n = na + 1, b, o = ob + 1); continue; }
    // The editor changed words here (a tag that became a link). On from the next line both have, once each.
    shared ??= onceInBoth(norm, orig, (l) => (l.blank ? '' : l.key));
    while (from < shared.length && (shared[from][0] < a || shared[from][1] < b)) from++;
    let [n1, o1] = shared[from] ?? [norm.length, orig.length];
    n = n1; o = o1;
    while (n1 > a && norm[n1 - 1].blank) n1--;
    while (o1 > b && orig[o1 - 1].blank) o1--;
    if (n1 > a && o1 > b) add(a, n1, b, o1);
  }
  const all: Piece[] = [];
  let pn = 0, po = 0;
  for (const p of same) { all.push({ n0: pn, n1: p.n0, o0: po, o1: p.o0, gap: true }, p); pn = p.n1; po = p.o1; }
  all.push({ n0: pn, n1: norm.length, o0: po, o1: orig.length, gap: true });
  return all;
}

/** Lines `[at, end)` of the normalized text became `lines`. */
interface Edit { at: number; end: number; lines: Line[] }

/** Lines both texts have, or lines one has and the other has not. */
interface Step<T> { value: T[]; added?: boolean; removed?: boolean }

/**
 * The line diff of two texts of any length, in a time that grows with the length alone: the lines they begin and
 * end with are left out, and what is still long is cut at the lines both have once each. A long stretch with no
 * such line is one another line by line where the count is the same (one word replaced all over), else as a whole:
 * the lines above and below it are never part of it.
 */
function stepsOf<T>(from: T[], to: T[], form: (line: T) => string): Step<T>[] {
  const same = (a: number, b: number): boolean => form(from[a]) === form(to[b]);
  let top = 0, end = 0;
  while (top < from.length && top < to.length && same(top, top)) top++;
  while (end < from.length - top && end < to.length - top && same(from.length - 1 - end, to.length - 1 - end)) end++;
  const [was, now] = [from.slice(top, from.length - end), to.slice(top, to.length - end)];
  const middle = (): Step<T>[] => {
    if (!was.length || !now.length) return [{ value: was, removed: true }, { value: now, added: true }];
    if (was.length + now.length <= MAX_DIFFED) return diffArrays(was, now, { comparator: (a, b) => form(a) === form(b) });
    const cuts = inOrder(onceInBoth(was, now, form));
    if (cuts.length) {
      const steps: Step<T>[] = [];
      let a = 0, b = 0;
      for (const [n, m] of [...cuts, [was.length, now.length]]) {
        steps.push(...stepsOf(was.slice(a, n), now.slice(b, m), form), { value: now.slice(m, m + 1) });
        [a, b] = [n + 1, m + 1];
      }
      return steps;
    }
    if (was.length !== now.length) return [{ value: was, removed: true }, { value: now, added: true }];
    return was.flatMap((l, i): Step<T>[] => (form(l) === form(now[i]) ? [{ value: [now[i]] }] : [{ value: [l], removed: true }, { value: [now[i]], added: true }]));
  };
  return [{ value: to.slice(0, top) }, ...middle(), { value: to.slice(to.length - end) }].filter((s) => s.value.length);
}

/** The most of `pairs` (sorted by their first number) whose second numbers rise too. */
function inOrder(pairs: Array<[number, number]>): Array<[number, number]> {
  const ends: number[] = [], before: number[] = []; // for each length: the pair such a row can end with, the lowest one; for each pair: the one before it
  pairs.forEach(([, m], i) => {
    let lo = 0, hi = ends.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (pairs[ends[mid]][1] < m) lo = mid + 1; else hi = mid; }
    before[i] = lo ? ends[lo - 1] : -1;
    ends[lo] = i;
  });
  const row: Array<[number, number]> = [];
  for (let i = ends.at(-1) ?? -1; i >= 0; i = before[i]) row.push(pairs[i]);
  return row.reverse();
}

function editsOf(from: Line[], to: Line[]): Edit[] {
  const found: Edit[] = [];
  let at = 0, now = 0, began = 0, open: Edit | null = null;
  for (const part of stepsOf(from, to, (l) => l.form)) {
    const count = part.value.length;
    if (!part.added && !part.removed) { at += count; now += count; open = null; continue; }
    if (!open) { found.push(open = { at, end: at, lines: [] }); began = now; }
    if (part.removed) open.end = at += count;
    else { open.lines.push(...part.value); now += count; }
    // Typed inside a code block that is still there: its end is not a new one.
    const [was, is] = [from[open.end - 1], open.lines.at(-1)];
    if (was?.opened !== undefined && is?.opened !== undefined && was.opened < open.at && is.opened < began) { open.end--; open.lines.pop(); }
  }
  const edits = found.map((e, i) => wholeBlock(from, e, found[i - 1]?.end ?? 0, found[i + 1]?.at ?? from.length));
  // Between them every line is still there, but one in a list may have another number.
  const counted: Edit[] = [];
  at = now = 0;
  for (const e of [...edits, { at: from.length, end: from.length, lines: [] }]) {
    for (; at < e.at; at++, now++) if (from[at].number !== to[now].number) counted.push({ at, end: at + 1, lines: [to[now]] });
    at = e.end;
    now += e.lines.length;
  }
  return [...edits, ...counted].sort((a, b) => a.at - b.at || a.end - b.end);
}

/**
 * Two code blocks one below the other, and the first taken out: a line diff may say that its second line up to
 * the first line of the other one went, which are the same lines. Said so that it starts where a block starts.
 */
function wholeBlock(from: Line[], e: Edit, low: number, high: number): Edit {
  if (e.lines.length && e.end > e.at) return e;
  const starts = (x: Edit): boolean => (x.at === 0 || from[x.at - 1].blank) && !(x.lines[0] ?? from[x.at]).blank;
  for (const step of [-1, 1]) {
    for (let x = e; ;) {
      if (starts(x)) return x;
      const [out, into] = step < 0 ? [x.lines.at(-1) ?? from[x.end - 1], from[x.at - 1]] : [x.lines[0] ?? from[x.at], from[x.end]];
      if ((step < 0 ? x.at <= low : x.end >= high) || out.form !== into.form) break;
      const lines = !x.lines.length ? [] : step < 0 ? [into, ...x.lines.slice(0, -1)] : [...x.lines.slice(1), into];
      x = { at: x.at + step, end: x.end + step, lines };
    }
  }
  return e;
}

const MARK = /^([\s>]*)([-*+]|\d+[.)])(?=\s)/;
/**
 * A list line of the editor's with the mark and the indent the list has in the original: with another mark it
 * would be another list. `at`: the line it is instead of (`instead`), or stands above.
 */
function inItsList(line: string, at: number, instead: boolean, norm: Line[], origOf: Map<number, string>): string {
  const mark = MARK.exec(line);
  if (!mark) return line;
  for (const step of [-1, 1]) {
    for (let n = step < 0 && !instead ? at - 1 : at; norm[n]; n += step) {
      if (norm[n].blank && norm[n + step]?.blank) break; // two blank lines: the editor's sign that another list follows
      const [there, own] = [MARK.exec(norm[n].text), MARK.exec(origOf.get(n) ?? '')];
      if (there && own && there[1] === mark[1] && /\d/.test(there[2]) === /\d/.test(mark[2])) {
        return own[1] + (/\d/.test(mark[2]) ? mark[2].slice(0, -1) + own[2].slice(-1) : own[2]) + line.slice(mark[0].length);
      }
      if (!norm[n].blank && !there && !/^[\s>]/.test(norm[n].text)) break; // the list ends here
    }
  }
  return line;
}

/** A line that was edited, with the list mark it has in the original. The rest of it is the editor's: `_a_` put right behind a letter is slanted no more, `*a*` is. */
function editedLine(was: string, now: string, orig: string): string {
  const [m, n, o] = [was, now, orig].map((l) => MARK.exec(l));
  return m && n && o && parseInt(m[2], 10) === parseInt(n[2], 10) ? o[0] + now.slice(n[0].length) : now;
}

/** Both spellings of a note, laid side by side. Two copies of one note ask for the same two. */
interface Sides { normalized: string; original: string; norm: Line[]; orig: Line[]; pieces: Piece[] }
let lastSides: Sides | null = null;
function sideBySide(normalized: string, original: string): Sides {
  if (lastSides?.normalized !== normalized || lastSides.original !== original) {
    const norm = read(normalized, true), orig = read(original);
    lastSides = { normalized, original, norm, orig, pieces: align(norm, orig) };
  }
  return lastSides;
}

/**
 * `current` with `original`'s bytes on every line that was not edited. Next to an edit two blocks have the blank
 * line between them that `current` has: a heading right above a paragraph needs none, until it is made plain text.
 */
export function typedOverSource(original: string, normalized: string, current: string): string {
  if (current === normalized) return original;
  if (original === normalized) return current;
  // The serializer ends some notes (a table last) in a line end and others not: it says nothing about the note.
  [normalized, current] = [normalized, current].map((s) => s.replace(/\n+$/, ''));
  if (current === normalized) return original;
  const { norm, orig, pieces } = sideBySide(normalized, original);
  const edits = editsOf(norm, read(current, true));
  const cr = (original.match(/\r\n/g)?.length ?? 0) * 2 > orig.length - 1 ? '\r' : '';
  const editsAt = new Map<number, Edit[]>();
  /** Lines an edit takes the place of; those of them that are not its first; lines new ones go right above. */
  const taken = new Set<number>(), within = new Set<number>(), above = new Set<number>();
  for (const e of edits) {
    editsAt.set(e.at, [...(editsAt.get(e.at) ?? []), e]);
    if (e.at === e.end) above.add(e.at);
    for (let n = e.at; n < e.end; n++) { taken.add(n); if (n > e.at) within.add(n); }
  }
  const touched = pieces.map((p) => {
    if (p.n0 === p.n1) return within.has(p.n0); // only the original has anything here
    for (let n = p.n0; n < p.n1; n++) if (taken.has(n) || (n > p.n0 && above.has(n))) return true;
    return false;
  });
  const out: string[] = [];
  const origOf = new Map<number, string>(); // the original's line for one of the normalized text's, where it is one
  for (const p of pieces) if (!p.gap) for (let k = 0; k === 0 || (p.n1 - p.n0 === p.o1 - p.o0 && p.n0 + k < p.n1); k++) origOf.set(p.n0 + k, orig[p.o0 + k].text);
  const written = new Set<Edit>();
  const linesOf = (e: Edit): string[] => e.lines.map((l, k) => inItsList(l.text, Math.min(e.at + k, e.end), e.at + k < e.end, norm, origOf));
  const write = (lines: string[]): void => { for (const l of lines) out.push(l + cr); };
  const source = (from: number, to: number): string[] => orig.slice(from, to).map((l) => l.text);
  /** New lines at `at`, between two pieces. */
  const added = (at: number): void => { for (const e of editsAt.get(at) ?? []) if (e.end === at && !written.has(e)) { written.add(e); write(linesOf(e)); } };
  for (let i = 0; i < pieces.length; i++) {
    const p = pieces[i];
    const last = i === pieces.length - 1;
    // Written below the comment or the blank line that stands here in the original alone, but above the note's last blank lines.
    if (!p.gap || p.n1 > p.n0 || last) added(p.n0);
    if (!touched[i]) {
      const near = touched[i - 1] || touched[i + 1] || above.has(p.n0) || above.has(p.n1);
      const blank = (lines: Line[], from: number, to: number): boolean => lines.slice(from, to).some((l) => l.text.trim() === '');
      const lines = source(p.o0, p.o1);
      // Below lines at the end that show nothing: where no piece begins, and above the note's last line end.
      const below = last && p.n1 > p.n0 ? editsAt.get(p.n1)?.[0] : undefined;
      const end = below && lines.at(-1)?.trim() === '' ? lines.splice(-1) : [];
      out.push(...lines);
      if (below) {
        if (out.length && !isBlank(out.at(-1)!) && !below.lines[0]?.blank) write(['']);
        added(p.n1);
        out.push(...end);
      }
      if (p.gap && !last && near && blank(norm, p.n0, p.n1) && !blank(orig, p.o0, p.o1)) write(['']);
      continue;
    }
    // Pieces side by side that the user changed: `current`'s lines, all of them.
    let j = i;
    while (touched[j + 1]) j++;
    const lines: string[] = [];
    for (let at = p.n0; at < pieces[j].n1;) {
      const e = editsAt.get(at)?.find((x) => !written.has(x));
      if (!e) { lines.push(norm[at++].text); continue; }
      written.add(e);
      lines.push(...linesOf(e));
      at = Math.max(at, e.end);
    }
    const group = pieces.slice(i, j + 1);
    const each = group.every((q) => q.n1 - q.n0 === q.o1 - q.o0) && lines.length === pieces[j].n1 - p.n0;
    for (let k = 0; k < lines.length; k++) {
      const o = each ? orig[p.o0 + k].text.replace(/\r$/, '') : null;
      const now = lines[k], was = norm[p.n0 + k]?.text;
      out.push((o === null ? now : now === was ? o : editedLine(was, now, o)) + cr);
    }
    // A comment among them was never on screen, so nobody took it out.
    const hidden = each ? [] : group.filter((q) => q.gap).map((q) => source(q.o0, q.o1)).filter((ls) => ls.some((l) => l.trim() !== ''));
    for (const ls of hidden) {
      while (ls[0]?.trim() === '') ls.shift();
      if (out.length && out.at(-1)!.trim() !== '') write(['']);
      out.push(...ls);
      if (ls.at(-1)!.trim() !== '' && j < pieces.length - 1) write(['']);
    }
    i = j;
  }
  added(norm.length); // below a last piece that changed
  if (written.size !== edits.length) return current;
  // The original's last line has no line end to give, and the result's last line needs none.
  return out.map((l, i) => (i === out.length - 1 ? l.replace(/\r$/, '') : cr && !l.endsWith('\r') && orig.at(-1)!.text === l ? l + cr : l)).join('\n');
}

/** `typed` in a source view, which knows no line ends but `\n`, with the line ends `source` has (`\r\n`, `\n` or a `\r` alone): its own on each line that is still there, its usual one on a new line. */
export function withLineEnds(source: string, typed: string): string {
  if (!source.includes('\r')) return typed;
  const lines = source.split(/\r\n|\r|\n/); // one more than there are line ends, as in `now`: what is after the last one is a line too
  const own = source.match(/\r\n|\r|\n/g)!;
  const count = (end: string): number => own.filter((e) => e === end).length;
  const usual = ['\n', '\r\n', '\r'].reduce((a, b) => (count(b) > count(a) ? b : a));
  const now = typed.split(/\r\n|\r|\n/);
  const parts = stepsOf(lines, now, (l) => l);
  const ends: string[] = [];
  let at = 0;
  for (const part of parts) {
    if (part.removed) { at += part.value.length; continue; }
    for (const _ of part.value) ends.push(part.added ? usual : own[at++] ?? usual);
  }
  return now.map((l, i) => l + (i === now.length - 1 ? '' : ends[i])).join('');
}
