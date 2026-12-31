/**
 * No save is worse than it was before notes were built block by block (editor-keep-source.ts):
 *   - where the merge by lines loads as the text shown, its bytes are the save, as before;
 *   - where it does not, and the whole note was respelled before, the save is either that same text, or
 *     loads as the very document shown with the lines of every untouched block as they were.
 * Held on random notes and every sort of edit, against a copy of the save as it was.
 */
import './dom-setup';
import { diffArrays } from 'diff';
import { describe, expect, it, vi } from 'vitest';
import type { Editor } from '@tiptap/core';
import type { Node as Doc } from '@tiptap/pm/model';
import { TextSelection } from '@tiptap/pm/state';
import { EDITS, leavesOf, openWithPlugins, spotOf, type Leaf } from './keep-source-edits';
import { ALL_KINDS, layOut, makeNote, pick, rng } from './keep-source-notes';
import { markdownKeepingSource as savedBefore, serializeUntouched as spelledBefore } from './save-by-lines-control';
import { loadDocument, markdownKeepingSource, saves } from '@/components/notes/editor-keep-source';
import { keepUntouchedSource } from '@/utils/markdown-keep-source';

const CASES = 800;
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

/** What is wrong with the hidden text in `out`: a comment there more often than before, or a tag around words it was not around. */
function strayHidden(file: string, out: string): string {
  for (const h of new Set(out.match(/<!--.*?-->/g))) if (out.split(h).length > Math.max(file.split(h).length, 2)) return `${h} is there more than once`;
  const tagged = (t: string): string[] => t.match(/<(?:kbd|span)\b[^>]*>[^<]*?[\p{L}\p{N}]+/gu) ?? [];
  const was = tagged(file);
  return tagged(out).find((t) => !/TYPED|NEW/.test(t) && !was.some((w) => t.startsWith(w) || w.startsWith(t))) ?? '';
}

describe('edits that lost something once', () => {
  for (const [name, note, edit] of NAMED) {
    it(`${name}: saved as before`, () => {
      const ed = openWithPlugins(note);
      try { edit(ed); expect(markdownKeepingSource(ed, note)).toBe(savedBefore(ed, note)); } finally { ed.destroy(); }
    });
    it(`${name}, in a note the merge by lines cannot save`, () => {
      const body = note + UNSTEADY, ed = openWithPlugins(body);
      try {
        edit(ed); typed('End', '  ')(ed);
        const old = savedBefore(ed, body), out = markdownKeepingSource(ed, body);
        if (out === old) return;
        expect(shown(loadDocument(ed, out))).toBe(shown(ed.state.doc));
        expect(out.endsWith(UNSTEADY.replace('End', 'End  '))).toBe(true);
        expect(strayHidden(body, out)).toBe('');
      } finally { ed.destroy(); }
    });
  }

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
  it(`${CASES} notes: the same bytes where the merge by lines was right, else no less than before`, () => {
    for (const level of ['log', 'warn'] as const) vi.spyOn(console, level).mockImplementation(() => {});
    const tally: Tally = { ways: { byLines: 0, byBlocks: 0, aroundEdits: 0, respelled: 0 }, edits: new Map(), unplaced: 0, wrong: [] };
    for (let seed = FIRST_SEED; seed < FIRST_SEED + CASES; seed++) runNote(seed, tally);
    vi.restoreAllMocks();
    process.stdout.write(`saves: ${JSON.stringify(tally.ways)}, not placed ${tally.unplaced}\n${[...tally.edits].map(([k, v]) => `  ${k}: ${Object.values(v).join(' ')}`).join('\n')}\n`);
    const rest = tally.ways.byBlocks + tally.ways.aroundEdits + tally.ways.respelled;
    expect(rest, 'the merge by lines leaves enough notes to judge').toBeGreaterThan(CASES / 4);
    expect(tally.ways.respelled / rest, 'notes respelled as a whole, of those the merge by lines cannot save').toBeLessThan(0.18);
    expect(tally.ways.aroundEdits / rest, 'notes respelled from the first edit to the last').toBeLessThan(0.04);
    expect(tally.wrong.length, `${tally.wrong.length} went wrong\n${tally.wrong.slice(0, 40).join('\n')}`).toBe(0);
  }, 60_000);
});
