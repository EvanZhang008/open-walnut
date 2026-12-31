/**
 * No save is worse than it was before notes were built block by block (editor-keep-source.ts):
 *   - where the merge by lines loads as the text shown, its bytes are the save, as before;
 *   - where it does not, and the whole note was respelled before, the save is either that same text, or
 *     loads as the very document shown with the lines of every untouched block as they were, and nothing
 *     the editor does not show (a comment, a tag, a definition) is there twice or around other words.
 * Held on random notes and every sort of edit, against a copy of the save as it was.
 */
import './dom-setup';
import { diffArrays } from 'diff';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Editor } from '@tiptap/core';
import type { Node as Doc } from '@tiptap/pm/model';
import { TextSelection } from '@tiptap/pm/state';
import { EDITS, leavesOf, openWithPlugins, spotOf, type Leaf } from './keep-source-edits';
import { ALL_KINDS, layOut, makeNote, pick, rng } from './keep-source-notes';
import { markdownKeepingSource as savedBefore, serializeUntouched as spelledBefore } from './save-by-lines-control';
import { loadDocument, markdownKeepingSource, saves } from '@/components/notes/editor-keep-source';
import { hiddenDifference } from '@/components/notes/hidden-source';
import { shownDifference } from '@/components/notes/shown-difference';
import type { Token } from '@/components/notes/source-blocks';
import { keepUntouchedSource } from '@/utils/markdown-keep-source';

const CASES = 800;

/**
 * These tests compute for a long time and never wait, so the worker would not hear the runner for the whole file, and a
 * reply that waits a minute there is an error of the run. After each test the worker takes what came in.
 */
afterEach(() => new Promise<void>((done) => { setImmediate(() => setTimeout(done, 0)); }));
const FIRST_SEED = 1;

/** Everything a document shows, but for what Markdown cannot say: runs of spaces, empty paragraphs, which of two lists of one kind an item is in, blank lines between items. Written apart from the check the save itself makes. */
function shown(doc: Doc): string {
  const plain = (attrs: Record<string, unknown>): Record<string, unknown> => Object.fromEntries(Object.entries(attrs).map(([k, v]) => [k, v === '' ? null : v]));
  const go = (n: Doc): unknown => {
    if (n.type.spec.code) return [n.type.name, plain(n.attrs), n.textContent.replace(/\s+$/, '')];
    if (n.inlineContent) {
      let text = '';
      n.forEach((c) => {
        const marks = c.marks.map((m) => m.type.name + JSON.stringify(plain(m.attrs))).join();
        text += c.type.name === 'hardBreak' ? '\n' : !c.isText ? `<${c.type.name}${JSON.stringify(plain(c.attrs))}${marks}>`
          : [...c.text!.replace(/\u200b/g, '')].map((ch) => (/[ \t\r\n\f]/.test(ch) ? ' ' : marks ? `${ch}{${marks}}` : ch)).join('');
      });
      return [n.type.name, plain(n.attrs), text.replace(/ +/g, ' ').replace(/ ?\n ?/g, '\n').trim()];
    }
    const kids: unknown[] = [];
    n.forEach((c) => {
      const { tight: _tight, start, ...attrs } = plain(c.attrs);
      if (/List$/.test(c.type.name)) c.forEach((item, _at, i) => { kids.push([c.type.name, attrs, c.type.name === 'orderedList' ? Number(start ?? 1) + i : 0, go(item)]); });
      else { const own = go(c); if (JSON.stringify(own) !== '["paragraph",{},""]') kids.push(own); }
    });
    return [n.type.name, plain(n.attrs), kids];
  };
  return JSON.stringify(go(doc));
}

/** Whether the merge by lines was the save before. */
function mergedBefore(ed: Editor, seed: string, before: string): boolean {
  const current = ed.storage.markdown.getMarkdown() as string;
  return before !== current || keepUntouchedSource(seed, spelledBefore(ed, seed), current) === current;
}

