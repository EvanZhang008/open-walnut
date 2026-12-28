/**
 * Another version of the open document, written into the editor as the smallest changes that make it:
 * only the words the other writer changed are touched.
 *
 * The whole document was replaced before (2026-12-27), and four things followed: Ctrl+Z took the other
 * writer's change out first, and that was saved; a space or an empty line just typed went, as Markdown
 * does not carry them, and the next word was glued to the last; the caret had to be put back by hand; and
 * a word being composed in an input method was cut off, its letters left in the note.
 *
 * What Markdown cannot say about the person's own text (spaces at a line's end, an empty paragraph, a
 * break at the end) is no difference here, so it stays.
 */
import { Fragment, Slice, type Node as Doc } from '@tiptap/pm/model';
import { ReplaceStep } from '@tiptap/pm/transform';
import { TextSelection, type EditorState, type Transaction } from '@tiptap/pm/state';
import { diffArrays } from 'diff';
import { placeIn } from './caret-place';

/** Changed blocks or words past which a part is replaced whole: a diff over them would hold the page. */
const MAX_EDIT = 1_000;
/** Pairs of blocks looked at for the block that became another one. */
const MAX_PAIRS = 2_500;
/** Changes past which the document is replaced whole: each step copies the list of blocks. */
const MAX_STEPS = 500;

/** One change, in positions of the document as it is: `[from, to)` becomes `content`, or the block at `from` takes `node`'s look. */
type Change = { from: number; to: number; content: Fragment } | { from: number; look: Doc };

/** A paragraph with nothing in it, which Markdown cannot say. An empty table cell or heading it can. */
const isEmptyLine = (n: Doc): boolean => n.type.name === 'paragraph' && keyOf(n) === lookOf(n);
const lookOf = (n: Doc): string => `${n.type.name}${JSON.stringify(n.attrs)}`;

interface Token { key: string; at: number; end: number; space: boolean; marks: string[] }
/** The words, spaces and inline nodes of a text block, with where each stands in it. */
function tokens(block: Doc): Token[] {
  const out: Token[] = [];
  const exact = !!block.type.spec.code;
  block.forEach((child, at) => {
    const marks = child.marks.map((m) => `${m.type.name}${JSON.stringify(m.attrs)}`);
    const add = (what: string, from: number, end: number, space = false) => { out.push({ key: space ? what : `${what}\u0000${marks.join()}`, at: from, end, space, marks }); };
    // The same Markdown as the name typed out: it does not turn into a chip under the caret.
    if (child.type.name === 'tag') { add(`#${child.attrs.name}`, at, at + child.nodeSize); return; }
    if (!child.isText) {
      add(`<${child.type.name}${JSON.stringify(child.attrs)}${child.content.size ? child.textContent : ''}>`, at, at + child.nodeSize, child.type.name === 'hardBreak');
      return;
    }
    for (const w of child.text!.matchAll(/\s+|[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]|[^\s\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]+/gu)) {
      const space = !exact && !w[0].trim();
      add(space ? ' ' : w[0], at + w.index, at + w.index + w[0].length, space);
    }
  });
  // A space is bold, or in a link, only between two words that are: Markdown says no more of it.
  out.forEach((t, i) => {
    if (t.space) t.key += t.marks.filter((m) => out[i - 1]?.marks.includes(m) && out[i + 1]?.marks.includes(m)).join();
  });
  return out;
}
/** Without the spaces and breaks at its ends, which Markdown drops. */
function inside(list: Token[]): { list: Token[]; first: number } {
  let first = 0;
  let last = list.length;
  while (first < last && list[first]!.space) first++;
  while (last > first && list[last - 1]!.space) last--;
  return { list: list.slice(first, last), first };
}

const keys = new WeakMap<Doc, string>();
/** What a block says: two with one key read the same in Markdown. */
function keyOf(n: Doc): string {
  let key = keys.get(n);
  if (key === undefined) {
    const own = n.isTextblock
      ? (n.type.spec.code ? n.textContent : inside(tokens(n)).list.map((t) => t.key).join('\u0001'))
      : childrenOf(n).filter((c) => !isEmptyLine(c)).map((c) => `\u0002${keyOf(c)}\u0003`).join(''); // where each ends, or an indent is no difference
    key = lookOf(n) + own;
    keys.set(n, key);
  }
  return key;
}
const childrenOf = (n: Doc): Doc[] => { const out: Doc[] = []; n.forEach((c) => { out.push(c); }); return out; };

