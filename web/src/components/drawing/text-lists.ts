/**
 * Lists in a text box on the canvas: Enter on a line that starts with "- ", "* ", "• ", "1. " or
 * "1) " starts the next line with the same indent and the next marker ("2. " after "1. "), and
 * the numbered items below it at that indent count on from there ("1. a|\n2. b" + Enter gives
 * "1. a\n2. \n3. b"); Enter on an item with nothing after its marker ends the list (the marker
 * goes). Tab and Shift+Tab, the editor's own, indent and outdent the line, so a sub-list is Tab
 * after Enter.
 *
 * The editor's text box is a plain textarea (`textarea.excalidraw-wysiwyg`) with no list support
 * and no prop for one, so the Enter is caught in the capture phase on the canvas box, before the
 * textarea's own handler, and the change goes in as typing (so Cmd+Z in the box steps back over
 * it), else the way the editor's own Tab does: the new value, then an `input` event.
 *
 * A list item too long for its box wraps under its own text, not under its marker: the editor's
 * wrapText asks `wrapListLine` here for each line it wraps (one edited line in each build of the
 * pinned editor, made by web/excalidraw-list-wrap.ts, which stops the build when an upgrade no
 * longer has that line).
 */

const ITEM = /^(\s*)(?:([-*•])|(\d{1,4})([.)]))[ \t]+(.*)$/;
/** A line's list marker with the space after it ("  - ", "12. "), and the rest. */
const MARKER = /^(\s*(?:[-*•]|\d{1,4}[.)])[ \t]+)(.*)$/;

export interface ListEdit {
  /** The text from `from` to `to` becomes `text`; then the whole is `value`, the caret at `caret`. */
  from: number;
  to: number;
  text: string;
  value: string;
  caret: number;
}

/**
 * The numbered items after `start` (the first character of a line), at `indent` and with `delim`,
 * renumbered from `next` on; deeper lines (a sub-list) are passed over, and the first line at the
 * indent or shallower that is not such an item ends it. Returns the run's new text and where the
 * last line whose number changed ends in the old text, from `start` (0 when none changed).
 */
function renumberFrom(value: string, start: number, indent: string, delim: string, next: number): { text: string; oldEnd: number } {
  const lines = value.slice(start).split('\n');
  const out: string[] = [];
  let n = next;
  let pos = 0;
  let oldEnd = 0;
  for (const line of lines) {
    const m = ITEM.exec(line);
    const lead = /^\s*/.exec(line)![0];
    let kept = line;
    if (m && m[3] && m[1] === indent && m[4] === delim) {
      kept = `${indent}${n}${delim}${line.slice(indent.length + m[3].length + 1)}`;
      if (kept !== line) oldEnd = pos + line.length;
      n++;
    } else if (!(line.trim() && lead.length > indent.length)) {
      break;
    }
    out.push(kept);
    pos += line.length + 1;
  }
  return { text: out.join('\n'), oldEnd };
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
  let to = caret;
  let text = insert;
  if (!bullet && nextBreak !== -1) {
    // The items below count on after the new one. The edit reaches the last line it renumbers,
    // so it stays one typing step.
    const tailStart = lineEnd + 1;
    const again = renumberFrom(value, tailStart, indent, delim, Number(num) + 2);
    if (again.oldEnd) {
      // The run's new text up to the same line: as many lines as the old text up to oldEnd.
      const lineCount = value.slice(tailStart, tailStart + again.oldEnd).split('\n').length;
      to = tailStart + again.oldEnd;
      text = insert + value.slice(caret, tailStart) + again.text.split('\n').slice(0, lineCount).join('\n');
    }
  }
  return { from: caret, to, text, value: value.slice(0, caret) + text + value.slice(to), caret: caret + insert.length };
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
    if (!typed || box.value !== edit.value) {
      box.value = edit.value;
      box.dispatchEvent(new Event('input'));
    }
    // After a renumber the typed text runs past the new item: the caret goes back to it.
    box.setSelectionRange(edit.caret, edit.caret);
  };
  host.addEventListener('keydown', onKey, true);
  return () => host.removeEventListener('keydown', onKey, true);
}

type LineWrap = (line: string, font: string, maxWidth: number) => string[];
type LineWidth = (line: string, font: string) => number;

/**
 * One line the editor wraps (its own `wrapLine`): a list item wraps under its text, the marker
 * hanging out to the left. Not a list item, or a marker that takes most of the box: as the
 * editor would.
 */
export function wrapListLine(line: string, font: string, maxWidth: number, wrapLine: LineWrap, lineWidth: LineWidth): string[] {
  const m = MARKER.exec(line);
  if (!m || !m[2]) return wrapLine(line, font, maxWidth);
  const [, marker, rest] = m;
  const hang = lineWidth(marker, font);
  const space = lineWidth(' ', font);
  if (!(space > 0) || hang > maxWidth / 2) return wrapLine(line, font, maxWidth);
  const pad = ' '.repeat(Math.round(hang / space));
  const parts = wrapLine(rest, font, maxWidth - lineWidth(pad, font));
  return parts.map((part, i) => (i === 0 ? marker + part : pad + part));
}

/** The name the patched editor reads its line wrap from (the patch names it too). */
export const WRAP_HOOK = '__walnutWrapLine';

/** Lets the editor's wrapText wrap list items under their text (once per page). */
export function installListWrap(): void {
  (globalThis as Record<string, unknown>)[WRAP_HOOK] = wrapListLine;
}