const LINE_FOR_LINE = /^(?:a word|letters|two spaces|a space|marks|an entity|the rest|bold|code|a link|a box|a language)/;
/** Which top-level block each block with words is in; lists right after each other are one, as the editor joins them. */
function blocksOf(doc: Doc, leaves: Leaf[]): number[] {
  const at: number[] = [];
  doc.forEach((n, _pos, i) => { at.push(i && /List$/.test(n.type.name) && /List$/.test(doc.child(i - 1).type.name) ? at[i - 1]! : i); });
  return leaves.map((l) => at[doc.resolve(l.pos).index(0)]!);
}
/** The lines of a block nobody touched that are not in `out` as they were; '' when all are. `wide`: only blocks above and below everything that was edited. */
function changedLine(note: ReturnType<typeof layOut>, eol: string, was: Doc, is: Doc, out: string, how: string[], wide: boolean): string {
  const before = leavesOf(was), now = leavesOf(is), kept: Array<[number, number]> = []; // untouched blocks, before and now
  let a = 0, b = 0;
  for (const part of diffArrays(before.map((l) => l.sign), now.map((l) => l.sign))) {
    if (part.removed) a += part.count!; else if (part.added) b += part.count!;
    else for (let k = 0; k < part.count!; k++) kept.push([a++, b++]);
  }
  if (wide) {
    const [x, y] = [blocksOf(was, before), blocksOf(is, now)];
    let top = 0; while (top < kept.length && kept[top]![0] === top && kept[top]![1] === top) top++;
    let low = 0; while (low < kept.length - top && kept[kept.length - 1 - low]![0] === before.length - 1 - low && kept[kept.length - 1 - low]![1] === now.length - 1 - low) low++;
    const apart = ([i, k]: [number, number], j: number, l: number): boolean => x[i] !== x[j] && y[k] !== y[l];
    kept.splice(0, kept.length, ...kept.slice(0, top).filter((p) => apart(p, top, top) && apart(p, before.length - 1 - low, now.length - 1 - low)), ...kept.slice(kept.length - low).filter((p) => apart(p, before.length - 1 - low, now.length - 1 - low) && apart(p, top, top)));
  }
  const exact = how.every((h) => LINE_FOR_LINE.test(h));
  // Items of a numbered list that came, went or moved: the others carry the number the editor shows.
  const numbered = (s: string): string => (exact ? s : s.replace(/^((?:[ \t>]|[-*+] )*)\d+(?=[.)] )/gm, '$1N'));
  // A block that came to stand under another item, with it or without, has that place's indent; one that was moved, that list's mark.
  const placed = (s: string): string => numbered(s).replace(how.some((h) => /moved/.test(h)) ? /^[ \t>]*(?:(?:[-*+]|N[.)])[ \t]+)?/gm : /^[ \t]+/gm, '');
  const items = (doc: Doc, l: Leaf): string => { const $p = doc.resolve(l.pos), over: string[] = []; for (let d = $p.depth; d > 0; d--) if (/Item$/.test($p.node(d).type.name)) over.push($p.node(d).firstChild!.textContent); return over.join('\n'); };
  for (let i = 0; i < kept.length;) {
    let j = i + 1;
    // What stands between two untouched blocks is untouched too, unless a block may have come or gone there.
    if (exact) while (j < kept.length && kept[j]![0] === kept[j - 1]![0] + 1 && kept[j]![1] === kept[j - 1]![1] + 1) j++;
    const lines = note.lines.slice(note.leaves[kept[i]![0]]![0], note.leaves[kept[j - 1]![0]]![1]).join(eol);
    const [b0, n0] = [before[kept[i]![0]]!, now[kept[i]![1]]!];
    // A block that was both moved and edited is one edited block, whatever stands in it.
    const top = (doc: Doc, l: Leaf): Doc => doc.child(doc.resolve(l.pos).index(0));
    if (how.length > 1 && how.some((h) => /moved/.test(h)) && !top(was, b0).eq(top(is, n0))) { i = j; continue; }
    const read = !exact && (items(was, b0) !== items(is, n0) || how.some((h) => /moved/.test(h))) ? placed : numbered;
    if (!`${eol}${read(out)}${eol}`.includes(`${eol}${read(lines)}${eol}`)) return lines;
    i = j;
  }
  return '';
}

type Way = keyof typeof saves;
interface Tally { ways: Record<Way, number>; edits: Map<string, Record<Way, number>>; unplaced: number; wrong: string[] }

