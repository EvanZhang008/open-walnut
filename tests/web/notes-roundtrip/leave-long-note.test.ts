/**
 * A note is left (the page goes, another note, Home) with words not saved: what is sent has every one of them and
 * the note's own bytes everywhere else: letter for letter what a save writes when nobody leaves. And the note is not
 * loaded into an editor for it, however long it is. That takes as long as opening it, and the person waits for the
 * click or the reload (2026-12-31: 83 ms in the rendered view and 196 ms in the raw view, at 50,000 characters).
 *
 * Until 2026-12-31 it was written with no check, and a line under a last line that looks blank was in no file and
 * no copy, and a list line that is only an emoji was gone or there twice.
 *
 * The real hook, panel and editor; the server is a map.
 */
import './dom-setup';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from '../../../web/node_modules/react/index.js';
import { createRoot, type Root } from '../../../web/node_modules/react-dom/client.js';
import { Editor } from '@tiptap/core';
import { buildNotesExtensions } from './editor-harness';
import { breathe, CHECK, edit, isMixedList, noteOf, PARTY, random } from './random-notes';
import { normalizeForEditor } from '@/components/notes/notes-content-preprocess';
import * as keep from '@/components/notes/editor-keep-source';
import { shownDifference } from '@/components/notes/shown-difference';

const server = vi.hoisted(() => ({ files: new Map<string, string>(), saves: [] as Array<{ path: string; text: string }> }));
const hashOf = (s: string) => `h${s.length}${s.slice(0, 40)}`;
vi.mock('@/api/notes-v2', () => ({
  fetchNoteContent: async (p: string) => { const content = server.files.get(p)!; return { content, updatedAt: '', contentHash: hashOf(content) }; },
  saveNoteContent: async (path: string, text: string) => { server.saves.push({ path, text }); server.files.set(path, text); return { updatedAt: '', contentHash: hashOf(text) }; },
  fetchNotesList: async () => ({ notes: [], unfinished: null }), noteSaveLanded: async () => null, createNote: async () => ({}),
}));
vi.mock('@/hooks/useWebSocket', () => ({ useEvent: () => {} }));
vi.mock('@/api/ws', () => ({ wsClient: { onEvent: () => {} } }));
vi.mock('@/utils/log', () => ({ log: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} } }));
const raw = vi.hoisted(() => ({ value: '', type: (_: string): void => {} }));
vi.mock('@/components/notes/RawMarkdownView', () => ({ RawMarkdownView: (p: { value: string; onChange: (s: string) => void }) => { raw.value = p.value; raw.type = p.onChange; return null; } }));
/** How many letters were loaded into an editor after it was opened. */
let loaded = 0;
let editor: Editor;
vi.mock('@/components/notes/NotesEditor', async () => {
  const { useEffect } = await import('../../../web/node_modules/react/index.js');
  return {
    NOTES_PLACEHOLDER: '',
    NotesEditor: (p: { content: string; onDirty: (ed: Editor) => void; onEditorReady?: (ed: Editor | null) => void; ahead?: boolean }) => {
      useEffect(() => {
        if (p.ahead) return;
        const mine = editor = new Editor({ element: null as never, extensions: buildNotesExtensions(), content: normalizeForEditor(p.content),
          onUpdate: ({ editor: ed }: { editor: Editor }) => { p.onDirty(ed); } } as never);
        let gone = false; // with no page to draw on an editor says it is
        Object.defineProperty(mine, 'isDestroyed', { get: () => gone });
        const { md } = mine.storage.markdown.parser as unknown as { md: { parse: (s: string, env: object) => unknown } };
        const { parse } = md;
        md.parse = function (s, env) { loaded += s.length; return parse.call(this, s, env); };
        p.onEditorReady?.(mine);
        return () => { mine.emit('destroy' as never); gone = true; };
      }, []);
      return null;
    },
  };
});
vi.mock('@/components/notes/NotesFormatToolbar', () => ({ NotesFormatToolbar: () => null }));
vi.mock('@/components/notes/BacklinksPanel', () => ({ BacklinksPanel: () => null }));
vi.mock('@/stores/notes-corpus-store', () => ({ notesListCorpus: { recheck: () => {} }, renewListAfterScan: () => {}, useNotesListCorpus: () => [], useNoteTagsCorpus: () => [] }));
const { MarkdownEditorPanel } = await import('@/components/notes/MarkdownEditorPanel');
const { useNoteContent } = await import('@/hooks/useNoteContent');
const { clearNoteContentCache } = await import('@/stores/note-content-cache');

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const FRONT = '---\nid: n1\n---\n';
const part = (i: number) => `## Part ${i}\n\nWords of part ${i}, wrapped\nby hand, with a * in them.\n\n\n* star ${i}\n* list ${i}\n\n<!-- kept ${i} -->\n\n|a|b|\n|---|---|\n|${i}|<b>x</b>|`;
const LONG = `${Array.from({ length: 60 }, (_, i) => part(i)).join('\n\n\n')}\n`;
let root: Root | null = null;
let host: HTMLElement;
function Page({ path }: { path: string | null }) {
  const n = useNoteContent(path);
  return n.content === null ? null : createElement(MarkdownEditorPanel as never, {
    content: n.content, onEditorUpdate: n.onEditorUpdate, saveStatus: n.saveStatus, docId: path, remountKey: n.remountKey, showRawToggle: true, showFormatToolbar: true, key: 'panel',
  } as never);
}
const show = async (path: string | null) => { await act(async () => { root!.render(createElement(Page as never, { path } as never)); await vi.advanceTimersByTimeAsync(0); }); };
beforeEach(async () => {
  vi.useFakeTimers();
  server.files.clear(); server.saves = []; clearNoteContentCache();
  server.files.set('a.md', FRONT + LONG);
  server.files.set('b.md', 'The other note.\n');
  host = document.createElement('div');
  document.body.replaceChildren(host);
  root = createRoot(host as never);
  await show('a.md');
});
afterEach(() => { act(() => { root?.unmount(); }); root = null; vi.useRealTimers(); });
afterEach(breathe);

