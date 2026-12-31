/**
 * A note built block by block (builtByBlocks, web/src/components/notes/editor-keep-source.ts) changes in
 * the block that was edited and nowhere else, in the notes editor's own schema, parser and serializer.
 *
 * It is what saves a note the merge by lines cannot: until 2026-12-31 such a note was written in the
 * editor's spelling as a whole, so list marks, table columns and line ends changed, and comments, tags
 * and spaces in inline code were gone. Two spaces in a row, or a space last, were enough in a note with a
 * list next to a list of another kind. The examples below name what was lost; the random notes hold the
 * rule for every way of writing at once. Which notes are saved this way, and that no save is worse than it
 * was, is in save-never-worse.test.ts.
 */
import './dom-setup';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Editor } from '@tiptap/core';
import { Fragment, type Node as Doc } from '@tiptap/pm/model';
import { TextSelection } from '@tiptap/pm/state';
import { buildNotesExtensions } from './editor-harness';
import { layOut, makeNote, noteOf, pick, rng, SORTS, type Note, type Rng } from './keep-source-notes';
import { leavesOf, type Leaf } from './keep-source-edits';
import { EmptyAwareTaskItem } from '@/components/notes/extensions/empty-task-item';
import { ListAutoJoin } from '@/components/notes/extensions/list-auto-join';
import { normalizeForEditor } from '@/components/notes/notes-content-preprocess';
import { builtByBlocks, loadDocument } from '@/components/notes/editor-keep-source';
import { joinFrontmatter, splitFrontmatter } from '@/components/notes/frontmatter';
import { entityRefsToMarkdownLinks } from '@/utils/markdown';

/** The note as it is built from `seed`; null when what was built does not load as the note shown, and the whole note is respelled. */
const built = (ed: Editor, seed: string): string | null => builtByBlocks(ed, seed, ed.state.doc);

/** As many random notes as run in a few seconds. The seed of a failure is in its message. */
const CASES = 800;

/**
 * These tests compute for a long time and never wait, so the worker would not hear the runner for the whole file, and a
 * reply that waits a minute there is an error of the run. After each test the worker takes what came in.
 */
afterEach(() => new Promise<void>((done) => { setImmediate(() => setTimeout(done, 0)); }));
const FIRST_SEED = 1;

const extensions = [...buildNotesExtensions().map((e) => (e.name === 'taskItem' ? EmptyAwareTaskItem.configure({ nested: true }) : e)), ListAutoJoin];
const open = (body: string): Editor => new Editor({ element: null as never, extensions, content: normalizeForEditor(entityRefsToMarkdownLinks(body)) } as never);

// ── small edits ──────────────────────────────────────────────────────────────

/** The place right after `words` in the document. */
function after(ed: Editor, words: string): number {
  let at = -1;
  ed.state.doc.descendants((n, pos) => { if (at < 0 && n.isTextblock && n.textContent.includes(words)) n.forEach((c, off) => { if (at < 0 && c.isText && c.text!.includes(words)) at = pos + 1 + off + c.text!.indexOf(words) + words.length; }); });
  if (at < 0) throw new Error(`no "${words}" in ${ed.state.doc}`);
  return at;
}
const type = (ed: Editor, at: number, text: string): void => { ed.view.dispatch(ed.state.tr.insertText(text, at)); };
const caret = (ed: Editor, at: number): void => { ed.view.dispatch(ed.state.tr.setSelection(TextSelection.create(ed.state.doc, at))); };
const enter = (ed: Editor, at: number): void => {
  caret(ed, at);
  void (ed.commands.splitListItem('taskItem') || ed.commands.splitListItem('listItem') || ed.commands.splitBlock());
};
/** The note as saved after `edit`. */
function saved(note: string, edit: (ed: Editor) => void): string {
  const { frontmatter, body } = splitFrontmatter(note);
  const ed = open(body);
  try { edit(ed); return joinFrontmatter(frontmatter, built(ed, body) ?? 'respelled'); } finally { ed.destroy(); }
}

// ── named examples ───────────────────────────────────────────────────────────

/** What makes the serializer spell a note differently each time it is loaded. */
const UNSTEADY: Record<string, string> = {
  'a list right above a checklist': '- plain\n- [ ] box',
  'lists of two marks side by side': '* star\n- dash',
  'a code block in a list item': '- item\n\n  ```js\n  let  a = 1\n  ```\n- next',
};
const PARTS: Record<string, string> = {
  'an HTML comment': '<!-- a  comment -->',
  'span and details tags': 'Words <span style="color:red">in red</span>.\n\n<details>\n<summary>More</summary>\n\nInside.\n\n</details>',
  'spaces in inline code': 'Has `a   b` in it.',
  'an aligned table': '| Name   | Count |\n|:-------|------:|\n| Kettle |     2 |\n| Lamp   |    14 |',
  'list marks': '* one\n* two\n\n1) first\n2) second\n\n+ plus\n    + deeper',
  'blank lines': 'Above.\n\n\n\nBelow.',
  'a paragraph wrapped by hand': 'wrapped by\nhand at a\nwidth of its own',
};
const TYPED: Record<string, string> = { 'one space': ' aa bb', 'two spaces in a row': ' aa  bb', 'a space last': ' aa ' };