function runNote(seed: number, tally: Tally): void {
  const r = rng(seed), made = makeNote(r, ALL_KINDS), note = layOut(made), words = note.leaves.flatMap(([from, to]) => note.lines.slice(from, to).join(' ').match(/w\d+/g) ?? []);
  if (!words.length) return;
  const ed = openWithPlugins(note.body);
  const how: string[] = [];
  const edit = (name = pick(r, Object.keys(EDITS))): void => { const s = spotOf(ed, pick(r, words)); if (s && EDITS[name]!(ed, s, r)) how.push(name); };
  let file = note.body, first = true;
  const loaded = ed.state.doc;
  const save = (): void => {
    const from = ed.state.doc, count = { ...saves };
    const old = savedBefore(ed, file), merged = mergedBefore(ed, file, old), out = markdownKeepingSource(ed, file);
    const way = (Object.keys(saves) as Way[]).find((k) => saves[k] !== count[k]);
    if (ed.state.doc !== from) throw new Error('a save changed the document');
    if (way) { tally.ways[way]++; for (const h of new Set(how)) { const e = tally.edits.get(h) ?? { byLines: 0, byBlocks: 0, aroundEdits: 0, respelled: 0 }; e[way]++; tally.edits.set(h, e); } }
    const say = (what: string): void => { tally.wrong.push(`seed ${seed}, ${how.join(' + ')}, saved ${way}: ${what}\n  note  ${JSON.stringify(file)}\n  saved ${JSON.stringify(out)}\n  old   ${JSON.stringify(old)}`); };
    if (merged ? out !== old : way === 'respelled' && out !== old) say('not the bytes it had before');
    else if (!merged && out !== old) {
      const stray = strayHidden(file, out); if (stray) say(`hidden text in the wrong place: ${stray}`);
      const is = shown(from), loads = shown(loadDocument(ed, out));
      let at = 0; while (at < is.length && is[at] === loads[at]) at++;
      if (is !== loads) say(`loads as another document\n  shown ${is.slice(Math.max(0, at - 60), at + 100)}\n  loads ${loads.slice(Math.max(0, at - 60), at + 100)}`);
      else if (first && leavesOf(loaded).length !== note.leaves.length) tally.unplaced++;
      else if (first) { const line = changedLine(note, made.eol, loaded, from, out, how, way === 'aroundEdits'); if (line) say(`an untouched block changed: ${JSON.stringify(line)}`); }
    }
    file = out; first = false;
  };
  try {
    if (markdownKeepingSource(ed, file) !== file) { tally.wrong.push(`seed ${seed}: the note changed with nothing done`); return; }
    if (r() < 0.1) { edit('a block deleted'); save(); ed.commands.undo(); how.push('undo'); save(); return; }
    edit(); if (r() < 0.25) edit();
    save();
    if (r() < 0.3) { how.length = 0; edit(); save(); }
  } catch (err) { tally.wrong.push(`seed ${seed}, ${how.join(' + ')}: threw ${(err as Error).stack?.split('\n').slice(0, 4).join(' ')}`); } finally { ed.destroy(); }
}

/** Edits in place of the word named, for the examples. */
const on = (name: string, word: string) => (ed: Editor): void => { const s = spotOf(ed, word); if (!s || !EDITS[name]!(ed, s, rng(1))) throw new Error(`no ${name} at ${word}`); };
const both = (...edits: Array<(ed: Editor) => void>) => (ed: Editor): void => { for (const e of edits) e(ed); };
const typed = (word: string, text: string, before = false) => (ed: Editor): void => { const s = spotOf(ed, word)!; ed.view.dispatch(ed.state.tr.insertText(text, before ? s.from : s.to)); };
const select = (ed: Editor, from: string, to = from): void => { ed.view.dispatch(ed.state.tr.setSelection(TextSelection.create(ed.state.doc, spotOf(ed, from)!.from, spotOf(ed, to)!.to))); };
const numbered = (from: string, to = from) => (ed: Editor): void => { select(ed, from, to); ed.commands.toggleOrderedList(); };
const heading = (word: string, level: 1 | 2) => (ed: Editor): void => { select(ed, word); ed.commands.toggleHeading({ level }); };

