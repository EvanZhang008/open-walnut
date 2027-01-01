/**
 * What is typed in the raw view is in the note from then on, byte for byte: a comment, a link definition, a tag, a
 * second mark for a list, a blank line more. The rendered view shows none of these, so nothing but the text put in
 * the editor has them, and each save, each merge and each way out of the note must take them from there.
 *
 * The note hook, the panel and the editor are the real ones; the server keeps files and gives ids as the real one does.
 */
import './dom-setup';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from '../../../web/node_modules/react/index.js';
import { createRoot, type Root } from '../../../web/node_modules/react-dom/client.js';
import { flushSync } from '../../../web/node_modules/react-dom/index.js';
import { Editor } from '@tiptap/core';
import { buildNotesExtensions } from './editor-harness';
import { breathe, random, type Random } from './random-notes';
import { normalizeForEditor } from '@/components/notes/notes-content-preprocess';
import { generateNoteId, parseFrontmatter, stampId, withNoteId } from '../../../src/core/parse-frontmatter';
import { noteIdFromPath, pathNoteId } from '../../../src/core/notes/vault-files';
import * as frontmatter from '@/components/notes/frontmatter';
import { ApiError } from '@/api/api-error';

const server = vi.hoisted(() => ({ files: new Map<string, string>(), slow: 0, away: false }));
const hashOf = (s: string) => `h${s.length}:${[...s].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 7)}`;
vi.mock('@/api/notes-v2', () => ({
  fetchNoteContent: async (p: string) => {
    if (server.away) throw new TypeError('Failed to fetch');
    const content = server.files.get(p);
    if (content === undefined) throw new ApiError(404, 'no such note');
    return { content, updatedAt: '', contentHash: hashOf(content) };
  },
  saveNoteContent: async (path: string, text: string, expected?: string) => {
    if (server.away) throw new TypeError('Failed to fetch');
    const now = server.files.get(path) ?? null;
    if (expected && (now === null || hashOf(now) !== expected)) throw new ApiError(409, 'changed', now === null ? {} : { currentHash: hashOf(now) });
    const wrote = withNoteId(text, now, path);
    server.files.set(path, wrote.content);
    if (server.slow) await new Promise((done) => { setTimeout(done, server.slow); });
    return { updatedAt: '', contentHash: hashOf(wrote.content), id: wrote.id };
  },
  fetchNotesList: async () => ({ notes: [], unfinished: null }), noteSaveLanded: async () => null,
  createNote: async (path: string, text = '') => {
    if (server.away) throw new TypeError('Failed to fetch');
    if (server.files.has(path)) throw new ApiError(409, 'there is one');
    const wrote = withNoteId(text, null, path);
    server.files.set(path, wrote.content);
    return { path, updatedAt: '', contentHash: hashOf(wrote.content) };
  },
}));
vi.mock('@/api/notes', () => ({
  GLOBAL_NOTES_DOC_KEY: 'note:global-notes.md',
  fetchGlobalNotes: async () => { const content = server.files.get('global-notes.md')!; return { content, contentHash: hashOf(content) }; },
  saveGlobalNotes: async (text: string, expected?: string) => {
    const now = server.files.get('global-notes.md')!;
    if (expected && hashOf(now) !== expected) throw new ApiError(409, 'changed', { currentHash: hashOf(now) });
    server.files.set('global-notes.md', text);
    return { contentHash: hashOf(text) };
  },
}));
vi.mock('@/hooks/useWebSocket', () => ({ useEvent: () => {} }));
vi.mock('@/api/ws', () => ({ wsClient: { onEvent: () => {} } }));
vi.mock('@/utils/log', () => ({ log: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} } }));
const raw = vi.hoisted(() => ({ value: '', type: (_: string): void => {} }));
vi.mock('@/components/notes/RawMarkdownView', () => ({ RawMarkdownView: (p: { value: string; onChange: (s: string) => void }) => { raw.value = p.value; raw.type = p.onChange; return null; } }));
let editor: Editor;
vi.mock('@/components/notes/NotesEditor', async () => {
  const { useEffect, useRef } = await import('../../../web/node_modules/react/index.js');
  const { loadsAs, sameSource, setSource } = await import('@/components/notes/editor-keep-source');
  const { replaceDocument } = await import('@/components/notes/editor-merge');
  return {
    NOTES_PLACEHOLDER: '',
    NotesEditor: (p: { content: string; onDirty: (ed: Editor) => void; onEditorReady?: (ed: Editor | null) => void; ahead?: boolean }) => {
      const own = useRef<{ editor: Editor | null; typed: boolean }>({ editor: null, typed: false });
      useEffect(() => {
        if (p.ahead) return;
        const mine = editor = new Editor({ element: null as never, extensions: buildNotesExtensions(), content: normalizeForEditor(p.content), onBeforeCreate: ({ editor: ed }: { editor: Editor }) => setSource(ed, p.content), onUpdate: ({ editor: ed }: { editor: Editor }) => { own.current.typed = true; p.onDirty(ed); } } as never);
        own.current = { editor: mine, typed: false };
        let gone = false;
        Object.defineProperty(mine, 'isDestroyed', { get: () => gone });
        p.onEditorReady?.(mine);
        return () => { mine.emit('destroy' as never); gone = true; };
      }, []);
      // The content sync of the real one: not after an edit of its own, and the document only when it is another.
      useEffect(() => {
        const ed = own.current.editor;
        if (!ed || ed.isDestroyed) return;
        if (own.current.typed) { own.current.typed = false; return; }
        if (loadsAs(ed, p.content, ed.storage.markdown.getMarkdown() as string)) sameSource(ed, p.content); else replaceDocument(ed, p.content);
      }, [p.content]);
      return null;
    },
  };
});
vi.mock('@/components/notes/NotesFormatToolbar', () => ({ NotesFormatToolbar: () => null }));
vi.mock('@/components/notes/BacklinksPanel', () => ({ BacklinksPanel: () => null }));
vi.mock('@/stores/notes-corpus-store', () => ({ notesListCorpus: { recheck: () => {} }, renewListAfterScan: () => {}, useNotesListCorpus: () => [], useNoteTagsCorpus: () => [] }));
const { MarkdownEditorPanel } = await import('@/components/notes/MarkdownEditorPanel');
const { useNoteContent } = await import('@/hooks/useNoteContent');
const { useGlobalNotes } = await import('@/hooks/useGlobalNotes');
const { clearNoteContentCache } = await import('@/stores/note-content-cache');
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const { isPathNoteId, noteIdOf, stampNoteId } = frontmatter;