describe('only the line typed on changes', () => {
  for (const [part, text] of Object.entries(PARTS)) for (const [beside, unsteady] of Object.entries(UNSTEADY)) {
    for (const [end, eol] of [['', '\n'], [', CRLF', '\r\n']] as const) it(`${part}, beside ${beside}${end}`, () => {
      const note = `# Plan\n\nType in here.\n\n${text}\n\nMiddle.\n\n${unsteady}\n\nThe end.\n`.replace(/\n/g, eol);
      for (const [how, words] of Object.entries(TYPED)) {
        expect(saved(note, (ed) => type(ed, after(ed, 'here.'), words)), how).toBe(note.replace('here.', `here.${words}`));
      }
    });
  }

  it('typing that stops at a space and goes on, saved each time', () => {
    const start = `Type in here.\n\n${UNSTEADY['a list right above a checklist']}\n\n<!-- c -->\n\n| a |\n|---|\n| b |\n`;
    const ed = open(start);
    let file = start, typed = '';
    for (const words of [' one ', 'two ', ' ', 'three', '  ', 'four.']) {
      typed += words;
      type(ed, after(ed, `here.${typed.slice(0, typed.length - words.length)}`), words);
      file = built(ed, file) ?? 'respelled';
      expect(file).toBe(start.replace('here.', `here.${typed}`));
    }
    ed.destroy();
  });
});

describe('an edit inside a block keeps the other lines of its list or table', () => {
  const cases: Array<[string, string, (ed: Editor) => void, string]> = [
    ['Enter in a * list', '* one\n* two\n    * deep\n', (ed) => { enter(ed, after(ed, 'one')); type(ed, ed.state.selection.from, 'new'); }, '* one\n* new\n* two\n    * deep\n'],
    ['Enter in the middle of an item', '* one two\n    * deep  er\n* last\n', (ed) => enter(ed, after(ed, 'one')), '* one\n* two\n    * deep  er\n* last\n'],
    ['a word in a tab-indented item', '- one\n\t- under\n\t\t- deeper\n- two\n', (ed) => type(ed, after(ed, 'under'), ' x'), '- one\n\t- under x\n\t\t- deeper\n- two\n'],
    ['a word in a cell', '|Name|Count|\n|---|---|\n|Kettle|2|\n|Lamp|14|\n', (ed) => type(ed, after(ed, 'Kettle'), ' x'), '|Name|Count|\n|---|---|\n|Kettle x|2|\n|Lamp|14|\n'],
    ['a box ticked', '* [ ] one\n* [ ] two\n', (ed) => { let at = -1; ed.state.doc.descendants((n, pos) => { if (n.type.name === 'taskItem' && n.textContent === 'two') at = pos; }); ed.view.dispatch(ed.state.tr.setNodeMarkup(at, undefined, { checked: true })); }, '* [ ] one\n* [x] two\n'],
    ['a word in a details summary', '<details>\n<summary>More</summary>\n\nIn.\n\n</details>\n', (ed) => type(ed, after(ed, 'More'), ' x'), '<details>\n<summary>More x</summary>\n\nIn.\n\n</details>\n'],
    ['a word at the end of a wrapped paragraph', 'one two\nthree\n\nend\n', (ed) => type(ed, after(ed, 'three'), ' x'), 'one two\nthree x\n\nend\n'],
    ['Enter in a list numbered in order', '1) one\n2) two\n', (ed) => { enter(ed, after(ed, 'one')); type(ed, ed.state.selection.from, 'new'); }, '1) one\n2) new\n3) two\n'],
    ['a word beside a task reference', 'see <task-ref id="a-1" label="The task"/> now\n', (ed) => type(ed, after(ed, 'now'), ' x'), 'see <task-ref id="a-1" label="The task"/> now x\n'],
    ['a word in a CRLF note with an empty box', '- [ ] one\r\n- [ ] \r\n\r\nend\r\n', (ed) => type(ed, after(ed, 'end'), ' x'), '- [ ] one\r\n- [ ] \r\n\r\nend x\r\n'],
    ['the first row under the header deleted', '|a|b|\n|---|:-:|\n|c|`d  e`|\n|f|`g  h`|\n', (ed) => { let at = -1, size = 0; ed.state.doc.descendants((n, pos) => { if (n.type.name === 'tableRow' && n.textContent.startsWith('c')) { at = pos; size = n.nodeSize; } }); ed.view.dispatch(ed.state.tr.delete(at, at + size)); }, '|a|b|\n|---|:-:|\n|f|`g  h`|\n'],
    ['a word in a table with an entity typed as text', '| a   | b |\n|:----|--:|\n| c &amp;amp; |  d |\n| e   |  f |\n', (ed) => type(ed, after(ed, 'e'), ' x'), '| a   | b |\n|:----|--:|\n| c &amp;amp; |  d |\n| e x   |  f |\n'],
    ['Enter in a list numbered all 1', '1. one\n1. two\n', (ed) => { enter(ed, after(ed, 'one')); type(ed, ed.state.selection.from, 'new'); }, '1. one\n1. new\n1. two\n'],
  ];
  for (const [what, note, edit, want] of cases) it(what, () => { expect(saved(note, edit)).toBe(want); });
});

