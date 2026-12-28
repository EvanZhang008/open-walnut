import type { Editor } from '@tiptap/core';
import { Plugin, type EditorState, type PluginKey, type Transaction } from '@tiptap/pm/state';
import { placeIn } from '../caret-place';
import { fromOutside } from './outside-write';

/**
 * Hand on what a trigger plugin ([[, / or #) found, only when it differs from what was handed on last
 * (`closed` at the start).
 *
 * The page draws a list from it, a draw gives the editor its options anew, and that is one more update of the
 * plugin (tiptap's useEditor: setOptions, updateState). Told of the same find in a new object each time, the
 * page never came to rest while a list was open: it drew without end, Enter in the list picked nothing with
 * six pages open, and Escape closed a list that the next round opened again (2026-12-27).
 */
export function tellOnChange<S extends { phase: string }>(tell: (state: S) => void): (state: S) => void {
  let last = JSON.stringify({ phase: 'closed' });
  return (state) => {
    const now = JSON.stringify(state);
    if (now === last) return;
    last = now;
    tell(state);
  };
}

type Open = { phase: string; range: { from: number; to: number } };
/** Where the trigger is whose list he closed, null for none. */
type Closed = number | null;

/** From `at` to the end of its line; '' when it is in no line. */
function lineFrom(state: EditorState, at: number): string {
  const { parent, parentOffset } = state.doc.resolve(at);
  return parent.isTextblock ? parent.textBetween(parentOffset, parent.content.size, undefined, '\ufffc') : '';
}

/**
 * The plugin of a trigger: `find` reads what is open at the caret, and the page is told of it (tellOnChange).
 *
 * A list he closed (`closedHere`) stays closed at that place until he types there again. The page alone knew of
 * it before: another writer's change moved the place, or the caret went away and came back, and the plugin
 * told of the same words as a new find, so the list he had closed was open again (2026-12-28).
 */
export function triggerPlugin<S extends Open>(key: PluginKey<Closed>, mark: string, find: (state: EditorState) => S | null, onStateChange: (state: S | { phase: 'closed' }) => void): Plugin<Closed> {
  const tell = tellOnChange(onStateChange);
  return new Plugin<Closed>({
    key,
    state: {
      init: () => null,
      apply(tr, closed, before, now) {
        if (tr.getMeta(key)) return find(now)?.range.from ?? null;
        return closed === null || !tr.docChanged ? closed : stillClosed(tr, closed, before, now);
      },
    },
    view: () => ({
      update({ state }) {
        const open = find(state);
        tell(open && open.range.from !== key.getState(state) ? open : { phase: 'closed' });
      },
      destroy() { tell({ phase: 'closed' }); },
    }),
  });

  function stillClosed(tr: Transaction, closed: number, before: EditorState, now: EditorState): Closed {
    const mapped = tr.mapping.mapResult(closed, 1);
    // A document put in place of another (another writer's change) maps to nothing: the same words are looked for.
    const at = mapped.deletedAfter ? placeIn(before.doc, now.doc)(closed) : mapped.pos;
    const [was, is] = [lineFrom(before, closed), lineFrom(now, at)];
    if (!is.startsWith(mark)) return null;
    // He typed there: the line is another one, and the caret is further in it.
    const typed = was !== is && find(now)?.range.from === at && now.selection.from - at > before.selection.from - closed;
    return typed ? null : at;
  }
}

/** He closed the list of this trigger: it stays closed at this place until he types there again. */
export function closedHere(editor: Editor, key: PluginKey<Closed>): void {
  fromOutside(editor.view, () => editor.view.dispatch(editor.state.tr.setMeta(key, true)));
}
