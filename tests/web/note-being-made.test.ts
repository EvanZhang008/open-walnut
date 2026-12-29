/**
 * A note the person is making (New note, Create in the palette, a link to a note not there yet) is open,
 * empty and typed in before its file is written (useNoteContent `mayCreate`, `whenMade`).
 *
 * Its words may come in the very first draw, before the hook's own effect took the note as the open one:
 * they are its unsaved words all the same. Nothing the hook says of the note before it is said of this
 * one: the page took its time of writing for this note's, and closed the tab of a note that "was deleted".
 * And the server's word of the file just made is no other writer's change.
 *
 * Real React over linkedom; the notes API is a fake disk, the editor a stand-in with the few members
 * the hook reads.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseHTML } from 'linkedom';
import { createElement, act, useLayoutEffect } from '../../web/node_modules/react/index.js';
import { createRoot } from '../../web/node_modules/react-dom/client.js';

const disk = vi.hoisted(() => ({
  files: new Map<string, string>(),
  saves: [] as Array<{ path: string; content: string; expectedHash?: string }>,
  reads: [] as string[],
}));
const ws = vi.hoisted(() => ({ handlers: new Map<string, (data: unknown) => void>() }));
const hashOf = (s: string) => `h${s.length}:${[...s].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 7)}`;

vi.mock('@/api/notes-v2', () => ({
  createNote: async (p: string, content = '') => {
    if (disk.files.has(p)) throw Object.assign(new Error('exists'), { status: 409 });
    disk.files.set(p, content);
    return { path: p };
  },
  fetchNoteContent: async (p: string) => {
    disk.reads.push(p);
    const content = disk.files.get(p);
    if (content == null) throw Object.assign(new Error('Note not found'), { status: 404 });
    return { content, updatedAt: '2026-11-11T00:00:00.000Z', contentHash: hashOf(content) };
  },
  saveNoteContent: async (p: string, content: string, expectedHash?: string) => {
    disk.saves.push({ path: p, content, expectedHash });
    const current = disk.files.get(p);
    if (expectedHash && current != null && hashOf(current) !== expectedHash) {
      const { ApiError } = await import('../../web/src/api/client');
      throw new ApiError(409, 'Content was modified externally', {});
    }
    disk.files.set(p, content);
    return { updatedAt: '2026-11-11T00:00:01.000Z', contentHash: hashOf(content) };
  },
}));
vi.mock('@/hooks/useWebSocket', () => ({
  useEvent: (name: string, fn: (data: unknown) => void) => { ws.handlers.set(name, fn); },
}));
vi.mock('@/api/ws', () => ({ wsClient: { onEvent: () => {} } }));
vi.mock('@/utils/log', () => ({ log: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} } }));
vi.mock('@/api/leader-presence', () => ({ leaderErrorMessage: () => null }));
vi.mock('@/utils/markdown', () => ({ entityRefsToMarkdownLinks: (s: string) => s }));
vi.mock('@/components/notes/notes-content-preprocess', () => ({ normalizeForEditor: (s: string) => s }));
vi.mock('@/components/notes/editor-keep-source', () => ({
  markdownKeepingSource: (ed: { storage: { markdown: { getMarkdown: () => string } } }) => ed.storage.markdown.getMarkdown(),
  loadsAs: () => false,
}));

vi.mock('@/components/notes/editor-merge', () => ({ showInEditor: (ed: { md: string }, body: string) => { ed.md = body; } }));

const { useNoteContent } = await import('../../web/src/hooks/useNoteContent');
const { splitFrontmatter } = await import('../../web/src/components/notes/frontmatter');
const { clearNoteContentCache } = await import('../../web/src/stores/note-content-cache');
const { resetDocSaveSignals } = await import('../../web/src/stores/file-save-signal');
const { isAutoNamed, markAutoNamed, resetAutoNamesForTests } = await import('../../web/src/components/notes/note-auto-name');


type Hook = ReturnType<typeof useNoteContent>;
let hook: Hook;
/** What each draw said of the note. */
const draws: Array<{ path: string | null; loading: boolean; content: string | null; updatedAt: string | null }> = [];
const making = new Map<string, Promise<string> | undefined>();
/** Typed as soon as `path` is drawn, before the hook's own effect of that draw. */
let typeAtOnce: { path: string; editor: ReturnType<typeof fakeEditor> } | null = null;

function Probe({ path }: { path: string | null }) {
  hook = useNoteContent(path, { mayCreate: (p) => making.has(p), whenMade: (p) => making.get(p) });
  draws.push({ path, loading: hook.loading, content: hook.content, updatedAt: hook.updatedAt });
  useLayoutEffect(() => {
    if (typeAtOnce?.path !== path) return;
    hook.onEditorUpdate(typeAtOnce.editor as never);
    typeAtOnce = null;
  });
  return null;
}

let root: { render: (n: unknown) => void; unmount: () => void } | null = null;
async function settle(ms: number): Promise<void> {
  await act(async () => { await vi.advanceTimersByTimeAsync(ms); });
}
async function show(path: string | null): Promise<void> {
  if (!root) root = createRoot((globalThis as unknown as { document: Document }).document.createElement('div'));
  await act(async () => { root!.render(createElement(Probe, { path })); });
  await settle(0);
}
/** The editor members useNoteContent reads; a merge shows in it. */
function fakeEditor(md: string) {
  const ed = {
    isDestroyed: false,
    md,
    storage: { markdown: { getMarkdown: () => ed.md } },
    state: { selection: { from: 0, to: 0 }, doc: { content: { size: 0 } } },
    on: () => {},
  };
  return ed;
}
/** The server writes the file of a new note, and says so before it answers. */
function making201(path: string) {
  let answer!: () => void;
  making.set(path, new Promise<string>((resolve) => { answer = () => resolve(path); }));
  const write = (content = FM) => {
    disk.files.set(path, content);
    ws.handlers.get('notes:updated')?.({ source: `notes/${path.replace(/\.md$/, '')}`, contentHash: hashOf(content) });
  };
  return { write, answer };
}
const FM = '---\nid: n1\n---\n';