const NAMED: Array<[string, string, (ed: Editor) => void]> = [
  ['outdent in a list nested by two spaces', '- a\n  - b\n  - c\n\nend\n', on('outdent', 'c')],
  ['outdent the only nested item', '- a\n  - b\n', on('outdent', 'b')],
  ['outdent in a * list', '* a\n  * b\n  * c\n', on('outdent', 'c')],
  ['outdent in a checklist', '- [ ] one\n  - [ ] two\n', on('outdent', 'two')],
  ['outdent two levels down', '- one\n  - two\n    - deep\n', on('outdent', 'deep')],
  ['outdent an item with a comment in it', '- a\n  - b <!-- c1 -->\n  - c <!-- c2 -->\n', on('outdent', 'c')],
  ['a paragraph taken out of its item', '- a\n\n  para\n\nend\n', on('outdent', 'para')],
  ['a nested item made a heading', '- a\n  - b\n\n    <!-- c -->\n\n    more\n  - d\n\nend\n', heading('b', 2)],
  ['a bulleted list made numbered', '- a\n- b\n- c\n', numbered('a', 'c')],
  ['one bullet made numbered', '- a\n\nend\n', numbered('a')],
  ['a checklist made numbered', '- [ ] a\n- [ ] b\n', numbered('a', 'b')],
  ['indent in a numbered list', '1. a <kbd>k</kbd>\n2. b\n3. c\n\n   <!-- keep -->\n\n   more\n\nend\n', on('indent', 'b')],
  ['indent in a 1) list', '1) one <kbd>k</kbd>\n2) two\n', on('indent', 'two')],
  ['indent the last of five', '1. a\n2. b <!-- keep -->\n3. c <kbd>k</kbd>\n4. d\n5. e\n', on('indent', 'e')],
  ['a nested list made numbered', '- a <kbd>k</kbd>\n  - b\n  - c\n\nend\n', numbered('b', 'c')],
  ['a list nested by four made numbered', '- one <!-- keep -->\n    - sub <kbd>k</kbd>\n- two\n    - three\n', numbered('three')],
  ['a nested list in a quote made numbered', '> First <!-- keep --> <kbd>k</kbd>.\n>\n> - one\n>   - two\n', numbered('two')],
  ["bold in a callout's title", '> [!note] Title here\n> First line.\n>\n> Second <kbd>K</kbd> <!-- keep --> and `a   b`.\n>\n> * item\n', on('bold', 'here')],
  ["a link in a callout's title", '> [!note] Title here\n> First line.\n>\n> Second <kbd>K</kbd> <!-- keep --> and `a   b`.\n>\n> * item\n', on('a link', 'here')],
  ['a word before the one after a span', 'Some <span style="color:red">red</span> text.\n', typed('text', 'NEW ', true)],
  ['a word before the one after a kbd', 'Some <kbd>K</kbd> text.\n', typed('text', 'NEW ', true)],
  ['a word before the one after a picture', 'Some <img src="a.png" width="50"> text.\n', typed('text', 'NEW ', true)],
  ['two spaces after a kbd in a wrapped paragraph', 'see <kbd>K</kbd> now\nand more\n', typed('now', '  ')],
  ['a word in a cell, with a footnote', '|aa|bb|\n|--|--|\n|cc|dd|\n\n[^1]: the note text\n', typed('cc', 'NEW ', true)],
  ['a header cell emptied in a table without outer bars, with a footnote', 'aa | bb\n---|---\ncc | dd\n\n[^1]: the note text\n', on('a word deleted', 'bb')],
  ['a word beside a picture with a width, with a footnote', 'See <img src="a.png" width="120"> here.\n\nMore.[^1]\n\n[^1]: the note text\n', typed('here', ' NEW')],
  ['an item added below a comment between items', '- one\n<!-- keep -->\n- two\n', both(typed('two', ' NEW'), on('Enter and a word', 'NEW'))],
  ['outdent an item with an item under it', '- w1 <span style="color:red">w2</span> w3\n    - w4 <kbd>w5</kbd> w6 w7\n', on('outdent', 'w1')],
  ['outdent an item with code and a comment under it', '- a1 <kbd>k1</kbd>\n  - b1 `x  y` b3 <!-- c -->\n- d\n', on('outdent', 'a1')],
  ['outdent an item with a comment line', '- one\n  <!-- c -->\n- two\n', on('outdent', 'one')],
  ['a paragraph with a comment made a heading', 'One <!-- keep --> two\n', heading('One', 2)],
  ['a heading with a comment made plain text', '## One <!-- keep --> <kbd>k</kbd>\n', on('plain text', 'One')],
  ['a paragraph with a tag put in a quote', 'Some <span>red</span> <!-- c --> `a   b` text.\n', on('a quote', 'Some')],
  ['a quote taken off', '> a <kbd>k</kbd>\n> <!-- c -->\n', on('a quote', 'a')],
  ['backticks typed in a code block', 'Text here.\n\n```md\ncode\n```\n\n<!-- keep -->\n\nlast <kbd>k</kbd>, `a   b`\n', typed('code', '\n```')],
  ['a word between two pictures written as HTML', '<!-- c -->\n\n<img src="a.png" width="200">\n\n<img src="b.png" width="300">\n\nend\n', (ed) => { let at = -1; ed.state.doc.descendants((n, pos) => { if (n.type.name === 'image' && at < 0) at = pos + 1; }); ed.view.dispatch(ed.state.tr.insertText('mid', at)); }],
  ['a word in a <div> above a picture', '<div align="center">\n  <b>cc</b> dd\n</div>\n\n<img src="p.png" width="200" alt="A">\n', typed('dd', 'NEW ', true)],
  ['a word above a comment and a picture', '<center>words</center>\n\n<!-- keep -->\n\n<img src="a.png" width="300">\n', typed('words', 'NEW ', true)],
  ["bold in a summary", '<details>\n<summary>More</summary>\n\nIn.\n\n</details>\n', on('bold', 'More')],
  ['a table column added', '| a <!-- c1 --> | b |\n|---|---|\n| c <kbd>k</kbd> | d |\n', on('a column', 'a')],
];
/** Added below a note, with two spaces typed at its End: the merge by lines does not load as such a note. */
const UNSTEADY = '\nEnd.\n\n<!-- below -->\n\n* star `x   y`\n- dash <kbd>k9</kbd>\n';

