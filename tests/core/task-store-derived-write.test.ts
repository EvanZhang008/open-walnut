/**
 * The task store's loop costs on a warm cache (2026-12-12, the user's 8.9k tasks):
 *  - a whole-store write works out by itself which tasks its caller changed: the cached rows are
 *    frozen (src/core/task-cache-rows.ts), so a clone whose own fields are all its cached object's
 *    is that row as stored and is not encoded (before: every task encoded, 150 ms of CPU in the
 *    transaction); every other task is encoded and compared, as before;
 *  - a full load seeds the shadow from the rows it read, so the first write after it does not
 *    encode every task to build one;
 *  - listTasksSlim reads the cached rows (before: a scan of every row with its texts, 77 MB).
 * Losing a write is the risk: each way a caller can change a task is shown written here, a nested
 * value changed in place throws, and another connection's commit is never written over.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createMockConstants } from '../helpers/mock-constants.js';
import Database from '../../src/lib/sqlite.js';

vi.mock('../../src/constants.js', () => createMockConstants('walnut-test-derived-write'));

import {
  addTask, appendConversationLog, getTask, listTasks, listTasksSlim, togglePin, updateTask,
  _dropTaskStoreCacheForTesting, _readStoreForTesting, _resetForTesting, _storeStatsForTesting, _writeStoreForTesting,
} from '../../src/core/task-manager.js';
import type { Task } from '../../src/core/types.js';
import { closeDb, TASK_DB_PATH } from '../../src/core/task-db.js';

/** A commit by another connection. */
function foreignCommit(sql: string, ...args: unknown[]): void {
  const foreign = new Database(TASK_DB_PATH);
  foreign.pragma('journal_mode = WAL');
  foreign.prepare(sql).run(...args);
  foreign.close();
}
/** The row as another connection reads it. */
function stored(id: string): Record<string, unknown> {
  const db = new Database(TASK_DB_PATH, { readonly: true });
  try { return db.prepare('SELECT title, conversation_log, pinned, tags FROM tasks WHERE id = ?').get(id) as Record<string, unknown>; } finally { db.close(); }
}
const stats = () => _storeStatsForTesting();

let ids: string[] = [];
beforeEach(async () => {
  _resetForTesting();
  ids = [];
  for (let i = 0; i < 40; i++) {
    ids.push((await addTask({ title: `row ${i}`, project: i % 3 ? 'Shelf' : '', source: 'local', ...(i % 4 === 0 ? { tags: ['x'] } : {}) })).task.id);
  }
  // A start: the cache and the shadow are gone, the next reader loads.
  _dropTaskStoreCacheForTesting();
  await listTasks({});
});

describe('a whole-store write works out which tasks changed', () => {
  it('right after a load encodes only the changed task, writes it, and the next read and the table show it', async () => {
    const before = stats();
    await appendConversationLog(ids[3], '**User:** hi');
    const after = stats();
    expect(after.fullScans - before.fullScans).toBe(0);
    expect(after.fingerprintedRows - before.fingerprintedRows).toBe(1);
    expect(after.rowsWritten - before.rowsWritten).toBe(1);
    expect((await getTask(ids[3])).conversation_log).toContain('**User:** hi');
    expect(String(stored(ids[3]).conversation_log)).toContain('**User:** hi');
    // The next write still knows every other row: one more encoded, one more written.
    await togglePin(ids[5]);
    const pinned = stats();
    expect(pinned.fingerprintedRows - after.fingerprintedRows).toBe(1);
    expect(pinned.rowsWritten - after.rowsWritten).toBe(1);
    expect(stored(ids[5]).pinned).toBe(1);
    expect((await getTask(ids[5])).pinned).toBe(true);
  });

  it('after another connection\'s commit, never writes over that row', async () => {
    await appendConversationLog(ids[1], '**User:** first');
    foreignCommit('UPDATE tasks SET title = ? WHERE id = ?', 'changed elsewhere', ids[2]);
    await appendConversationLog(ids[1], '**User:** second');
    expect(stored(ids[2]).title).toBe('changed elsewhere');
    expect((await getTask(ids[2])).title).toBe('changed elsewhere');
    expect(String(stored(ids[1]).conversation_log)).toContain('**User:** second');
  });

  it('after a row write outside the whole store (a targeted UPDATE), that row is not its old self', async () => {
    await appendConversationLog(ids[1], '**User:** first');
    await updateTask(ids[6], { title: 'renamed' });
    await appendConversationLog(ids[1], '**User:** second');
    expect(stored(ids[6]).title).toBe('renamed');
    expect((await getTask(ids[6])).title).toBe('renamed');
  });

  it('an unpin renumbers the other pins, and each renumbered row is written', async () => {
    for (const i of [7, 8, 9]) await togglePin(ids[i]);
    await togglePin(ids[7]);
    /** The pins, by pin order (an earlier test's pins stay in this home). */
    const pins = async () => (await listTasks({})).filter((t) => t.pinned).sort((x, y) => (x.pin_order ?? 0) - (y.pin_order ?? 0)).map((t) => [t.id, t.pin_order]);
    const cached = await pins();
    expect(cached.map(([id]) => id).filter((id) => [ids[7], ids[8], ids[9]].includes(id as string))).toEqual([ids[8], ids[9]]);
    expect(cached.map(([, order]) => order)).toEqual(cached.map((_, i) => i));
    // As stored: the same, read fresh from the table.
    _dropTaskStoreCacheForTesting();
    expect(await pins()).toEqual(cached);
  });
});

