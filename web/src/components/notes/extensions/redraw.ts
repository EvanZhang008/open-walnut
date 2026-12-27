import type { Transaction } from '@tiptap/pm/state';
import type { EditorView } from '@tiptap/pm/view';

/**
 * Draw something in the editor again (its decorations) for a reason from outside: the notes list came, a
 * library loaded. The caret stays where the person just put it.
 *
 * The browser moves the caret at a press or an arrow key, and tells of it (`selectionchange`) in a task of
 * its own, later when the page is busy. A redraw in between that changes the page's elements ends with
 * ProseMirror writing the caret it knew back (updateStateInner: selectionToDOM), and what is typed next lands
 * there (2026-12-26: a click as the connection dropped, and the words went into the title). So the caret is
 * read first, by the same `flush` that `selectionchange` runs.
 */
export function redraw(view: EditorView, mark: (tr: Transaction) => Transaction): void {
  (view as unknown as { domObserver: { flush(): void } }).domObserver.flush();
  view.dispatch(mark(view.state.tr).setMeta('addToHistory', false));
}
