/**
 * The Markdown of an edited document, built from the bytes it was loaded from.
 *
 * The document the editor loaded and the one it shows now are compared block by block, and every
 * block of the loaded one knows its lines in the source (markdown-it's line map). So:
 *   - a block nobody edited is its own lines, byte for byte, line ends and what surrounds it included
 *     (blank lines, comments, tags and link definitions the editor has no node for);
 *   - an edited block is its own lines with the changed words put in, when that loads as the block the
 *     editor shows, else that one block in the editor's spelling;
 *   - a new block is in the editor's spelling, with the list marker of its neighbours;
 *   - a removed block is not written.
 * A list item, a table row and a block in a quote are blocks of their own, at any depth.
 *
 * A merge by lines of text can only be taken or dropped as a whole; here one block that cannot be put
 * into its lines costs that block. What a source block loads as is told by its words, and old lines may
 * mean something else in a new place, so the caller loads the result and compares it with the document
 * shown before it is saved (editor-keep-source.ts).
 */
import { diffArrays, diffChars, diffWordsWithSpace } from 'diff';
import { Fragment, type Node as Doc } from '@tiptap/pm/model';
import { hiddenDifference } from './hidden-source';
import { ZWSP } from './notes-content-preprocess';

/** What the editor's own parser and serializer do, as this module needs them. */
export interface Markdown {
  /** The document `body` loads as. */
  load(body: string): Doc;
  spell(content: Doc | Fragment): string;
  /** markdown-it's block tokens of `body`, of the same text `load` parses. */
  tokens(body: string): Token[];
}
export interface Token { type: string; tag: string; nesting: number; level: number; content: string; map: [number, number] | null; children: Token[] | null; attrGet(name: string): string | null }

/** A line of the result; `eol` undefined is a new line, which takes the source's line end. */
interface Line { text: string; eol?: string }
/** A block of the source: its lines `[from, to)`, blank lines after it left out. */
interface Src { kind: string; from: number; to: number; words: string; kids: Src[]; html?: string; list?: object }
/** A block of a document: a list's items are blocks of the level the list is on. */
interface Unit { node: Doc; list: Doc | null; index: number }
/** Source blocks and the units they load as. */
interface Group { from: number; to: number; src: Src[]; units: number[] }
/** The lines of one container: the source's, and their text without the container's prefix, which starts at column `at`. */
interface View { lines: Line[]; text: string[]; at: number[] }
/** A block's source text without its container's prefix, its lines, and where it is: the block `at` of `home`, below `above`. */
interface Known { text: string; lines: Line[]; home: View; at: number; above: string[] }
interface Marker { lead: string; sign: string; number: number | null; pad: string; box: string; /** The line before the sign as the source has it, tabs included. */ base?: string }

const LISTS = new Set(['bulletList', 'orderedList', 'taskList']);
const ITEM = /^([ \t]*)(?:([-*+])|(\d{1,9})([.)]))([ \t]*)/;
/** Nothing but comments and closing tags. A comment ends at its first `-->`, so words between two comments are words. */
const NO_TEXT_HTML = /^(?:\s|<!--(?:(?!-->)[\s\S])*-->|<\/[\w-]+\s*>)*$/;
/** What stands before a callout's words. */
const CALLOUT = /^\[![\w-]+\][+-]?[ \t]*\n?/;
const DIFF_STEPS = 4_000;