describe('text that was removed stays removed, text that is there is there once', () => {
  // Two blank lines above a wrapped paragraph: a merge by lines pairs up the wrong blank line.
  const note = 'one\n\n\nfour\nfive\n\nend\n';
  const remove = (words: string) => (ed: Editor): void => {
    let from = -1, size = 0;
    ed.state.doc.forEach((n, pos) => { if (n.textContent === words) { from = pos; size = n.nodeSize; } });
    ed.view.dispatch(ed.state.tr.delete(from, from + size));
  };
  it('a word added', () => { expect(saved(note, (ed) => type(ed, after(ed, 'five'), ' NEW'))).toBe('one\n\n\nfour\nfive NEW\n\nend\n'); });
  it('the paragraph deleted', () => { expect(saved(note, remove('four five'))).toBe('one\n\nend\n'); });
  it('the paragraph moved below the end', () => {
    expect(saved(note, (ed) => { remove('four five')(ed); ed.view.dispatch(ed.state.tr.insert(ed.state.doc.content.size, ed.schema.nodes.paragraph!.create(null, ed.schema.text('four five')))); })).toBe('one\n\nend\n\nfour\nfive\n');
  });
  it('a word typed below a picture written as HTML', () => {
    expect(saved('<img src="a.png" width="200" alt="A">\n\nMiddle.\n\nThe end.\n', (ed) => type(ed, after(ed, 'Middle.'), ' x'))).toBe('<img src="a.png" width="200" alt="A">\n\nMiddle. x\n\nThe end.\n');
  });
  it('everything deleted', () => { expect(saved(note, (ed) => { ed.commands.clearContent(); })).toBe(''); });
});

it('a word typed on a line that starts and ends with a comment keeps both comments', () => {
  for (const line of ['<!-- a --> w1 w2 <!-- b -->', '<!-- a -->w1 w2<!-- b -->', '<!-- a --> w1 <!-- b --> w2 <!-- c -->']) {
    expect(saved(`${line}\n\n* end\n`, (ed) => type(ed, after(ed, 'w1'), ' x'))).toBe(`${line.replace('w1', 'w1 x')}\n\n* end\n`);
  }
});

describe('code with a line of backticks in it is written in a longer fence, so what stands below it stays what it is', () => {
  const below = '\n\n***\n\n* end\n';
  const join = (words: string) => (ed: Editor): void => { caret(ed, ed.state.doc.resolve(after(ed, words)).start()); ed.commands.joinBackward(); };
  const cases: Array<[string, string, (ed: Editor) => void, string]> = [
    ['two code blocks joined', '```js\nlet  w1 = 1\n\tw2   \n\n\nw3\n```\n\n````md\n```js\nw4\n```\n````', join('w4'), '````js\nlet  w1 = 1\n\tw2   \n\n\nw3```js\nw4\n```\n````'],
    ['a line of backticks typed', '```\nw1\n```', (ed) => type(ed, after(ed, 'w1'), '\n```\nw2'), '````\nw1\n```\nw2\n````'],
    ['a longer line of backticks typed', '```\nw1\n```', (ed) => type(ed, after(ed, 'w1'), '\n  `````'), '``````\nw1\n  `````\n``````'],
    ['a word typed in code with a fence of its own length', '````md\n```js\nw4\n```\n````', (ed) => type(ed, after(ed, 'w4'), ' x'), '````md\n```js\nw4 x\n```\n````'],
    ['a word typed in a tilde fence with backticks in it', '~~~\n```\nw1\n```\n~~~', (ed) => type(ed, after(ed, 'w1'), ' x'), '~~~\n```\nw1 x\n```\n~~~'],
    ['a word typed in plain code', '```\nw1 `` w2\n```', (ed) => type(ed, after(ed, 'w1'), ' x'), '```\nw1 x `` w2\n```'],
  ];
  for (const [what, note, edit, want] of cases) it(what, () => { expect(saved(note + below, edit)).toBe(want + below); });
});

