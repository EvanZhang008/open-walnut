/**
 * Lists in a text box on the canvas: Enter on a line that starts with "- ", "* ", "• ", "1. " or
 * "1) " starts the next line with the same indent and the next marker ("2. " after "1. "); Enter
 * on an item with nothing after its marker ends the list (the marker goes). Tab and Shift+Tab, the
 * editor's own, indent and outdent the line, so a sub-list is Tab after Enter.
 *
 * The editor's text box is a plain textarea (`textarea.excalidraw-wysiwyg`) with no list support
 * and no prop for one, so the Enter is caught in the capture phase on the canvas box, before the
 * textarea's own handler, and the change goes in as typing (so Cmd+Z in the box steps back over
 * it), else the way the editor's own Tab does: the new value, then an `input` event.
 */

const ITEM = /^(\s*)(?:([-*•])|(\d{1,4})([.)]))[ \t]+(.*)$/;

export interface ListEdit {
  /** The text from `from` to `to` becomes `text`; then the whole is `value`, the caret at `caret`. */
  from: number;
  to: number;
  text: string;
  value: string;
  caret: number;
}

/** What Enter does at `caret` in `value`, or null when it is a plain new line. */
export function continueList(value: string, caret: number): ListEdit | null {
  const lineStart = value.lastIndexOf('\n', caret - 1) + 1;
  const nextBreak = value.indexOf('\n', caret);
  const lineEnd = nextBreak === -1 ? value.length : nextBreak;
  const line = value.slice(lineStart, lineEnd);
  const m = ITEM.exec(line);
  if (!m) return null;
  const [, indent, bullet, num, delim, rest] = m;
  const markerEnd = lineStart + line.length - rest.length;
  // The caret inside the marker itself: an ordinary new line.
  if (caret < markerEnd) return null;
  if (!rest.trim()) {
    // An empty item: the list ends here, the line is left empty.
    return { from: lineStart, to: lineEnd, text: '', value: value.slice(0, lineStart) + value.slice(lineEnd), caret: lineStart };
  }
  const marker = bullet ? `${bullet} ` : `${Number(num) + 1}${delim} `;
  const insert = `\n${indent}${marker}`;
  return { from: caret, to: caret, text: insert, value: value.slice(0, caret) + insert + value.slice(caret), caret: caret + insert.length };
}

/** Catches Enter in the editor's text boxes under `host`; returns the remover. */
export function attachListContinuation(host: HTMLElement): () => void {
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== 'Enter' || e.shiftKey || e.altKey || e.metaKey || e.ctrlKey || e.isComposing || e.keyCode === 229) return;
    const box = e.target;
    if (!(box instanceof HTMLTextAreaElement) || !box.classList.contains('excalidraw-wysiwyg')) return;
    if (box.selectionStart !== box.selectionEnd) return;
    const edit = continueList(box.value, box.selectionStart);
    if (!edit) return;
    e.preventDefault();
    // As typing, so the box's own undo steps back over it; it fires the input the editor reads.
    box.setSelectionRange(edit.from, edit.to);
    const typed = edit.text ? document.execCommand('insertText', false, edit.text) : document.execCommand('delete', false);
    if (typed && box.value === edit.value) return;
    box.value = edit.value;
    box.selectionStart = edit.caret;
    box.selectionEnd = edit.caret;
    box.dispatchEvent(new Event('input'));
  };
  host.addEventListener('keydown', onKey, true);
  return () => host.removeEventListener('keydown', onKey, true);
}