/** Runs of `old` that went, with what came in their place: `[from, to)` of each. */
function runs(old: string[], now: string[]): { o: [number, number]; n: [number, number] }[] | null {
  const parts = diffArrays(old, now, { maxEditLength: MAX_EDIT });
  if (!parts) return null;
  const out: { o: [number, number]; n: [number, number] }[] = [];
  let [i, j] = [0, 0];
  let open: { o: [number, number]; n: [number, number] } | null = null;
  for (const p of parts) {
    if (!p.added && !p.removed) { i += p.value.length; j += p.value.length; open = null; continue; }
    if (!open) out.push(open = { o: [i, i], n: [j, j] });
    if (p.removed) open.o[1] = i += p.value.length; else open.n[1] = j += p.value.length;
  }
  return out;
}

/** How much of the two blocks' text is shared at their ends, 0 to 1. */
function likeness(a: Doc, b: Doc): number {
  const [x, y] = [a.textContent.trim(), b.textContent.trim()];
  const long = Math.max(x.length, y.length);
  if (!long) return 1;
  const short = Math.min(x.length, y.length);
  let head = 0;
  while (head < short && x[head] === y[head]) head++;
  let tail = 0;
  while (tail < short - head && x[x.length - 1 - tail] === y[y.length - 1 - tail]) tail++;
  return (head + tail) / long;
}

const LINES = new Set(['paragraph', 'heading']);
/** Which old block became which new one, both in order: by their words, then by their place between two that did. */
function pairs(old: Doc[], now: Doc[]): [number, number][] {
  const can = (i: number, j: number) => {
    const [x, y] = [old[i]!, now[j]!];
    return !x.isLeaf && (x.type === y.type || (LINES.has(x.type.name) && LINES.has(y.type.name)));
  };
  const out: [number, number][] = [];
  if (old.length * now.length <= MAX_PAIRS) {
    let from = 0;
    for (let i = 0; i < old.length; i++) {
      let best = -1;
      let score = 0.3;
      for (let j = from; j < now.length; j++) {
        const s = can(i, j) ? likeness(old[i]!, now[j]!) : 0;
        if (s > score) { best = j; score = s; }
      }
      if (best >= 0) { out.push([i, best]); from = best + 1; }
    }
  }
  const all: [number, number][] = [];
  let [i, j] = [0, 0];
  for (const [mi, mj] of [...out, [old.length, now.length] as [number, number]]) {
    if (mi - i === mj - j) for (; i < mi; i++, j++) if (can(i, j)) all.push([i, j]);
    if (mi < old.length) all.push([mi, mj]);
    [i, j] = [mi + 1, mj + 1];
  }
  return all;
}

const ITEMS = new Set(['listItem', 'taskItem']);
/** The first line of the two is one line, empty in one of them: words in a new item, an item or a note made empty. */
function sameFirstLine(old: Doc, a: Doc[], b: Doc[]): boolean {
  const [x, y] = [a[0], b[0]];
  return x?.type.name === 'paragraph' && y?.type.name === 'paragraph' && isEmptyLine(x) !== isEmptyLine(y)
    && (ITEMS.has(old.type.name) || a.every(isEmptyLine) || b.every(isEmptyLine));
}

/** The changes that make the children of `old` (its content starts at `start`) those of `now`. */
function blockChanges(old: Doc, now: Doc, start: number, out: Change[]): void {
  const [a, b] = [childrenOf(old), childrenOf(now)];
  const at: number[] = [start];
  for (const n of a) at.push(at.at(-1)! + n.nodeSize);
  let head = 0;
  if (sameFirstLine(old, a, b)) { oneBlock(a[0]!, b[0]!, start, out); head = 1; }
  while (head < a.length && head < b.length && (a[head] === b[head] || a[head]!.eq(b[head]!) || keyOf(a[head]!) === keyOf(b[head]!))) head++;
  let tail = 0;
  while (tail < a.length - head && tail < b.length - head && keyOf(a[a.length - 1 - tail]!) === keyOf(b[b.length - 1 - tail]!)) tail++;
  // An empty line of the person's says nothing in Markdown: it stands where it is, whatever comes around it.
  const mine: number[] = [];
  for (let i = head; i < a.length - tail; i++) if (!isEmptyLine(a[i]!)) mine.push(i);
  const theirs = b.slice(head, b.length - tail).filter((n) => !isEmptyLine(n));
  const found = runs(mine.map((i) => keyOf(a[i]!)), theirs.map(keyOf)) ?? [{ o: [0, mine.length], n: [0, theirs.length] } as { o: [number, number]; n: [number, number] }];
  for (const { o, n } of found) {
    const went = mine.slice(o[0], o[1]);
    const came = theirs.slice(n[0], n[1]);
    const matched = pairs(went.map((i) => a[i]!), came);
    /** Before which of the old blocks what comes in goes: the next one that stays, else after the last one before. */
    const placeBefore = (k: number): number => (k < went.length ? at[went[k]!]! : went.length ? at[went.at(-1)! + 1]! : o[0] > 0 ? at[mine[o[0] - 1]! + 1]! : at[mine[o[0]] ?? head]!);
    let [i, j] = [0, 0];
    for (const [mi, mj] of [...matched, [went.length, came.length] as [number, number]]) {
      let gone = { from: -1, to: -1, content: Fragment.empty }; // neighbours go in one step
      for (let k = i; k < mi; k++) {
        const [from, to] = [at[went[k]!]!, at[went[k]! + 1]!];
        if (gone.to === from) gone.to = to; else out.push(gone = { from, to, content: Fragment.empty });
      }
      if (mj > j) out.push({ from: placeBefore(mi), to: placeBefore(mi), content: Fragment.from(came.slice(j, mj)) });
      if (mi < went.length) oneBlock(a[went[mi]!]!, came[mj]!, at[went[mi]!]!, out);
      [i, j] = [mi + 1, mj + 1];
    }
  }
}

