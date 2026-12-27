import type { Transaction } from '@tiptap/pm/state';
import type { EditorView } from '@tiptap/pm/view';

/**
 * Write into the open editor for a reason other than the person's own key or press in it: another writer
 * changed the note, dictated words came, a picture was uploaded, a library loaded. The caret stays where the
 * person just put it.
 *
 * The browser moves the caret at a press or an arrow key, and tells of it (`selectionchange`) in a task of
 * its own, later when the page is busy. A write in between that changes the page's elements ends with
 * ProseMirror writing the caret it knew back (updateStateInner: selectionToDOM), and what is typed next lands
 * there (2026-12-26: a click as the connection dropped, and the words went into the title; and the same when
 * another writer changed the note). So the caret is read first, by the same `flush` that `selectionchange`
 * runs (prosemirror-view 1.42, not in its types). Read the editor's state inside `write`, not before.
 *
 * tests/web/editor-outside-write-guard.test.ts holds every write to one of the two: in here, or listed there
 * as the person's own.
 */
export function fromOutside<T>(view: EditorView, write: () => T): T {
  // An editor with no page yet (tiptap stands in for its view) has no caret to read.
  if ('domObserver' in view) (view as unknown as { domObserver: { flush(): void } }).domObserver.flush();
  return write();
}

/** Draw something in the editor again (its decorations): the notes list came, a library loaded. */
export function redraw(view: EditorView, mark: (tr: Transaction) => Transaction): void {
  fromOutside(view, () => view.dispatch(mark(view.state.tr).setMeta('addToHistory', false)));
}
