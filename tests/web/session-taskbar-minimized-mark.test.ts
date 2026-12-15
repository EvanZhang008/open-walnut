/**
 * A minimized session keeps that mark after it is opened again (2026-12-15, the user: "if a task
 * is minimized and pop bakc up, we when they squeezed they are still go to minimized, more like
 * minimzied tag unless we explictly close them ... a minized item can pop back to minimized even
 * if it was squeezed by anotehr task"). Every way the strip squeezes a session out returns a
 * marked one to the chips; only the user's close takes the mark away.
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import {
  forgetMinimizedMark, restoreTaskbar, taskbarAfterStripChange, type TaskbarLists,
} from '../../web/src/pages/sessionTaskbar';
import {
  addSessionColumn, removeSessionColumn, replaceSessionColumn, trimUnlockedToMax, type SessionSlot,
} from '../../web/src/pages/sessionColumns';

const ROOT = path.resolve(__dirname, '../..');
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const slot = (id: string): SessionSlot => ({ id, locked: false });
const none = new Set<string>();
const step = (lists: TaskbarLists, before: SessionSlot[], after: SessionSlot[], minimized = none) =>
  taskbarAfterStripChange(lists, before, after, minimized);

/** Task 1 minimized, opened back from its chip: on the strip with its mark. */
function minimizedThenOpened(): { lists: TaskbarLists; strip: SessionSlot[] } {
  let strip = [slot('t1')];
  let lists: TaskbarLists = { chips: [], recent: [], open: [] };
  const gone = removeSessionColumn(strip, 't1');
  lists = step(lists, strip, gone, new Set(['t1']));
  expect(lists).toEqual({ chips: ['t1'], recent: [], open: [] });
  strip = gone;
  const back = addSessionColumn(strip, 't1', false, 2);
  lists = step(lists, strip, back);
  expect(lists).toEqual({ chips: [], recent: [], open: ['t1'] });
  return { lists, strip: back };
}

describe('a minimized session opened again keeps its mark', () => {
  it("the user's case: task 1 minimized, opened, then tasks 2 and 3 on a two-panel strip push it out: back to the chips", () => {
    let { lists, strip } = minimizedThenOpened();
    for (const id of ['t2', 't3']) {
      const next = addSessionColumn(strip, id, false, 2);
      lists = step(lists, strip, next);
      strip = next;
    }
    expect(strip.map(s => s.id)).not.toContain('t1');
    expect(lists.chips).toEqual(['t1']);
    expect(lists.recent).not.toContain('t1');
    expect(lists.open).toEqual([]);
  });

  it('a lower panel count squeezing it out: back to the chips', () => {
    let { lists, strip } = minimizedThenOpened();
    const wide = addSessionColumn(strip, 't2', false, 5);
    lists = step(lists, strip, wide);
    strip = wide;
    // A new column goes leftmost and a trim drops from the right: t1 is the one dropped.
    const narrow = trimUnlockedToMax(strip, 1);
    lists = step(lists, strip, narrow);
    expect(narrow.map(s => s.id)).toEqual(['t2']);
    expect(lists.chips).toEqual(['t1']);
  });

  it('a strip replaced whole (Back or Forward) without it: back to the chips', () => {
    const { lists, strip } = minimizedThenOpened();
    expect(step(lists, strip, [slot('other')]).chips).toEqual(['t1']);
  });

  it('× on its column takes the mark away: it goes to Recent', () => {
    let { lists, strip } = minimizedThenOpened();
    lists = forgetMinimizedMark(lists, 't1');
    const gone = removeSessionColumn(strip, 't1');
    lists = step(lists, strip, gone);
    expect(lists).toEqual({ chips: [], recent: ['t1'], open: [] });
    // And a later squeeze of it, opened again from Recent, is a plain Recent session.
    const back = addSessionColumn(gone, 't1', false, 1);
    lists = step(lists, gone, back);
    const pushed = addSessionColumn(back, 't2', false, 1);
    expect(step(lists, back, pushed)).toEqual({ chips: [], recent: ['t1'], open: [] });
  });

  it('Minimize again from the strip: one chip, no mark left over', () => {
    const { lists, strip } = minimizedThenOpened();
    expect(step(lists, strip, removeSessionColumn(strip, 't1'), new Set(['t1']))).toEqual({ chips: ['t1'], recent: [], open: [] });
  });

  it('a session that was never minimized still goes to Recent when pushed out', () => {
    const strip = [slot('a'), slot('b')];
    expect(step({ chips: [], recent: [], open: [] }, strip, addSessionColumn(strip, 'c', false, 2)).recent).toHaveLength(1);
  });

  it('a column whose id changes in place (plan to exec) keeps the mark under its new id', () => {
    const { lists, strip } = minimizedThenOpened();
    const swapped = replaceSessionColumn(strip, 't1', 't1-exec');
    const after = step(lists, strip, swapped);
    expect(after.open).toEqual(['t1-exec']);
    expect(step(after, swapped, addSessionColumn(swapped, 't9', false, 1)).chips).toEqual(['t1-exec']);
  });

  it('the mark survives a reload; an older store without it reads as no marks', () => {
    expect(restoreTaskbar([], null, null, ['t1'])).toEqual({ chips: [], recent: [], open: ['t1'] });
    expect(restoreTaskbar(['t1'], ['r'], null, ['t1', 'r', 'x'])).toEqual({ chips: ['t1'], recent: ['r'], open: ['x'] });
    expect(restoreTaskbar([], null, null)).toEqual({ chips: [], recent: [], open: [] });
  });

  it('a mark for a session no longer on the saved strip is dropped (an older release or another window closed it)', () => {
    expect(restoreTaskbar([], null, null, ['t1', 't2'], ['t2', 'z'])).toEqual({ chips: [], recent: [], open: ['t2'] });
  });
});