it('a word added in the raw view, which shows the editor\'s spelling, changes that line only', () => {
  const note = `Type in here.\n\n${Object.values(PARTS).join('\n\n')}\n\nThe end.\n`;
  expect(saved(note, (ed) => {
    const raw = ed.storage.markdown.getMarkdown() as string;
    ed.commands.setContent(normalizeForEditor(raw.replace('here.', 'here. aa')));
  })).toBe(note.replace('here.', 'here. aa'));
});

// ── random notes ─────────────────────────────────────────────────────────────

/** A document as a load would give it back: what no Markdown text can say is left out. */
function plain(doc: Doc): string {
  // A picture's width has no Markdown: it goes when the picture's own block is edited (an untouched one is held by its bytes).
  // `&amp;` typed as text is in the file as typed, and Markdown reads it as `&`: the one thing not told apart.
  const read = (node: Doc): unknown => {
    if (node.isText) return node.text;
    if (node.inlineContent && !node.type.spec.code) {
      let text = '';
      node.forEach((c) => { const m = c.marks.map((k) => `${k.type.name}${JSON.stringify(k.attrs)}`).join(); text += c.isText ? [...c.text!.replace(/&(?:amp;)+/g, '&')].map((ch) => (/\s/.test(ch) ? ' ' : m ? `${ch}{${m}}` : ch)).join('') : `<${c.type.name}${JSON.stringify({ ...c.attrs, width: null, height: null })}>`; });
      return [node.type.name, node.attrs, text.replace(/\u200b(\{[^}]*\})?/g, '').replace(/ +/g, ' ').replace(/ ?(<hardBreak[^>]*>) ?/g, '$1').trim()];
    }
    if (node.type.spec.code) return [node.type.name, node.attrs, node.textContent.replace(/&(?:amp;)+/g, '&').replace(/\n+$/, '')];
    const kids: unknown[] = [];
    let list = '';
    node.forEach((c) => {
      const isList = /List$/.test(c.type.name);
      // An empty paragraph is nothing; so is the empty box the parser puts above a list with boxes in it.
      if (c.type.name === 'paragraph' && (!c.childCount || c.textContent === '\u200b') && kids.length + node.childCount > 1) return;
      if (!isList) { list = ''; kids.push(read(c)); return; }
      c.forEach((item) => { if (item.type.name === 'taskItem' && !item.textContent.replace(/\u200b/g, '') && item.childCount === 1) return; if (list !== c.type.name) { kids.push([c.type.name]); list = c.type.name; } (kids[kids.length - 1] as unknown[]).push(read(item)); });
    });
    const { tight: _t, start: _s, ...attrs } = node.attrs;
    return [node.type.name, attrs, kids];
  };
  return JSON.stringify(read(doc));
}