let root: Root | null = null, host: HTMLElement;
function Page({ path }: { path: string }) {
  const n = useNoteContent(path);
  return n.content === null ? null : createElement(MarkdownEditorPanel as never, { content: n.content, onEditorUpdate: n.onEditorUpdate, saveStatus: n.saveStatus, docId: path, remountKey: n.remountKey, showRawToggle: true, showFormatToolbar: true, key: 'panel' } as never);
}
/** The home page's notes: the same file as the note global-notes.md, by another hook. */
const HOME = 'the home notes';
function Home() {
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} });
  const n = useGlobalNotes();
  return n.loaded ? createElement(MarkdownEditorPanel as never, { content: n.content, onEditorUpdate: n.onEditorUpdate, saveStatus: 'idle', docId: 'notes/global', showRawToggle: true, showFormatToolbar: true } as never) : null;
}
const show = (path: string) => act(async () => { root!.render(path === HOME ? createElement(Home) : createElement(Page as never, { path } as never)); await vi.advanceTimersByTimeAsync(0); });
const pass = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const inRaw = () => host.querySelector('.notes-raw-toggle-btn')?.getAttribute('aria-pressed') === 'true';
const view = async (which: 'raw' | 'rendered') => { if (inRaw() !== (which === 'raw')) await act(async () => { host.querySelector('.notes-raw-toggle-btn')!.dispatchEvent(new window.Event('click', { bubbles: true })); }); };
const typeRaw = async (change: (s: string) => string) => { await view('raw'); await act(async () => { raw.type(change(raw.value)); }); };
/** `more` typed right after `after`, in the rendered view. */
const typeRendered = async (after: string, more: string) => {
  await view('rendered');
  await act(async () => {
    let at = -1;
    editor.state.doc.descendants((n, pos) => { const i = at < 0 && n.isText ? n.text!.indexOf(after) : -1; if (i >= 0) at = pos + i + after.length; });
    if (at < 0) throw new Error(`no ${after} in the note`);
    editor.view.dispatch(editor.state.tr.insertText(more, at));
  });
};
const ID = '---\nid: n1\n---\n';
const open = async (content: string) => { server.files.set('c.md', content); await show('c.md'); };
const file = () => server.files.get('c.md')!;
const aboveEnd = (line: string) => (s: string) => s.replace(/end(?=\n*$)/, () => `${line}\n\nend`);
beforeEach(() => {
  vi.useFakeTimers();
  server.files.clear(); server.slow = 0; server.away = false;
  clearNoteContentCache();
  server.files.set('b.md', `${ID}another note\n`);
  host = document.createElement('div'); document.body.replaceChildren(host);
  root = createRoot(host as never);
});
afterEach(async () => { await act(async () => { root?.unmount(); }); root = null; vi.useRealTimers(); vi.unstubAllGlobals(); await breathe(); });