const LEAVE: Record<string, () => Promise<void>> = {
  'the page goes': () => act(async () => { window.dispatchEvent(Object.assign(new window.Event('pagehide'), { persisted: false })); }),
  'another note is opened': () => show('b.md'),
  'the notes page is closed': () => show(null),
};
describe('a long note with words not saved is left', () => {
  for (const [way, leave] of Object.entries(LEAVE)) for (const [first, before] of [['the first words typed in it', false], ['words typed after a save of it', true]] as const) {
    const typeRendered = async (text: string) => { await act(async () => { let at = 0; editor.state.doc.descendants((n, pos) => { const i = n.isText ? n.text!.indexOf('Words of part 30') : -1; if (i >= 0) at = pos + i; }); editor.view.dispatch(editor.state.tr.insertText(text, at)); }); };
    it(`${way}, in the rendered view, ${first}: they are saved, every other byte is the note's, and the note is not loaded for it`, async () => {
      if (before) { await typeRendered('Saved. '); await act(async () => { await vi.advanceTimersByTimeAsync(3_000); }); expect(server.saves).toHaveLength(1); }
      const mine = editor;
      await typeRendered('New. ');
      await act(async () => { await vi.advanceTimersByTimeAsync(300); }); // shorter than the pause a save waits for
      expect(editor).toBe(mine);
      loaded = 0;
      await leave();
      expect(loaded, 'letters read as it was left: the blocks around the one typed in').toBeLessThan(LONG.length / 4);
      const line = `${before ? 'Saved. ' : ''}New. Words of part 30, wrapped by hand, with a * in them.`;
      expect(server.saves.at(-1)?.path).toBe('a.md');
      expect(server.saves.at(-1)?.text.replace(/\\\*/g, '*')).toBe(FRONT + LONG.replace('Words of part 30, wrapped\nby hand, with a * in them.', line));
    });

    it(`${way}, in the raw view, ${first}: the text typed is saved as it is, and nothing is loaded for it`, async () => {
      act(() => { host.querySelector('.notes-raw-toggle-btn')!.dispatchEvent(new window.Event('click', { bubbles: true })); });
      if (before) { act(() => { raw.type(raw.value.replace('Words of part 30', 'Saved.\nWords of part 30')); }); await act(async () => { await vi.advanceTimersByTimeAsync(5_000); }); expect(server.saves).toHaveLength(1); }
      const typed = raw.value.replace('Words of part 30', 'New.\nWords of part 30');
      act(() => { raw.type(typed); });
      loaded = 0;
      await leave();
      expect(loaded, 'letters loaded into an editor as it was left').toBe(0);
      expect(server.saves.at(-1)).toEqual({ path: 'a.md', text: FRONT + typed });
    });
  }
});