type Edit = (ed: Editor, leaf: Leaf, r: Rng) => void;
/** Places between words of a leaf: `[at, end of a word]`. */
function places(leaf: Leaf): number[] {
  const out: number[] = [];
  leaf.node.descendants((c, pos) => { if (c.isText) for (const m of c.text!.matchAll(/w\d+/g)) out.push(leaf.pos + 1 + pos + m.index! + m[0].length); });
  return out;
}
const lastPlace = (leaf: Leaf): number => (leaf.node.isTextblock ? leaf.pos + 1 + leaf.node.content.size : places(leaf).at(-1)!);
const EDITS: Record<string, Edit> = {
  'a word': (ed, l, r) => type(ed, pick(r, places(l)), ' TYPED'),
  'a word at the end': (ed, l) => type(ed, lastPlace(l), ' TYPED'),
  'two spaces': (ed, l, r) => type(ed, pick(r, places(l)), '  TYPED'),
  'a space last': (ed, l) => type(ed, lastPlace(l), ' TYPED '),
  'an entity': (ed, l, r) => type(ed, pick(r, places(l)), ' TYPED &amp; '),
  'only a space': (ed, l) => type(ed, lastPlace(l), ' '),
  'a word deleted': (ed, l, r) => { const at = pick(r, places(l)); const w = /w\d+$/.exec(ed.state.doc.textBetween(l.pos + 1, at, '\n', '\n'))![0]; ed.view.dispatch(ed.state.tr.delete(at - w.length, at)); },
  Enter: (ed, l, r) => { if (l.node.isTextblock) { const at = pick(r, places(l)); if (l.node.type.spec.code) type(ed, at, '\n'); else enter(ed, at); } else type(ed, places(l)[0]!, ' TYPED'); },
  'Enter and a word': (ed, l) => { if (!l.node.isTextblock || l.node.type.spec.code) { type(ed, places(l)[0]!, ' TYPED'); return; } enter(ed, lastPlace(l)); type(ed, ed.state.selection.from, 'TYPED'); },
  'joined with the block above': (ed, l) => { if (!l.node.isTextblock) return; caret(ed, l.pos + 1); ed.commands.joinBackward(); },
  'the block deleted': (ed, l) => { if (l.node.firstChild?.type.name === 'tableHeader') return; const $at = ed.state.doc.resolve(l.pos + 1); let d = l.node.isTextblock ? $at.depth : $at.depth; while (d > 1 && $at.node(d - 1).childCount === 1) d--; ed.view.dispatch(ed.state.tr.delete($at.before(d), $at.after(d))); },
  'a list item deleted': (ed, l) => { const $at = ed.state.doc.resolve(l.pos + 1); for (let d = $at.depth; d > 0; d--) if (/Item$/.test($at.node(d).type.name)) { while (d > 1 && $at.node(d - 1).childCount === 1) d--; ed.view.dispatch(ed.state.tr.delete($at.before(d), $at.after(d))); return; } },
  'a passage pasted': (ed, l) => { if (!l.node.isTextblock || l.node.type.spec.code) { type(ed, places(l)[0]!, ' TYPED'); return; } const s = ed.schema; const p = (t: string): Doc => s.nodes.paragraph!.create(null, s.text(t)); const $at = ed.state.doc.resolve(l.pos); ed.view.dispatch(ed.state.tr.insert($at.depth ? $at.after(1) : l.pos + l.node.nodeSize, Fragment.from([p('PASTED1 a'), s.nodes.bulletList!.create(null, [s.nodes.listItem!.create(null, p('PASTED2')), s.nodes.listItem!.create(null, p('PASTED3'))])]))); },
  'a word made bold': (ed, l) => { if (l.node.type.spec.code) return; const at = places(l)[0]!, w = /w\d+$/.exec(ed.state.doc.textBetween(l.pos + 1, at, '\n', '\n'))![0]; ed.view.dispatch(ed.state.tr.addMark(at - w.length, at, ed.schema.marks.bold!.create())); },
  'a box ticked': (ed, l) => { const $at = ed.state.doc.resolve(l.pos + 1); for (let d = $at.depth; d > 0; d--) if ($at.node(d).type.name === 'taskItem') { ed.view.dispatch(ed.state.tr.setNodeMarkup($at.before(d), undefined, { checked: !$at.node(d).attrs.checked })); return; } },
};