/**
 * What is wrong with the hidden text in `out`. No word stands twice in these notes, so a tag is known by
 * the words in it. Written apart from the check the save itself makes.
 */
function strayHidden(file: string, out: string): string {
  const lines = (t: string): string => t.replace(/\r\n/g, '\n').replace(/\n[ \t>]*/g, '\n');
  const [was, is] = [lines(file), lines(out)];
  const hidden = (t: string): string[] => t.match(/<!--[\s\S]*?-->|<\/?(?!https?:)[a-z][^>]*>|^\[(?!\^)[^\]]+\]:.*$/gim) ?? [];
  const before = hidden(was), now = hidden(is);
  for (const h of new Set(now)) if (now.filter((x) => x === h).length > before.filter((x) => x === h).length) return `${h} is there more often`;
  const words = (t: string): string[] => t.replace(/<[^>]*>|\]\([^)]*\)/g, ' ').match(/w\d+|[\p{L}\p{N}]+/gu) ?? [];
  const tagged = (t: string): Array<{ tag: string; words: string[] }> => [...t.matchAll(/(<(kbd|span)\b[^>]*>)([\s\S]*?)<\/\2>/g)].map((m) => ({ tag: m[1]!, words: words(m[3]!) }));
  const [had, has, source] = [words(was), words(is), tagged(was)], left = new Set(has);
  // A word there more often than before was typed, even one the note already had (the x in `$x_1$`).
  const times = (list: string[], w: string): number => list.filter((x) => x === w).length;
  for (const t of tagged(is)) {
    const own = t.words.filter((w) => had.includes(w) && times(has, w) <= times(had, w));
    if (!own.length) { if (t.words.length) return `${t.tag} is around ${t.words.join(' ')} only`; continue; }
    const from = source.find((x) => x.tag === t.tag && x.words.includes(own[0]!));
    const strange = !from ? own[0] : own.find((w) => !from.words.includes(w)) ?? from.words.find((w) => left.has(w) && !t.words.includes(w));
    if (strange) return `${t.tag} is not around the words it was around: ${strange}`;
  }
  // Left with nothing in it while the words it was around are still in the note, in no tag of its kind.
  const made = tagged(is), empty = (list: typeof made, tag: string): number => list.filter((x) => x.tag === tag && !x.words.length).length;
  for (const from of source) if (empty(made, from.tag) > empty(source, from.tag) && from.words.some((w) => left.has(w)) && !made.some((x) => x.tag === from.tag && x.words.some((w) => from.words.includes(w)))) return `${from.tag} is around nothing, its words outside it`;
  return '';
}

