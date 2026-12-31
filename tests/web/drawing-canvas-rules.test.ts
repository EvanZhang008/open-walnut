import { describe, expect, it } from 'vitest';
import { continueList, wrapListLine } from '../../web/src/components/drawing/text-lists';
import { stylePanelWanted } from '../../web/src/components/drawing/style-panel';
import { drawingToOpen, parseView, viewText } from '../../web/src/components/drawing/drawing-open-rule';

/** Enter at the end of `value` (or at the `|` in it). */
function enter(text: string) {
  const caret = text.includes('|') ? text.indexOf('|') : text.length;
  const value = text.replace('|', '');
  const edit = continueList(value, caret);
  return edit && `${edit.value.slice(0, edit.caret)}|${edit.value.slice(edit.caret)}`;
}

describe('lists in a canvas text box', () => {
  it('continues a bullet with its indent', () => {
    expect(enter('- abc abc')).toBe('- abc abc\n- |');
    expect(enter('- abc abc\n    - abc abc')).toBe('- abc abc\n    - abc abc\n    - |');
    expect(enter('   * one')).toBe('   * one\n   * |');
    expect(enter('• dot')).toBe('• dot\n• |');
  });

  it('counts a numbered list on', () => {
    expect(enter('1. Water the bed of the red tulip')).toBe('1. Water the bed of the red tulip\n2. |');
    expect(enter('Seed list\n\n9) peas')).toBe('Seed list\n\n9) peas\n10) |');
  });

  it('ends the list on an empty item', () => {
    expect(enter('1. a\n2. ')).toBe('1. a\n|');
    expect(enter('- a\n    - ')).toBe('- a\n|');
  });

  it('splits an item at the caret, keeping what follows on the new item', () => {
    expect(enter('- abc| def')).toBe('- abc\n- | def');
    expect(enter('1. one|\n2. two')).toBe('1. one\n2. |\n3. two');
  });

  // Pressing Enter inside a numbered list ("1.", "2.") starts the next line with the next number, so the items below count on.
  it('counts the items below on when one goes in between', () => {
    expect(enter('1. a|\n2. b\n3. c')).toBe('1. a\n2. |\n3. b\n4. c');
    // Their sub-lists are passed over; a line back at the list's indent that is no item ends it.
    expect(enter('1. a|\n2. b\n    - sub\n3. c\nafter\n4. other')).toBe('1. a\n2. |\n3. b\n    - sub\n4. c\nafter\n4. other');
    // Another indent or another delimiter is another list; an empty line ends this one.
    expect(enter('1. a|\n    2. deep\n2) other')).toBe('1. a\n2. |\n    2. deep\n2) other');
    expect(enter('1. a|\n\n2. b')).toBe('1. a\n2. |\n\n2. b');
    // A number that grows a digit, and an item split at the caret.
    expect(enter('8. h\n9. i|\n10. j\n11. k')).toBe('8. h\n9. i\n10. |\n11. j\n12. k');
    expect(enter('1. on|e\n2. two')).toBe('1. on\n2. |e\n3. two');
  });

  it('puts the renumber in the same one edit as the new item', () => {
    const value = '1. a\n2. b\n3. c\ntail';
    const edit = continueList(value, 4)!;
    expect(value.slice(0, edit.from) + edit.text + value.slice(edit.to)).toBe(edit.value);
    expect(edit.value).toBe('1. a\n2. \n3. b\n4. c\ntail');
    expect(value.slice(edit.to)).toBe('\ntail');
  });

  it('leaves a plain line, a marker with no space, or a caret in the marker alone', () => {
    expect(enter('plain text')).toBeNull();
    expect(enter('-dash')).toBeNull();
    expect(enter('2024. was a year')).not.toBeNull();
    expect(enter('|- item')).toBeNull();
    expect(enter('12345. too long a number')).toBeNull();
  });
});