const SHOWN = /w\d+|TYPED|PASTED\d/g;
/** Cases not placed (skipped), and notes that could not be built. */
const seen = { skipped: 0, respelled: 0 };
/** What is wrong with the save of `note` after the edit; '' when nothing is. */
function wrong(note: Note, how: string, target: string, seed: number): string {
  const { lines, leaves: ranges, body } = layOut(note);
  const front = note.front.replace(/\n/g, note.eol), whole = front + body;
  const seedBody = splitFrontmatter(whole).body;
  const ed = open(seedBody);
  try {
    const before = leavesOf(ed.state.doc);
    if (before.length !== ranges.length) { seen.skipped++; return ''; } // not one of the shapes this test can place
    const leaf = before.find((l) => new RegExp(`${target}(?!\\d)`).test(l.text));
    if (!leaf) { seen.skipped++; return ''; }
    if (built(ed, seedBody) !== seedBody) return 'the note changed with nothing typed';
    EDITS[how]!(ed, leaf, rng(seed));
    const now = leavesOf(ed.state.doc);
    const made = built(ed, seedBody);
    if (made === null) { seen.respelled++; return ''; }
    const out = joinFrontmatter(splitFrontmatter(whole).frontmatter, made);

    if (!now.length) return ''; // nothing left to compare

    // The blocks that are not the ones they were, by what stands before and after them.
    let a = 0; while (a < before.length && a < now.length && before[a]!.sign === now[a]!.sign) a++;
    let b = 0; while (b < before.length - a && b < now.length - a && before[before.length - 1 - b]!.sign === now[now.length - 1 - b]!.sign) b++;
    // Only an empty block came or went: it stands where the lines around it are what they were.
    if (a === before.length && a === now.length) while (a > 0 && !out.startsWith(front + lines.slice(0, ranges[a - 1]![1]).join(note.eol) + (a < ranges.length ? note.eol : ''))) { a--; b++; }
    const inOne = !/Enter|joined/.test(how) && before.length - a - b === 1 && now.length - a - b === 1;
    const till = inOne ? ranges[a]![0] : a ? ranges[a - 1]![1] : 0;
    const from = inOne ? ranges[a]![1] : b ? ranges[before.length - b]![0] : lines.length;
    const text = (l: string[]): string => l.map((x) => x + note.eol).join('');
    const top = front + text(lines.slice(0, till));
    const bottom = lines.slice(from).join(note.eol) + note.tail.replace(/\n/g, note.eol);
    if (!out.startsWith(top) && !(from >= lines.length && out.startsWith(top.slice(0, -note.eol.length)))) return `a line above the edit changed: ${a}+${b} of ${before.length} to ${now.length}, ${JSON.stringify(top)} | ${JSON.stringify(out)}`;
    // Items came or went in a numbered list: the ones below carry the number the editor shows.
    const numbers = (s: string): string => (before.length === now.length && !/joined|Enter|deleted/.test(how) ? s : s.replace(/^((?:[ \t>]|[-*+] )*)\d+(?=[.)] )/gm, '$1N'));
    // Blocks joined across a comment have it below them.
    const filled = (s: string): string => numbers(s).split(/\r?\n/).filter((l) => !/^[\s>]*(?:<!--.*)?$/.test(l)).join('\n');
    const below = numbers(out).endsWith(numbers(bottom)) || (/joined/.test(how) && filled(out).endsWith(filled(bottom)));
    if (!below || out.length < top.length + bottom.length - 40) return 'a line below the edit changed';
    if (/[^\r]\n/.test(out) && note.eol === '\r\n') return 'a line end changed';
    // Between the two, a comment that stands on its own is still there.
    if (!/deleted/.test(how)) for (const l of lines.slice(till, from)) for (const h of /^\s*<!--|^ {2}h\d+$/.test(l) ? l.match(/h\d+/g) ?? [] : []) if (out.split(new RegExp(`${h}(?!\\d)`)).length !== 2) return `${h} in a comment is gone or there twice`;

    const words = (s: string): string => (s.match(SHOWN) ?? []).join(' ');
    let shown = ''; ed.state.doc.descendants((n) => { if (n.isText) shown += n.text; else if (n.isBlock) shown += '\n'; });
    if (words(out) !== words(shown)) return `the words are not the ones shown:\n  shown ${words(shown)}\n  saved ${words(out)}`;

    const doc = ed.state.doc, spelled = ed.storage.markdown.getMarkdown() as string;
    // The next save starts from this one: a word typed somewhere else changes that block's lines only.
    const next = pick(rng(seed + 1), now.filter((l) => places(l).length).concat(now.every((l) => !places(l).length) ? now : [])), first = splitFrontmatter(out).body;
    type(ed, places(next)[0] ?? next.pos + 1, ' AGAIN');
    const [was, then] = [first, built(ed, first) ?? 'respelled'].map((t) => t.split('\n')) as [string[], string[]];
    let p = 0; while (p < was.length && p < then.length && was[p] === then[p]) p++;
    let q = 0; while (q < was.length - p && q < then.length - p && was[was.length - 1 - q] === then[then.length - 1 - q]) q++;
    const own: string[] = next.text.match(SHOWN) ?? [];
    const strange = was.slice(p, was.length - q).filter((l) => l.trim() && !/^(?:<\/?(?:div|details)|\$\$)/.test(l) && !(l.match(SHOWN) ?? []).some((x) => own.includes(x)));
    if (then.join('\n').split('AGAIN').length !== 2 || (strange.length && !/codeBlock/.test(next.sign))) return `the save after it changed other lines: ${JSON.stringify(strange)}`;

    // An item with no text above its list or code: no Markdown loads as that (`- - x` opens as two items).
    let hollow = false; doc.descendants((n) => { if (/Item$/.test(n.type.name) && n.childCount > 1 && !n.firstChild!.childCount) hollow = true; });
    if (hollow) return '';
    // Code told by its indent alone reads as part of a list that comes to stand right above it: its bytes are kept.
    // Two <details> with nothing but their titles left between them read as one line.
    if (note.blocks.some((k) => (k.kind === 'indented' && /deleted|pasted|joined|Enter/.test(how)) || (k.kind === 'details' && /deleted/.test(how)))) return '';
    const again = plain(loadDocument(ed, splitFrontmatter(out).body)), is = plain(doc);
    let at = 0; while (at < again.length && again[at] === is[at]) at++;
    if (again !== is && again !== plain(loadDocument(ed, spelled))) return `it loads as another document:\n  shown ${is.slice(Math.max(0, at - 90), at + 160)}\n  loads ${again.slice(Math.max(0, at - 90), at + 160)}`;
    return '';
  } catch (err) { return `threw ${(err as Error).stack?.split('\n').slice(0, 4).join(' ')}`; } finally { ed.destroy(); }
}

