/**
 * The caret stays beside the same words when a merge or a change from elsewhere replaces the document
 * (web/src/components/notes/caret-place.ts), over the notes editor's own schema and parser.
 */
import './dom-setup';
import { describe, expect, it } from 'vitest';
import { Editor } from '@tiptap/core';
import { buildNotesExtensions } from './editor-harness';
import { showInEditor } from '@/components/notes/editor-merge';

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
  ] as const) {
    it(what, () => { expect(shown(before, after).trim()).toBe(want); });
  }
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
