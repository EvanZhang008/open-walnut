/**
 * Another writer's version of the open note goes in as the smallest changes that make it
 * (web/src/components/notes/outside-steps.ts), over the notes editor's own schema and parser: what the
 * person typed stays, and Ctrl+Z takes back only what they typed.
 */
import './dom-setup';
import { describe, expect, it } from 'vitest';
import { EditorState, TextSelection, type Transaction } from '@tiptap/pm/state';
import { history, redo, undo, undoDepth } from '@tiptap/pm/history';
import { Editor } from '@tiptap/core';
import { buildNotesExtensions, createNotesMarkdownHarness } from './editor-harness';
import { outsideSteps } from '@/components/notes/outside-steps';
import { replaceDocument } from '@/components/notes/editor-merge';
import { wikiLinkAt } from '@/components/notes/wiki-link/WikiLinkExtension';
import { tagAt } from '@/components/notes/extensions/tag-trigger';
import { slashAt } from '@/components/notes/slash-commands/SlashCommandExtension';
import { slowerBy } from '../../helpers/wall-clock-cures';

const h = createNotesMarkdownHarness();
const open = (md: string) => EditorState.create({ doc: h.mdToDoc(md), plugins: [history({ newGroupDelay: 0 })] });
const md = (s: EditorState) => h.docToMd(s.doc);
/** The position right after `word`. */
const after = (s: EditorState, word: string): number => {
  let at = -1;
  s.doc.descendants((n, pos) => { if (n.isText && n.text!.includes(word)) at = pos + n.text!.indexOf(word) + word.length; });
  expect(at, `"${word}" is in the document`).toBeGreaterThan(-1);
  return at;
};
const type = (s: EditorState, word: string, text: string) => s.apply(s.tr.insertText(text, after(s, word)));
const outside = (s: EditorState, text: string) => {
  const tr = outsideSteps(s, h.mdToDoc(text));
  expect(tr, 'small changes were found').not.toBeNull();
  return s.apply(tr!.setMeta('addToHistory', false));
};
const undone = (s: EditorState) => { let next = s; undo(s, (tr: Transaction) => { next = s.apply(tr); }); return next; };

describe('what another writer changed goes in beside what the person typed', () => {
  it('a space at the end of the line stays, so the next word is its own', () => {
    let s = type(open('one\n\nmy line'), 'my line', ' ');
    s = outside(s, 'one changed\n\nmy line');
    s = s.apply(s.tr.insertText('next', after(s, 'my line ')));
    expect(md(s)).toBe('one changed\n\nmy line next');
  });
  it('and when words were added behind it on the same line', () => {
    let s = type(open('my line'), 'my line', ' ');
    s = outside(s, 'my line of theirs');
    expect(s.doc.textContent.replace(/ +/g, ' ')).toBe('my line of theirs');
  });
  it('an empty line just made stays where it is', () => {
    let s = open('one\n\ntwo');
    const end = s.doc.child(0).nodeSize;
    s = s.apply(s.tr.insert(end, s.schema.nodes.paragraph!.create()));
    s = outside(s, 'zero\n\none\n\ntwo changed');
    expect(s.doc.childCount).toBe(4);
    expect(s.doc.child(2).content.size).toBe(0);
  });
  for (const [what, start, theirs, both, left] of [
    ['a line above', 'one\n\nmine', 'one changed\n\nmine', 'one changed\n\nmine typed', 'one changed\n\nmine'],
    ['a new line above', 'one\n\nmine', 'new\n\none\n\nmine', 'new\n\none\n\nmine typed', 'new\n\none\n\nmine'],
    ['the same line', 'the plan is mine', 'our plan is mine', 'our plan is mine typed', 'our plan is mine'],
    ['a list', '- a\n- mine\n- c', '- new\n- a\n- mine\n- c changed', '- new\n- a\n- mine typed\n- c changed', '- new\n- a\n- mine\n- c changed'],
    ['a box above ticked', '- [ ] a\n- [ ] mine', '- [x] a\n- [ ] mine', '- [x] a\n- [ ] mine typed', '- [x] a\n- [ ] mine'],
    ['a table cell', '| a | b |\n| --- | --- |\n| mine | c |', '| a | b |\n| --- | --- |\n| mine | c changed |', '| a | b |\n| --- | --- |\n| mine typed | c changed |', '| a | b |\n| --- | --- |\n| mine | c changed |'],
  ] as const) {
    it(`Ctrl+Z takes back what was typed, never their change: ${what}`, () => {
      let s = type(open(start), 'mine', ' typed');
      s = outside(s, both);
      expect(md(s).trim()).toBe(both);
      s = undone(s);
      expect(md(s).trim()).toBe(left);
      expect(undoDepth(s)).toBe(0);
      expect(theirs).toBe(left);
    });
  }
});

