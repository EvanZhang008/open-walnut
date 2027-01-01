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

import { ApiError } from '../../web/src/api/api-error';

const disk = vi.hoisted(() => ({
  files: new Map<string, string>(),
  saves: [] as Array<{ path: string; content: string; expectedHash?: string }>,
  /** The server cannot be reached. */
  offline: false,
  /** While set, a read waits for it, and answers with the file as it is then. */
  readGate: null as Promise<void> | null,
  /** While set, a save waits for it before it reaches the disk. */
  saveGate: null as Promise<void> | null,
  reads: [] as string[],
}));
const ws = vi.hoisted(() => ({ handlers: new Map<string, (data: unknown) => void>() }));
const hashOf = (s: string) => `h${s.length}:${[...s].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 7)}`;

vi.mock('@/api/notes-v2', () => ({
  createNote: async (p: string, content = '') => {
    if (disk.files.has(p)) throw new ApiError(409, 'exists');
    disk.files.set(p, content);
    return { path: p };
  },
  fetchNoteContent: async (p: string) => {
    disk.reads.push(p);
    if (disk.offline) throw new TypeError('Failed to fetch');
    if (disk.readGate) await disk.readGate;
    const content = disk.files.get(p);
    if (content == null) throw new ApiError(404, 'Note not found');
    return { content, updatedAt: '2026-11-11T00:00:00.000Z', contentHash: hashOf(content) };
  },
  noteSaveLanded: async () => ({ landed: false }),
  saveNoteContent: async (p: string, content: string, expectedHash?: string) => {
    if (disk.saveGate) await disk.saveGate;
    if (disk.offline) throw new TypeError('Failed to fetch');
    disk.saves.push({ path: p, content, expectedHash });
    const current = disk.files.get(p);
    // The server never makes a note again for a save that names a version of it.
    if (expectedHash && current == null) throw new ApiError(410, 'Note was deleted', {});
    if (expectedHash && current != null && hashOf(current) !== expectedHash) {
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
  untouchedMarkdown: (_ed: unknown, seed: string) => seed,
  quickMarkdown: (ed: { storage: { markdown: { getMarkdown: () => string } } }) => ed.storage.markdown.getMarkdown(),
  readAhead: () => {},
  leavingMarkdown: (ed: { storage: { markdown: { getMarkdown: () => string } } }) => ed.storage.markdown.getMarkdown(),
  sourceOf: (_ed: unknown, written: string | null) => written,
  setSource: () => {},
  loadsAs: () => false,
}));

/** Times a text cannot be shown in the editor. */
const shown = vi.hoisted(() => ({ fails: 0 }));
vi.mock('@/components/notes/editor-merge', () => ({ showInEditor: (ed: { md: string }, body: string) => {
  if (shown.fails-- > 0) throw new Error('cannot be shown');
  ed.md = body;
} }));

const { useNoteContent } = await import('../../web/src/hooks/useNoteContent');
const { copiesSettled, setCopiesAdapterForTests } = await import('../../web/src/components/notes/unsaved-copies');
const { listUnsavedWork } = await import('../../web/src/utils/unsaved-work');
const { moveUnsavedText } = await import('../../web/src/components/notes/departed-note-save');
const { forgetHeld, heldPaths } = await import('../../web/src/hooks/useNoteGone');
const { splitFrontmatter } = await import('../../web/src/components/notes/frontmatter');
const { clearNoteContentCache } = await import('../../web/src/stores/note-content-cache');
const { resetDocSaveSignals } = await import('../../web/src/stores/file-save-signal');
const { isAutoNamed, markAutoNamed, resetAutoNamesForTests } = await import('../../web/src/components/notes/note-auto-name');


type Hook = ReturnType<typeof useNoteContent>;
let hook: Hook;
/** What each draw said of the note. */
const draws: Array<{ path: string | null; loading: boolean; content: string | null; updatedAt: string | null }> = [];
const making = new Map<string, Promise<string> | undefined>();
/** Names the page picked itself: what it does when another note turns out to have one (`nameTaken`). */
const picked = new Map<string, () => boolean>();
/** Typed as soon as `path` is drawn, before the hook's own effect of that draw. */
let typeAtOnce: { path: string; editor: ReturnType<typeof fakeEditor> } | null = null;

function Probe({ path }: { path: string | null }) {
  hook = useNoteContent(path, { mayCreate: (p) => making.has(p), whenMade: (p) => making.get(p), nameTaken: (p) => picked.get(p)?.() ?? false });
  draws.push({ path, loading: hook.loading, content: hook.content, updatedAt: hook.updatedAt });
  useLayoutEffect(() => {
    if (typeAtOnce?.path !== path) return;
    hook.onEditorUpdate(typeAtOnce.editor as never);
    typeAtOnce = null;
  });
  return createElement('span', { className: `notes-save-status ${hook.saveStatus}` });
}

/** This browser's own storage of words the server has not taken. */
const copies = new Map<string, import('../../web/src/components/notes/unsaved-copies').UnsavedCopy>();
const copied = async (): Promise<string[]> => { await act(async () => { await copiesSettled(); }); return [...copies.values()].map((c) => c.md); };

let root: { render: (n: unknown) => void; unmount: () => void } | null = null;
async function settle(ms: number): Promise<void> {
  await act(async () => { await vi.advanceTimersByTimeAsync(ms); });
}
/** The path drawn last. */
let at: string | null = null;
/** The page follows a note to another path: a draw of its own, inside the act that brought it. */
function draw(path: string | null): void {
  at = path;
  root!.render(createElement(Probe, { path }));
}
async function show(path: string | null): Promise<void> {
  if (!root) { const box = document.createElement('div'); document.body.append(box); root = createRoot(box); }
  await act(async () => { draw(path); });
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
  setCopiesAdapterForTests({
    get: async (k) => copies.get(k) ?? null,
    put: async (k, r) => { copies.set(k, r); },
    delete: async (k) => { copies.delete(k); },
    keysWithPrefix: async (prefix) => [...copies.keys()].filter((k) => k.startsWith(prefix)),
    agesOldestFirst: async () => [...copies].map(([key, r]) => ({ key, updatedAt: r.updatedAt })),
  });
});
beforeEach(() => {
  vi.useFakeTimers();
  disk.files.clear();
  disk.saves.length = 0;
  disk.reads.length = 0;
  disk.offline = false;
  disk.readGate = null;
  disk.saveGate = null;
  copies.clear();
  ws.handlers.clear();
  draws.length = 0;
  making.clear();
  picked.clear();
  shown.fails = 0;
  typeAtOnce = null;
  clearNoteContentCache();
  resetDocSaveSignals();
  resetAutoNamesForTests();
});
afterEach(async () => {
  if (root) { await act(async () => { root!.unmount(); }); root = null; }
  // What a test left on its way ends with it.
  disk.offline = false;
  disk.readGate = null;
  disk.saveGate = null;
  await settle(300_000);
  for (const path of heldPaths()) forgetHeld(path);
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

  it('left and opened again before its file was read, is not saved over a note that was there', async () => {
    disk.files.set('Old.md', `${FM}old words\n`);
    const taken = making201('Taken.md');
    disk.files.set('Taken.md', THEIRS);
    typeAtOnce = { path: 'Taken.md', editor: fakeEditor('first words') };
    await show('Taken.md');
    await show('Old.md');
    await show('Taken.md');
    expect(hook.content, 'the words are there again').toBe('first words');
    await act(async () => { hook.onEditorUpdate(fakeEditor('first words, and more') as never); });
    await settle(3_000);
    expect(disk.files.get('Taken.md'), 'nothing goes out before the answer').toBe(THEIRS);
    await act(async () => { taken.answer(); });
    await settle(5_000);
    expect(lines('Taken.md')).toEqual(['first words, and more', 'from someone else']);
  });

  it('counts its words as unsaved, and keeps a copy of them, while its write is out', async () => {
    const { write, answer } = making201('Untitled.md');
    typeAtOnce = { path: 'Untitled.md', editor: fakeEditor('first words') };
    await show('Untitled.md');
    await settle(2_000);
    expect(listUnsavedWork(document, null).map((u) => u.what)).toEqual(['A note that is still saving']);
    expect(await copied()).toEqual(['first words']);
    await act(async () => { write(); answer(); });
    await settle(2_000);
    expect(lines('Untitled.md')).toEqual(['first words']);
    expect(await copied(), 'they are in the note').toEqual([]);
    await settle(3_000);
    expect(listUnsavedWork(document, null)).toEqual([]);
  });

  for (const left of [false, true]) {
    it(`is made with its words once a server that could not be reached is back${left ? ', left meanwhile' : ''}, and is not called deleted`, async () => {
      disk.files.set('Old.md', `${FM}old words\n`);
      const { answer } = making201('Untitled.md');
      typeAtOnce = { path: 'Untitled.md', editor: fakeEditor('first words') };
      await show('Untitled.md');
      if (left) await show('Old.md');
      disk.offline = true;
      await act(async () => { answer(); });
      await settle(left ? 60_000 : 600_000);
      expect(await copied()).toEqual(['first words']);
      expect(hook.pendingExternal).toBeNull();
      disk.offline = false;
      await settle(30_000);
      expect(lines('Untitled.md')).toEqual(['first words']);
      if (left) await show('Untitled.md');
      expect(hook.pendingExternal).toBeNull();
    });
  }

  it('left, and the server not reached for minutes: its words are held as not saved, never as deleted', async () => {
    disk.files.set('Old.md', `${FM}old words\n`);
    const { answer } = making201('Untitled.md');
    typeAtOnce = { path: 'Untitled.md', editor: fakeEditor('first words') };
    await show('Untitled.md');
    await show('Old.md');
    disk.offline = true;
    await act(async () => { answer(); });
    await settle(600_000);
    disk.offline = false;
    await show('Untitled.md');
    expect(hook.content).toBe('first words');
    expect(hook.pendingExternal).toMatchObject({ stillThere: true });
  });

  it('deleted before its file was read, is first saved with the text that was in it', async () => {
    const { answer } = making201('Untitled.md');
    disk.files.set('Untitled.md', THEIRS);
    typeAtOnce = { path: 'Untitled.md', editor: fakeEditor('first words') };
    await show('Untitled.md');
    let passed = false;
    await act(async () => { void hook.beforeDelete('Untitled.md').then(() => { passed = true; }); });
    await settle(1_000);
    expect(passed).toBe(false);
    expect(disk.files.get('Untitled.md')).toBe(THEIRS);
    await act(async () => { answer(); });
    await settle(3_000);
    expect(passed).toBe(true);
    expect(lines('Untitled.md')).toEqual(['first words', 'from someone else']);
  });

  it('renamed before its file was read, keeps the text that was in it', async () => {
    making.set('Untitled.md', undefined);
    disk.files.set('Untitled.md', THEIRS);
    let open!: () => void;
    disk.readGate = new Promise<void>((resolve) => { open = resolve; });
    typeAtOnce = { path: 'Untitled.md', editor: fakeEditor('first words') };
    await show('Untitled.md');
    const move = async () => { disk.files.set('Named.md', disk.files.get('Untitled.md')!); disk.files.delete('Untitled.md'); };
    await act(async () => { void hook.renameOpenNote('Untitled.md', 'Named.md', move, () => { void show('Named.md'); }, true); });
    await settle(1_000);
    await act(async () => { open(); disk.readGate = null; });
    await settle(5_000);
    expect(disk.files.has('Untitled.md')).toBe(false);
    expect(lines('Named.md')).toEqual(['first words', 'from someone else']);
  });

  it('left, then renamed before its file was read, keeps the text that was in it', async () => {
    disk.files.set('Old.md', `${FM}old words\n`);
    making.set('Untitled.md', undefined);
    disk.files.set('Untitled.md', THEIRS);
    let open!: () => void;
    disk.readGate = new Promise<void>((resolve) => { open = resolve; });
    typeAtOnce = { path: 'Untitled.md', editor: fakeEditor('first words') };
    await show('Untitled.md');
    await show('Old.md');
    disk.files.set('Named.md', THEIRS);
    disk.files.delete('Untitled.md');
    moveUnsavedText('Untitled.md', 'Named.md');
    await act(async () => { open(); disk.readGate = null; });
    await settle(5_000);
    expect(disk.files.has('Untitled.md')).toBe(false);
    expect(lines('Named.md')).toEqual(['first words', 'from someone else']);
  });

  /** Rename the note open at `from`; its move is on the server until the answer. */
  async function renaming(from: string, to: string): Promise<() => Promise<void>> {
    let answer!: () => void;
    const gate = new Promise<void>((resolve) => { answer = resolve; });
    const move = async () => { await gate; disk.files.set(to, disk.files.get(from)!); disk.files.delete(from); };
    await act(async () => { void hook.renameOpenNote(from, to, move, () => { if (at === from) draw(to); }, true); });
    return () => act(async () => { answer(); });
  }

  for (const [what, before] of [['a note being made', ''], ['a note that is there', 'b words\n']] as const) {
    it(`words typed in ${what} are saved while the rename of the note before is still out`, async () => {
      disk.files.set('A.md', `${FM}a words\n`);
      disk.files.set('B.md', `${FM}${before}`);
      await show('A.md');
      const answer = await renaming('A.md', 'A2.md');
      if (!before) making.set('B.md', undefined);
      await show('B.md');
      await act(async () => { hook.onEditorUpdate(fakeEditor(`${before}typed`) as never); });
      await settle(5_000);
      expect(lines('B.md')).toEqual([...(before ? ['b words'] : []), 'typed']);
      await answer();
      await settle(5_000);
      expect(lines('A2.md'), 'and the rename went on').toEqual(['a words']);
      expect(await copied()).toEqual([]);
    });
  }

  it('words typed while its own rename is out show as saving and have a copy, and follow it when it was left and opened again', async () => {
    disk.files.set('Old.md', `${FM}old words\n`);
    disk.files.set('A.md', `${FM}a words\n`);
    await show('A.md');
    const answer = await renaming('A.md', 'A2.md');
    await show('Old.md');
    await show('A.md');
    await act(async () => { hook.onEditorUpdate(fakeEditor('a words\nmore') as never); });
    await settle(2_000);
    expect(hook.saveStatus).toBe('saving');
    expect(await copied()).toEqual([`${FM}a words\nmore`]);
    expect(disk.saves).toEqual([]);
    await answer();
    await settle(5_000);
    expect(lines('A2.md')).toEqual(['a words', 'more']);
    expect(disk.files.has('A.md')).toBe(false);
    expect(hook.pendingExternal).toBeNull();
    expect(await copied()).toEqual([]);
  });

  /** New note picked `Taken.md`; when that is another note, the page makes it at `Next.md` and moves what is open or left there. */
  function pick(path = 'Taken.md', next = 'Next.md') {
    markAutoNamed(path);
    picked.set(path, () => {
      picked.delete(path);
      making.set(path, (async () => {
        await Promise.resolve();
        disk.files.set(next, FM);
        if (await hook.renameOpenNote(path, next, null, () => { making.set(next, undefined); draw(next); }, true) === 'busy') moveUnsavedText(path, next);
        return next;
      })());
      return true;
    });
  }

  it('its name found taken while the rename of the note before is out, its words go to the next name', async () => {
    disk.files.set('A.md', `${FM}a words\n`);
    await show('A.md');
    const answer = await renaming('A.md', 'A2.md');
    pick();
    making.set('Taken.md', undefined);
    disk.files.set('Taken.md', THEIRS);
    typeAtOnce = { path: 'Taken.md', editor: fakeEditor('first words') };
    await show('Taken.md');
    await settle(10_000);
    await answer();
    await settle(10_000);
    expect(disk.files.get('Taken.md')).toBe(THEIRS);
    expect(lines('Next.md')).toEqual(['first words']);
    expect(lines('A2.md')).toEqual(['a words']);
    expect(at).toBe('Next.md');
    expect(hook.pendingExternal).toBeNull();
  });

  for (const when of ['open', 'left before it was read', 'made by someone after it was read as not there'] as const) {
    it(`${when}, with a name New note picked that is another note's, never puts its words into that note`, async () => {
      disk.files.set('Old.md', `${FM}old words\n`);
      pick();
      let answer!: () => void;
      making.set('Taken.md', new Promise((resolve) => { answer = () => resolve('Taken.md'); })); // the write failed without saying why
      const later = when.startsWith('made');
      if (!later) disk.files.set('Taken.md', THEIRS);
      if (!later) typeAtOnce = { path: 'Taken.md', editor: fakeEditor('first words') };
      await show('Taken.md');
      if (when.startsWith('left')) await show('Old.md');
      await act(async () => { answer(); });
      if (later) {
        await settle(100);
        await act(async () => { hook.onEditorUpdate(fakeEditor('first words') as never); });
        disk.files.set('Taken.md', THEIRS);
        await act(async () => { ws.handlers.get('notes:updated')?.({ source: 'notes/Taken', contentHash: hashOf(THEIRS) }); });
      }
      await settle(10_000);
      expect(disk.files.get('Taken.md')).toBe(THEIRS);
      expect(lines('Next.md')).toEqual(['first words']);
      expect(hook.pendingExternal).toBeNull();
      expect(hook.hasUnsavedEdits()).toBe(false);
      expect(await copied()).toEqual([]);
    });
  }

  it('left, and never read: its words go beside the note that has the name New note picked', async () => {
    disk.files.set('Old.md', `${FM}old words\n`);
    markAutoNamed('Taken.md');
    const { answer } = making201('Taken.md');
    typeAtOnce = { path: 'Taken.md', editor: fakeEditor('first words') };
    await show('Taken.md');
    await show('Old.md');
    disk.files.set('Taken.md', THEIRS);
    await act(async () => { answer(); });
    await settle(10_000);
    expect(disk.files.get('Taken.md')).toBe(THEIRS);
    expect(lines('Taken (restored).md')).toEqual(['first words']);
  });

  it('is still saved when what was read cannot be shown', async () => {
    making.set('Link.md', undefined);
    disk.files.set('Link.md', THEIRS);
    typeAtOnce = { path: 'Link.md', editor: fakeEditor('first words') };
    shown.fails = 1;
    await show('Link.md');
    await settle(10_000);
    expect(lines('Link.md')).toEqual(['first words', 'from someone else']);
    expect(hook.hasUnsavedEdits()).toBe(false);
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

  it('shows nothing of another note that has its name when the window is looked at again', async () => {
    const { answer } = making201('Taken.md');
    await show('Taken.md');
    disk.files.set('Taken.md', THEIRS);
    await act(async () => { window.dispatchEvent(new window.Event('focus')); });
    await settle(1_000);
    expect(hook.content).toBe('');
    await act(async () => { answer(); });
    await settle(1_000);
    expect(hook.content, 'shown once its own file is read').toBe('from someone else\n');
  });

  describe('words typed while a save is still out', () => {
    /** A save of `path` is on its way and is not answered until the call. */
    async function slowSave(path: string, text: string) {
      disk.files.set(path, `${FM}old words\n`);
      await show(path);
      let open!: () => void;
      disk.saveGate = new Promise<void>((resolve) => { open = resolve; });
      await act(async () => { hook.onEditorUpdate(fakeEditor(text) as never); });
      await settle(500);
      expect(hook.saveStatus).toBe('saving');
      return () => act(async () => { disk.saveGate = null; open(); });
    }

    it('in a new note, the save being that of the note before it: a copy is kept, they show, and they are saved after it', async () => {
      const answered = await slowSave('Old.md', 'old words\nmore');
      const { write, answer } = making201('New.md');
      await show('New.md');
      await act(async () => { write(); answer(); });
      await act(async () => { hook.onEditorUpdate(fakeEditor('new words') as never); });
      await settle(2_000);
      expect(hook.saveStatus).toBe('saving');
      expect(listUnsavedWork(document, null).length, 'this note, and the save of the one before').toBe(2);
      expect((await copied()).map((md) => splitFrontmatter(md).body)).toContain('new words');
      await answered();
      await settle(5_000);
      expect(lines('New.md')).toEqual(['new words']);
      expect(lines('Old.md')).toEqual(['more', 'old words']);
      expect(await copied()).toEqual([]);
    });

    it('in the same note: the copy is of all of them, also when that save fails', async () => {
      const answered = await slowSave('Old.md', 'old words\nmore');
      await act(async () => { hook.onEditorUpdate(fakeEditor('old words\nmore\nand more') as never); });
      await settle(500);
      expect(hook.saveStatus).toBe('saving');
      expect(await copied()).toEqual([`${FM}old words\nmore\nand more`]);
      disk.offline = true;
      await answered();
      await settle(0);
      expect(await copied()).toEqual([`${FM}old words\nmore\nand more`]);
      disk.offline = false;
      await settle(5_000);
      expect(lines('Old.md')).toEqual(['and more', 'more', 'old words']);
      expect(await copied()).toEqual([]);
    });
  });

  it('words typed while the note is being renamed keep their copy when it is left, until they are at the new name', async () => {
    disk.files.set('Old.md', `${FM}old words\n`);
    disk.files.set('A.md', `${FM}a words\n`);
    await show('A.md');
    const answer = await renaming('A.md', 'B.md');
    await act(async () => { hook.onEditorUpdate(fakeEditor('a words\nmore') as never); });
    await settle(1_000);
    await show('Old.md');
    await settle(5_000);
    expect(await copied()).toEqual([`${FM}a words\nmore`]);
    await answer();
    await settle(5_000);
    expect(lines('B.md')).toEqual(['a words', 'more']);
    expect(await copied()).toEqual([]);
  });
});