describe('every close of a column on Home takes the mark away, and an Undo gives it back', () => {
  const src = read('web/src/pages/MainPage.tsx');
  /** The name of the `const x = useLeanCallback(` / `useCallback(` that encloses `at`. */
  const enclosing = (text: string, at: number) => {
    const head = text.slice(0, at);
    const all = [...head.matchAll(/const (\w+) = use(?:Lean)?Callback\(/g)];
    return all.at(-1)?.[1] ?? null;
  };

  it('a user close is recorded in one place, noteUserClose, which forgets the mark', () => {
    const adds = [...src.matchAll(/closedColumnIdsRef\.current\.add\(/g)];
    expect(adds.length).toBe(1);
    expect(enclosing(src, adds[0]!.index!)).toBe('noteUserClose');
    const body = src.slice(src.indexOf('const noteUserClose'), src.indexOf('const noteUserClose') + 400);
    expect(body).toContain('forgetMinimized(sessionId)');
  });

  it('every removal of a column from the strip is a Minimize, a user close or a draft discard', () => {
    // A new way to take a column off that is none of these fails here: decide whether it is the
    // user's close (call noteUserClose) or a squeeze (leave it: the strip change returns a marked
    // session to the chips), then list it.
    const allowed: Record<string, string> = {
      handleMinimizeSession: 'the Minimize itself',
      handleCloseSession: 'the user close (×, a completion, a delete), through noteUserClose',
      handleRestoredGone: 'a restored column whose session is gone, through noteUserClose',
      closeDraftColumn: 'a new-session draft, never a real session',
    };
    const sites = [...src.matchAll(/removeSessionColumn\(/g)].map((m) => enclosing(src, m.index!));
    expect(sites.length).toBeGreaterThan(0);
    for (const fn of sites) expect(Object.keys(allowed), `removeSessionColumn in ${fn}`).toContain(fn);
    for (const fn of ['handleCloseSession', 'handleRestoredGone']) {
      const at = src.indexOf(`const ${fn} = `);
      expect(src.slice(at, at + 1600), fn).toContain('noteUserClose(sessionId)');
    }
  });

  it('every Undo that puts a closed column back gives its mark back first, only when it had one', () => {
    for (const file of ['web/src/pages/MainPage.tsx', 'web/src/pages/useColumnCompleteClose.ts']) {
      const text = read(file);
      const restores = [...text.matchAll(/restoreSessionColumn\(prev/g)];
      expect(restores.length, file).toBeGreaterThan(0);
      for (const m of restores) {
        const before = text.slice(Math.max(0, m.index! - 900), m.index!);
        expect(before, `${file}: restoreSessionColumn without restoreMinimizedMark before it`).toMatch(/if \((?:entry\.)?marked\) restoreMinimizedMark\(/);
      }
    }
    // The flag is read at the close, before the column goes, and a reload's revive keeps it.
    const done = read('web/src/pages/useColumnCompleteClose.ts');
    expect(done.indexOf('entry.marked = isMinimizedMarked(sessionId)')).toBeGreaterThan(-1);
    expect(done.indexOf('entry.marked = isMinimizedMarked(sessionId)')).toBeLessThan(done.indexOf('latest.current.closeColumn(sessionId, { keepFocus: true, fade: true })'));
    expect(done).toMatch(/marked: saved\.marked === true/);
    expect(src.indexOf('const marked = isMinimizedMarked(slot.id);')).toBeLessThan(src.indexOf('handleCloseSession(slot.id, { keepFocus: true });'));
  });

  it('the store persists the marks in their own layout field', () => {
    expect(read('web/src/utils/layout-record.ts')).toContain('homeMinimizedOpen');
    expect(read('web/src/pages/sessionTaskbarStore.ts')).toMatch(/writeLayoutField\('homeMinimizedOpen'/);
  });
});

describe('the store: a close forgets the mark, an Undo of that close gives it back', () => {
  async function withStore(run: (store: typeof import('../../web/src/pages/sessionTaskbarStore'), saved: (field: 'homeMinimized' | 'homeRecent') => unknown) => void) {
    const mem = new Map<string, string>();
    const g = globalThis as { localStorage?: unknown };
    const had = g.localStorage;
    g.localStorage = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => { mem.set(k, v); }, removeItem: (k: string) => { mem.delete(k); } };
    try {
      const store = await import('../../web/src/pages/sessionTaskbarStore');
      const { LAYOUT_FIELDS, decodeField } = await import('../../web/src/utils/layout-record');
      store.resetTaskbarStoreForTests();
      run(store, (field) => decodeField(mem.get(LAYOUT_FIELDS[field]) ?? null));
      store.resetTaskbarStoreForTests();
    } finally {
      g.localStorage = had;
    }
  }
  it('mark, close, Undo, squeeze: back on the chips; a close never undone leaves no mark for a later Undo', async () => {
    await withStore((store, saved) => {
      const x = slot('x');
      // Minimized, then opened again: marked.
      store.applyStripChange([x], [], new Set(['x']));
      store.applyStripChange([], [x], none);
      expect(store.isMinimizedMarked('x')).toBe(true);
      // Completed from its header: the close reads the flag, then forgets the mark.
      const marked = store.isMinimizedMarked('x');
      store.forgetMinimized('x');
      store.applyStripChange([x], [], none);
      expect(store.isMinimizedMarked('x')).toBe(false);
      // Undo: the mark comes back before the column does, and a squeeze then lands on the chips.
      if (marked) store.restoreMinimizedMark('x');
      store.applyStripChange([], [x], none);
      expect(store.isMinimizedMarked('x')).toBe(true);
      store.applyStripChange([x], [slot('y')], none);
      expect(saved('homeMinimized')).toEqual(['x']);
      expect(saved('homeRecent') ?? []).not.toContain('x');

      // × on a marked z (no Undo), z reopened from Recent, then completed and undone: the
      // completion's own flag is false, so z stays a plain Recent session.
      const z = slot('z');
      store.applyStripChange([z], [], new Set(['z']));
      store.applyStripChange([], [z], none);
      store.forgetMinimized('z');
      store.applyStripChange([z], [], none);
      store.applyStripChange([], [z], none);
      const markedAtCompletion = store.isMinimizedMarked('z');
      expect(markedAtCompletion).toBe(false);
      store.forgetMinimized('z');
      store.applyStripChange([z], [], none);
      if (markedAtCompletion) store.restoreMinimizedMark('z');
      store.applyStripChange([], [z], none);
      expect(store.isMinimizedMarked('z')).toBe(false);
      store.applyStripChange([z], [], none);
      expect(saved('homeMinimized')).not.toContain('z');
      expect(saved('homeRecent')).toContain('z');
    });
  });
});