/** Repeatable: a failure names its seed. */
const dice = (seed: number) => () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
const BLOCKS = [
  'plain words in a line', '# A heading', '- a\n- b\n- c', '1. first\n2. second', '- [ ] box one\n- [x] box two', '> quoted words',
  '```js\nlet  a = 1\n\nb()\n```', '| a | b |\n| --- | --- |\n| c | d |', '**bold** and *slanted* and `code` words', '\u4eca\u5929\u5f00\u4f1a\u8ba8\u8bba\u8ba1\u5212',
  '| e | f |\n| --- | --- |\n| g |  |', '| i |  |\n| --- | --- |\n|  | j |', '- [ ] ', '- full\n- ', '**all bold words** and `a code run`', '[two](u) [links](u)', '![a picture](p.png)', '> [!note] Words\n> inside',
  '---', 'a [link](https://example.com) here', '- outer\n  - inner one\n  - inner two', '![[some note]]', 'twin', 'twin',
];
describe('any two versions of a note', () => {
  it('the small changes make the other version, and undo gives back all but what was typed', () => {
    let whole = 0;
    let lost = 0;
    const runs = Number(process.env.FUZZ_RUNS ?? 250);
    for (let seed = 1; seed <= runs; seed++) {
      const r = dice(seed * 7919);
      const pick = <T,>(l: readonly T[]) => l[Math.floor(r() * l.length)]!;
      const blocks = Array.from({ length: 1 + Math.floor(r() * 7) }, () => pick(BLOCKS));
      const other = [...blocks];
      for (let k = 0; k < 1 + r() * 3; k++) {
        const at = Math.floor(r() * (other.length + 1));
        const what = r();
        if (what < 0.35) other.splice(at, 0, pick(BLOCKS));
        else if (what < 0.55 && other.length > 1) other.splice(Math.min(at, other.length - 1), 1);
        else if (at < other.length) other[at] = what < 0.65 ? other[at]!.replace(/(\w+)(?=\W*$)/, '$1 more') : what < 0.75 ? other[at]!.replace(/(one|a|words)/, 'changed') : what < 0.85 ? other[at]!.replace(/(\w+)(?=\W*$)/, '') : what < 0.9 ? other[at]!.replace(/\|  \|/, '| filled |') : what < 0.95 ? other[at]!.replace(/\| \w \|/, '|  |') : /^( *)- .*\n/.test(other[at]!) ? (r() < 0.5 ? other[at]!.replace(/\n- (?!.*\n- )/, '\n  - ') : other[at]!.replace(/\n {2}- /, '\n- ')) : other[at]!.includes('\n') ? other[at]! : `# ${other[at]}`;
      }
      const typed = 'zz';
      // The person types into a paragraph of its own that both versions have.
      const [mine, theirs] = [[...blocks, 'my own'], [...other, 'my own']].map((l) => l.join('\n\n')) as [string, string];
      let s = type(open(mine), 'my own', typed);
      const goal = h.mdToDoc(theirs.replace(/my own$/, `my own${typed}`));
      const tr = outsideSteps(s, goal);
      if (!tr) { whole++; continue; }
      s = s.apply(tr.setMeta('addToHistory', false));
      s.doc.check();
      const name = `seed ${seed}: ${JSON.stringify([mine, theirs])}`;
      expect(md(s), name).toBe(h.docToMd(goal));
      s = undone(s);
      if (md(s) !== h.docToMd(h.mdToDoc(theirs))) { lost++; if (lost < 4) console.log(name, JSON.stringify(md(s))); }
    }
    expect({ whole, lost }).toEqual({ whole: 0, lost: 0 });
  });
});