/** The caller's copy of the store and its task of `id`, as a helper holds them. */
async function storeWith(id: string): Promise<{ store: Awaited<ReturnType<typeof _readStoreForTesting>>; t: Task }> {
  const store = await _readStoreForTesting();
  return { store, t: store.tasks.find((x) => x.id === id)! };
}
/** Run a whole-store write and count what it encoded and wrote. */
async function counted(write: () => Promise<void>): Promise<{ encoded: number; written: number }> {
  const before = stats();
  await write();
  const after = stats();
  return { encoded: after.fingerprintedRows - before.fingerprintedRows, written: after.rowsWritten - before.rowsWritten };
}

describe('every way a caller changes a task reaches the table', () => {
  it('a field set to the same value is skipped without encoding; a new value is written', async () => {
    const { store, t } = await storeWith(ids[12]);
    t.title = String(t.title);
    expect(await counted(() => _writeStoreForTesting(store))).toEqual({ encoded: 0, written: 0 });
    const next = await storeWith(ids[12]);
    next.t.title = 'a new title';
    expect(await counted(() => _writeStoreForTesting(next.store))).toEqual({ encoded: 1, written: 1 });
    expect(stored(ids[12]).title).toBe('a new title');
  });

  it('a nested value replaced by a new object is encoded: written when it differs, not when it is equal', async () => {
    const { store, t } = await storeWith(ids[0]); // tagged
    t.tags = [...t.tags!];
    expect(await counted(() => _writeStoreForTesting(store))).toEqual({ encoded: 1, written: 0 });
    const next = await storeWith(ids[0]);
    next.t.tags = [...next.t.tags!, 'label:more'];
    expect(await counted(() => _writeStoreForTesting(next.store))).toMatchObject({ encoded: 1, written: 1 });
    expect(JSON.parse(String(stored(ids[0]).tags))).toContain('label:more');
  });

  it('a nested value changed in place throws at that line, and nothing is written', async () => {
    const { store, t } = await storeWith(ids[4]);
    expect(() => t.tags!.push('label:in-place')).toThrow(TypeError);
    expect(() => t.session_ids.push('a-session')).toThrow(TypeError);
    expect(await counted(() => _writeStoreForTesting(store))).toEqual({ encoded: 0, written: 0 });
    expect(JSON.parse(String(stored(ids[4]).tags))).not.toContain('label:in-place');
  });

  it('a field deleted is written', async () => {
    const { store, t } = await storeWith(ids[8]);
    expect(t.tags?.length).toBeGreaterThan(0);
    delete t.tags;
    expect(await counted(() => _writeStoreForTesting(store))).toMatchObject({ encoded: 1, written: 1 });
    expect(stored(ids[8]).tags).toBeNull();
    expect((await getTask(ids[8])).tags).toBeUndefined();
  });

  it('a clone of a clone, or a task built by hand with the same id, is encoded: written when it differs', async () => {
    const { store } = await storeWith(ids[13]);
    const i = store.tasks.findIndex((x) => x.id === ids[13]);
    store.tasks[i] = { ...store.tasks[i] };
    expect(await counted(() => _writeStoreForTesting(store))).toEqual({ encoded: 1, written: 0 });
    const second = await storeWith(ids[13]);
    second.store.tasks[i] = { ...second.store.tasks[i], title: 'from a clone of a clone' };
    expect(await counted(() => _writeStoreForTesting(second.store))).toMatchObject({ encoded: 1, written: 1 });
    const third = await storeWith(ids[13]);
    third.store.tasks[i] = JSON.parse(JSON.stringify({ ...third.store.tasks[i], title: 'built by hand' }));
    expect(await counted(() => _writeStoreForTesting(third.store))).toMatchObject({ encoded: 1, written: 1 });
    expect(stored(ids[13]).title).toBe('built by hand');
  });

  it('another connection\'s commit between the judgement and the transaction: the judgement is dropped, every row is compared with the table', async () => {
    const { store, t } = await storeWith(ids[14]);
    t.title = 'ours, judged';
    const n = store.tasks.length;
    const result = await counted(() => _writeStoreForTesting(store, () => {
      foreignCommit("INSERT OR IGNORE INTO task_projects (name, source) VALUES ('BetweenForeign', 'local')");
    }));
    expect(result.encoded).toBe(n);
    expect(result.written).toBe(1);
    expect(stored(ids[14]).title).toBe('ours, judged');
  });

  it('a caller still holding a copy from before the cache was re-seeded: its stale task is encoded, never taken as stored', async () => {
    const old = await storeWith(ids[15]);
    await appendConversationLog(ids[15], '**User:** in between');
    old.store.tasks.find((x) => x.id === ids[16])!.title = 'from the older copy';
    const result = await counted(() => _writeStoreForTesting(old.store));
    // ids[15]'s copy predates the re-seed: its cached object is no longer the one the shadow names,
    // so it is encoded and the whole-store write writes its copy, as a write of a stale snapshot
    // always did (the write lock keeps every helper's read and write together).
    expect(result.encoded).toBe(2);
    expect(stored(ids[16]).title).toBe('from the older copy');
    expect(String(stored(ids[15]).conversation_log ?? '')).not.toContain('in between');
  });
});