const LINES = {
  'a comment': '<!-- remember the milk -->',
  'a link definition': '[site]: https://example.com',
  'a tag': 'see <span>this</span> now',
  'a list with stars': '* milk\n* eggs',
  'blank lines': 'p\n\n\n\nq',
};
describe.each(Object.entries(LINES))('%s typed in the raw view stays', (_what, line) => {
  it.each(['rendered', 'raw'] as const)('when the note is left with the server away, opened again and typed in, in the %s view', async (back) => {
    await open(`${ID}one\n\nend\n`);
    await typeRaw(aboveEnd(line));
    await pass(200);
    server.away = true;
    await show('b.md'); await pass(400);
    await show('c.md'); await pass(50);
    if (back === 'rendered') await typeRendered('one', ' R'); else await typeRaw((s) => s.replace('one', 'one R'));
    await pass(700);
    server.away = false;
    await pass(40_000);
    expect(file()).toBe(`${ID}one R\n\n${line}\n\nend\n`);
  });

  it.each([[1_200, false], [1_200, true], [2_000, false], [2_000, true]] as const)('when it is typed while a save takes %d ms, left then: %s', async (slow, left) => {
    await open(`${ID}one\n\nend\n`);
    server.slow = slow;
    await typeRaw((s) => s.replace('one', 'one A'));
    await pass(1_500);
    expect(file(), 'the save is out').toBe(`${ID}one A\n\nend\n`);
    await typeRaw(aboveEnd(line));
    await pass(900);
    if (left) await show('b.md');
    await pass(8_000);
    expect(file()).toBe(`${ID}one A\n\n${line}\n\nend\n`);
  });

  it('when another writer changed another line, and the note is typed in after the merge', async () => {
    await open(`${ID}one\n\n* star\n\n\n\nend\n`);
    await typeRaw(aboveEnd(line));
    server.files.set('c.md', `${ID}one, theirs\n\n* star\n\n\n\nend\n`);
    await pass(6_000);
    expect(file(), 'merged').toBe(`${ID}one, theirs\n\n* star\n\n\n\n${line}\n\nend\n`);
    await typeRendered('theirs', ' R');
    await pass(4_000);
    expect(file()).toBe(`${ID}one, theirs R\n\n* star\n\n\n\n${line}\n\nend\n`);
  });

  it('when its saves fail for a while and the note is typed in meanwhile', async () => {
    await open(`${ID}one\n\nend\n`);
    await typeRaw(aboveEnd(line));
    server.away = true;
    await pass(3_000);
    await typeRendered('one', ' R'); await pass(2_000);
    server.away = false;
    await pass(40_000);
    await typeRendered('one R', ' S'); await pass(10_000);
    expect(file()).toBe(`${ID}one R S\n\n${line}\n\nend\n`);
  });
});

