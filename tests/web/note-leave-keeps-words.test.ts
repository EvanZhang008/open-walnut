/**
 * The page goes while a note is being typed in: a reload, a closed tab, a phone that hides it and ends it
 * without another word, or a crash with no word at all. Every key pressed before is in that note when the
 * next page is up (after a crash, all but the last second), once, and in no other note
 * (web/src/hooks/useNoteContent.ts keepTyped, web/src/components/notes/unsaved-copies.ts keepAsPageGoes),
 * and every line nobody touched has the bytes it had. A copy whose save landed never goes into the note
 * again, whatever became of the note since (recover-unsaved.ts whatLanded).
 *
 * Until 2026-12-31 words went into a save or a copy only after half a second without a key, and nothing
 * ran as the page went: a sentence and a reload lost the sentence.
 *
 * Real React over linkedom; the notes API is a fake disk. IndexedDB is a map whose writes stop landing
 * the moment the page goes, as the browser's may; localStorage is a map. The stand-in editor spells a
 * table's rule, a comment and empty lines its own way, as the real one does.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseHTML } from 'linkedom';
import { createElement, act } from '../../web/node_modules/react/index.js';
import { createRoot } from '../../web/node_modules/react-dom/client.js';
import { ApiError } from '../../web/src/api/api-error';

const disk = vi.hoisted(() => ({
  files: new Map<string, string>(),
  /** No request gets to the server: also one sent as the page goes. */
  offline: false,
  /** No save gets to the server, and the page that sent it hears nothing: it is gone by then. */
  silent: false,
  /** Runs once, as the next save gets to the server. */
  beforeSave: null as (() => void) | null,
  /** The next save's id was asked about by another page, while this one was frozen. */
  ended: false,
  /** Saves that got there wait for this with their answer. */
  answers: null as Promise<void> | null,
  saves: [] as string[],
  /** The server's answer to each op id (src/web/middleware/op-id.ts). */
  ops: new Map<string, { contentHash: string } | InstanceType<typeof Error>>(),
  /** The server cannot say what became of a save: a restart cut it, or a host stands in for the Mac. */
  forgot: false,
  /** The saves it cannot say it of, when it can of others. */
  cut: new Set<string>(),
  /** So many times the list of notes is asked for before the server has all of it. */
  indexing: 0,
  asked: 0,
  /** What the server says of a save waits for this. */
  saying: null as Promise<void> | null,
}));
const hashOf = (s: string) => `h${s.length}:${[...s].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 7)}`;

vi.mock('@/api/notes-v2', () => ({
  createNote: async (p: string, content = '') => {
    if (disk.offline) throw new TypeError('Failed to fetch');
    if (disk.files.has(p)) throw new ApiError(409, 'exists');
    disk.files.set(p, content);
    return { path: p, contentHash: hashOf(content), updatedAt: '' };
  },
  fetchNoteContent: async (p: string) => {
    if (disk.offline) throw new TypeError('Failed to fetch');
    const content = disk.files.get(p);
    if (content == null) throw new ApiError(404, 'Note not found');
    return { content, updatedAt: '', contentHash: hashOf(content) };
  },
  saveNoteContent: async (p: string, content: string, expectedHash?: string, _origin?: string, op = `unnamed ${disk.ops.size}`) => {
    if (disk.silent) await new Promise(() => {});
    if (disk.offline) throw new TypeError('Failed to fetch');
    disk.saves.push(content);
    disk.beforeSave?.();
    disk.beforeSave = null;
    if (disk.ended) { disk.ended = false; throw new ApiError(400, 'content (string) is required'); }
    const known = disk.ops.get(op);
    if (known instanceof Error) throw known;
    if (known) return { updatedAt: '', ...known };
    const current = disk.files.get(p);
    const refuse = (err: Error) => { disk.ops.set(op, err); throw err; };
    if (current?.includes('walnut_locked: 1')) refuse(new ApiError(423, 'locked'));
    if (expectedHash && current == null) refuse(new ApiError(410, 'Note was deleted'));
    if (expectedHash && hashOf(current!) !== expectedHash) refuse(new ApiError(409, 'changed', {}));
    disk.files.set(p, content);
    disk.ops.set(op, { contentHash: hashOf(content) });
    if (disk.answers) await disk.answers;
    return { updatedAt: '', contentHash: hashOf(content) };
  },
  fetchNotesList: async () => {
    if (disk.offline) throw new TypeError('Failed to fetch');
    if (disk.indexing > 0) { disk.indexing--; return { notes: [], unfinished: 'indexing' }; }
    return { notes: [...disk.files].map(([path, t]) => ({ path, name: path, id: /^id: (\S+)$/m.exec(t)?.[1] })), unfinished: null };
  },
  noteSaveLanded: async (_p: string, op: string) => {
    if (disk.offline) throw new TypeError('Failed to fetch');
    disk.asked++;
    await disk.saying;
    if (disk.offline) throw new TypeError('Failed to fetch');
    const known = disk.ops.get(op);
    if (disk.forgot || disk.cut.has(op)) return null;
    if (known && !(known instanceof Error)) return { landed: true, contentHash: known.contentHash };
    disk.ops.set(op, known ?? new ApiError(400, 'content (string) is required'));
    return { landed: false };
  },
}));
vi.mock('@/hooks/useWebSocket', () => ({ useEvent: () => {} }));
vi.mock('@/api/ws', () => ({ wsClient: { onEvent: () => {} } }));
vi.mock('@/utils/log', () => ({ log: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} } }));
vi.mock('@/api/leader-presence', () => ({ leaderErrorMessage: () => null }));
vi.mock('@/utils/markdown', () => ({ entityRefsToMarkdownLinks: (s: string) => s }));
vi.mock('@/components/notes/notes-content-preprocess', () => ({ normalizeForEditor: (s: string) => s }));
/** `body` in the stand-in editor's own spelling. */
const spelled = (body: string) => body.replaceAll('|---|---|', '| --- | --- |').replace(/<!--.*?-->\n*/g, '').replace(/\n{3,}/g, '\n\n');
vi.mock('@/components/notes/editor-keep-source', async () => {
  const { settleRawText, waitingRawText } = await import('../../web/src/components/notes/unsaved-words');
  const { keepUntouchedSource } = await import('../../web/src/utils/markdown-keep-source');
  return {
    markdownKeepingSource: (ed: { md: string }, seed: string | null, body?: string) => {
      if (body === undefined) settleRawText(ed as never);
      return seed == null ? body ?? ed.md : keepUntouchedSource(seed, spelled(seed), body ?? ed.md);
    },
    untouchedMarkdown: (_ed: unknown, seed: string) => spelled(seed),
    quickMarkdown: (ed: { md: string }) => ed.md,
    readAhead: () => {},
    leavingMarkdown: (ed: { md: string }, seed: string | null) => { const raw = waitingRawText(ed as never); if (raw !== null) return raw; const now = ed.md; return seed === null ? now : keepUntouchedSource(seed, spelled(seed), now); },
    sourceOf: (_ed: unknown, written: string | null) => written,
    loadsAs: () => false,
  };
});
vi.mock('@/components/notes/editor-merge', () => ({ showInEditor: (ed: { md: string }, body: string) => { ed.md = body; } }));