/** The block with `word` put right above the one with `below`. */
const moved = (word: string, below: string) => (ed: Editor): void => {
  const top = (w: string): number => ed.state.doc.resolve(spotOf(ed, w)!.pos + 1).before(1);
  const from = top(word), node = ed.state.doc.nodeAt(from)!;
  ed.view.dispatch(ed.state.tr.delete(from, from + node.nodeSize));
  ed.view.dispatch(ed.state.tr.insert(top(below), node));
};
const BETWEEN: Record<string, string> = { 'a comment': '<!-- keep -->', 'a <div>': '<div align="center">', 'an end tag alone': '</details>', 'a link definition': '[r]: https://example.com/y' };
/** Edits after which something the editor does not show was there twice, or around other words. */
const HIDDEN: Array<[string, string, (ed: Editor) => void]> = [
  ...Object.entries(BETWEEN).map(([what, line]): [string, string, (ed: Editor) => void] => [`a list moved above two paragraphs with ${what} between them`, `# Head\n\naa\n\n${line}\n\nbb\n\n- [ ] one task\n- [ ] two task\n\ntail\n`, moved('one', 'aa')]),
  ['a word before a tag and two spaces after it', 'Press <kbd>K</kbd> now\n', both(typed('Press', ' the'), typed('K', '  '))],
  ['a word before a tag and one after it deleted', '<kbd>Ctrl</kbd> is a key\n', both(typed('Ctrl', 'Press ', true), on('a word deleted', 'is'))],
  ['a paragraph that starts with a tag joined with the one above', 'Buy milk\n\n<kbd>Ctrl</kbd> is a key\n', on('joined with the block above', 'Ctrl')],
  ['a paragraph that starts with a tag joined with one that starts with a picture', '![alt9](p.png) Buy milk\n\n<kbd>Ctrl</kbd> is a key\n', on('joined with the block above', 'Ctrl')],
  ['two spaces typed under a tag with an attribute', '<details open>\n<summary>q1</summary>\nq2 in\n\n```ts\n```\n', typed('q2', '  ')],
];

/** `note` in a note the merge by lines cannot save, after `edit`: what was saved, and what was saved before. */
function savedUnsteady(note: string, edit: (ed: Editor) => void): { body: string; out: string; old: string; ed: Editor } {
  const body = note + UNSTEADY, ed = openWithPlugins(body);
  edit(ed); typed('End', '  ')(ed);
  return { body, ed, old: savedBefore(ed, body), out: markdownKeepingSource(ed, body) };
}

describe('what the editor does not show is there once and around its own words', () => {
  for (const [name, note, edit] of HIDDEN) it(name, () => {
    const { body, ed, out, old } = savedUnsteady(note, edit);
    try {
      expect(strayHidden(body, out)).toBe('');
      expect(shown(loadDocument(ed, out))).toBe(shown(ed.state.doc));
      expect(out, 'the rest of the note is not respelled').not.toBe(old);
    } finally { ed.destroy(); }
  });

  const parse = openWithPlugins('');
  const tokens = (body: string): Token[] => { loadDocument(parse, ''); return parse.storage.markdown.parser.md.parse(body, {}); };
  const cases: Array<[string, string, string, string | null]> = [
    ['a comment twice', 'a\n\n<!-- c -->\n\nb', '<!-- c -->\n\na\n\n<!-- c -->\n\nb', 'comment more often'],
    ['a comment of several lines twice', '<!--\nc\n-->\n\nb', '<!--\nc\n-->\n\nb\n\n<!--\nc\n-->', 'comment more often'],
    ['an end tag twice', 'a\n\n</details>\n\nb', '</details>\n\na\n\n</details>\n\nb', 'tag more often'],
    ['a definition twice', '[a][r] b\n\n[r]: /u', '[r]: /u\n\n[a][r] b\n\n[r]: /u', 'definition more often'],
    ['a tag changed', '<div  id="a">\nb\n</div>', '<div   id="a">\nb\n</div>', 'tag more often'],
    ['a comment changed', '<!-- a b -->\n\nc', '<!-- a   b -->\n\nc', 'comment more often'],
    ['a tag around a new word, its own outside', 'Press <kbd>K</kbd> now', 'Press <kbd>the</kbd> K now', 'around other words'],
    ['a tag around a word beside it', '<kbd>K</kbd> is a key', '<kbd>K is</kbd> a key', 'around other words'],
    ['a tag around half of its words', '<kbd>K L</kbd> is', '<kbd>K</kbd> L is', 'around other words'],
    ['a tag around a word put in place of its own', 'Press <kbd>K</kbd> now', 'Press <kbd>Enter</kbd> now', 'around other words'],
    ['a tag around a word joined to its own', 'Buy milk\n\n<kbd>Ctrl</kbd> is', 'Buy <kbd>milkCtrl</kbd> is', 'around other words'],
    ['a <summary> around other words', '<details>\n<summary>More</summary>\nIn it\n</details>', '<details>\n<summary>In</summary>\nMore it\n</details>', 'around other words'],
    ['two tags of one kind, one around other words', '<kbd>A</kbd> x <kbd>B</kbd> y', '<kbd>A</kbd> <kbd>x</kbd> B y', 'around other words'],
    ['a tag around a picture, its own word outside', '![a](p.png) Buy milk\n\n<kbd>Ctrl</kbd> is', '<kbd>![a](p.png)</kbd> Buy milkCtrl is', 'around other words'],
    ['a tag left with nothing in it, its word beside it', '- Save <kbd>Ctrl</kbd>', '- Save <kbd></kbd>\n- Ctrl', 'around other words'],
    ['a tag left with nothing in it, its word gone', 'Press <kbd>K</kbd> now', 'Press <kbd></kbd> now', null],
    ['a tag still around its picture', '<kbd>![a](p.png)</kbd> is', '<kbd>![a](p.png)</kbd> is it', null],
    ['an underline made in the editor', 'a <!-- c --> b <kbd>K</kbd>', 'a <!-- c --> <u>b</u> <kbd>K</kbd>', null],
    ['a word typed in a tag', '<kbd>K L</kbd> is', '<kbd>K new L</kbd> is', null],
    ['a word in a tag deleted', '<kbd>K L</kbd> is', '<kbd>L</kbd> is', null],
    ['a word in a tag changed', '<kbd>Ctrl</kbd> is', '<kbd>Ctrls</kbd> is', null],
    ['everything hidden gone', 'a <kbd>K</kbd> <!-- c -->\n\n[r]: /u', 'a K', null],
    ['a comment indented with its item', '- a\n\n    <!-- c\n    d -->', '- a\n  - b\n\n        <!-- c\n        d -->', null],
    ['a block taken out of a <div>', '<div>\n\na\n\nb\n\n</div>', 'b\n\n<div>\n\na\n\n</div>', null],
    ['tags typed as code', '`<b>`\n\n```\n<!-- c -->\n[r]: /u\n```', '`<b>` `<b>`\n\n```\n<!-- c -->\n<!-- c -->\n[r]: /u\n[r]: /u\n```', null],
  ];
  for (const [name, source, made, what] of cases) it(`the check: ${name}`, () => {
    const found = hiddenDifference(tokens, source, made);
    if (what) expect(found).toContain(what); else expect(found).toBeNull();
  });
});