it('the raw view has the text from the moment it can be typed in', async () => {
  await open(`${ID}one\n\nend\n`);
  // No act: what the page does later, on a timer of its own, has not been done yet when a key comes.
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false;
  try {
    raw.value = '';
    flushSync(() => { host.querySelector('.notes-raw-toggle-btn')!.dispatchEvent(new window.Event('click', { bubbles: true })); });
    expect(raw.value).toBe('one\n\nend\n');
    raw.type('one X\n\nend\n');
  } finally { (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true; }
  await pass(4_000);
  expect(file()).toBe(`${ID}one X\n\nend\n`);
});

describe('words in the note already are in it once', () => {
  it.each(['raw', 'rendered'] as const)('left while their save is out, which lands before the note, open again with the server away, is typed in: %s view', async (second) => {
    await open(`${ID}one\n\nend\n`);
    server.slow = 2_500;
    await typeRaw(aboveEnd('a line')); await pass(1_600);
    expect(file(), 'the save is out').toBe(`${ID}one\n\na line\n\nend\n`);
    server.away = true;
    await show('b.md'); await pass(300); await show('c.md'); await pass(3_000); // it lands in here
    if (second === 'raw') await typeRaw((s) => s.replace('end', 'end E')); else await typeRendered('end', ' E');
    await pass(700);
    server.away = false;
    await pass(40_000);
    expect(file()).toBe(`${ID}one\n\na line\n\nend E\n`);
  });
});

const PLAN = '---\ntitle: My plan\ntags: [a]\n---\n';
/** PLAN as it is in the file, with the id the server gave the note. */
const planIn = (bytes: string) => PLAN.replace('---\n', () => `---\nid: ${noteIdOf(bytes)}\n`);
describe('frontmatter typed in the raw view of a note that shows none is its frontmatter from then on', () => {
  it.each([
    ['a note with no id', 'Hello\n'],
    ['a note with nothing in it', ''],
    ['a note just made, with only an id', ID],
    ['a note the server gave an id', `${ID}Hello\n`],
  ])('%s', async (_what, start) => {
    for (const [slow, second] of [[0, 'raw'], [0, 'rendered'], [1_200, 'raw'], [1_200, 'rendered']] as const) {
      server.slow = slow;
      const path = `${slow}-${second}.md`;
      server.files.set(path, start); await show(path);
      await typeRaw(() => `${PLAN}Hello\n`); await pass(4_000);
      const id = noteIdOf(server.files.get(path)!);
      expect(id).toBeTruthy();
      expect(server.files.get(path), 'the first save').toBe(`${planIn(server.files.get(path)!)}Hello\n`);
      const more = (at: string, words: string) => (second === 'raw' ? typeRaw((s) => s.replace(at, () => at + words)) : typeRendered(at, words));
      await more('Hello', ' there'); await pass(600); await more('Hello there', ', you'); await pass(6_000);
      expect(server.files.get(path), `a save takes ${slow} ms, typed on in the ${second} view`).toBe(`${planIn(server.files.get(path)!)}Hello there, you\n`);
      expect(noteIdOf(server.files.get(path)!), 'the same id').toBe(id);
      await show('b.md'); await pass(100); await show(path); await pass(100);
      await typeRendered('Hello there, you', '!'); await pass(6_000);
      expect(server.files.get(path), 'opened again').toBe(`${planIn(server.files.get(path)!)}Hello there, you!\n`);
      await show('b.md'); await pass(100);
    }
  });

  it('when another writer changed the note meanwhile', async () => {
    for (const second of ['raw', 'rendered'] as const) {
      const path = `${second}.md`;
      server.files.set(path, `${ID}Hello\n\none\n\nend\n`); await show(path);
      await typeRaw((s) => PLAN + s);
      server.files.set(path, `${ID}Hello\n\none\n\nend, theirs\n`);
      await pass(6_000);
      expect(server.files.get(path), 'merged').toBe(`${planIn(ID)}Hello\n\none\n\nend, theirs\n`);
      if (second === 'raw') await typeRaw((s) => s.replace('[a]', '[a, b]').replace('Hello', 'Hello there')); else await typeRendered('Hello', ' there');
      await pass(6_000);
      expect(server.files.get(path), second).toBe(`${second === 'raw' ? planIn(ID).replace('[a]', '[a, b]') : planIn(ID)}Hello there\n\none\n\nend, theirs\n`);
    }
  });

  it('typed after the note was saved without it', async () => {
    await open('Hello\n');
    await typeRaw((s) => s.replace('Hello', 'Hello there')); await pass(4_000);
    await typeRaw((s) => PLAN + s); await pass(4_000);
    await typeRendered('there', ', you'); await pass(4_000);
    expect(file()).toBe(`${planIn(file())}Hello there, you\n`);
  });

  it('a rule with words under it at the top stays text, and so does a block the note already had as text', async () => {
    await open(`${ID}Hello\n`);
    await typeRaw((s) => `---\n\nNote: call Bob\n\n---\n\n${s}`); await pass(4_000);
    await typeRendered('Hello', ' there'); await pass(4_000);
    expect(file()).toBe(`${ID}---\n\nNote: call Bob\n\n---\n\nHello there\n`);
    server.files.set('d.md', `${ID}${PLAN}Hello\n`); await show('d.md');
    await typeRendered('Hello', ' there'); await pass(4_000);
    expect(server.files.get('d.md')).toBe(`${ID}${PLAN}Hello there\n`);
  });

  it.each(['skills/a.md', 'memory/a.md', 'global-notes.md', HOME])('a note whose id is made from its path has no id put in it: %s', async (path) => {
    const at = path === HOME ? 'global-notes.md' : path;
    server.files.set(at, 'Hello\n'); await show(path);
    await typeRaw((s) => PLAN + s); await pass(4_000);
    await typeRendered('Hello', ' there'); await pass(4_000);
    expect(server.files.get(at)).toBe(`${PLAN}Hello there\n`);
  });

  it('the page puts the id where the server puts it', () => {
    const r = random(7);
    for (let i = 0; i < 2_000; i++) {
      const eol = r.pick(['\n', '\r\n']);
      const bytes = Array.from({ length: r.upTo(7) }, () => r.pick(['---', '---', '--- ', '', 'title: a', 'x', '# c', '- b'])).join(eol) + r.pick(['', eol]);
      expect(stampNoteId(bytes, 'n_1'), JSON.stringify(bytes)).toBe(stampId(bytes, 'n_1'));
    }
    expect(isPathNoteId(pathNoteId('skills/a.md'))).toBe(true);
    for (let i = 0; i < 2_000; i++) expect(isPathNoteId(generateNoteId())).toBe(false);
  });
});

/** What is typed or pasted at the top and is no frontmatter the server can read for certain. */
const NOT_PLAIN = {
  'a title with a second colon': '---\ntitle: My plan: part two\n---\n',
  'a bracket not closed yet': '---\ntitle: x\ntags: [a\n---\n',
  'an at sign': '---\nauthor: @bob\n---\n',
  'the same key twice': '---\ntitle: x\ntitle: y\n---\n',
  'an id that is a number': '---\nid: 5\ntitle: x\n---\n',
  'an empty id': '---\nid:\ntitle: x\n---\n',
  'the id of another note': '---\nid: n_other\ntitle: x\n---\n',
  'a rule and words under it': '---\nTodo: call Bob\n\n* eggs: two\n* milk\n\n---\n',
  'a rule and one line under it': '---\nTodo: call Bob\n---\n',
};
describe('a block that may be no frontmatter is text, and the note keeps its id', () => {
  for (const [what, block] of Object.entries(NOT_PLAIN)) for (const [had, start] of [['with an id', `${ID}Hello\n`], ['with none yet', 'Hello\n']] as const) for (const second of ['raw', 'rendered'] as const) {
    it(`${what}, in a note ${had}, typed on in the ${second} view`, async () => {
      await open(start);
      await typeRaw((s) => block + s); await pass(4_000);
      const id = had === 'with an id' ? 'n1' : noteIdOf(file());
      let text = 'Hello';
      const same = (when: string) => expect(file(), when).toBe(`---\nid: ${id}\n---\n${block}${text}\n`);
      same('the first save');
      const more = async (k: string) => { if (second === 'raw') await typeRaw((s) => s.replace(text, () => text + k)); else await typeRendered(text, k); text += k; await pass(4_000); };
      for (const k of ['a', 'b', 'c']) { await more(k); same(`after ${k}`); }
      await show('b.md'); await pass(200); await show('c.md'); await pass(100);
      await view('raw');
      expect(raw.value, 'opened again, it is there to be read and mended').toBe(`${block}${text}\n`);
      for (const k of ['d', 'e']) { await more(k); same(`opened again, after ${k}`); }
    });
  }

  for (const [what, block] of Object.entries(NOT_PLAIN)) it.each(['memory/a.md', 'skills/x/SKILL.md', 'global-notes.md', HOME])(`${what}, in a note with no id of its own: %s`, async (path) => {
    const at = path === HOME ? 'global-notes.md' : path;
    server.files.set(at, 'Hello\n'); await show(path);
    await typeRaw((s) => block + s); await pass(4_000);
    let text = 'Hello';
    for (const [k, in_] of [['', 'raw'], ['a', 'raw'], ['b', 'rendered'], ['c', 'raw']]) {
      if (k) { if (in_ === 'raw') await typeRaw((s) => s.replace(text, () => text + k)); else await typeRendered(text, k); text += k; await pass(4_000); }
      expect(server.files.get(at), 'a blank line, and what was typed').toBe(`\n${block}${text}\n`);
    }
    await show('b.md'); await pass(300); await show(path); await pass(300);
    await view('raw');
    expect(raw.value, 'opened again, it is there').toBe(`\n${block}${text}\n`);
    await typeRendered(text, 'd'); await pass(4_000);
    expect(server.files.get(at)).toBe(`\n${block}${text}d\n`);
  });

  it('left while the save that gives the note its id is out: the id stays', async () => {
    for (const [first, then] of [['---\ntitle: x\n---\n', '---\ntitle: x: y\n---\n'], ['---\ntitle: x: y\n---\n', '---\ntitle: x\n---\n']]) {
      const path = `${first.length}.md`;
      server.files.set(path, 'Hello\n'); await show(path);
      server.slow = 2_500;
      await typeRaw((s) => first + s); await pass(1_600);
      const id = /^id: (.+)$/m.exec(server.files.get(path)!)![1];
      await typeRaw((s) => s.replace(first, () => then)); await show('b.md'); await pass(10_000);
      server.slow = 0;
      await show(path); await pass(100);
      await typeRendered('Hello', '!'); await pass(4_000);
      expect(server.files.get(path)!.match(/^id: .+$/gm)).toEqual([`id: ${id}`]);
      expect(server.files.get(path)).toContain(then.slice(4));
    }
  });

  it('once it is finished it is the frontmatter', async () => {
    for (const start of [`${ID}Hello\n`, 'Hello\n']) {
      const path = `${start.length}.md`;
      server.files.set(path, start); await show(path);
      await typeRaw((s) => `---\ntags: [a\n---\n${s}`); await pass(4_000);
      const id = noteIdOf(server.files.get(path)!);
      await typeRaw((s) => s.replace('[a', '[a]')); await pass(4_000);
      await typeRendered('Hello', '!'); await pass(4_000);
      expect(server.files.get(path)).toBe(`---\nid: ${id}\ntags: [a]\n---\nHello!\n`);
      await show('b.md'); await pass(100);
    }
  });

  it('what the page takes for frontmatter the server reads, whatever it says', () => {
    const r = random(23), { isPlainBlock } = frontmatter;
    const bits = ['title', 'tags', 'id', 'a-b', 'x', ':', ': ', ': ', ' ', '  - ', '- ', '[', ']', '[a, b]', ', ', '"', '"q: r"', "'", "'s'", '#', ' #', '@', '*', '&', '!', '|', '>', '%', '`', '{', '}', '?', '~', '<<', 'https://a.b/c', '2027-13-45', '1e9', '0x', 'null', 'true', '\\', '\t', '\r', '\u00a0', '\u2028', '\u0085', '\ufeff', '\u4e2d', '\u{1F389}', '-', '...'];
    let plain = 0;
    for (let i = 0; i < 300_000; i++) {
      const line = () => (r.upTo(3) ? `${r.pick(['title', 'tags', 'x', 'id', 'a_1'])}:${r.pick([' ', ' ', '', '  '])}` : r.pick(['', '  - ', '- ', '# '])) + Array.from({ length: r.upTo(4) }, () => r.pick(bits)).join('');
      const eol = r.upTo(8) ? '\n' : '\r\n';
      const block = ['---', ...Array.from({ length: 1 + r.upTo(4) }, line), '---', ''].join(eol);
      const split = frontmatter.splitFrontmatter(`${block}Hello\n`);
      if (split.frontmatter !== block || !isPlainBlock(block)) continue;
      plain++;
      const text = stampNoteId(`${block}Hello\n`, 'n1');
      expect(withNoteId(text, null, 'c.md'), JSON.stringify(block)).toEqual({ content: text, id: 'n1' });
      expect(Object.keys(parseFrontmatter(text).data).length, JSON.stringify(block)).toBeGreaterThan(1);
    }
    expect(plain).toBeGreaterThan(20_000);
    for (const block of ['---\ntitle: "My plan: part two"\n---\n', '---\n# a remark\ntitle: x\ntags:\n  - a\n  - b c\nurl: https://a.b/c\n---\n', '---\ntags: [a, b-c]\ncreated: 2027-01-01\nempty:\n---']) expect(isPlainBlock(block), block).toBe(true);
    for (const [what, block] of Object.entries(NOT_PLAIN)) expect(isPlainBlock(block), what).toBe(false);
  });

  it('the page knows the notes that get no id, and makes an id as the server does', () => {
    for (const path of ['a.md', 'memory/a.md', 'skills/x/SKILL.md', 'projects/p/memory/a.md', 'projects/p/a.md', 'projects/p/q/memory/a.md', 'my/skills/a.md', 'global-notes.md', 'Global-Notes.md', 'x/global-notes.md', 'memory.md']) expect(frontmatter.hasPathId(path), path).toBe(noteIdFromPath(path));
    for (let i = 0; i < 100; i++) expect(frontmatter.mintNoteId()).toMatch(/^n_[0-9a-z]{11}$/);
    expect(generateNoteId()).toMatch(/^n_[0-9a-z]{11}$/);
  });
});

const ANY: Array<(r: Random, k: number) => string> = [
  (_r, k) => `<!-- remark ${k} -->`,
  (r, k) => `<!-- remark ${k}\n${r.pick(['over two lines', '* not a list', '---'])} -->`,
  (_r, k) => `[ref${k}]: https://example.com/${k}`,
  (_r, k) => `[ref${k}]: <https://example.com/${k}> "the title"`,
  (_r, k) => `<div class="n${k}">\n\n</div>`,
  (_r, k) => `word${k} <span>in a tag</span>`,
  (_r, k) => `* star${k}\n* another`,
  (_r, k) => `+ plus${k}`,
  (_r, k) => `para${k}\n\n\n\nq${k}`,
  (_r, k) => `a  b${k}`,
  (_r, k) => `head${k}\n===`,
  (_r, k) => `__bold${k}__ and _slanted_`,
  (_r, k) => `|a|b|\n|---|---|\n|${k}|2|`,
];
const SEEDS = Number(process.env.KEEP_SOURCE_SEEDS ?? 60), FROM = Number(process.env.KEEP_SOURCE_FROM ?? 0);

/**
 * Lines typed in the raw view at any of three places, letters typed in the rendered view, at any moment of a save,
 * with a server that answers at once, late, or not at all for a while, another writer, and the note left and opened
 * again. The file at the end is the text that is made by doing the same to a plain string.
 */
describe('any line typed in the raw view is in the note byte for byte', () => {
  const batch = 20;
  for (let from = FROM; from < FROM + SEEDS; from += batch) it(`seeds ${from} to ${Math.min(from + batch, FROM + SEEDS) - 1}`, async () => {
    for (let seed = from; seed < Math.min(from + batch, FROM + SEEDS); seed++) {
      const r = random(seed), path = `n${seed}.md`, did: string[] = [];
      server.away = false; server.slow = r.pick([0, 0, 700, 1_200, 2_500]);
      // Each place has its own line, so that two writers never change the same one or the one next to it.
      const bare = r.upTo(4) === 0; // no id yet
      let want = `top\n\n* keep\n\n\n\nmiddle\n\n<!-- here before -->\n\nbottom\n\n[old]: https://example.com/old\n\ntheirs\n\nend\n`;
      server.files.set(path, bare ? want : ID + want);
      await show(path);
      let others = 0, plan = '';
      for (let k = 0, steps = 3 + r.upTo(6); k < steps; k++) {
        const place = r.pick(['top', 'middle', 'bottom']);
        const step = !plan && r.upTo(8) === 0 ? 'frontmatter' : r.pick(['raw', 'raw', 'raw', 'rendered', 'rendered', 'leave', 'away', 'theirs']);
        did.push(`${step} ${place}`);
        if (step === 'frontmatter') {
          plan = r.pick([PLAN, '---\n# a remark\ntitle: x\n---\n', '---\ntags:\n  - a\n---\n', ...Object.values(NOT_PLAIN)]);
          await typeRaw((s) => plan + s); want = plan + want;
        } else if (step === 'raw') {
          const line = r.pick(ANY)(r, k), put = (s: string) => s.replace(new RegExp(`^(?=${place})`, 'm'), () => `${line}\n\n`);
          await typeRaw(put); want = put(want);
        } else if (step === 'rendered') {
          const put = (s: string) => s.replace(new RegExp(`^${place}`, 'm'), (m) => `${m}${k}`);
          await typeRendered(place, String(k)); want = put(want);
        } else if (step === 'leave') {
          await show('b.md'); await pass(r.pick([0, 300, 900])); await show(path); await pass(0);
        } else if (step === 'away') server.away = !server.away;
        else if (!server.away) {
          await pass(12_000); // one writer at a time: who wrote first is not what this asks
          const put = (s: string) => s.replace(/^theirs.*$/m, `theirs ${others}`);
          others++;
          server.files.set(path, put(server.files.get(path)!)); want = put(want);
          if (r.upTo(2)) { await show('b.md'); await show(path); await pass(50); }
        }
        await pass(r.pick([0, 120, 600, 900, 1_600]));
      }
      server.away = false;
      await pass(60_000);
      const id = noteIdOf(server.files.get(path)!);
      if (id !== null) want = Object.values(NOT_PLAIN).includes(plan) ? `---\nid: ${id}\n---\n${want}` : stampId(want, id);
      expect(server.files.get(path), `seed ${seed}, a save takes ${server.slow} ms: ${did.join(', ')}`).toBe(want);
      await show('b.md'); await pass(5_000);
    }
  }, 120_000);
});