/** `old`, at `pos`, becomes `now`, a block of the same type. */
function oneBlock(old: Doc, now: Doc, pos: number, out: Change[]): void {
  if (lookOf(old) !== lookOf(now)) out.push({ from: pos, look: now });
  if (!old.isTextblock) { blockChanges(old, now, pos + 1, out); return; }
  const a = tokens(old);
  const ends = inside(a);
  const b = inside(tokens(now)).list;
  const found = runs(ends.list.map((t) => t.key), b.map((t) => t.key));
  const [first, last] = [ends.list[0]?.at ?? old.content.size, ends.list.at(-1)?.end ?? old.content.size];
  const cut = (n: [number, number]) => (n[0] === n[1] ? Fragment.empty : now.content.cut(b[n[0]]!.at, b[n[1] - 1]!.end));
  if (!found) { out.push({ from: pos + 1 + first, to: pos + 1 + last, content: cut([0, b.length]) }); return; }
  for (const { o, n } of found) {
    // Words added after the last one go behind the space he just typed, so his next word joins his own.
    const from = o[0] < ends.list.length ? ends.list[o[0]]!.at : o[0] === o[1] ? old.content.size : last;
    const to = o[1] > o[0] ? ends.list[o[1] - 1]!.end : from;
    out.push({ from: pos + 1 + from, to: pos + 1 + to, content: cut(n) });
  }
}

/**
 * The transaction that makes `state`'s document read as `now`, or null when no such small changes were
 * found (the caller replaces the document whole).
 */
export function outsideSteps(state: EditorState, now: Doc): Transaction | null {
  const tr = state.tr;
  const changes: Change[] = [];
  blockChanges(tr.doc, now, 0, changes);
  if (changes.length > MAX_STEPS) return null;
  // From the end, so the positions before each stay true. A block's look after what is in it.
  const ordered = changes.map((c, i) => ({ c, i })).sort((x, y) => y.c.from - x.c.from || y.i - x.i);
  try {
    for (const { c } of ordered) {
      if ('look' in c) tr.setNodeMarkup(c.from, c.look.type, c.look.attrs);
      else tr.step(new ReplaceStep(c.from, c.to, new Slice(c.content, 0, 0)));
    }
  } catch { return null; } // a block that may not stand there, or may not be empty
  return saysTheSame(tr.doc, now) ? keepSelection(state, tr) : null;
}

/** keyOf(a) === keyOf(b), without going through the blocks that are equal as they are. */
function saysTheSame(a: Doc, b: Doc): boolean {
  const [x, y] = [a, b].map((n) => childrenOf(n).filter((c) => !isEmptyLine(c))) as [Doc[], Doc[]];
  return x.length === y.length && x.every((n, i) => n.eq(y[i]!) || keyOf(n) === keyOf(y[i]!));
}

/**
 * The caret stays before words that came in where it stands: the next key joins what the person typed. When
 * its own block was written anew (a line made a list item) it is found again by the words around it.
 */
function keepSelection({ doc, selection, storedMarks }: EditorState, tr: Transaction): Transaction {
  if (!(selection instanceof TextSelection) || !tr.docChanged) return tr; // a picture or cells picked whole move with their place
  const { anchor, head, empty, to } = selection;
  let anew: ((pos: number) => number) | null = null;
  const [a, h] = [anchor, head].map((pos) => {
    const at = tr.mapping.mapResult(pos, empty || pos === to ? -1 : 1);
    return tr.doc.resolve(at.deletedAcross ? (anew ??= placeIn(doc, tr.doc))(pos) : at.pos);
  });
  tr.setSelection(TextSelection.between(a!, h!));
  return empty && storedMarks ? tr.setStoredMarks(storedMarks) : tr; // Ctrl+B just pressed
}
