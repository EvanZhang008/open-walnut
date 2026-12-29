import { Extension, isTextSelection, resolveFocusPosition } from '@tiptap/core';

/**
 * `focus` gives the editor the keyboard at once. Tiptap's own does it in the next frame, and a key pressed
 * before that frame went to the field that was closing or to nothing: the first letters typed after a pick in
 * the Link or task panel were lost, 1 to 4 of them (2026-12-28). Everything else is as in tiptap's
 * (commands/focus.ts, 3.x): the same place, the marks kept, the caret brought into view.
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
        view.focus();
        if (options?.scrollIntoView !== false) tr.scrollIntoView();
        return true;
      },
    };
  },
});
