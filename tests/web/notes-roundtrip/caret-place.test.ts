/**
 * The caret stays beside the same words when a merge or a change from elsewhere replaces the document
 * (web/src/components/notes/caret-place.ts), over the notes editor's own schema and parser.
 */
import './dom-setup';
import { describe, expect, it, vi } from 'vitest';
import { diffArrays } from '../../../web/node_modules/diff';
import { Editor } from '@tiptap/core';
import { buildNotesExtensions } from './editor-harness';
import { showInEditor } from '@/components/notes/editor-merge';
import { placeIn } from '@/components/notes/caret-place';

// The editor's own copy, not the server's.
vi.mock('../../../web/node_modules/diff', async (original) => { const real = await original<typeof import('../../../web/node_modules/diff')>(); return { ...real, diffArrays: vi.fn(real.diffArrays) }; });

/** `before` and `after` as Markdown; `|` in `before` is the caret, and the answer is `after` with it. */
function shown(before: string, after: string): string {
  const editor = new Editor({ element: null as never, extensions: buildNotesExtensions(), content: before } as never);
  let at = -1;
  editor.state.doc.descendants((n, pos) => { if (n.isText && n.text!.includes('|')) at = pos + n.text!.indexOf('|'); });
  editor.commands.deleteRange({ from: at, to: at + 1 });
  editor.commands.setTextSelection(at);
  let reported = 0;
  editor.on('update', () => { reported++; });
  showInEditor(editor, after);
  expect(reported, 'showing it is no edit').toBe(0);
  editor.commands.insertContentAt(editor.state.selection.from, '|');
  const md = editor.storage.markdown.getMarkdown() as string;
  editor.destroy();
  return md;
}

describe('the caret stays beside the same words', () => {
  for (const [what, before, after, want] of [
    ['a paragraph came in above', 'one\n\ntwo\n\nmy sentence|', 'an agent wrote this above\n\none\n\ntwo\n\nmy sentence', 'an agent wrote this above\n\none\n\ntwo\n\nmy sentence|'],
    ['paragraphs came in above and below', 'one\n\nmy sent|ence\n\ntwo', 'above\n\none\n\nmy sentence\n\nbelow\n\ntwo', 'above\n\none\n\nmy sent|ence\n\nbelow\n\ntwo'],
    ['a paragraph above went', 'gone gone\n\none\n\nmy sentence|', 'one\n\nmy sentence', 'one\n\nmy sentence|'],
    ['an item came in above in the same list', '- a\n- mine|', '- new\n- a\n- mine', '- new\n- a\n- mine|'],
    ['words of the same line changed on both sides', 'the plan is good| and cheap', 'our plan is good and very cheap', 'our plan is good| and very cheap'],
    ['the words around it went', 'one\n\ntwo gone| three', 'one\n\ntwo three', 'one\n\ntwo |three'],
    ['at the start of a line', 'one\n\n|two', 'new\n\none\n\ntwo', 'new\n\none\n\n|two'],
    ['its own paragraph went', 'one\n\ngone words|\n\ntwo', 'one\n\ntwo', 'one|\n\ntwo'],
    ['its own paragraph, the first, went', 'gone words|\n\none\n\ntwo', 'one\n\ntwo', '|one\n\ntwo'],
    ['its own item, the first of a list, went', 'text\n\n- gone words|\n- one\n- two', 'text\n\n- one\n- two', 'text\n\n- |one\n- two'],
    ['its own item went', '- one\n- gone words|\n- two', '- one\n- two', '- one|\n- two'],
    ['an item of a list in the list changed, and one above came in', '- a\n  - my| words\n  - b\n- c', '- new\n- a\n  - my words here\n  - b\n- c', '- new\n- a\n  - my| words here\n  - b\n- c'],
    ['its line became a heading', 'one\n\nmy line|', 'one\n\n# my line', 'one\n\n# my line|'],
    ['its line became an item', 'one\n\nmy line|', 'one\n\n- my line', 'one\n\n- my line|'],
    ['its item became a box', 'one\n\n- my line|', 'one\n\n- [ ] my line', 'one\n\n- [ ] my line|'],
    ['its line and the one above changed', 'alpha beta|\n\nmy line\n\nz', 'new words here\n\nalpha beta now\n\nz', 'new words here\n\nalpha beta| now\n\nz'],
    ['blocks changed above and below it', 'one\n\ntwo\n\nmine|\n\nthree\n\nfour', 'one changed\n\ntwo\n\nmine\n\nthree\n\nfour changed', 'one changed\n\ntwo\n\nmine|\n\nthree\n\nfour changed'],
  ] as const) {
    it(what, () => { expect(shown(before, after).trim()).toBe(want); });
  }
});

describe('a long document', () => {
  const editor = new Editor({ element: null as never, extensions: buildNotesExtensions(), content: '' } as never);
  const doc = (blocks: string[]) => { editor.commands.setContent(blocks.join('\n\n')); return editor.state.doc; };
  const many = (n: number) => Array.from({ length: n }, (_, i) => `Paragraph ${i} has some words.`);
  it('is not gone through word by word for a change in one place', () => {
    const [before, after] = [doc(['one', ...many(50), 'last']), doc(['one changed here', ...many(50), 'last'])];
    const words = () => vi.mocked(diffArrays).mock.calls.reduce((n, [a, b]) => n + a.length + b.length, 0);
    vi.mocked(diffArrays).mockClear();
    const place = placeIn(before, after);
    expect(place(before.content.size - 1)).toBe(after.content.size - 1);
    expect(words(), 'a caret in a block that is the same').toBe(0);
    expect(place(2)).toBe(2);
    expect(words(), 'one in the block that changed').toBeGreaterThan(0);
    expect(words(), 'and only that block').toBeLessThan(20);
  });
});

describe('the caret the browser moved, and has not told of yet', () => {
  it('a change from another writer keeps it where the person just put it', () => {
    const editor = new Editor({ element: null as never, extensions: buildNotesExtensions(), content: 'first\n\nlast' } as never);
    editor.commands.setTextSelection(1);
    // The page of an editor on screen: its observer, asked, reads where the browser has the caret.
    const observer = { flush: () => { editor.commands.setTextSelection(editor.state.doc.content.size - 1); } };
    const view = new Proxy({ domObserver: observer }, { get: (own, key) => (key === 'domObserver' ? own.domObserver : (Object.getOwnPropertyDescriptor(Editor.prototype, 'view')!.get!.call(editor) as Record<PropertyKey, unknown>)[key]) });
    Object.defineProperty(editor, 'view', { get: () => view });
    showInEditor(editor, 'first\n\nan agent wrote this\n\nlast');
    editor.commands.insertContentAt(editor.state.selection.from, '|');
    expect(editor.storage.markdown.getMarkdown()).toBe('first\n\nan agent wrote this\n\nlast|');
    editor.destroy();
  });
});