/** The smallest note, by whole blocks, on which the same edit still goes wrong. */
function smallest(note: Note, how: string, target: string, seed: number): Note {
  for (let i = 0; i < note.blocks.length; i++) {
    const less = { ...note, blocks: note.blocks.filter((_, k) => k !== i) };
    if (wrong(less, how, target, seed)) return smallest(less, how, target, seed);
  }
  for (const less of [{ ...note, front: '' }, { ...note, eol: '\n' }]) if ((less.front !== note.front || less.eol !== note.eol) && wrong(less, how, target, seed)) return smallest(less, how, target, seed);
  return note;
}

describe('random notes, one random edit each', () => {
  // In parts, so that none comes near its time limit on a busy machine: the same notes, judged together in the last test.
  const PARTS = 8, failed: string[] = [], kinds = new Map<string, number>();
  let bad = 0, ran = 0;
  for (let part = 0; part < PARTS; part++) it(`notes ${part * CASES / PARTS + 1} to ${(part + 1) * CASES / PARTS}: none goes wrong`, () => {
    if (!part) { seen.skipped = 0; seen.respelled = 0; }
    vi.spyOn(console, 'warn').mockImplementation(() => {}); vi.spyOn(console, 'log').mockImplementation(() => {});
    const was = bad, said = failed.length;
    try {
      for (let seed = FIRST_SEED + part * CASES / PARTS; seed < FIRST_SEED + (part + 1) * CASES / PARTS; seed++) {
        ran++;
        const r = rng(seed), note = makeNote(r), how = pick(r, Object.keys(EDITS));
        const words = layOut(note).leaves.flatMap(([from, to]) => layOut(note).lines.slice(from, to).join(' ').match(/w\d+/g) ?? []);
        const target = pick(r, words);
        const why = wrong(note, how, target, seed);
        if (!why) continue;
        bad++;
        const kind = why.split(':')[0]!; kinds.set(kind, (kinds.get(kind) ?? 0) + 1);
        if (failed.length >= 6) continue;
        const small = smallest(note, how, target, seed), body = small.front.replace(/\n/g, small.eol) + layOut(small).body;
        const ed = open(splitFrontmatter(body).body);
        let out = '';
        try { EDITS[how]!(ed, leavesOf(ed.state.doc).find((l) => new RegExp(`${target}(?!\\d)`).test(l.text))!, rng(seed)); out = String(built(ed, splitFrontmatter(body).body)); } catch (err) { out = String(err); } finally { ed.destroy(); }
        failed.push(`seed ${seed}, ${how} at ${target}: ${wrong(small, how, target, seed)}\n  note  ${JSON.stringify(body)}\n  saved ${JSON.stringify(out)}`);
      }
    } finally { vi.restoreAllMocks(); }
    expect(bad - was, `${bad - was} went wrong\n${failed.slice(said).join('\n')}`).toBe(0);
  }, 60_000);

  it(`${CASES} notes: the lines outside the edited block are the same bytes, and the note saved is the note shown`, () => {
    expect(ran, 'every part ran').toBe(CASES);
    process.stdout.write(`random notes: ${CASES}, not placed ${seen.skipped}, not built ${seen.respelled}\n`);
    expect(seen.respelled, 'nearly every edit can be built').toBeLessThan(CASES * 0.15);
    expect(seen.skipped, 'nearly every note is one the test can judge').toBeLessThan(CASES / 20);
    expect(bad, `${bad} of ${CASES} went wrong (${[...kinds].map(([k, n]) => `${k}: ${n}`).join('; ')})\n${failed.join('\n')}`).toBe(0);
  });
});