beforeAll(() => {
  const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>');
  const g = globalThis as unknown as Record<string, unknown>;
  g.window = dom.window;
  g.document = dom.document;
  g.IS_REACT_ACT_ENVIRONMENT = true;
});
beforeEach(() => {
  vi.useFakeTimers();
  disk.files.clear();
  disk.saves.length = 0;
  disk.reads.length = 0;
  ws.handlers.clear();
  draws.length = 0;
  making.clear();
  typeAtOnce = null;
  clearNoteContentCache();
  resetDocSaveSignals();
  resetAutoNamesForTests();
});
afterEach(async () => {
  if (root) { await act(async () => { root!.unmount(); }); root = null; }
  vi.useRealTimers();
});

describe('a note being made', () => {
  it('is empty and ready from its first draw, and says nothing of the note before it', async () => {
    disk.files.set('Old.md', `${FM}old words\n`);
    await show('Old.md');
    expect(hook.updatedAt).not.toBeNull();
    making.set('New.md', undefined);
    await show('New.md');
    const first = draws.find((d) => d.path === 'New.md');
    expect(first).toEqual({ path: 'New.md', loading: false, content: '', updatedAt: null });
    expect(draws.filter((d) => d.path === 'New.md' && (d.loading || d.updatedAt !== null))).toEqual([]);
  });

  it('keeps words typed in its first draw, before the hook had taken it as the open note', async () => {
    disk.files.set('Old.md', `${FM}old words\n`);
    await show('Old.md');
    making.set('New.md', undefined);
    typeAtOnce = { path: 'New.md', editor: fakeEditor('first words') };
    await show('New.md');
    expect(hook.hasUnsavedEdits()).toBe(true);
    await settle(2_000);
    expect(disk.files.get('New.md')).toBe('first words');
    expect(disk.saves.map((s) => s.path), 'nothing of it goes to the note before').toEqual(['New.md']);
  });

  it('sends its first save once its file is written, and starts from that file', async () => {
    const { write, answer } = making201('Untitled.md');
    markAutoNamed('Untitled.md');
    typeAtOnce = { path: 'Untitled.md', editor: fakeEditor('first words') };
    await show('Untitled.md');
    await settle(2_000);
    expect(disk.saves, 'while the write is out').toEqual([]);
    await act(async () => { write(); answer(); });
    await settle(2_000);
    expect(disk.saves).toEqual([{ path: 'Untitled.md', content: `${FM}first words`, expectedHash: hashOf(FM) }]);
    expect(hook.pendingExternal).toBeNull();
    expect(isAutoNamed('Untitled.md'), 'its own write is no other writer').toBe(true);
  });

  const lines = (path: string) => splitFrontmatter(disk.files.get(path)!).body.trim().split('\n').sort();
  // A save with no hash is written over whatever is there, so none goes out while a note may have text.
  const THEIRS = `${FM}from someone else\n`;
  for (const [what, prepare] of [
    ['wrote in the file while its write was out', (w: ReturnType<typeof making201>) => { w.write(); w.write(THEIRS); w.answer(); }],
    ['had a note of that name', (w: ReturnType<typeof making201>) => { disk.files.set('Untitled.md', THEIRS); w.answer(); }],
  ] as const) {
    it(`keeps the text of someone who ${what}, with the words typed`, async () => {
      const w = making201('Untitled.md');
      markAutoNamed('Untitled.md');
      typeAtOnce = { path: 'Untitled.md', editor: fakeEditor('first words') };
      await show('Untitled.md');
      await act(async () => { prepare(w); });
      await settle(5_000);
      expect(isAutoNamed('Untitled.md')).toBe(false);
      expect(lines('Untitled.md')).toEqual(['first words', 'from someone else']);
    });
  }

  it('left before its file was read, brings its words into that file, or into the note that was there', async () => {
    disk.files.set('Old.md', `${FM}old words\n`);
    const mine = making201('Mine.md');
    typeAtOnce = { path: 'Mine.md', editor: fakeEditor('my words') };
    await show('Mine.md');
    const taken = making201('Taken.md');
    typeAtOnce = { path: 'Taken.md', editor: fakeEditor('more words') };
    await show('Taken.md');
    await show('Old.md');
    disk.files.set('Taken.md', THEIRS);
    await act(async () => { mine.write(); mine.answer(); taken.answer(); });
    await settle(5_000);
    expect(lines('Mine.md')).toEqual(['my words']);
    expect(lines('Taken.md')).toEqual(['from someone else', 'more words']);
  });

  it('is not saved over a note someone made after it was read as not there', async () => {
    making.set('Link.md', undefined);
    await show('Link.md');
    await act(async () => { hook.onEditorUpdate(fakeEditor('first words') as never); });
    disk.files.set('Link.md', THEIRS);
    await act(async () => { ws.handlers.get('notes:updated')?.({ source: 'notes/Link', contentHash: hashOf(THEIRS) }); });
    await settle(5_000);
    expect(lines('Link.md')).toEqual(['first words', 'from someone else']);
  });
});