const { useNoteContent } = await import('../../web/src/hooks/useNoteContent');
const { copiesSettled, newPageForTests, setCopiesAdapterForTests } = await import('../../web/src/components/notes/unsaved-copies');
const { recoverUnsavedNotes, resetRecoverForTests } = await import('../../web/src/components/notes/recover-unsaved');
const { leftText, takeBack } = await import('../../web/src/components/notes/departed-note-save');
const { forgetHeld, heldPaths } = await import('../../web/src/hooks/useNoteGone');
const { clearNoteContentCache } = await import('../../web/src/stores/note-content-cache');
const { splitFrontmatter } = await import('../../web/src/components/notes/frontmatter');
const { bindRawText } = await import('../../web/src/components/notes/unsaved-words');
const { watchComposing } = await import('../../web/src/utils/until-composed');

type Copy = import('../../web/src/components/notes/unsaved-copies').UnsavedCopy;
const idb = new Map<string, Copy>();
const local = new Map<string, string>();
/** The page is gone: what it asked of IndexedDB and had no answer to never lands. */
let pageGone = false;
/** The computer's disk is full: IndexedDB takes nothing more, and says so to nobody. */
let idbFull = false;
/** How many letters localStorage has room for. */
let localRoom = Infinity;
/** Runs once, right after a copy was read. */
let afterRead: (() => void) | null = null;
let making: Promise<string> | null = null;
let hook: ReturnType<typeof useNoteContent>;
function Probe({ path }: { path: string }) {
  hook = useNoteContent(path, { mayCreate: () => making !== null, whenMade: () => making ?? undefined });
  return null;
}
let root: { render: (n: unknown) => void };
const settle = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const show = async (path: string) => { await act(async () => { root.render(createElement(Probe, { path })); }); await settle(0); };
const newRoot = () => { root = createRoot(document.createElement('div')); };
let editor: { md: string; isDestroyed: boolean; on: () => void };
const type = (md: string) => act(async () => { editor.md = md; hook.onEditorUpdate(editor as never); });
const fire = (target: EventTarget, name: string) => act(async () => { target.dispatchEvent(new window.Event(name, { bubbles: true })); });
const visibility = (state: string) => Object.defineProperty(document, 'visibilityState', { configurable: true, value: state });

/** The three ways out. A phone's page is hidden and then ended with no word. */
const WAYS = {
  'the page is reloaded': () => fire(window, 'pagehide'),
  'the page is hidden, then ended': () => { visibility('hidden'); return fire(document, 'visibilitychange'); },
} as const;
/** Nothing of the page runs any more, and the next one is up: what it brings back is in its note. */
async function nextPage(finds = () => {}, opened: (() => Promise<void>) | null = null): Promise<string[]> {
  pageGone = true;
  await copiesSettled();
  const now = Date.now();
  vi.clearAllTimers(); // it sets the clock back too
  vi.setSystemTime(now);
  pageGone = false;
  visibility('visible');
  newPageForTests();
  resetRecoverForTests();
  for (const p of heldPaths()) forgetHeld(p);
  for (const p of disk.files.keys()) { const left = leftText(p); if (left) takeBack(left); }
  clearNoteContentCache();
  Object.assign(disk, { offline: false, silent: false, answers: null });
  idbFull = false;
  localRoom = Infinity;
  making = null;
  finds();
  newRoot();
  const beside: string[] = [];
  const done = recoverUnsavedNotes((r) => beside.push(r.beside));
  await opened?.();
  if (pageGone) return beside; // that one was left too
  await settle(20_000);
  await done;
  await copiesSettled();
  return beside;
}
const files = () => Object.fromEntries([...disk.files].map(([p, t]) => [p, splitFrontmatter(t).body.trim()]));
const FM = '---\nid: n1\n---\n';
const open = async (path: string, body: string) => { disk.files.set(path, FM + body); editor = { md: spelled(body), isDestroyed: false, on: () => {} }; await show(path); };