describe('a list item wraps under its own text', () => {
  // One unit per character; the editor's wrapLine stood in for by a word wrap at that width.
  const width = (line: string) => line.length;
  const wrapLine = (line: string, _font: string, max: number) => {
    const out: string[] = [];
    let cur = '';
    for (const word of line.split(' ')) {
      const next = cur ? `${cur} ${word}` : word;
      if (next.length > max && cur) { out.push(cur); cur = word; } else cur = next;
    }
    return [...out, cur];
  };
  const wrap = (line: string, max: number) => wrapListLine(line, '16px x', max, wrapLine, width);

  it('hangs the lines after the first under the text, past the marker', () => {
    expect(wrap('- one two three four', 10)).toEqual(['- one two', '  three', '  four']);
    expect(wrap('12. one two three four', 12)).toEqual(['12. one two', '    three', '    four']);
    expect(wrap('    - sub item that wraps', 14)).toEqual(['    - sub item', '      that', '      wraps']);
  });

  it('wraps any other line as the editor does', () => {
    expect(wrap('plain words that wrap', 10)).toEqual(wrapLine('plain words that wrap', '', 10));
    expect(wrap('-dash words that wrap', 10)).toEqual(wrapLine('-dash words that wrap', '', 10));
    // A marker wider than half the box: no room to hang.
    expect(wrap('1234. a b c', 8)).toEqual(wrapLine('1234. a b c', '', 8));
  });
});

describe('the style panel key', () => {
  const base = { viewModeEnabled: false, openDialog: null, activeTool: { type: 'selection' }, editingTextElement: null, selectedElementIds: {} };
  const els = [{ id: 'a', isDeleted: false }, { id: 'b', isDeleted: true }];
  it('shows with a drawing tool, a text box open, or a live selection', () => {
    expect(stylePanelWanted(els, base)).toBe(false);
    expect(stylePanelWanted(els, { ...base, activeTool: { type: 'rectangle' } })).toBe(true);
    expect(stylePanelWanted(els, { ...base, editingTextElement: {} })).toBe(true);
    expect(stylePanelWanted(els, { ...base, selectedElementIds: { a: true } })).toBe(true);
  });
  it('stays away for the hand, the eraser, a deleted selection and view mode', () => {
    expect(stylePanelWanted(els, { ...base, activeTool: { type: 'hand' } })).toBe(false);
    expect(stylePanelWanted(els, { ...base, activeTool: { type: 'eraser' } })).toBe(false);
    expect(stylePanelWanted(els, { ...base, selectedElementIds: { b: true } })).toBe(false);
    expect(stylePanelWanted(els, { ...base, viewModeEnabled: true, activeTool: { type: 'rectangle' } })).toBe(false);
  });
});

describe('which drawing opens (last used in the project, else the newest made, else a new one)', () => {
  const rows = [
    { path: 'p/a.excalidraw', title: 'a', updatedAt: '2026-11-29T10:00:00Z', createdAt: '2026-11-01T00:00:00Z' },
    { path: 'p/b.excalidraw', title: 'b', updatedAt: '2026-11-20T00:00:00Z', createdAt: '2026-11-20T00:00:00Z' },
    { path: 'p/c.excalidraw', title: 'c', updatedAt: '2026-11-25T00:00:00Z' },
  ];
  it('opens the last used while it exists', () => {
    expect(drawingToOpen('p/a.excalidraw', rows)).toBe('p/a.excalidraw');
  });
  it('else the one made last (an older server: its last change)', () => {
    expect(drawingToOpen('p/gone.excalidraw', rows)).toBe('p/c.excalidraw');
    expect(drawingToOpen('', rows.slice(0, 2))).toBe('p/b.excalidraw');
  });
  it('else none', () => {
    expect(drawingToOpen('p/a.excalidraw', [])).toBeNull();
  });
  it('keeps a view as text and refuses a bad one', () => {
    expect(parseView(viewText({ zoom: 1.5, scrollX: -120.4, scrollY: 33.6 }))).toEqual({ zoom: 1.5, scrollX: -120, scrollY: 34 });
    expect(parseView('')).toBeNull();
    expect(parseView('0|1|2')).toBeNull();
    expect(parseView('x|1|2')).toBeNull();
  });
});