describe('a note saved again and again', () => {
  const SAVES = 5;
  /**
   * One letter is typed before each of the next saves of `first`, at the words in turn. What else those
   * saves changed; '' when nothing. `reopened`: the note is opened again each time.
   */
  function drifts(ed: Editor, first: string, at: string[], reopened: boolean): string {
    let file = first, on = ed;
    const typedIn = new Set<string>();
    try {
      for (let n = 1; n <= SAVES; n++) {
        if (reopened) { if (on !== ed) on.destroy(); on = open(file); }
        const word = at[n % at.length]!, own: string[] = leavesOf(on.state.doc).find((l) => l.text.match(SHOWN)?.includes(word))?.text.match(SHOWN) ?? [];
        type(on, after(on, word), 'Z');
        const next = built(on, file) ?? 'respelled';
        let p = 0; while (p < file.length && file[p] === next[p]) p++;
        if (next !== `${file.slice(0, p)}Z${file.slice(p)}`) {
          // The first time, the block typed in may come out in the editor's spelling; after that nothing is left to respell.
          const [was, now] = [file, next].map((t) => t.split('\n')) as [string[], string[]];
          let a = 0; while (a < was.length && was[a] === now[a]) a++;
          let b = 0; while (b < was.length - a && b < now.length - a && was[was.length - 1 - b] === now[now.length - 1 - b]) b++;
          const others = was.slice(a, was.length - b).filter((l) => l.trim() && !(l.match(SHOWN) ?? []).some((w) => own.includes(w)));
          if (typedIn.has(word) || now.length > was.length || others.length) return `save ${n} of ${SAVES}, typing at ${word}, changed more than the letter typed\n  was ${JSON.stringify(was.slice(Math.max(0, a - 2), was.length - b + 1).join('\n'))}\n  now ${JSON.stringify(now.slice(Math.max(0, a - 2), now.length - b + 1).join('\n'))}`;
        }
        typedIn.add(word);
        file = next;
      }
      return '';
    } finally { if (on !== ed) on.destroy(); }
  }
  /** An item with nothing but a list in it: the editor shows it as two lists, see the random notes above. */
  const hollow = (file: string): boolean => /^(?![ \t>]*(?:\*[ \t]*){3,}$)[ \t>]*(?:[-*+]|\d+[.)])[ \t]*(?:\r?\n[ \t>]+)?(?:[-*+]|\d+[.)])[ \t]/m.test(file);
  /** The drift of `body` after `edit` at the block with `target`, while typing goes on there and at a word elsewhere. */
  function drift(body: string, target: string, edit: (ed: Editor, leaf: Leaf) => void, other: (words: string[]) => string, reopened: boolean): string | null {
    const ed = open(body);
    try {
      const leaf = leavesOf(ed.state.doc).find((l) => l.text.match(SHOWN)?.includes(target));
      if (!leaf) return null;
      edit(ed, leaf);
      const first = built(ed, body);
      if (first === null) return null;
      const words = leavesOf(reopened ? loadDocument(ed, first) : ed.state.doc).flatMap((l) => l.text.match(/w\d+/g) ?? []);
      if (!words.length || hollow(first)) return null;
      const why = drifts(ed, first, [other(words), leaf.text.match(SHOWN)!.find((w) => words.includes(w)) ?? words[0]!], reopened);
      return why && `${why}\n  the first save ${JSON.stringify(first)}`;
    } catch (err) { return `threw ${String(err)}`; } finally { ed.destroy(); }
  }
  const report = (failed: string[], ran: number): void => { expect(failed.length, `${failed.length} of ${ran} went wrong\n${failed.slice(0, 200).join('\n')}`).toBe(0); };

  it(`random notes, one random edit, then ${SAVES} saves with a letter typed before each: only the letters come in`, () => {
    const failed: string[] = [];
    let ran = 0;
    for (let seed = FIRST_SEED; seed < FIRST_SEED + CASES / 4; seed++) {
      const r = rng(seed), note = layOut(makeNote(r)), how = pick(r, Object.keys(EDITS));
      const why = drift(note.body, pick(r, note.leaves.flatMap(([from, to]) => note.lines.slice(from, to).join(' ').match(/w\d+/g) ?? [])), (ed, leaf) => EDITS[how]!(ed, leaf, r), (words) => pick(r, words), r() < 0.5);
      if (why !== null) ran++;
      if (why) failed.push(`seed ${seed}, ${how}: ${why}`);
    }
    expect(ran).toBeGreaterThan(CASES / 4 * 0.9);
    report(failed, ran);
  }, 60_000);

  // Left by saves before the fence was longer than what is in it: opened as it is, and it stays as it is.
  it('code that ends too early in the file, typed in', () => {
    const file = '```js\nw1```js\nw4\n```\n```\n\n***\n\nw5\n';
    for (const at of [['w1'], ['w5'], ['w1', 'w5']]) for (const reopened of [false, true]) {
      const ed = open(file);
      try { expect(drifts(ed, file, at, reopened)).toBe(''); } finally { ed.destroy(); }
    }
  });

  it('any block joined with any block above it, then typed in', () => {
    const failed: string[] = [];
    let ran = 0;
    for (const above of SORTS) for (const below of SORTS) {
      const note = noteOf(rng(7), [above, below, 'rule', 'paragraph']), target = /w\d+/.exec(note.blocks[1]!.lines.join(' '))?.[0];
      if (!target) continue;
      const why = drift(layOut(note).body, target, (ed, leaf) => EDITS['joined with the block above']!(ed, leaf, rng(1)), (words) => words.at(-1)!, false);
      if (why !== null) ran++;
      if (why) failed.push(`${below} into ${above}: ${why}`);
    }
    expect(ran).toBeGreaterThan(300);
    report(failed, ran);
  }, 60_000);
});