/** The browser tab is hidden, and nothing more is typed: what is saved then is not looked at again. */
const hidden = async () => {
  const visibility = (value: string) => Object.defineProperty(document, 'visibilityState', { configurable: true, value });
  visibility('hidden');
  await act(async () => { document.dispatchEvent(new window.Event('visibilitychange')); await vi.advanceTimersByTimeAsync(3_000); });
  visibility('visible');
};
const WAYS = { ...LEAVE, 'the tab is hidden': hidden };
/** What is in the file once a note of `source` was opened, `edits` made one after the other, each but the last saved, and the note left. */
async function leftWith(source: string, edits: Array<() => void>, leave: () => Promise<void>): Promise<string> {
  await act(async () => { root!.unmount(); });
  root = createRoot(host as never);
  clearNoteContentCache();
  server.files.set('c.md', FRONT + source);
  await show('c.md');
  for (const [i, make] of edits.entries()) {
    await act(async () => { make(); });
    if (i < edits.length - 1) await act(async () => { await vi.advanceTimersByTimeAsync(3_000); });
  }
  await leave();
  const file = server.files.get('c.md')!;
  expect(file.slice(0, FRONT.length)).toBe(FRONT);
  return file.slice(FRONT.length);
}
const under = (text: string) => () => { editor.view.dispatch(editor.state.tr.insert(editor.state.doc.content.size, editor.schema.nodes.paragraph.create(null, editor.schema.text(text)))); };
const lineOf = (text: string, item = false): { from: number; to: number } => {
  let at = { from: -1, to: -1 };
  editor.state.doc.descendants((n, pos) => { if (at.from < 0 && (item ? n.type.name === 'listItem' : n.isTextblock) && n.textContent === text) at = { from: pos, to: pos + n.nodeSize }; });
  return at;
};
const typeAfter = (text: string, more: string) => () => { editor.view.dispatch(editor.state.tr.insertText(more, lineOf(text).to - 1)); };
const takeOut = (text: string) => () => { const { from, to } = lineOf(text, true); editor.view.dispatch(editor.state.tr.delete(from, to)); };

describe('what is saved as a note is left has every line of it once, and no other byte is changed', () => {
  const list = `- eggs\n\n- milk\n- ${CHECK}\n`;
  const CASES: Array<[string, string, Array<() => void>, string]> = [
    // A line typed under a last line that looks blank.
    ['under a line with one space on it, typed and saved before', 'Start of it.\n', [under(' '), under('buy milk')], 'Start of it.\n\n \n\nbuy milk\n'],
    ['under a line with one space on it that is kept, typed and saved before', 'Start of it.\n', [under('\u00a0'), under('buy milk')], 'Start of it.\n\n\u00a0\n\nbuy milk\n'],
    ['under a last line that is &nbsp;', 'Plan\n\n&nbsp;\n', [under('buy milk')], 'Plan\n\n&nbsp;\n\nbuy milk\n'],
    ['two lines under a last line that is &nbsp;, and a word in the first line', 'Plan\n\n&nbsp;\n', [() => { under('buy milk')(); under('and eggs')(); typeAfter('Plan', ' B')(); }], 'Plan B\n\n&nbsp;\n\nbuy milk\n\nand eggs\n'],
    ['Enter first, in a note of nothing but a comment', '<!-- x -->\n', [under('buy milk')], '\nbuy milk\n<!-- x -->\n'],
    ['Enter first, in a note of nothing but a blank line', '\n', [under('buy milk')], '\nbuy milk\n'],
    // A list line with no letters on it, in a list with a blank line.
    ['beside a list line that is an emoji', list, [typeAfter('milk', ' 2%')], `- eggs\n\n- milk 2%\n- ${CHECK}\n`],
    ['in a list line that is an emoji', list, [typeAfter(CHECK, ' ok')], `- eggs\n\n- milk\n- ${CHECK} ok\n`],
    ['beside a list line that is three dots', '- eggs\n\n- milk\n- ...\n', [typeAfter('milk', ' 2%')], '- eggs\n\n- milk 2%\n- ...\n'],
    ['one emoji line taken out above another', `- eggs\n\n- ${CHECK}\n- ${PARTY}\n- milk\n`, [takeOut(CHECK)], `- eggs\n\n- ${PARTY}\n- milk\n`],
    ['a new line at the end, below two lists with an emoji line each', `- x\n- ${CHECK}\n\n- todo\n- ${CHECK}\n\n***\n`, [under('NEW')], `- x\n- ${CHECK}\n\n- todo\n- ${CHECK}\n\n***\n\nNEW\n`],
    // The numbers of a list.
    ['the first of two equal lines of a numbered list taken out', '1. call\n2. call\n3. eggs\n', [takeOut('call')], '1. call\n2. eggs\n'],
  ];
  for (const [way, leave] of Object.entries(WAYS)) for (const [name, source, edits, file] of CASES) {
    it(`${way}: ${name}`, async () => { expect(await leftWith(source, edits, leave)).toBe(file); });
  }
});

