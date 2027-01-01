/**
 * Whether somebody put the caret of a box where it stands. An engine has the caret of a box that was just drawn with words in
 * it at their start, focused from code or not: words that arrive there by voice go behind what stands, and only a caret that a
 * person put at the start is one to follow. One listener for the page, so every box that takes a dictation reads the same.
 */
const put = new WeakSet<object>();
/** Somebody pressed or typed in `box`. */
export const noteCaretPut = (box: unknown): void => { if (box && typeof box === 'object') put.add(box); };
if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
  for (const on of ['pointerdown', 'keydown', 'input']) document.addEventListener(on, (e) => noteCaretPut(e.target), { capture: true, passive: true });
}

/** The caret of `box` as new words find it; null: read none, they go to the end. */
export function caretOf(box: { selectionStart: number | null; selectionEnd: number | null } | null | undefined): { from: number; to: number } | null {
  if (!box || box.selectionStart === null || box.selectionEnd === null) return null;
  return box.selectionEnd === 0 && !put.has(box) ? null : { from: box.selectionStart, to: box.selectionEnd };
}