describe('the comparison of what is shown', () => {
  const ed = openWithPlugins('');
  const cases: Array<[string, string, string, string | null]> = [
    ['a mark gone', 'a **b** c', 'a b c', 'marks'], ['a mark on more', 'a **b** c', 'a **b c**', 'marks'], ['another mark', 'a **b** c', 'a *b* c', 'marks'],
    ['a link to another place', '[a](/u) b', '[a](/v) b', 'marks'], ['a mark gone in a cell', '| **a** |\n|---|\n| b |', '| a |\n|---|\n| b |', 'marks'],
    ['a space gone', 'a b', 'ab', 'text'], ['a line break gone', 'a\\\nb', 'a b', 'text'], ['another level', '# a', '## a', 'attributes'],
    ['a box ticked', '- [ ] a', '- [x] a', 'attributes'], ['another number', '3. a', '1. a', 'number'], ['a level deeper', '- a\n- b', '- a\n  - b', 'blocks'],
    ['another spelling', '* a **b**\n\n\n1) c', '- a __b__\n\n1. c', null], ['spaces in a row', 'a  b', 'a b', null],
  ];
  for (const [name, a, b, what] of cases) it(name, () => {
    const found = shownDifference(loadDocument(ed, a), loadDocument(ed, b));
    if (what) expect(found).toContain(what); else expect(found).toBeNull();
  });
});