beforeAll(() => {
  const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>');
  Object.assign(globalThis, {
    window: dom.window, document: dom.document, IS_REACT_ACT_ENVIRONMENT: true,
    localStorage: {
      get length() { return local.size; }, key: (i: number) => [...local.keys()][i] ?? null,
      getItem: (k: string) => local.get(k) ?? null, setItem: (k: string, v: string) => { if (v.length > localRoom) throw new Error('QuotaExceededError'); local.set(k, v); }, removeItem: (k: string) => { local.delete(k); },
    },
  });
  watchComposing(document);
});
beforeEach(() => {
  vi.useFakeTimers();
  for (const m of [disk.files, disk.ops, disk.cut, idb, local]) m.clear();
  Object.assign(disk, { offline: false, silent: false, answers: null, saves: [], forgot: false, indexing: 0, asked: 0, saying: null, beforeSave: null, ended: false });
  idbFull = false;
  localRoom = Infinity;
  making = null;
  pageGone = false;
  visibility('visible');
  newPageForTests();
  setCopiesAdapterForTests({
    get: async (k) => { const r = idb.get(k) ?? null; if (r) { afterRead?.(); afterRead = null; } return r; },
    put: async (k, r) => { await Promise.resolve(); if (!pageGone && !idbFull) idb.set(k, r); },
    delete: async (k) => { if (!pageGone) idb.delete(k); },
    keysWithPrefix: async (prefix) => [...idb.keys()].filter((k) => k.startsWith(prefix)),
    agesOldestFirst: async () => [...idb].map(([key, r]) => ({ key, updatedAt: r.updatedAt })),
  });
  newRoot();
});
afterEach(() => {
  expect([idb.size, local.size], 'no copy is left to bring back again').toEqual([0, 0]);
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

for (const [way, leave] of Object.entries(WAYS)) {
  describe(way, () => {
    for (const sent of [false, true]) {
      it(`right after a key: every word is in the note, once (the save sent then ${sent ? 'lands' : 'is lost'})`, async () => {
        await open('a.md', 'one\n');
        disk.offline = !sent;
        await type('one\n\nand the last key\n');
        pageGone = true;
        await leave();
        expect(disk.saves.length, 'a save goes at once').toBe(sent ? 1 : 0);
        expect(await nextPage()).toEqual([]);
        expect(files()).toEqual({ 'a.md': 'one\n\nand the last key' });
      });
    }

    it('while a save is out: the words of that save and those typed since are there, once', async () => {
      await open('a.md', 'one\n');
      disk.answers = new Promise(() => {});
      await type('one, sent\n');
      await settle(600);
      expect(files(), 'it landed, and the page does not know').toEqual({ 'a.md': 'one, sent' });
      await type('one, sent and more\n');
      pageGone = true;
      await leave();
      expect(await nextPage()).toEqual([]);
      expect(files()).toEqual({ 'a.md': 'one, sent and more' });
    });

    it('in a note whose file is still being made: the words are in that one file', async () => {
      making = new Promise(() => {});
      editor = { md: '', isDestroyed: false, on: () => {} };
      await show('Untitled.md');
      await type('first words');
      pageGone = true;
      await leave();
      disk.files.set('Untitled.md', FM);
      expect(await nextPage()).toEqual([]);
      expect(files()).toEqual({ 'Untitled.md': 'first words' });
    });

    for (const moved of [true, false]) {
      it(`while the note is being renamed: the words are in it under the name it ${moved ? 'got' : 'kept'}`, async () => {
        await open('Untitled.md', 'A title\n');
        await act(async () => { void hook.renameOpenNote('Untitled.md', 'A title.md', () => new Promise(() => {}), () => {}); });
        await type('A title\n\nand a line\n');
        pageGone = true;
        await leave();
        if (moved) { disk.files.set('A title.md', disk.files.get('Untitled.md')!); disk.files.delete('Untitled.md'); }
        expect(await nextPage()).toEqual([]);
        expect(files()).toEqual({ [moved ? 'A title.md' : 'Untitled.md']: 'A title\n\nand a line' });
      });
    }

    for (const theirs of ['Someone else\'s words\n', '']) {
      it(`the note was named from its title and nobody told the page; another note (${theirs ? 'with words' : 'empty'}) has the name it had: the words are in their own note`, async () => {
        await open('Untitled.md', 'A title\n');
        await act(async () => { void hook.renameOpenNote('Untitled.md', 'A title.md', () => new Promise(() => {}), () => {}); });
        disk.files.set('A title.md', disk.files.get('Untitled.md')!);
        disk.files.set('Untitled.md', `---\nid: n2\n---\n${theirs}`);
        await type('A title\n\nand a line\n');
        pageGone = true;
        await leave();
        expect(await nextPage()).toEqual([]);
        expect(files()).toEqual({ 'Untitled.md': theirs.trim(), 'A title.md': 'A title\n\nand a line' });
      });
    }

    it('words no save took, and the note got another name elsewhere: they are in it, under that name', async () => {
      await open('a.md', 'one\n\ntwo\n');
      disk.silent = true;
      await type('one\n\ntwo typed\n');
      pageGone = true;
      await leave();
      disk.files.set('b.md', `${FM}one, theirs\n\ntwo\n`);
      disk.files.set('a.md', '---\nid: n2\n---\none\n\ntwo\n'); // and a note like it has the old one
      expect(await nextPage()).toEqual([]);
      expect(files()).toEqual({ 'a.md': 'one\n\ntwo', 'b.md': 'one, theirs\n\ntwo typed' });
    });

    it('words no save took, and another note is where theirs was: beside it, and not a letter in it', async () => {
      await open('a.md', 'one\n\ntwo\n');
      disk.silent = true;
      await type('one\n\ntwo typed\n');
      pageGone = true;
      await leave();
      disk.files.set('a.md', '---\nid: n2\n---\none, new\n\ntwo\n');
      expect(await nextPage()).toEqual(['a (restored).md']);
      expect(files()).toEqual({ 'a.md': 'one, new\n\ntwo', 'a (restored).md': 'one\n\ntwo typed' });
    });

    it('a rename that comes through only when the next page is up: the words follow the note', async () => {
      await open('Untitled.md', 'A title\n');
      await act(async () => { void hook.renameOpenNote('Untitled.md', 'A title.md', () => new Promise(() => {}), () => {}); });
      await type('A title\n\nand a line\n');
      pageGone = true;
      await leave();
      disk.beforeSave = () => { disk.files.set('A title.md', disk.files.get('Untitled.md')!); disk.files.delete('Untitled.md'); };
      expect(await nextPage()).toEqual([]);
      expect(files()).toEqual({ 'A title.md': 'A title\n\nand a line' });
    });

    it('right after another note was left: the words of each are in their own note', async () => {
      disk.files.set('b.md', `${FM}bee\n`);
      await open('a.md', 'ay\n');
      disk.offline = true;
      await type('ay typed\n');
      pageGone = true; // not one write of this second lands
      await show('b.md');
      await settle(0);
      disk.offline = false;
      clearNoteContentCache();
      await show('a.md');
      disk.offline = true;
      await leave();
      expect(await nextPage()).toEqual([]);
      expect(files()).toEqual({ 'a.md': 'ay typed', 'b.md': 'bee' });
    });

    it('another writer changed the note meanwhile: another line is merged, the same line is kept beside', async () => {
      for (const [theirs, want] of [
        ['one, theirs\n\ntwo\n', { 'a.md': 'one, theirs\n\ntwo typed' }],
        ['one\n\ntwo, theirs\n', { 'a.md': 'one\n\ntwo, theirs', 'a (restored).md': 'one\n\ntwo typed' }],
      ] as const) {
        disk.files.clear();
        await open('a.md', 'one\n\ntwo\n');
        await type('one\n\ntwo typed\n');
        disk.offline = true;
        pageGone = true;
        await leave();
        disk.files.set('a.md', FM + theirs);
        await nextPage();
        expect(files()).toEqual(want);
      }
    });

    it('a deleted note does not come back, and words typed and taken back leave nothing', async () => {
      await open('a.md', 'one\n');
      await type('one, last\n');
      await act(async () => { (await hook.beforeDelete('a.md')).done(); });
      disk.files.delete('a.md');
      await leave();
      expect(await nextPage()).toEqual([]);
      expect(files()).toEqual({});
      await open('b.md', 'one\n');
      disk.offline = true;
      await type('one, typed\n');
      await settle(3_000);
      await type(`one\n`);
      await leave();
      disk.files.set('b.md', `${FM}one, theirs\n`);
      await nextPage();
      expect(files()['b.md']).toBe('one, theirs');
    });

    it('a note found locked keeps no plain text in storage', async () => {
      await open('a.md', 'one\n');
      disk.files.set('a.md', '---\nwalnut_locked: 1\n---\nsealed\n');
      await type('one secret\n');
      await settle(1_000);
      await leave();
      await copiesSettled();
      expect([...local.values(), ...[...idb.values()].map((c) => c.md)].join()).not.toContain('secret');
      const { takeUnsavedEdit } = await import('../../web/src/components/notes/locked-note-saves');
      expect(takeUnsavedEdit('a.md')?.text).toContain('one secret');
    });

    const SOURCE = '| # | P |\n|---|---|\n| 1 | x |\n\n\n<!-- for later -->\nend\n';
    for (const view of ['rendered', 'raw'] as const) for (const lands of [true, false]) {
      it(`${view} view, the save sent then ${lands ? 'lands' : 'is lost'}: every line nobody touched has its bytes`, async () => {
        await open('a.md', SOURCE);
        disk.silent = !lands;
        disk.answers = new Promise(() => {});
        if (view === 'rendered') await type(`${spelled(SOURCE)}\nTyped\n`);
        else {
          let waiting: string | null = `${SOURCE}\nTyped\n`; // that view shows the note's own bytes
          bindRawText(editor as never, { text: () => waiting, flush: () => { if (waiting !== null) { editor.md = waiting; waiting = null; hook.onEditorUpdate(editor as never); } } });
          await act(async () => { hook.onEditorUpdate(editor as never); });
        }
        pageGone = true;
        await leave();
        expect(await nextPage()).toEqual([]);
        expect(disk.files.get('a.md')).toBe(`${FM}${SOURCE}\nTyped\n`);
      });
    }

    describe('the save sent then landed, and nobody told the page', () => {
      const landedAs = async () => {
        await open('a.md', 'one\n\nend\n');
        disk.answers = new Promise(() => {});
        await type('one\n\nword X\n\nend\n');
        pageGone = true;
        await leave();
        expect(files()).toEqual({ 'a.md': 'one\n\nword X\n\nend' });
      };
      for (const [what, now] of [
        ['the new line was written on elsewhere', 'one\n\nword X, more\n\nend\n'],
        ['the new line was taken out elsewhere', 'one\n\nend\n'],
        ['a line was put after it elsewhere', 'one\n\nword X\n\nend\n\nmore\n'],
        ['the whole note was written anew elsewhere', 'something else\n'],
        ['the note was deleted elsewhere', null],
      ] as const) {
        it(`${what}: the note stays as it is, and nothing is put beside it`, async () => {
          await landedAs();
          if (now === null) disk.files.delete('a.md'); else disk.files.set('a.md', FM + now);
          vi.setSystemTime(Date.now() + 20 * 24 * 60 * 60_000); // the page comes back weeks later
          expect(await nextPage()).toEqual([]);
          expect(Object.fromEntries(disk.files)).toEqual(now === null ? {} : { 'a.md': FM + now });
        });
      }

      it('the note got another name elsewhere: the words are in it once, and nothing comes under the old name', async () => {
        await landedAs();
        disk.files.set('b.md', disk.files.get('a.md')!);
        disk.files.delete('a.md');
        expect(await nextPage()).toEqual([]);
        expect(files()).toEqual({ 'b.md': 'one\n\nword X\n\nend' });
      });

      it('and words typed since it went: only those are new', async () => {
        await open('a.md', 'one\n\nend\n');
        disk.answers = new Promise(() => {});
        await type('one\n\nword X\n\nend\n');
        await settle(600);
        await type('one\n\nword X\n\nend and typed\n');
        pageGone = true;
        await leave();
        disk.files.set('a.md', `${FM}one\n\nword X, more\n\nend\n`);
        expect(await nextPage()).toEqual([]);
        expect(files()).toEqual({ 'a.md': 'one\n\nword X, more\n\nend and typed' });
      });

      for (const [why, forget] of [
        ['the server cannot say', () => { disk.forgot = true; }],
        ['it is too long ago for the server to know', () => { disk.ops.clear(); vi.setSystemTime(Date.now() + 40 * 24 * 60 * 60_000); }],
      ] as const) {
        it(`${why}: a note that is as it was saved stays; one that changed is not touched, the words go beside it`, async () => {
          await landedAs();
          forget();
          expect(await nextPage()).toEqual([]);
          expect(files()).toEqual({ 'a.md': 'one\n\nword X\n\nend' });
          disk.forgot = false;
          disk.files.clear();
          await landedAs();
          disk.files.set('a.md', `${FM}one\n\nword X, more\n\nend\n`);
          forget();
          expect(await nextPage()).toEqual(['a (restored).md']);
          expect(files()).toEqual({ 'a.md': 'one\n\nword X, more\n\nend', 'a (restored).md': 'one\n\nword X\n\nend' });
        });
      }
    });

    it('a text left for another note, whose save landed unheard: it does not come back either', async () => {
      disk.files.set('b.md', `${FM}bee\n`);
      await open('a.md', 'one\n\nend\n');
      disk.answers = new Promise(() => {});
      await type('one\n\nword X\n\nend\n');
      await show('b.md');
      await settle(100);
      expect(files()['a.md']).toBe('one\n\nword X\n\nend');
      pageGone = true;
      await leave();
      disk.files.set('a.md', `${FM}one\n\nword X, more\n\nend\n`);
      expect(await nextPage()).toEqual([]);
      expect(files()).toEqual({ 'a.md': 'one\n\nword X, more\n\nend', 'b.md': 'bee' });
    });

    it('no room in IndexedDB any more: the newest words come back, not the copy before them', async () => {
      await open('a.md', 'one\n');
      disk.offline = true;
      await type('one, first\n');
      await settle(2_000);
      expect([...idb.values()].map((c) => c.md)).toEqual([`${FM}one, first\n`]);
      idbFull = true;
      await type('one, first and last\n');
      await leave();
      await settle(5_000);
      pageGone = true;
      expect(await nextPage()).toEqual([]);
      expect(files()).toEqual({ 'a.md': 'one, first and last' });
    });

    it('localStorage has room for the words alone: they come back all the same, and one record nobody can read is in nobody\'s way', async () => {
      await open('a.md', 'one\n');
      disk.offline = true;
      const long = `one\n\n${'typed '.repeat(200)}end\n`;
      await type(long);
      localRoom = long.length * 1.4;
      pageGone = true;
      await leave();
      local.set('walnut-unsaved-notes-leaving:0 broken', '{"md":');
      expect(await nextPage()).toEqual([]);
      expect(files()).toEqual({ 'a.md': long.trim() });
      local.clear();
    });

    it('nothing unsaved: the note is not even read', async () => {
      await open('a.md', 'one\n');
      await type('one, saved\n');
      await settle(3_000);
      let reads = 0;
      Object.defineProperty(editor, 'md', { get: () => { reads++; return 'one, saved\n'; } });
      await leave();
      expect(reads).toBe(0);
      expect(local.size).toBe(0);
    });

    it('in the middle of a word being composed: what is on screen is kept, and nothing is sent or shown in the editor', async () => {
      await open('a.md', 'one\n');
      await fire(document.body, 'compositionstart');
      await type('one\n\nni h\n');
      pageGone = true;
      await leave();
      expect(disk.saves).toEqual([]);
      expect(editor.md).toBe('one\n\nni h\n');
      disk.offline = true;
      await fire(document.body, 'compositionend');
      await settle(100); // the module that watches for it is this file's, not the page's
      await nextPage();
      expect(files()).toEqual({ 'a.md': 'one\n\nni h' });
    });
  });
}

describe('the note is open again after the reload, and typed in at once', () => {
  const START = 'one\n\nStart.\n\nend\n';
  const line = (text: string) => `one\n\n${text}\n\nend\n`;
  /** Typed on `START` and the page gone; `lands`: the save it sent did get there. */
  const reloaded = async (lands: boolean) => {
    await open('a.md', START);
    disk.silent = !lands;
    disk.answers = new Promise(() => {});
    await type(line('Start. The kettle is on.'));
    pageGone = true;
    await WAYS['the page is reloaded']();
  };
  /** The note as it shows, `ms` after it was opened, and more typed at the end of that line. */
  const typedOn = async (ms: number, more: string): Promise<string> => {
    editor = { md: '', isDestroyed: false, on: () => {} };
    await show('a.md');
    await settle(ms);
    const shown = hook.content!;
    editor.md = shown;
    for (const part of [more.slice(0, 4), more]) { await type(shown.replace(/^(Start.*)$/m, `$1${part}`)); await settle(60); }
    return shown;
  };

  for (const rest of [0, 500, 1_500]) for (const says of [0, 3_000]) {
    it(`${rest} ms after it shows, the server answering ${says ? 'three seconds later' : 'at once'}: the words nobody was sent are in it from the start, and all of it is one line of one note`, async () => {
      await reloaded(false);
      let shown = '';
      const beside = await nextPage(() => { disk.saying = says ? new Promise((r) => { setTimeout(r, says); }) : null; }, async () => { shown = await typedOn(rest, ' And the tea is made.'); });
      expect(shown, 'the words are there as the note shows').toBe(line('Start. The kettle is on.'));
      expect(hook.pendingExternal, 'no notice').toBeNull();
      expect(beside).toEqual([]);
      expect(files()).toEqual({ 'a.md': line('Start. The kettle is on. And the tea is made.').trim() });
    });
  }

  for (const says of [0, 1_000]) {
    it(`the save landed, and the line was written on elsewhere (the server answers after ${says} ms): that is what shows and is typed on, and no word is there twice`, async () => {
      await reloaded(true);
      disk.files.set('a.md', FM + line('Start. The kettle is on, and hot.'));
      let shown = '';
      expect(await nextPage(() => { disk.saying = says ? new Promise((r) => { setTimeout(r, says); }) : null; }, async () => { shown = await typedOn(1_200, ' Tea?'); })).toEqual([]);
      expect(shown).toBe(line('Start. The kettle is on, and hot.'));
      expect(files()).toEqual({ 'a.md': line('Start. The kettle is on, and hot. Tea?').trim() });
    });
  }

  it('the save landed, the end of the note was changed elsewhere, and the server takes three seconds to say so: what is typed meanwhile is merged with that', async () => {
    await reloaded(true);
    disk.files.set('a.md', `${FM}${line('Start. The kettle is on.').replace('end', 'end, theirs')}`);
    expect(await nextPage(() => { disk.saying = new Promise((r) => { setTimeout(r, 3_000); }); }, async () => { await typedOn(1_600, ' Tea?'); })).toEqual([]);
    expect(files()).toEqual({ 'a.md': line('Start. The kettle is on. Tea?').replace('end', 'end, theirs').trim() });
  });

  it('reloaded again before the server answered, with more typed: all of it is there, once', async () => {
    await reloaded(false);
    await nextPage(() => { disk.saying = new Promise(() => {}); }, async () => {
      await typedOn(0, ' And the tea is made.');
      pageGone = true;
      await WAYS['the page is reloaded']();
    });
    disk.saying = null;
    expect(await nextPage()).toEqual([]);
    expect(files()).toEqual({ 'a.md': line('Start. The kettle is on. And the tea is made.').trim() });
  });

  let says = (): void => {}; // so that the test, not the person, ends the wait
  for (const [what, away, finds] of [
    ['the server is away for five minutes before it said what became of the last save', true, () => { disk.saying = new Promise((r) => { setTimeout(r, 3_000); }); }],
    ['the server never says what became of the last save', false, () => { disk.saying = new Promise((r) => { says = r; }); }],
  ] as const) for (const lands of [false, true]) {
    it(`${what}, which ${lands ? 'landed' : 'was lost'}: no notice about a note nobody changed, and what is typed on is saved`, async () => {
      await reloaded(lands);
      expect(await nextPage(finds, async () => {
        await typedOn(0, ' And the tea is made.');
        if (away) { disk.offline = true; await settle(300_000); disk.offline = false; }
        await settle(30_000);
        expect(hook.pendingExternal, 'no notice').toBeNull();
        await type(editor.md.replace('is made', 'is made now'));
        await settle(5_000);
        expect(files(), 'typed after it').toEqual({ 'a.md': line('Start. The kettle is on. And the tea is made now.').trim() });
        says();
      })).toEqual([]);
      expect(hook.pendingExternal, 'no notice').toBeNull();
      expect(await nextPage(), 'the next page has nothing more to bring back').toEqual([]);
      expect(files()).toEqual({ 'a.md': line('Start. The kettle is on. And the tea is made now.').trim() });
    });
  }

  it('the server never says what became of the last save, which landed, and a word of it was taken out elsewhere: that word does not come back', async () => {
    await reloaded(true);
    const theirs = `${FM}${line('Start. The kettle is.')}`;
    disk.files.set('a.md', theirs);
    await nextPage(() => { disk.saying = new Promise((r) => { says = r; }); }, async () => { await typedOn(1_600, ' Tea?'); await settle(30_000); says(); });
    expect(disk.files.get('a.md')).toBe(theirs);
    expect(hook.pendingExternal?.kind, 'somebody did change it').toBe('conflict');
    idb.clear(); // the words are in the editor and its copy
  });

  it('another note is at that path by now: it shows as it is, and gets none of the words', async () => {
    await reloaded(false);
    disk.files.set('a.md', '---\nid: n2\n---\nStart of another.\n');
    let shown = '';
    expect(await nextPage(() => {}, async () => { shown = await typedOn(0, ' More.'); })).toEqual(['a (restored).md']);
    expect(shown).toBe('Start of another.\n');
    expect(files()).toEqual({ 'a.md': 'Start of another. More.', 'a (restored).md': line('Start. The kettle is on.').trim() });
  });
});

describe('nobody can look what the last page left', () => {
  it('a note opens all the same, one with words left and one without, and the words come in when somebody can', async () => {
    disk.files.set('b.md', '---\nid: n2\n---\nbee\n');
    await open('a.md', 'one\n\nend\n');
    disk.silent = true;
    await type('one\n\nword X\n\nend\n');
    pageGone = true;
    await WAYS['the page is reloaded']();
    let turn = (): void => {};
    const mine = new Promise<void>((r) => { turn = r; });
    expect(await nextPage(() => {
      vi.stubGlobal('navigator', { locks: { request: async (_: string, run: () => Promise<unknown>) => { await mine; return run(); } } });
    }, async () => {
      for (const path of ['b.md', 'a.md']) {
        await show(path);
        await settle(2_000);
        expect(hook.loading, `${path} is open`).toBe(false);
        expect(hook.content, path).toBe(path === 'b.md' ? 'bee\n' : 'one\n\nend\n');
      }
      turn();
    })).toEqual([]);
    expect(files()).toEqual({ 'a.md': 'one\n\nword X\n\nend', 'b.md': 'bee' });
  });
});

describe('what the next page finds', () => {
  /** A copy a page that is gone left, as it is stored. */
  const left = (copy: Partial<Copy> & Pick<Copy, 'path' | 'md'>, n = 1) => {
    const key = `gone${n} editor`;
    idb.set(key, { key, base: null, hash: null, updatedAt: Date.now() - 10_000 + n, ...copy });
    return () => { idb.delete(key); };
  };
  const BASE = `${FM}one\n\nend\n`;
  const X = { path: 'a.md', md: `${FM}one\n\nword X\n\nend\n`, base: BASE, hash: hashOf(BASE) };

  for (const locks of [true, false]) {
    it(`another page brought the words back first, and they were written on (${locks ? 'it had its turn before this one' : 'where pages cannot take turns: right after this one had looked what there is'}): they are not put in again`, async () => {
      disk.files.set('a.md', BASE);
      const drop = left(X, 2);
      const other = () => { drop(); disk.files.set('a.md', `${FM}one\n\nword X and more\n\nend\n`); };
      if (locks) vi.stubGlobal('navigator', { locks: { request: async (_name: string, run: () => Promise<void>) => { other(); await run(); } } });
      else afterRead = other;
      expect(await nextPage()).toEqual([]);
      expect(files()).toEqual({ 'a.md': 'one\n\nword X and more\n\nend' });
    });
  }

  describe('another tab left them a moment ago, and may be loading again too', () => {
    const just = { ...X, updatedAt: 0 };
    it('it has a few seconds to take them itself; then they are brought back here', async () => {
      disk.files.set('a.md', BASE);
      left({ ...just, updatedAt: Date.now() });
      let soon = '';
      await nextPage(() => {}, async () => { await settle(3_000); soon = files()['a.md']!; });
      expect(soon).toBe('one\n\nend');
      expect(files()).toEqual({ 'a.md': 'one\n\nword X\n\nend' });
    });
    it('unless its note is opened here: it shows them', async () => {
      disk.files.set('a.md', BASE);
      left({ ...just, updatedAt: Date.now() });
      let shown: string | null = '';
      await nextPage(() => {}, async () => { await show('a.md'); await settle(450); shown = hook.content; // it first asks whether that page is still there
      });
      expect(shown).toBe('one\n\nword X\n\nend\n');
      expect(files()).toEqual({ 'a.md': 'one\n\nword X\n\nend' });
    });
  });

  for (const from of ['this tab', 'another tab']) for (const shows of ['the deleted note', 'another note', 'no note']) {
    it(`the note was deleted, ${from} left the words and ${shows} is open: they are in a note of their own`, async () => {
      disk.files.set('b.md', '---\nid: n2\n---\nbee\n');
      if (from === 'this tab') {
        await open('a.md', 'one\n\nend\n');
        disk.silent = true;
        await type('one\n\nword X\n\nend\n');
        pageGone = true;
        await WAYS['the page is reloaded']();
      } else left({ ...X, updatedAt: Date.now() });
      disk.files.delete('a.md');
      expect(await nextPage(() => {}, async () => { if (shows !== 'no note') await show(shows === 'another note' ? 'b.md' : 'a.md'); })).toEqual(['a (restored).md']);
      expect(files()).toEqual({ 'b.md': 'bee', 'a (restored).md': 'one\n\nword X\n\nend' });
    });
  }

  it('no room for a copy of its own: the old one stays until the words are in the note, and goes then', async () => {
    disk.files.set('a.md', BASE);
    left(X);
    let before = 0;
    await nextPage(() => {
      idbFull = true;
      localRoom = 0;
      disk.answers = new Promise((r) => { setTimeout(() => { before = idb.size; r(); }, 500); });
    });
    expect(before, 'the save is not answered yet').toBe(1);
    expect(files()).toEqual({ 'a.md': 'one\n\nword X\n\nend' });
    expect(idb.size).toBe(0);
  });

  describe('an older save landed, and nobody can say it of the newest', () => {
    const sentAs = (words: string) => `${FM}one\n\n${words}\n\nend\n`;
    for (const [what, now, want, older = sentAs('word'), typed = sentAs('word X, last')] of [
      ['the note is as the older one left it: what was typed since goes in', sentAs('word'), { 'a.md': 'one\n\nword X, last\n\nend' }],
      ['the note is as the newest left it: what was typed since goes in', sentAs('word X'), { 'a.md': 'one\n\nword X, last\n\nend' }],
      ['the note has every word: it stays', sentAs('word X, last'), { 'a.md': 'one\n\nword X, last\n\nend' }],
      ['someone wrote on in the line only the newest had: it is not in the note twice, the words go beside it', sentAs('word X and more'), { 'a.md': 'one\n\nword X and more\n\nend', 'a (restored).md': 'one\n\nword X\n\nend, last' }, `${FM}one\n\nend\n`, `${FM}one\n\nword X\n\nend, last\n`],
      ['someone put a line right above it: it is not touched, the words go beside it', `${FM}one, theirs\n\nword X\n\nend\n`, { 'a.md': 'one, theirs\n\nword X\n\nend', 'a (restored).md': 'one\n\nword X, last\n\nend' }],
    ] as Array<[string, string, Record<string, string>, string?, string?]>) {
      it(what, async () => {
        disk.files.set('a.md', now);
        disk.ops.set('op1', { contentHash: hashOf(older) });
        disk.cut.add('op2');
        left({ path: 'a.md', md: typed, base: BASE, hash: hashOf(BASE), sent: [
          { saves: [{ op: 'op1', at: 'a.md' }], text: older }, { saves: [{ op: 'op2', at: 'a.md' }], text: sentAs('word X') },
        ] });
        await nextPage();
        expect(files()).toEqual(want);
      });
    }
  });

  describe('a copy from before its note had an id', () => {
    const copy = { path: 'a.md', md: 'one\n\ntwo typed\n', base: 'one\n\ntwo\n', hash: hashOf('one\n\ntwo\n') };
    it('the note got its id since, and nothing else: the words are in it', async () => {
      disk.files.set('a.md', `${FM}one\n\ntwo\n`);
      left(copy);
      expect(await nextPage()).toEqual([]);
      expect(files()).toEqual({ 'a.md': 'one\n\ntwo typed' });
    });
    it('the note there is not the one that was typed in: not a letter goes into it, the words go beside it', async () => {
      disk.files.set('a.md', '---\nid: n2\n---\none, of another note\n\ntwo\n');
      left(copy);
      expect(await nextPage()).toEqual(['a (restored).md']);
      expect(files()).toEqual({ 'a.md': 'one, of another note\n\ntwo', 'a (restored).md': 'one\n\ntwo typed' });
    });
  });

  it('the note has another name, and the server is still reading the notes in: it is asked again, and the words go into the note', async () => {
    disk.files.set('b.md', BASE);
    disk.indexing = 2;
    left(X);
    expect(await nextPage()).toEqual([]);
    expect(files()).toEqual({ 'b.md': 'one\n\nword X\n\nend' });
  });
});

it('typed on without a pause, then the page is killed with no word: all but the last second is there', async () => {
  await open('a.md', '');
  let text = '';
  const at: Array<{ ms: number; length: number }> = [];
  let behind = 0;
  for (let ms = 0; ms < 6_000; ms += 100) {
    text += String.fromCharCode(97 + (ms / 100) % 26);
    await type(text);
    at.push({ ms, length: text.length });
    await settle(100);
    const kept = Math.max(0, ...[...idb.values()].map((c) => splitFrontmatter(c.md).body.length));
    behind = Math.max(behind, ms - (at.filter((k) => k.length <= kept).at(-1)?.ms ?? -100));
  }
  expect(disk.saves, 'no pause, so no save').toEqual([]);
  expect(behind).toBeLessThanOrEqual(1_000);
  expect(await nextPage()).toEqual([]);
  const back = files()['a.md']!;
  expect(text.startsWith(back)).toBe(true);
  expect(text.length - back.length).toBeLessThanOrEqual(10);
});

describe('the page is killed with no word', () => {
  it('in a note with its own spelling: every line nobody touched has its bytes', async () => {
    const source = '| # | P |\n|---|---|\n| 1 | x |\n\n\n<!-- for later -->\nend\n';
    await open('a.md', source);
    let words = '';
    for (let i = 0; i < 30; i++) { words += i % 10; await type(`${spelled(source)}\n${words}\n`); await settle(100); }
    expect(disk.saves).toEqual([]);
    expect(await nextPage()).toEqual([]);
    expect(disk.files.get('a.md')).toMatch(/^[^]*\n(\d+)\n$/);
    const kept = disk.files.get('a.md')!.match(/\n(\d+)\n$/)![1]!;
    expect(kept.length).toBeGreaterThanOrEqual(20);
    expect(disk.files.get('a.md')).toBe(`${FM}${source}\n${kept}\n`);
  });

  it('right after the save that followed a copy landed: the words are in the note once', async () => {
    await open('a.md', 'one\n\nend\n');
    disk.answers = new Promise(() => {});
    const typed = 'word1 word2 w';
    for (let i = 1; i <= typed.length; i++) { await type(`one\n\n${typed.slice(0, i)}\n\nend\n`); await settle(100); }
    expect([...idb.values()].map((c) => c.md).join(), 'a copy of the first of it').toContain('word1 wor');
    await settle(500);
    expect(files()).toEqual({ 'a.md': `one\n\n${typed}\n\nend` });
    expect(await nextPage()).toEqual([]);
    expect(files()).toEqual({ 'a.md': `one\n\n${typed}\n\nend` });
  });

  it('a second after a key its words have a copy, with a pause and a save nobody answers in between', async () => {
    await open('a.md', 'one\n');
    disk.silent = true;
    for (const t of ['one t', 'one ty', 'one typed']) { await type(`${t}\n`); await settle(150); }
    await settle(600); // 1,050 ms after the first key
    expect(await nextPage()).toEqual([]);
    expect(files()).toEqual({ 'a.md': 'one typed' });
  });
});

it('a save that is slow and typed on over: once it lands, what came since has a copy at once', async () => {
  await open('a.md', 'one\n');
  let answer!: () => void;
  disk.answers = new Promise((r) => { answer = r; });
  await type('one two\n');
  await settle(550);
  await type('one two three\n');
  await settle(300);
  answer();
  disk.answers = null;
  await settle(10);
  expect([...idb.values()].map((c) => splitFrontmatter(c.md).body)).toEqual(['one two three\n']);
  disk.offline = true;
  expect(await nextPage()).toEqual([]);
  expect(files()).toEqual({ 'a.md': 'one two three' });
});

it('a frozen page whose save another page asked about wakes: its words are saved under another id, open or left', async () => {
  disk.files.set('b.md', `${FM}bee\n`);
  await open('a.md', 'one\n');
  await type('one two\n');
  disk.ended = true;
  await settle(2_000);
  expect(files()['a.md']).toBe('one two');
  await type('one two three\n');
  disk.ended = true;
  await show('b.md');
  await settle(2_000);
  expect(files()).toEqual({ 'a.md': 'one two three', 'b.md': 'bee' });
  expect(heldPaths()).toEqual([]);
  await copiesSettled();
});

it('a page that was hidden and is looked at again types on and saves as before', async () => {
  await open('a.md', 'one\n');
  await type('one two\n');
  await WAYS['the page is hidden, then ended']();
  visibility('visible');
  await fire(document, 'visibilitychange');
  await type('one two three\n');
  await settle(2_000);
  await copiesSettled();
  expect(files()).toEqual({ 'a.md': 'one two three' });
  expect(hook.pendingExternal).toBeNull();
});