const SEEDS = Number(process.env.KEEP_SOURCE_SEEDS ?? 200), FROM = Number(process.env.KEEP_SOURCE_FROM ?? 1);
const spaced = (s: string) => s.replace(/[ \t]+$/gm, '').replace(/(\S)[ \t]{2,}/g, '$1 ').replace(/^ (?=\S)/gm, ''); // what loading does to spaces
describe('any edit of any note, and the note is left', () => {
  for (const [way, leave] of Object.entries(WAYS)) it(`${way}: the file is the document, line by line, in the bytes a save writes`, async () => {
    let same = 0, whole = 0;
    for (let seed = FROM; seed < FROM + SEEDS; seed++) {
      if (seed % 20 === 0) await breathe();
      const r = random(seed), source = noteOf(r);
      let now = '', how: string[] = [], mine: Editor | undefined;
      const file = await leftWith(source, [() => { how = edit(mine = editor, r); now = editor.storage.markdown.getMarkdown() as string; }], leave);
      if (!how.length || isMixedList(keep.serializeUntouched(mine!, source))) continue;
      const about = `seed ${seed}, ${how.join(', ')}: ${JSON.stringify({ source, now, file }, null, 1)}`;
      // Or it shows the same, by the save's own word: one list may be two in the file, and an item of it in either.
      if (spaced(keep.serializeUntouched(mine!, file)) !== spaced(now) && shownDifference(keep.loadDocument(mine!, file), mine!.state.doc)) expect(keep.serializeUntouched(mine!, file), about).toBe(keep.serializeUntouched(mine!, now));
      // The same note, the same edit, and nobody leaves.
      const other = new Editor({ element: null as never, extensions: buildNotesExtensions(), content: normalizeForEditor(source) } as never), again = random(seed);
      noteOf(again);
      edit(other, again);
      expect(file, about).toBe(keep.markdownKeepingSource(other, source));
      same++;
      if (file === now && now.trim() !== source.trim()) whole++;
    }
    expect(same).toBeGreaterThan(SEEDS / 2);
    expect(whole, `of ${same} notes, those saved in the editor's spelling as a whole`).toBeLessThan(same / 8);
  }, 60_000 + SEEDS * 200);
});

it('a note whose two spellings differ in thousands of lines: the same bytes as a save, and those of every block nobody touched', async () => {
  const source = `${Array.from({ length: 400 }, (_, i) => `Text ${i} has a word here,\nwrapped by hand.\n\n\n* star ${i}\n\n<!-- kept ${i} -->\n\n|a|b|\n|---|---|\n|${i}|\\~ x|`).join('\n\n\n')}\n`;
  const openOne = () => new Editor({ element: null as never, extensions: buildNotesExtensions(), content: normalizeForEditor(source) } as never);
  let kept = 0;
  for (let seed = FROM; seed < FROM + SEEDS / 20; seed++) {
    await breathe();
    const [left, saved] = [openOne(), openOne()];
    const how = edit(left, random(seed));
    edit(saved, random(seed));
    const text = keep.leavingMarkdown(left, source), about = `seed ${seed}, ${how.join(', ')}`;
    expect(text === keep.markdownKeepingSource(saved, source), about).toBe(true);
    if (text === left.storage.markdown.getMarkdown()) continue; // a document with no spelling that loads as it: half a table row
    kept++;
    expect(shownDifference(keep.loadDocument(left, text), left.state.doc), about).toBeNull();
    const blocks = new Set(text.split(/\n{2,}/));
    expect(source.split(/\n{2,}/).filter((b) => !blocks.has(b)).length, `${about}: blocks with other bytes`).toBeLessThan(12);
  }
  expect(kept).toBeGreaterThan(SEEDS / 20 * 0.7);
}, 60_000 + SEEDS * 200);
