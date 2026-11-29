import { describe, expect, it } from 'vitest';
import { continueList } from '../../web/src/components/drawing/text-lists';
import { stylePanelWanted } from '../../web/src/components/drawing/style-panel';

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
    expect(enter('1. CRUD of the schedule api')).toBe('1. CRUD of the schedule api\n2. |');
    expect(enter('Non functional\n\n9) load')).toBe('Non functional\n\n9) load\n10) |');
  });

  it('ends the list on an empty item', () => {
    expect(enter('1. a\n2. ')).toBe('1. a\n|');
    expect(enter('- a\n    - ')).toBe('- a\n|');
  });

  it('splits an item at the caret, keeping what follows on the new item', () => {
    expect(enter('- abc| def')).toBe('- abc\n- | def');
    expect(enter('1. one|\n2. two')).toBe('1. one\n2. |\n2. two');
  });

  it('leaves a plain line, a marker with no space, or a caret in the marker alone', () => {
    expect(enter('plain text')).toBeNull();
    expect(enter('-dash')).toBeNull();
    expect(enter('2024. was a year')).not.toBeNull();
    expect(enter('|- item')).toBeNull();
    expect(enter('12345. too long a number')).toBeNull();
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