describe('what is easy to take for nothing', () => {
  for (const [what, before, theirs] of [
    ['an empty cell filled', '| a | b |\n| --- | --- |\n|  | d |', '| a | b |\n| --- | --- |\n| c | d |'],
    ['a cell emptied', '| a | b |\n| --- | --- |\n| c | d |', '| a | b |\n| --- | --- |\n|  | d |'],
    ['a column filled in', '| task | done |\n| --- | --- |\n| todo |  |\n| call |  |', '| task | done |\n| --- | --- |\n| todo | yes |\n| call |  |'],
    ['bold over one more word', '**bold**', '**bold more**'],
    ['one code run made two', '`a b`', '`a` `b`'],
    ['two links made one', '[a](u) [b](u)', '[a b](u)'],
    ['a picture given a link', '![i](p.png)', '[![i](p.png)](u)'],
    ['words in an empty item', '- one\n- ', '- one\n- two'],
    ['an item made empty', '- one\n- two', '- one\n- '],
    ['words in an empty note', '', 'words'],
    ['a note made empty', 'words\n\nmore', ''],
    ['a heading of a line', 'my line', '# my line'],
    ['an item indented', '- a\n  - b\n- c', '- a\n  - b\n  - c'],
    ['an item outdented', '- a\n  - b\n    - c\n    - d', '- a\n  - b\n    - c\n  - d'],
    ['a box indented', '- [ ] a\n  - [ ] b\n- [ ] c', '- [ ] a\n  - [ ] b\n  - [ ] c'],
    ['a quote in a quote made longer', '> > a\n>\n> b', '> > a\n> >\n> > b'],
  ] as const) {
    it(what, () => {
      const s = outside(open(before), theirs);
      expect(md(s)).toBe(h.docToMd(h.mdToDoc(theirs)));
      expect(s.doc.childCount).toBe(h.mdToDoc(theirs).childCount);
    });
  }
  it('a note written anew line by line is quick: ten times the lines never take the square of that', async () => {
    const lines = (word: string, n: number) => Array.from({ length: n }, (_, i) => `${word} ${i} has some words of its own`).join('\n\n');
    const anew = (n: number) => {
      const s = open(lines('line', n));
      const next = h.mdToDoc(lines('other', n + 1));
      return () => outsideSteps(s, next);
    };
    // About 5 times on 2026-12-28; compared line by line to the end, without the module's limit, about 65.
    expect(await slowerBy(anew(300), anew(3_000))).toBeLessThan(20);
  });
});

describe('in the open editor', () => {
  const editing = (content: string) => new Editor({ element: null as never, extensions: buildNotesExtensions(), content } as never);
  const at = (e: Editor, word: string) => after(e.state, word);
  const says = (e: Editor) => (e.storage.markdown.getMarkdown() as string).trim();

  it('no save is asked for, and Ctrl+Z takes back what was typed, then nothing of theirs', () => {
    const e = editing('one\n\nmine');
    e.registerPlugin(history()); // an editor not on a page has no plugins
    let told = 0;
    e.commands.insertContentAt(at(e, 'mine'), ' typed');
    e.on('update', () => { told++; });
    replaceDocument(e, 'one changed\n\nnew\n\nmine typed');
    expect(told).toBe(0);
    undo(e.state, e.view.dispatch);
    expect(says(e)).toBe('one changed\n\nnew\n\nmine');
    undo(e.state, e.view.dispatch);
    expect(says(e)).toBe('one changed\n\nnew\n\nmine');
    redo(e.state, e.view.dispatch);
    expect(says(e)).toBe('one changed\n\nnew\n\nmine typed');
    e.destroy();
  });

  it.each([['above', 'one changed\n\nmy line'], ['in the same line', 'one\n\nmy own line']])('the space just typed stays under the caret, a change %s', (_where, theirs) => {
    const e = editing('one\n\nmy line');
    e.commands.setTextSelection(at(e, 'line'));
    e.view.dispatch(e.state.tr.insertText(' '));
    replaceDocument(e, theirs);
    e.view.dispatch(e.state.tr.insertText('next'));
    expect(says(e)).toBe(`${theirs} next`);
    e.destroy();
  });

  it('a selection made backwards stays so', () => {
    const e = editing('one\n\npick these words');
    e.view.dispatch(e.state.tr.setSelection(TextSelection.create(e.state.doc, at(e, 'these'), at(e, 'pick'))));
    replaceDocument(e, 'one changed\n\npick these words');
    const { anchor, head } = e.state.selection;
    expect([anchor, head]).toEqual([at(e, 'these'), at(e, 'pick')]);
    e.destroy();
  });

  it.each([
    ['[[', '[[some', wikiLinkAt],
    ['#', '#topi', tagAt],
    ['/', '/head', slashAt],
  ] as const)('what a pick from the %s list takes out is the word typed, wherever a change moved it', (_list, word, found) => {
    const e = editing('one\n\n#tag mine\n\nnext line');
    e.commands.setTextSelection(at(e, 'mine'));
    e.view.dispatch(e.state.tr.insertText(` ${word}`));
    const taken = () => { const s = found(e.state); return s && e.state.doc.textBetween(s.range.from, s.range.to); };
    expect(taken()).toBe(word);
    replaceDocument(e, `one was made much longer\n\n#tag mine ${word}\n\nnext line`);
    expect(taken()).toBe(word);
    e.destroy();
  });
});