/** What two spellings of one text share. An entity typed as text (`&amp;`) is left out: Markdown reads it as the character. */
const letters = (s: string): string => s.replace(/&#?\w+;/g, ' ').replace(/[^\p{L}\p{N}]+/gu, '');
const blank = (s: string | undefined): boolean => s === undefined || !s.trim();

// ── documents ────────────────────────────────────────────────────────────────

function unitsOf(parent: Doc): Unit[] {
  const out: Unit[] = [];
  parent.forEach((node) => {
    if (LISTS.has(node.type.name)) node.forEach((item, _at, index) => { out.push({ node: item, list: node, index }); });
    else out.push({ node, list: null, index: 0 });
  });
  return out;
}

const shapes = new WeakMap<Doc, string>();
/**
 * What of a node a load keeps: runs of spaces are one (and none at the ends of a block), two lists of
 * one kind side by side are one list, and an empty paragraph is nothing.
 */
function shapeOf(node: Doc): string {
  const known = shapes.get(node);
  if (known !== undefined) return known;
  let shape: string;
  const { tight: _tight, start: _start, ...attrs } = node.attrs;
  const name = `${node.type.name}${JSON.stringify(attrs)}`;
  if (node.type.spec.code) shape = `${name}(${node.textContent})`;
  else if (node.textContent === ZWSP) shape = `${name}()`; // an empty box, as it is loaded
  else if (node.inlineContent) {
    let text = '', space = true;
    node.forEach((child) => {
      const marks = child.marks.map((m) => `${m.type.name}${JSON.stringify(m.attrs)}`).join();
      if (!child.isText) { text = `${child.type.name === 'hardBreak' ? text.trimEnd() : text}<${child.type.name}${JSON.stringify(child.attrs)}${marks}>`; space = child.type.name === 'hardBreak'; return; }
      let own = child.text!.replace(/[ \t\r\n\f]+/g, ' ');
      if (space && own.startsWith(' ')) own = own.slice(1);
      if (!own) return;
      space = own.endsWith(' ');
      text += marks ? `{${marks}:${own}}` : own;
    });
    shape = `${name}(${text.replace(/ (\}?)$/, '$1')})`;
  } else shape = `${name}(${shapesOf(unitsOf(node))})`;
  shapes.set(node, shape);
  return shape;
}
const emptyText = (u: Unit): boolean => !u.list && u.node.type.name === 'paragraph' && !u.node.childCount;
const unitShape = (u: Unit): string => (u.list ? `${u.list.type.name}:` : '') + shapeOf(u.node);
const shapesOf = (units: Unit[]): string => units.filter((u) => !emptyText(u)).map(unitShape).join('|');

/** A document's text in pieces: its letters, and for a node drawn from the source's own text (an embed, a tag, a callout's kind) what that text may be. */
type Piece = string | string[];
const nodePieces = new WeakMap<Doc, { words: string; pieces: Piece[] }>();
function wordsOf(node: Doc): { words: string; pieces: Piece[] } {
  let known = nodePieces.get(node);
  if (!known) {
    let words = '';
    const pieces: Piece[] = [];
    const drawn = (n: Doc): void => { pieces.push(Object.values(n.attrs).filter((v): v is string => typeof v === 'string').map(letters).filter(Boolean)); };
    if (node.type.name === 'callout') drawn(node);
    node.descendants((n) => {
      if (n.isText) { const own = letters(n.text!); words += own; pieces.push(own); }
      else if ((n.isLeaf && n.isInline && n.type.name !== 'hardBreak') || n.type.name === 'callout') drawn(n);
    });
    nodePieces.set(node, known = { words, pieces });
  }
  return known;
}

// ── source ───────────────────────────────────────────────────────────────────

const KINDS: Record<string, string> = {
  paragraph_open: 'paragraph', heading_open: 'heading', fence: 'codeBlock', code_block: 'codeBlock',
  hr: 'horizontalRule', table_open: 'table', blockquote_open: 'blockquote', html_block: 'html',
};

function sourceBlocks(tokens: Token[], text: string[]): Src[] {
  const root: Src = { kind: 'root', from: 0, to: 0, words: '', kids: [] };
  const open: Src[] = [root];
  const lists: object[] = [];
  let depth = 0; // inside a block whose own tokens are not blocks: a table
  for (const t of tokens) {
    const top = open[open.length - 1]!;
    if (t.type === 'inline') {
      const words = letters((t.children ?? []).map((c) => (c.type === 'text' || c.type === 'code_inline' ? c.content : '')).join(''));
      for (const o of open) o.words += words;
      continue;
    }
    if (t.type === 'bullet_list_open' || t.type === 'ordered_list_open') { if (!depth) lists.push({}); continue; }
    if (t.type === 'bullet_list_close' || t.type === 'ordered_list_close') { if (!depth) lists.pop(); continue; }
    if (depth) { depth += t.nesting; if (!depth) open.pop(); continue; }
    if (t.nesting < 0) { open.pop(); continue; }
    let [from, to] = t.map ?? [0, 0];
    while (to > from + 1 && blank(text[to - 1]?.replace(/^[ \t>]+/, ''))) to--;
    const item = t.type === 'list_item_open';
    const own: Src = { kind: item ? (/task-list-item/.test(t.attrGet('class') ?? '') ? 'taskItem' : 'listItem') : KINDS[t.type] ?? t.type, from, to, words: '', kids: [] };
    if (item) own.list = lists[lists.length - 1];
    if (t.nesting === 0) {
      if (t.type === 'html_block') own.html = t.content;
      const words = letters(t.type === 'html_block' ? t.content.replace(/<!--[\s\S]*?-->|<[^>]*>/g, ' ') : t.content);
      own.words = words;
      for (const o of open) o.words += words;
    }
    top.kids.push(own);
    if (t.nesting > 0) { open.push(own); if (t.type === 'table_open') depth = 1; }
  }
  return root.kids;
}

/** `words` are the pieces in order and nothing else; what a node was drawn from may be there or not. */
function reads(words: string, pieces: Piece[]): boolean {
  let at = 0;
  for (const p of pieces) {
    if (typeof p === 'string') { if (!words.startsWith(p, at)) return false; at += p.length; continue; }
    const left = [...p].sort((x, y) => y.length - x.length);
    for (let i = left.findIndex((v) => words.startsWith(v, at)); i >= 0; i = left.findIndex((v) => words.startsWith(v, at))) at += left.splice(i, 1)[0]!.length;
  }
  return at === words.length;
}

function loadsAsUnit(s: Src, u: Unit): boolean {
  const kind = u.node.type.name === 'callout' ? 'blockquote' : u.node.type.name;
  const own = wordsOf(u.node);
  const drawn = own.pieces.some((p) => typeof p !== 'string');
  // Its words and its pictures: a picture right above a tag's text loads as one block with it.
  if (s.kind === 'html') return !u.list && s.words === own.words && drawn === /<img\b/i.test(s.html!) && (drawn || !!s.words);
  return s.kind === kind && (s.words === own.words || (drawn && reads(s.words, own.pieces)));
}

/** Which source blocks load as which units. A source block in no group (a comment) loads as nothing. */
function groupsOf(src: Src[], units: Unit[]): Group[] {
  const groups: Group[] = [];
  let i = 0, u = 0;
  const add = (blocks: Src[], count: number): void => {
    let a = 0, b = blocks.length;
    if (count) { // else nothing loads from them
      while (a < b && blocks[a]!.html !== undefined && NO_TEXT_HTML.test(blocks[a]!.html!)) a++;
      while (b > a && blocks[b - 1]!.html !== undefined && NO_TEXT_HTML.test(blocks[b - 1]!.html!)) b--;
      if (a < b) groups.push({ from: blocks[a]!.from, to: blocks[b - 1]!.to, src: blocks.slice(a, b), units: Array.from({ length: count }, (_, k) => u + k) });
    }
    i += blocks.length; u += count;
  };
  let gone = 0, came = 0;
  for (const part of diffArrays<Src | Unit>(src, units, { comparator: (s, n) => loadsAsUnit(s as Src, n as Unit) })) {
    if (part.removed) gone += part.count!;
    else if (part.added) came += part.count!;
    else {
      add(src.slice(i, i + gone), came); gone = 0; came = 0;
      for (let k = 0; k < part.count!; k++) add([src[i]!], 1);
    }
  }
  add(src.slice(i, i + gone), came);
  return groups;
}

// ── words ────────────────────────────────────────────────────────────────────

interface Edit { from: number; to: number; text: string }
function editsOf(base: string, text: string, diff: typeof diffChars): Edit[] | null {
  const parts = diff(base, text, { maxEditLength: DIFF_STEPS });
  if (!parts) return null;
  const out: Edit[] = [];
  let at = 0, open: Edit | null = null;
  for (const p of parts) {
    if (!p.added && !p.removed) { at += p.value.length; open = null; continue; }
    if (!open) out.push(open = { from: at, to: at, text: '' });
    if (p.added) open.text += p.value; else { at += p.value.length; open.to = at; }
  }
  return out;
}

const sharesWord = (a: string, b: string): boolean => { const words = new Set(a.match(/[\p{L}\p{N}]+/gu)); return (b.match(/[\p{L}\p{N}]+/gu) ?? []).some((w) => words.has(w)); };

/** `a |b |` is ` b` put in after `a`: a space the change shares with the text goes in front, unless a tag of the source ends there. */
function spaceFirst(base: string, e: Edit, source: Edit[] = []): Edit {
  let { from, text } = e;
  while (e.from === e.to && /[ \t]$/.test(text) && base[from - 1] === text.at(-1)) { text = text.at(-1)! + text.slice(0, -1); from--; }
  return source.some((o) => o.from === from && /^<\//.test(o.text)) ? e : { ...e, from, to: e.to - (e.from - from), text };
}

/** `source` with the change from `was` to `now` made in it; null when both change the same words (or letters, by `diff`). */
function mergeWords(was: string, now: string, source: string, diff: typeof diffChars): string | null {
  const [change, spelling] = [editsOf(was, now, diff), editsOf(was, source, diff)];
  if (!change || !spelling) return null;
  const theirs = spelling.map((e) => spaceFirst(was, e));
  const ours = change.map((e) => spaceFirst(was, e, theirs));
  const kept = theirs.filter((t) => !ours.some((o) => (o.from === t.from && o.to === t.to && o.text === t.text)
    // Spaces the source has where the person typed: what they see there is theirs alone.
    || (t.from === t.to && !t.text.trim() && t.from >= o.from && t.from <= o.to)));
  if (kept.some((t) => ours.some((o) => (o.from < t.to && t.from < o.to)))) return null;
  const all = [...ours.map((e) => ({ ...e, order: 0 })), ...kept.map((e) => ({ ...e, order: 1 }))]
    .sort((a, b) => a.from - b.from || Number(a.to > a.from) - Number(b.to > b.from) || a.order - b.order);
  let out = '', at = 0;
  for (const e of all) { out += was.slice(at, e.from) + e.text; at = e.to; }
  return out + was.slice(at);
}

// ── lines ────────────────────────────────────────────────────────────────────

const columns = (s: string, from = 0): number => { let c = from; for (const ch of s) c += ch === '\t' ? 4 - (c % 4) : 1; return c; };
const spaces = (n: number): string => ' '.repeat(Math.max(0, n));

/** `text`, which starts at column `at`, without its first `width` columns of white space. */
function dedent(text: string, at: number, width: number): { text: string; at: number } {
  let i = 0, col = at;
  while (i < text.length && col < at + width && (text[i] === ' ' || text[i] === '\t')) { col = columns(text[i]!, col); i++; }
  return { text: spaces(col - at - width) + text.slice(i), at: Math.min(col, at + width) };
}

function sourceLines(source: string): Line[] {
  const out: Line[] = [];
  const re = /([^\r\n]*)(\r\n|\r|\n|$)/g;
  for (let m = re.exec(source); m && (m[0] || m.index < source.length); m = re.exec(source)) out.push({ text: m[1]!, eol: m[2] });
  return out;
}

function markerOf(line: string, task: boolean): Marker | null {
  const m = ITEM.exec(line);
  if (!m) return null;
  const rest = line.slice(m[0].length);
  // Five columns or more are an indented code block: only the first space is the marker's.
  let pad = m[5]!;
  if (rest && columns(pad) > 4) pad = pad.slice(0, 1);
  const box = task ? /^\[[ xX]\][ \t]?/.exec(line.slice(m[0].length - m[5]!.length + pad.length))?.[0] ?? '' : '';
  return { lead: m[1]!, sign: m[2] ?? m[4]!, number: m[3] === undefined ? null : Number(m[3]), pad, box };
}
const signOf = (m: Marker): string => (m.number === null ? m.sign : `${m.number}${m.sign}`);
/** What stands before an item's later lines, `base` standing before its marker. */
const restOf = (base: string, m: Marker): string => base.replace(/(?:[-*+]|\d+[.)])[ \t]*(?:\[[ xX]\] ?)?/g, (s) => spaces(columns(s.replace(/\[[ xX]\] ?$/, '')))) + spaces(columns(headOf({ ...m, lead: '', box: '' })));
const headOf = (m: Marker): string => m.lead + signOf(m) + (m.pad || ' ') + m.box;

// ── the merge ────────────────────────────────────────────────────────────────

/** `source` (what `was` was loaded from) with the edits that made `was` into `now`. */
export function sourceWithEdits(md: Markdown, source: string, was: Doc, now: Doc): string {
  const lines = sourceLines(source);
  const texts = lines.map((l) => l.text);
  const src = sourceBlocks(md.tokens(source), texts);
  // Not a footnote's `[^1]: ...`: the editor shows that as a paragraph.
  const defs = texts.filter((t) => /^ {0,3}\[(?!\^)[^\]]+\]:\s*\S/.test(t)).join('\n');
  const load = (body: string): Unit[] => unitsOf(md.load(defs ? `${defs}\n\n${body}` : body));
  const spellUnits = (units: Unit[]): string => {
    const nodes: Doc[] = [];
    for (let i = 0; i < units.length;) {
      const { list, node } = units[i]!;
      if (!list) { nodes.push(node); i++; continue; }
      const items: Doc[] = [];
      const start = (list.attrs.start as number | undefined ?? 1) + units[i]!.index;
      while (i < units.length && units[i]!.list === list) items.push(units[i++]!.node);
      nodes.push(list.type.create('start' in list.attrs ? { ...list.attrs, start } : list.attrs, items));
    }
    return md.spell(Fragment.from(nodes));
  };
  /** The text of blocks as they are put on lines; white space a paragraph starts with means nothing there. */
  const spelled = (units: Unit[]): string => {
    const text = spellUnits(units).replace(/\n+$/, '');
    return units[0]?.node.type.name === 'paragraph' ? text.replace(/^[ \t]+/, '') : text;
  };
  const same = (a: Unit, b: Unit): boolean => a.list?.type === b.list?.type && (a.node.eq(b.node) || spelled([{ ...a, index: 0 }]) === spelled([{ ...b, index: 0, list: b.list && a.list }]));

  /** The source text of a block with its words changed, or the block in the editor's spelling. */
  function wordsIn(text: string, before: string, after: string, units: Unit[], read: (body: string) => string = (b) => shapesOf(load(b))): string {
    if (after === text) return text;
    // By letters when by words will not do: in `__bold__` the marks and the word are one word.
    for (const diff of [diffWordsWithSpace, diffChars]) {
      const merged = mergeWords(before, after, text, diff);
      if (merged === null) continue;
      if (merged === after) break;
      try {
        const shape = read(merged);
        if ((shape === shapesOf(units) || shape === read(after)) && !hiddenDifference(md.tokens, text, merged)) return merged;
      } catch { /* the editor's spelling */ }
    }
    return after;
  }

  /** `text` as lines: `head` before the first, `rest` before the others. */
  const put = (text: string, head: string, rest: string): Line[] => text.split('\n').map((t, i) => {
    const pre = i ? rest : head;
    return { text: t ? pre + t : i ? pre.trimEnd() : pre };
  });

  /** Pairs of an old and a new block that are one block edited, in order. */
  function pairs(old: Unit[], fresh: Unit[]): Array<[number, number]> {
    const n = old.length, m = fresh.length;
    if (!n || !m || n * m > 10_000) return [];
    const alike = (a: Unit, b: Unit): number => {
      if (!!a.list !== !!b.list || (a.list ? (a.list.type.name === 'orderedList') !== (b.list!.type.name === 'orderedList') : a.node.type !== b.node.type)) return -1;
      const x = a.node.textContent, y = b.node.textContent, most = Math.min(x.length, y.length);
      let p = 0; while (p < most && x[p] === y[p]) p++;
      let q = 0; while (q < most - p && x[x.length - 1 - q] === y[y.length - 1 - q]) q++;
      // Two texts with nothing in common are two blocks: the tags of one are not put around the words of the other.
      if (a.node.isTextblock && p + q < most / 2 && !sharesWord(x, y)) return -1;
      let kids = 0;
      if (!a.node.isTextblock) {
        const mine = unitsOf(a.node).map(unitShape), theirs = unitsOf(b.node).map(unitShape);
        kids = mine.filter((k) => theirs.includes(k)).length * 2 + Number(mine[0] === theirs[0]);
      }
      return 1 + p + q + kids * 1_000;
    };
    const best = Array.from({ length: n + 1 }, () => new Float64Array(m + 1));
    const score = old.map((a) => fresh.map((b) => alike(a, b)));
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) best[i]![j] = Math.max(best[i + 1]![j]!, best[i]![j + 1]!, score[i]![j]! > 0 ? score[i]![j]! + best[i + 1]![j + 1]! : 0);
    const out: Array<[number, number]> = [];
    for (let i = 0, j = 0; i < n && j < m;) {
      if (score[i]![j]! > 0 && best[i]![j] === score[i]![j]! + best[i + 1]![j + 1]!) out.push([i++, j++]);
      else if (best[i]![j] === best[i + 1]![j]) i++; else j++;
    }
    return out;
  }

  /**
   * One container's lines `[from, to)`: the document, an item or a quote. `head` stands before its first
   * line (null: the document), `rest` before a new line. Null when the container cannot be taken apart.
   */
  function level(view: View, from: number, to: number, blocks: Src[], before: Unit[], after: Unit[], head: string | null, rest: string): Line[] | null {
    const groups = groupsOf(blocks, before);
    const groupOf = new Map<number, number>();
    groups.forEach((g, i) => { for (const u of g.units) groupOf.set(u, i); });

    // Which new unit each old one is, and for a new one that came of an old one (a paragraph cut in two) which.
    const mate = new Map<number, number>();
    const cameOf = new Map<number, number>();
    {
      let a = 0, b = 0, gone = 0, came = 0;
      const settle = (): void => {
        for (const [x, y] of pairs(before.slice(a, a + gone), after.slice(b, b + came))) mate.set(a + x, b + y);
        const first = Array.from({ length: gone }, (_, k) => groupOf.get(a + k)).find((g) => g !== undefined);
        if (first !== undefined) for (let k = 0; k < came; k++) cameOf.set(b + k, first);
        a += gone; b += came; gone = 0; came = 0;
      };
      for (const part of diffArrays(before, after, { comparator: (x, y) => x.list?.type === y.list?.type && (x.node.eq(y.node) || shapeOf(x.node) === shapeOf(y.node)) })) {
        if (part.removed) gone += part.count!;
        else if (part.added) came += part.count!;
        else { settle(); for (let k = 0; k < part.count!; k++) mate.set(a++, b++); }
      }
      settle();
    }

    interface Entry { g: number; units: Unit[]; keep: boolean; of?: number; whole?: Known }
    const plan: Entry[] = [];
    const silent = new Set<number>(); // new units that stand for old ones with no source
    const starts = new Map<number, Entry & { count: number }>();
    for (const [x, y] of mate) if (!groupOf.has(x) && same(before[x]!, after[y]!)) silent.add(y);
    groups.forEach((g, i) => {
      const mates = g.units.map((u) => mate.get(u)).filter((y): y is number => y !== undefined);
      if (!mates.length) return;
      const first = mates[0]!, count = mates[mates.length - 1]! - first + 1;
      const units = after.slice(first, first + count);
      const keep = count === g.units.length && mates.length === count && g.units.every((u, k) => same(before[u]!, units[k]!));
      if (units.every((u) => !u.list && emptyText(u)) && !keep) return;
      starts.set(first, { g: i, units, keep, count });
    });
    for (let y = 0; y < after.length;) {
      const s = starts.get(y);
      if (s) { plan.push(s); y += s.count; continue; }
      if (!silent.has(y) && (after[y]!.list || !emptyText(after[y]!))) plan.push({ g: -1, units: [after[y]!], keep: false, of: cameOf.get(y), whole: sourceOf(after[y]!) });
      y++;
    }
    // An item whose first paragraph is empty: its marker stands alone.
    const bare = head !== null && (!after[0] || (emptyText(after[0]) && plan[0]?.units[0] !== after[0]));
    // A comment on the marker's own line, and the block after it is not the first any more.
    const top = head !== null && blank(view.text[from]) ? Math.min(from + 1, to) : from; // a marker alone on its line is not a blank line
    if (head !== null && (groups[0]?.from ?? to) > top && plan[0]?.g !== 0) return null;

    const gaps = groups.map((g, i) => ({ from: i ? groups[i - 1]!.to : Math.min(top, g.from), to: g.from }));
    gaps.push({ from: groups.length ? groups[groups.length - 1]!.to : top, to });
    const linesOf = (r: { from: number; to: number }): Line[] => view.lines.slice(r.from, r.to);
    const hasText = (r: { from: number; to: number }): boolean => view.text.slice(r.from, r.to).some((t) => !blank(t));
    const hasBlank = (r: { from: number; to: number }): boolean => view.text.slice(r.from, r.to).some(blank);
    const blankLine: Line = { text: rest.trimEnd() };

    const out: Line[] = [];
    if (bare) out.push({ text: head! });
    let last: Entry | null = null; // the entry before
    let gapsDone = 0; // the gaps before this one are written, but for `owed`
    let owed: number[] = [];
    let lastMarker: { marker: Marker; list: Doc | null; of?: object } | null = null;
    const counts = new Map<object, { items: number; from: number; inOrder: boolean }>(); // per source list, the items written and how it is numbered
    const markerAt = (at: number): Marker | null => {
      const g = groups[at]!, text = view.text[g.from]!, raw = view.lines[g.from]!.text;
      const marker = g.src[0]!.list && g.src.length === 1 ? markerOf(text, g.src[0]!.kind === 'taskItem') : null;
      if (marker && (head === null || g.from !== from)) marker.base = raw.slice(0, raw.length - text.trimStart().length);
      return marker;
    };
    const bulleted = (list: object): boolean => { const g = groups.find((x) => x.src[0]!.list === list); return !!g && markerOf(view.text[g.from]!, false)?.number == null; };
    const startsAs = (at: number, u: Unit): boolean => {
      const old = groups[at]!.units.length === 1 ? before[groups[at]!.units[0]!]! : null;
      return !!old?.list && !!old.node.firstChild && !!u.node.firstChild && shapeOf(old.node.firstChild) === shapeOf(u.node.firstChild);
    };

    /** Between two items of one list no blank line is needed; is one the custom of this list? */
    const looseHere = (u: Unit, at: number): boolean => {
      for (const i of [at, at - 1, at + 1]) {
        const a = groups[i - 1]?.src, b = groups[i]?.src;
        if (a && b && a[0]!.list && a[a.length - 1]!.list === b[0]!.list) return hasBlank(gaps[i]!);
      }
      return u.list!.attrs.tight === false;
    };
    const follows = (own: Known, above: Known): boolean => own.home === above.home && own.at === above.at + 1;
    // Two blocks that moved together have what stood between them there, and not where they were.
    const withMoved = new Set(plan.flatMap((e, i) => { const own = e.whole, above = plan[i - 1]?.whole; return own && above && own.home === view && follows(own, above) && hasText(gaps[own.at]!) ? [own.at] : []; }));
    const gapBefore = (e: Entry, below: Entry | undefined, next: number): void => {
      const cur = e.units[0]!, prev = last?.units[last.units.length - 1];
      // What stands above a block stands above the first of what came of it, and above a new first item of its list.
      const target = e.g >= 0 ? e.g : e.of ?? (cur.list && prev?.list !== cur.list && below?.g !== undefined && below.g >= 0 && below.units[0]!.list === cur.list ? below.g : -1);
      const open = target < 0 ? [] : owed;
      if (target >= 0) { owed = []; for (; gapsDone <= target; gapsDone++) if (!withMoved.has(gapsDone)) open.push(gapsDone); }
      if (open.length === 1 && e.g === target && (last ? last.g >= 0 && last.g === target - 1 : target === 0)) { out.push(...linesOf(gaps[target]!)); return; }
      if (head !== null && !out.length) { if (target >= 0) owed = open.filter((i) => hasText(gaps[i]!)); return; } // below the container's first line
      // Right below the block that stood above here: what was between them still is, unless a blank line is
      // needed. Below a removed block it is what stands above this one.
      if (open.length && last && last.g === open[0]! - 1 && !open.some((i) => hasText(gaps[i]!))) {
        const at = e.keep && (hasBlank(gaps[target]!) || (cur.list && prev?.list && groups[target - 1]?.src.at(-1)!.list === groups[target]!.src[0]!.list)) ? target : open[0]!;
        if (hasBlank(gaps[at]!) || (cur.list && groups[at]!.src[0]!.list)) { out.push(...linesOf(gaps[at]!)); return; }
      }
      if (e.whole && last?.whole && follows(e.whole, last.whole) && (e.whole.home === view || e.whole.above.every(blank))) { out.push(...e.whole.above.map((t) => ({ text: t ? rest + t : rest.trimEnd() }))); return; }
      const oneList = !!prev?.list && !!cur.list && prev.list === cur.list;
      // A list right under its item's first line. One that starts at 5 would go on the paragraph above it.
      const under = head !== null && !/> ?$/.test(rest) && !!prev && !prev.list && !!cur.list && last === plan[0] && cur.list.attrs.tight !== false
        && (cur.list.type.name !== 'orderedList' || ((cur.list.attrs.start as number | undefined) ?? 1) + cur.index === 1);
      // Items the source has right above each other, whatever their kind, are not taken apart.
      const close = !!prev?.list && !!cur.list && target > 0 && !!groups[target - 1]!.src.at(-1)!.list && !hasBlank(gaps[target]!) && !hasText(gaps[target]!);
      const needs = !!prev && !under && !close && (oneList ? looseHere(cur, target >= 0 ? target : next) : true);
      const texts = open.filter((i) => hasText(gaps[i]!));
      if (texts.length) {
        const kept = open.filter((i) => hasText(gaps[i]!) || i === open[0]).flatMap((i) => linesOf(gaps[i]!));
        if (prev && !blank(kept[0]!.text.slice(rest.length))) out.push(blankLine);
        out.push(...kept);
        if (!blank(kept[kept.length - 1]!.text.slice(rest.length))) out.push(blankLine);
        return;
      }
      if (!prev) { if (open.length && head === null) out.push(...linesOf(gaps[open[0]!]!)); return; }
      const fit = [...open].reverse().find((i) => i > 0 && hasBlank(gaps[i]!));
      if (needs) out.push(...(fit !== undefined ? linesOf(gaps[fit]!) : [blankLine]));
      else if (oneList && target > 0 && !hasBlank(gaps[target]!) && !hasText(gaps[target]!)) out.push(...linesOf(gaps[target]!));
    };

    const nextOld: Array<Entry | undefined> = []; // the entry with lines of its own at or after each
    for (let i = plan.length - 1; i >= 0; i--) nextOld[i] = plan[i]!.g >= 0 ? plan[i] : nextOld[i + 1];
    plan.forEach((e, at) => {
      const upcoming = nextOld[at]?.g ?? groups.length;
      gapBefore(e, plan[at + 1], upcoming);
      // A lone `-` right below a paragraph would underline it as a heading.
      if (!e.keep && last && !last.units[last.units.length - 1]!.list && e.units[0]!.list && e.units[0]!.node.firstChild && !e.units[0]!.node.firstChild.childCount && out.length && !blank(out[out.length - 1]!.text.slice(rest.length))) out.push(blankLine);
      const atHead = head !== null && !out.length;
      const g = e.g >= 0 ? groups[e.g]! : null;
      const onHead = head !== null && !!g && g.from === from; // its first line has the container's marker
      const first = g ? view.text[g.from]! : '';
      const lead = atHead ? head! : g && !onHead && view.lines[g.from]!.text.endsWith(first) ? view.lines[g.from]!.text.slice(0, view.lines[g.from]!.text.length - first.length) : rest;
      const unit = e.units[0]!;

      // The marker of an item: its own, or its neighbour's.
      let marker: Marker | null = null;
      let whole = unit.list ? undefined : e.whole; // a block that came from elsewhere in the source
      if (unit.list && e.units.length === 1) {
        let own = g && markerAt(e.g);
        // Two items made one: the first line is the first one's.
        if (own && !e.keep && !startsAs(e.g, unit)) for (let i = e.g - 1; i > (last?.g ?? -1); i--) if (startsAs(i, unit)) { own = markerAt(i) ?? own; break; }
        const parted = !g && e.of !== undefined ? markerAt(e.of) : null; // the item this one was a part of
        const beside = g ?? (parted ? groups[e.of!]! : undefined) ?? [last, nextOld[at]].filter((x) => x && x.g >= 0 && x.units[0]!.list === unit.list).map((x) => groups[x!.g]!)[0];
        const list = beside?.src[0]!.list ?? (lastMarker?.list === unit.list ? lastMarker.of : undefined);
        const ordered = unit.list.type.name === 'orderedList';
        if (own) marker = { ...own, base: atHead ? undefined : own.base };
        else if (!g) {
          const near = parted ?? (lastMarker?.list === unit.list ? lastMarker.marker : nextOld[at]?.units[0]!.list === unit.list ? markerAt(upcoming) : null);
          const moved = e.whole, sign = moved && markerOf(moved.text, false);
          if (sign && (!near || (sign.sign === near.sign && (sign.number === null || !list)))) whole = moved;
          marker = whole ? { ...sign!, lead: near?.lead ?? '', base: near?.base }
            : near && (near.number !== null) === ordered ? { ...near, number: ordered && near !== parted ? near.number! + 1 : near.number, base: atHead ? undefined : near.base, pad: near.pad || ' ', box: near === parted ? near.box : '' }
            : { lead: '', sign: ordered ? '.' : '-', number: ordered ? (unit.list.attrs.start as number ?? 1) + unit.index : null, pad: ' ', box: '' };
        }
        if (marker) {
          const checked = unit.node.type.name === 'taskItem' ? !!unit.node.attrs.checked : null;
          if (checked === null) marker.box = '';
          else if (!marker.box || /[xX]/.test(marker.box) !== checked) marker.box = checked ? '[x] ' : '[ ] ';
          else if (!e.keep && !/\s$/.test(marker.box)) marker.box += ' ';
        }
        if (marker && marker.number !== null && list && !bulleted(list)) {
          // A numbered list written 1, 2, 3 stays so when an item comes or goes, as the editor shows it.
          let count = counts.get(list);
          if (!count) {
            const all = groups.filter((x) => x.src[0]!.list === list).map((x) => markerOf(view.text[x.from]!, false)?.number ?? 0);
            counts.set(list, count = { items: 0, from: all[0]!, inOrder: all.every((x, i) => x === all[0]! + i) });
          }
          const n = count.items++;
          const number = count.inOrder || !n ? count.from + n : g || parted ? marker.number : lastMarker?.marker.number ?? marker.number;
          const wider = String(number).length - String(marker.number).length;
          const width = columns(headOf({ ...marker, box: '' }));
          const fits = wider <= 0 || !g || view.text.slice(g.from + 1, g.to).every((t) => blank(t) || columns(/^[ \t]*/.exec(t)![0]) >= width + wider);
          if (fits) marker.number = number;
        }
        if (marker) lastMarker = { marker, list: unit.list, of: list };
      }

      if (g) {
        const own = linesOf(g);
        const moved = onHead !== atHead;
        if (e.keep) {
          const old = marker && markerAt(e.g);
          if (old && signOf(old) !== signOf(marker!)) out.push({ text: (marker!.base ?? lead + marker!.lead) + signOf(marker!) + first.slice(old.lead.length + signOf(old).length), eol: own[0]!.eol }, ...own.slice(1));
          else if (moved || (atHead && head !== own[0]!.text.slice(0, own[0]!.text.length - first.length))) out.push({ text: lead + (g.src[0]!.kind === 'paragraph' ? first.trimStart() : first), eol: own[0]!.eol }, ...own.slice(1));
          else out.push(...own);
        } else {
          const made = edited(view, g, before, e.units, marker, lead, rest);
          // Lines that came out as they were are the source's own, and a changed one keeps its indent's tabs.
          const asWas = (l: Line, o: Line): void => {
            const [x, y] = [/^[ \t]*/.exec(l.text)![0], /^[ \t]*/.exec(o.text)![0]];
            if (l.eol === undefined && x !== y && columns(x) === columns(y)
              && (made.length === own.length || l.text.slice(x.length) === o.text.slice(y.length))) l.text = y + l.text.slice(x.length);
          };
          made.forEach((l, i) => { if (own[i]) asWas(l, own[i]!); });
          if (made.length !== own.length) for (let i = 1; i <= Math.min(made.length, own.length); i++) asWas(made[made.length - i]!, own[own.length - i]!);
          let a = 0, b = 0;
          while (a < made.length && a < own.length && made[a]!.text === own[a]!.text) { made[a] = own[a]!; a++; }
          while (b < made.length - a && b < own.length - a && made[made.length - 1 - b]!.text === own[own.length - 1 - b]!.text) { made[made.length - 1 - b] = own[own.length - 1 - b]!; b++; }
          // The words that were changed are on a line of their own: it ends as its line did.
          if (made.length === own.length) made.forEach((l, i) => { l.eol ??= own[i]!.eol; });
          out.push(...made);
        }
      } else if (whole) out.push(...placed(whole, lead + (marker?.lead ?? ''), rest + (marker?.lead ?? '')));
      else if (marker) {
        const base = marker.base ?? lead + marker.lead;
        out.push(...level({ lines: [], text: [], at: [] }, 0, 0, [], [], unitsOf(unit.node), base + headOf({ ...marker, lead: '' }), restOf(base, marker))!);
      } else out.push(...put(spelled(e.units), lead, rest));
      last = e;
    });

    // What is left below the last block: comments and the like stay, and the end of the source is its end.
    const left = [...owed];
    for (; gapsDone < gaps.length; gapsDone++) if (!withMoved.has(gapsDone)) left.push(gapsDone);
    const end = gaps.length - 1;
    const lastIsOld = !!last && (last as Entry).g === groups.length - 1;
    for (const i of left) {
      const text = hasText(gaps[i]!);
      if (!text && i !== end) continue;
      const add = linesOf(gaps[i]!);
      if (text && out.length && !(lastIsOld && i === end) && !blank(add[0]!.text.slice(rest.length))) out.push(blankLine);
      out.push(...add);
    }
    return out;
  }

  /** A list item's lines without its marker and indent, and the marker. */
  function inItem(view: View, g: Group): { inner: View; mark: Marker } {
    const mark = markerOf(view.text[g.from]!, g.src[0]!.kind === 'taskItem')!;
    const inner: View = { lines: view.lines, text: [], at: [] }; // at the same line numbers
    const at = view.at[g.from]!;
    const length = mark.lead.length + signOf(mark).length + mark.pad.length + mark.box.length;
    const width = mark.pad ? columns(headOf({ ...mark, box: '' }), at) - at : columns(mark.lead + signOf(mark), at) - at + 1;
    inner.text[g.from] = view.text[g.from]!.slice(length);
    inner.at[g.from] = columns(view.text[g.from]!.slice(0, length), at);
    for (let i = g.from + 1; i < g.to; i++) {
      const d = dedent(view.text[i]!, view.at[i]!, width);
      inner.text[i] = d.text; inner.at[i] = d.at;
    }
    return { inner, mark };
  }

  /** A quote's lines without its signs, and the sign of its first line. */
  function inQuote(view: View, g: Group): { inner: View; sign: string } {
    const inner: View = { lines: view.lines, text: [], at: [] }; // at the same line numbers
    let sign = '> ';
    for (let i = g.from; i < g.to; i++) {
      const m = /^ {0,3}>( ?)/.exec(view.text[i]!);
      inner.text[i] = view.text[i]!.slice(m?.[0].length ?? 0); // none: a line that goes on without the sign
      inner.at[i] = view.at[i]! + (m?.[0].length ?? 0);
      if (m && i === g.from) sign = m[0];
    }
    return { inner, sign };
  }

  /** Every block's source text by its spelling: a block that moved (an item indented, a paragraph lifted out of a list) keeps its own. */
  let known: Map<string, Known> | null = null;
  let seen: Set<string> | null = null;
  function sourceOf(unit: Unit): Known | undefined {
    if (!known) {
      if (!seen) { seen = new Set(); was.descendants((n) => { if (!n.isText) seen!.add(n.textContent); }); }
      const text = unit.node.textContent;
      if (!seen.has(text) || (!text && unit.node.childCount <= 1 && !unit.node.firstChild?.childCount)) return undefined; // typed just now
      known = new Map();
      const walk = (view: View, blocks: Src[], units: Unit[]): void => {
        let end = -1;
        groupsOf(blocks, units).forEach((g, at) => {
          const above = end < 0 ? [] : view.text.slice(end, g.from);
          end = g.to;
          if (g.src.length !== 1 || g.units.length !== 1) return;
          const u = units[g.units[0]!]!;
          if (u.list) walk(inItem(view, g).inner, g.src[0]!.kids, unitsOf(u.node));
          if (u.node.type.name === 'blockquote' && g.src[0]!.kind === 'blockquote') walk(inQuote(view, g).inner, g.src[0]!.kids, unitsOf(u.node));
          // Code told by its indent alone is code only where it stands: below a list it reads as the item's text.
          if (g.src[0]!.kind === 'codeBlock' && !/^[ \t]*(?:```|~~~)/.test(view.text[g.from]!)) return;
          known!.set(keyOf(u), { text: view.text.slice(g.from, g.to).join('\n'), lines: view.lines.slice(g.from, g.to), home: view, at, above });
        });
      };
      walk(root, src, unitsOf(was));
    }
    return known.get(keyOf(unit));
  }
  const keyOf = (u: Unit): string => `${u.list?.type.name ?? ''}:${spelled([{ ...u, index: 0 }])}`;

  /** A block's own lines in another place; those that are where they were are the source's to the byte. */
  function placed(own: Known, head: string, rest: string): Line[] {
    const lead = columns(/^[ \t]*/.exec(own.text)![0]);
    const list = ITEM.test(own.text);
    const text = list ? own.text.split('\n').map((l) => dedent(l, 0, lead).text).join('\n') : own.text;
    const lines = put(text, head, rest);
    if (lines[0]!.text === own.lines[0]!.text) return own.lines;
    return lines.map((l, i) => {
      const was = own.lines[i]!;
      const [a, b] = [/^[ \t]*/.exec(l.text)![0], /^[ \t]*/.exec(was.text)![0]];
      return l.text.slice(a.length) === was.text.slice(b.length) && columns(a) === columns(b) ? was : l;
    });
  }

  function edited(view: View, g: Group, before: Unit[], units: Unit[], marker: Marker | null, lead: string, rest: string): Line[] {
    const old = g.units.map((u) => before[u]!);
    const src = g.src[0]!;
    const one = g.src.length === 1 && old.length === 1 && units.length === 1;
    const was = old[0]!.node, now = units[0]!.node;

    if (one && marker && old[0]!.list) {
      const { inner } = inItem(view, g);
      const base = marker.base ?? lead + marker.lead;
      const made = level(inner, g.from, g.to, src.kids, unitsOf(was), unitsOf(now), base + headOf({ ...marker, lead: '' }), restOf(base, marker));
      if (made) return made;
    }
    if (one && src.kind === 'blockquote' && /^(?:blockquote|callout)$/.test(was.type.name) && was.hasMarkup(now.type, now.attrs)) {
      const { inner, sign } = inQuote(view, g);
      // A callout's kind is on the line of its first paragraph: with another block there it has a line of its own.
      const kind = was.type.name === 'callout' && was.firstChild!.type !== now.firstChild!.type ? CALLOUT.exec(inner.text[g.from]!)?.[0].trimEnd() : undefined;
      const more = rest + (sign.endsWith(' ') ? sign : `${sign} `);
      const made = level(inner, g.from, g.to, src.kids, unitsOf(was), unitsOf(now), kind ? more : lead + sign, more);
      if (made) return kind ? [{ text: lead + sign + kind }, ...made] : made;
    }
    if (one && src.kind === 'table' && now.type === was.type) {
      const rows = tableRows(view.text.slice(g.from, g.to), was, now);
      if (rows) return put(rows.join('\n'), lead, rest);
    }
    const text = view.text.slice(g.from, g.to).join('\n');
    // A callout's kind stands before the words of its first paragraph, which the editor shows without it.
    const kind = was.type.name === 'paragraph' && !was.textContent.startsWith('[!') ? CALLOUT.exec(text)?.[0] ?? '' : '';
    return put(kind + wordsIn(text.slice(kind.length), spelled(old), spelled(units), units), lead, rest);
  }

  /** A table's rows, each its own line of the source unless it was edited; null when its columns changed. */
  function tableRows(text: string[], was: Doc, now: Doc): string[] | null {
    const rowsOf = (t: Doc): string[] => md.spell(Fragment.from(t)).replace(/\n+$/, '').split('\n');
    const a = rowsOf(was), b = rowsOf(now);
    if (text.length !== a.length || a[1] !== b[1] || a.length !== was.childCount + 1 || b.length !== now.childCount + 1) return null;
    const row = (source: string, x: number, y: number): string => {
      if (a[x] === b[y]) return source;
      const read = (line: string): string => { const t = load(y ? `${b[0]}\n${b[1]}\n${line}` : `${line}\n${b[1]}`)[0]!.node; return t.type.name === 'table' ? shapeOf(t.child(y ? 1 : 0)) : ''; };
      return wordsIn(source, a[x]!, b[y]!, [{ node: now.child(y ? y - 1 : 0), list: null, index: 0 }], read);
    };
    // A row that is where another was (the first one deleted) is its own line still.
    const moved = (y: number): string | undefined => { const x = a.findIndex((l, i) => i !== 1 && l === b[y]); return x < 0 ? undefined : text[x]; };
    const out = [moved(0) ?? row(text[0]!, 0, 0), text[1]!];
    let i = 2, j = 2, gone = 0, came = 0;
    const settle = (): void => {
      const used = new Map(pairs(rowsAt(was, i, gone), rowsAt(now, j, came)).map(([x, y]) => [y, x]));
      for (let k = 0; k < came; k++) { const x = used.get(k); out.push(moved(j + k) ?? (x === undefined ? b[j + k]! : row(text[i + x]!, i + x, j + k))); }
      i += gone; j += came; gone = 0; came = 0;
    };
    for (const part of diffArrays(a.slice(2), b.slice(2))) {
      if (part.removed) gone += part.count!;
      else if (part.added) came += part.count!;
      else { settle(); for (let k = 0; k < part.count!; k++) { out.push(text[i++]!); j++; } }
    }
    settle();
    return out;
  }
  const rowsAt = (table: Doc, line: number, count: number): Unit[] => Array.from({ length: count }, (_, k) => ({ node: table.child(line - 1 + k), list: null, index: 0 }));

  const root: View = { lines, text: texts, at: texts.map(() => 0) };
  const made = level(root, 0, lines.length, src, unitsOf(was), unitsOf(now), null, '')!;
  if (source.trim() && !made.some((l) => !blank(l.text))) return '';
  const eol = lines.find((l) => l.eol)?.eol ?? '\n';
  const closed = !lines.length || !!lines[lines.length - 1]!.eol;
  return made.map((l, i) => l.text + (i === made.length - 1 ? (closed && source ? l.eol || eol : '') : l.eol || eol)).join('');
}

/**
 * The plain form of the above, for an edit it does not get right: the top-level blocks from the first
 * edited one to the last in the editor's spelling, everything above and below them as it is in `source`.
 */
export function sourceAroundEdits(md: Markdown, source: string, was: Doc, now: Doc): string {
  const lines = sourceLines(source);
  const before = unitsOf(was), after = unitsOf(now);
  const groups = groupsOf(sourceBlocks(md.tokens(source), lines.map((l) => l.text)), before);
  const same = (a: Unit, b: Unit): boolean => a.list?.type === b.list?.type && a.node.eq(b.node);
  let a = 0; while (a < before.length && a < after.length && same(before[a]!, after[a]!)) a++;
  let b = 0; while (b < before.length - a && b < after.length - a && same(before[before.length - 1 - b]!, after[after.length - 1 - b]!)) b++;
  // Not inside a list, nor inside blocks that are one in the source.
  const cut = (units: Unit[], i: number): boolean => i > 0 && i < units.length && !!units[i]!.list && units[i]!.list === units[i - 1]!.list;
  const shared = (i: number): boolean => groups.some((g) => g.units[0]! < i && g.units[g.units.length - 1]! >= i);
  while (a > 0 && (cut(before, a) || cut(after, a) || shared(a))) a--;
  while (b > 0 && (cut(before, before.length - b) || cut(after, after.length - b) || shared(before.length - b))) b--;
  const text = (part: Line[]): string => part.map((l) => l.text + (l.eol ?? '')).join('');
  const eol = lines.find((l) => l.eol)?.eol ?? '\n';
  const edited = groups.filter((g) => g.units[0]! >= a && g.units[0]! < before.length - b);
  const above = groups.filter((g) => g.units[0]! < a);
  // What stands between blocks (blank lines, comments) belongs to neither side of the cut: it stays.
  const from = edited[0]?.from ?? above[above.length - 1]?.to ?? 0, to = edited[edited.length - 1]?.to ?? from;
  const top = text(lines.slice(0, from)), bottom = text(lines.slice(to));
  const nodes: Doc[] = [];
  for (const u of after.slice(a, after.length - b)) { const node = u.list ?? u.node; if (nodes[nodes.length - 1] !== node) nodes.push(node); }
  const middle = md.spell(Fragment.from(nodes)).replace(/^\n+|\n+$/g, '').replace(/\n/g, () => eol);
  if (!middle) return top + bottom;
  const ends = (t: string): boolean => !t || /(?:\r\n|\r|\n)$/.test(t);
  const blankEnd = (t: string): boolean => !t || /(?:\r\n|\r|\n)[ \t]*(?:\r\n|\r|\n)$/.test(t);
  const lead = blankEnd(top) || (edited.length && ends(top)) ? '' : ends(top) ? eol : eol + eol;
  const closed = !!lines[lines.length - 1]?.eol;
  const tail = !bottom ? (closed || !lines.length ? eol : '') : edited.length || /^[ \t]*[\r\n]/.test(bottom) ? eol : eol + eol;
  return top + lead + middle + tail + bottom;
}
