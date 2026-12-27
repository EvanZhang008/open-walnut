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