describe('a write that fails, and the store\'s file reopened', () => {
  it('a transaction that aborts writes nothing, leaves the cache and the shadow as stored, and the next write is right', async () => {
    // A trigger refuses one title; one good write after it so the next write is judged in place.
    foreignCommit("CREATE TRIGGER IF NOT EXISTS refuse_boom BEFORE UPDATE ON tasks WHEN NEW.title = 'boom' BEGIN SELECT RAISE(ABORT, 'boom refused'); END");
    foreignCommit("CREATE TRIGGER IF NOT EXISTS refuse_boom_insert BEFORE INSERT ON tasks WHEN NEW.title = 'boom' BEGIN SELECT RAISE(ABORT, 'boom refused'); END");
    await appendConversationLog(ids[17], '**User:** settle');
    const { store, t } = await storeWith(ids[18]);
    t.title = 'boom';
    store.tasks.find((x) => x.id === ids[19])!.title = 'beside the boom';
    await expect(_writeStoreForTesting(store)).rejects.toThrow(/boom refused/);
    expect(stored(ids[18]).title).toBe('row 18');
    expect(stored(ids[19]).title).toBe('row 19');
    expect((await getTask(ids[18])).title).toBe('row 18');
    foreignCommit('DROP TRIGGER refuse_boom');
    foreignCommit('DROP TRIGGER refuse_boom_insert');
    const next = await storeWith(ids[19]);
    next.t.title = 'after the abort';
    expect(await counted(() => _writeStoreForTesting(next.store))).toMatchObject({ written: 1 });
    expect(stored(ids[19]).title).toBe('after the abort');
    expect(stored(ids[18]).title).toBe('row 18');
    expect((await getTask(ids[19])).title).toBe('after the abort');
  });

  it('after the store\'s file is reopened (a leader switch hands the home over), a write reads it again and writes only its change', async () => {
    await appendConversationLog(ids[20], '**User:** before the reopen');
    closeDb();
    foreignCommit('UPDATE tasks SET title = ? WHERE id = ?', 'written while closed', ids[21]);
    const before = stats();
    await appendConversationLog(ids[20], '**User:** after the reopen');
    expect(stats().fullScans - before.fullScans).toBe(1);
    expect(stats().rowsWritten - before.rowsWritten).toBe(1);
    expect(stored(ids[21]).title).toBe('written while closed');
    expect(String(stored(ids[20]).conversation_log)).toContain('after the reopen');
  });
});

describe('listTasksSlim on a warm cache', () => {
  /** Each filter its callers pass, minimal and not. */
  const filters = [{}, { minimal: true }, { status: 'todo' }, { project: 'Shelf' }, { project: '' }, { project: 'Inbox', minimal: true }, { source: 'local' }, { createdSince: '2000-01-01T00:00:00.000Z' }, { askCandidates: true }];

  it('equals the SQL list for every filter, and shows a write at once', async () => {
    await updateTask(ids[10], { title: 'newest' });
    for (const filter of filters) {
      const before = stats();
      const warm = await listTasksSlim(filter);
      expect(stats().viewReads - before.viewReads, JSON.stringify(filter)).toBe(1);
      _dropTaskStoreCacheForTesting();
      const cold = await listTasksSlim(filter);
      // The same tasks, newest first; tasks stamped in the same millisecond may come in either order.
      const byId = (list: typeof warm) => [...list].sort((a, b) => a.id.localeCompare(b.id));
      expect(byId(warm), JSON.stringify(filter)).toEqual(byId(cold));
      expect(warm.map((t) => t.updated_at), JSON.stringify(filter)).toEqual(cold.map((t) => t.updated_at));
      await listTasks({});
    }
    expect((await listTasksSlim({}))[0]!.title).toBe('newest');
    await appendConversationLog(ids[11], '**User:** later');
    const [first] = await listTasksSlim({ minimal: true });
    expect(first).toMatchObject({ id: ids[11], has_conversation_log: true });
  });
});