describe('edits that lost something once', () => {
  for (const [name, note, edit] of NAMED) {
    it(`${name}: saved as before`, () => {
      const ed = openWithPlugins(note);
      try { edit(ed); expect(markdownKeepingSource(ed, note)).toBe(savedBefore(ed, note)); } finally { ed.destroy(); }
    });
    it(`${name}, in a note the merge by lines cannot save`, () => {
      const { body, ed, out, old } = savedUnsteady(note, edit);
      try {
        if (out === old) return;
        expect(shown(loadDocument(ed, out))).toBe(shown(ed.state.doc));
        expect(out.endsWith(UNSTEADY.replace('End', 'End  '))).toBe(true);
        expect(strayHidden(body, out)).toBe('');
      } finally { ed.destroy(); }
    });
  }

  it('Enter right before a tag that ends an item leaves no tag with nothing in it', () => {
    const { body, ed, out } = savedUnsteady('- Save <kbd>Ctrl</kbd>\n', (e) => { const s = spotOf(e, 'Ctrl')!; e.view.dispatch(e.state.tr.setSelection(TextSelection.create(e.state.doc, s.from))); if (!e.commands.splitListItem('listItem')) throw new Error('no Enter before Ctrl'); });
    try {
      expect(out).not.toMatch(/<kbd>\s*<\/kbd>/);
      expect(strayHidden(body, out)).toBe('');
      expect(shown(loadDocument(ed, out))).toBe(shown(ed.state.doc));
    } finally { ed.destroy(); }
  });

  it('an entity typed as text is saved as before: no Markdown of the editor reads back as it', () => {
    const { ed, out, old } = savedUnsteady('One here.\n', typed('here', ' aa &amp; bb'));
    ed.destroy();
    expect(out).toBe(old);
  });

  it('every save that respells more than the edited block is counted and logged, by kinds and never by words', () => {
    const lines: Array<{ level: string; text: string; data: { edit: string; wrong: string[] } }> = [], from = { ...saves };
    for (const level of ['log', 'warn'] as const) vi.spyOn(console, level).mockImplementation((text: string, data) => { lines.push({ level, text, data: data as never }); });
    const edits: typeof NAMED = [...NAMED, ['an entity', 'One here.\n', typed('here', ' &amp;')]];
    for (const [, note, edit] of edits) { const ed = openWithPlugins(note + UNSTEADY); try { edit(ed); typed('End', '  ')(ed); markdownKeepingSource(ed, note + UNSTEADY); } finally { ed.destroy(); } }
    vi.restoreAllMocks();
    const [around, respelled] = [saves.aroundEdits - from.aroundEdits, saves.respelled - from.respelled];
    expect([around > 0, respelled > 0]).toEqual([true, true]);
    expect(lines.filter((l) => l.level === 'log').length).toBe(around);
    expect(lines.filter((l) => l.level === 'warn').length).toBe(respelled);
    for (const l of lines) { expect(l.data.wrong.length).toBeGreaterThan(0); expect(JSON.stringify([l.data.edit, l.data.wrong])).not.toMatch(/here|End|keep|below/); }
  });

  it('two spaces stay in a note shown again in the same editor', () => {
    const body = `One here.${UNSTEADY.replace(/^\n/, '\n\n')}`, ed = openWithPlugins(body);
    try {
      typed('End', '  x')(ed);
      const file = markdownKeepingSource(ed, body);
      expect(file).toBe(body.replace('End', 'End  x'));
      ed.commands.setContent(file);
      typed('here', '  y')(ed);
      expect(markdownKeepingSource(ed, file)).toBe(file.replace('here', 'here  y'));
    } finally { ed.destroy(); }
  });
});

describe('random notes and every sort of edit, against the save as it was', () => {
  // In parts, so that none comes near its time limit on a busy machine: the same notes, judged together in the last test.
  const PARTS = 8, tally: Tally = { ways: { byLines: 0, byBlocks: 0, aroundEdits: 0, respelled: 0 }, edits: new Map(), unplaced: 0, wrong: [] };
  let ran = 0;
  for (let part = 0; part < PARTS; part++) it(`notes ${part * CASES / PARTS + 1} to ${(part + 1) * CASES / PARTS}: none goes wrong`, () => {
    for (const level of ['log', 'warn'] as const) vi.spyOn(console, level).mockImplementation(() => {});
    const before = tally.wrong.length;
    try { for (let seed = FIRST_SEED + part * CASES / PARTS; seed < FIRST_SEED + (part + 1) * CASES / PARTS; seed++) { runNote(seed, tally); ran++; } } finally { vi.restoreAllMocks(); }
    const wrong = tally.wrong.slice(before);
    expect(wrong.length, `${wrong.length} went wrong\n${wrong.slice(0, 40).join('\n')}`).toBe(0);
  }, 60_000);

  it(`${CASES} notes: the same bytes where the merge by lines was right, else no less than before`, () => {
    expect(ran, 'every part ran').toBe(CASES);
    process.stdout.write(`saves: ${JSON.stringify(tally.ways)}, not placed ${tally.unplaced}\n${[...tally.edits].map(([k, v]) => `  ${k}: ${Object.values(v).join(' ')}`).join('\n')}\n`);
    const rest = tally.ways.byBlocks + tally.ways.aroundEdits + tally.ways.respelled;
    expect(rest, 'the merge by lines leaves enough notes to judge').toBeGreaterThan(CASES / 4);
    expect(tally.ways.respelled / rest, 'notes respelled as a whole, of those the merge by lines cannot save').toBeLessThan(0.18);
    expect(tally.ways.aroundEdits / rest, 'notes respelled from the first edit to the last').toBeLessThan(0.04);
    expect(tally.wrong.length, `${tally.wrong.length} went wrong\n${tally.wrong.slice(0, 40).join('\n')}`).toBe(0);
  });
});
