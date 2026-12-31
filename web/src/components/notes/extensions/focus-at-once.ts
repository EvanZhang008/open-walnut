import { Extension, isTextSelection, resolveFocusPosition } from '@tiptap/core';

/** On a command's transaction: the editor takes the focus once the transaction is in. */
const TAKES_FOCUS = 'focusAtOnce';

/**
 * `focus` gives the editor the keyboard at once. Tiptap's own does it in the next frame, and a key pressed
 * before that frame went to the field that was closing or to nothing: the first letters typed after a pick in
 * the Link or task panel were lost, 1 to 4 of them (2026-12-28). Everything else is as in tiptap's
 * (commands/focus.ts, 3.x): the same place, the marks kept, the caret brought into view.
 *
 * At once is right after the command's transaction, in the same call, never inside the command. The focus
 * event dispatches a transaction of its own (tiptap's focusEvents), and the first one of an editor whose note
 * ends in anything but a paragraph adds the empty line at the end (StarterKit's TrailingNode). Inside the
 * command that changed the document under the command's own transaction, which then failed with "Applying a
 * mismatched transaction" and took the page down (2026-12-31).
 */
export const FocusAtOnce = Extension.create({
  name: 'focusAtOnce',
  addCommands() {
    return {
      focus: (position = null, options = {}) => ({ editor, view, tr, dispatch }) => {
        if (position === false || (position === null && view.hasFocus())) return true;
        if (!dispatch) return true;
        if (position !== null || isTextSelection(editor.state.selection)) {
          const place = resolveFocusPosition(tr.doc, position) ?? editor.state.selection;
          if (!editor.state.selection.eq(place)) tr.setSelection(place);
          else if (tr.storedMarks) tr.setStoredMarks(tr.storedMarks);
        }
        tr.setMeta(TAKES_FOCUS, { scroll: options?.scrollIntoView !== false });
        return true;
      },
    };
  },
  dispatchTransaction({ transaction, next }) {
    next(transaction);
    const { view, isDestroyed } = this.editor;
    const taken = transaction.getMeta(TAKES_FOCUS) as { scroll: boolean } | undefined;
    if (!taken || isDestroyed) return;
    view.focus();
    // After the focus: ProseMirror brings the caret into view only while the page's selection is in the editor.
    if (taken.scroll) next(view.state.tr.scrollIntoView());
  },
});
