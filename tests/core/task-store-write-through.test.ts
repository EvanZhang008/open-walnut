/**
 * The task store cache is WRITE-THROUGH: a row-level writer patches the cached
 * snapshot instead of dropping it, and the composable query serves its
 * candidates from that snapshot while it is current.
 *
 * Why this matters: with ~6.5k tasks on a real board, every drop cost the next
 * reader a `SELECT *` + rowToTask over the whole table (250ms idle, over 1s on
 * a loaded machine) on the one event loop every route shares. Row writes happen
 * on every session activity, so the rescan ran several times a minute and was
 * the largest measured share of main-thread CPU on the live server (2026-09-29).
 *
 * The invariants pinned here:
 *   1. a row write is visible to the next read WITHOUT a full scan
 *   2. a write from ANOTHER connection still forces a rescan (data_version)
 *   3. the query's cache path and its SQL path answer identically
 *   4. what a reader gets back is a copy: mutating it never reaches the cache
 *   6. a whole-store write keeps the cached object of every row it did not write, so the
 *      memos readers key by row object (the replica's row hashes, the projections) hold;
 *      a row changed in place under the snapshot is still written and gets a new object
 *   5. ONE rescan per foreign write: the row writes that follow patch the fresh
 *      snapshot (the first post-fix profile on the live server still showed
 *      loadStore, because the patch used to require the row shadow, which only a
 *      whole-store write rebuilt), a locked section that wrote nothing keeps the
 *      snapshot, and the next whole-store write diffs against the snapshot
 *      instead of re-INSERTing every row
 */
import { describe, it, expect, vi, beforeAll } from 'vitest';
import Database from '../../src/lib/sqlite.js';
import { createMockConstants } from '../helpers/mock-constants.js';

vi.mock('../../src/constants.js', () => createMockConstants('walnut-test-write-through'));

import {
  addTask,
  addTasksBulk,
  compareAndSetNote,
  deleteTasksBulk,
  getTask,
  listTasks,
  queryTasksPage,
  queryTasksSlimPage,
  taskStoreForReplica,
  touchLastSessionUpdate,
  updateNote,
  updateTaskRaw,
  updateTasksBulk,
  _dropTaskStoreCacheForTesting,
  _resetForTesting,
  _setSourceForTesting,
  _storeStatsForTesting,
  addNote,
} from '../../src/core/task-manager.js';
import { TASK_DB_PATH } from '../../src/core/task-db.js';

const scans = () => _storeStatsForTesting().fullScans;

describe('task store write-through', () => {
  beforeAll(() => { _resetForTesting(); });

  it('a per-row write is visible at once and costs no full scan', async () => {
    const { task } = await addTask({ title: 'row write', project: 'Local', source: 'local' });
    await listTasks();
    const before = scans();

    await updateTaskRaw(task.id, { title: 'row write 2' });
    expect((await getTask(task.id)).title).toBe('row write 2');
    expect((await listTasks()).find((t) => t.id === task.id)?.title).toBe('row write 2');

    await touchLastSessionUpdate(task.id);
    expect((await getTask(task.id)).last_session_update).toBeTruthy();

    await updateNote(task.id, 'a note');
    expect((await getTask(task.id)).note).toBe('a note');

    expect(scans()).toBe(before);
  });

  it('bulk add, bulk patch and bulk delete keep the snapshot coherent without a scan', async () => {
    await listTasks();
    const before = scans();
    const now = new Date().toISOString();
    const created = await addTasksBulk([
      { title: 'bulk a', project: 'Local', source: 'local', status: 'active', phase: 'TODO', priority: 'none', created_at: now, updated_at: now } as never,
      { title: 'bulk b', project: 'Local', source: 'local', status: 'active', phase: 'TODO', priority: 'none', created_at: now, updated_at: now } as never,
    ]);
    const ids = created.map((t) => t.id);
    let listed = await listTasks();
    expect(ids.every((id) => listed.some((t) => t.id === id))).toBe(true);

    await updateTasksBulk(ids.map((id) => ({ id, patch: { title: 'bulk patched' } })));
    listed = await listTasks();
    expect(listed.filter((t) => ids.includes(t.id)).map((t) => t.title)).toEqual(['bulk patched', 'bulk patched']);

    await deleteTasksBulk([ids[0]]);
    listed = await listTasks();
    expect(listed.some((t) => t.id === ids[0])).toBe(false);
    expect(listed.some((t) => t.id === ids[1])).toBe(true);
    await expect(getTask(ids[0])).rejects.toThrow();

    expect(scans()).toBe(before);
  });

  it('a write from another connection forces a rescan and is not hidden by the cache', async () => {
    const { task } = await addTask({ title: 'foreign before', project: 'Local', source: 'local' });
    await listTasks();
    const before = scans();

    const other = new Database(TASK_DB_PATH);
    try {
      other.prepare('UPDATE tasks SET title = ? WHERE id = ?').run('foreign after', task.id);
    } finally {
      other.close();
    }

    expect((await getTask(task.id)).title).toBe('foreign after');
    expect(scans()).toBe(before + 1);
    // The query path must not read a stale snapshot either.
    const page = await queryTasksSlimPage({ ids: [task.id] }, { minimal: true });
    expect(page.tasks[0]?.title).toBe('foreign after');
  });

  it('after a foreign write the rescan happens once: row writes patch the fresh snapshot', async () => {
    const { task } = await addTask({ title: 'after foreign', project: 'Local', source: 'local' });
    await listTasks();
    const other = new Database(TASK_DB_PATH);
    try {
      other.prepare('UPDATE tasks SET title = ? WHERE id = ?').run('foreign touched', task.id);
    } finally {
      other.close();
    }
    expect((await getTask(task.id)).title).toBe('foreign touched');
    const afterRescan = scans();

    await updateTaskRaw(task.id, { title: 'ours after foreign' });
    expect((await getTask(task.id)).title).toBe('ours after foreign');
    await touchLastSessionUpdate(task.id);
    await updateNote(task.id, 'note after foreign');
    expect((await listTasks()).find((t) => t.id === task.id)?.note).toBe('note after foreign');
    expect(scans()).toBe(afterRescan);
  });

  it('a locked section that wrote nothing keeps the snapshot', async () => {
    const { task } = await addTask({ title: 'untouched', project: 'Local', source: 'local' });
    await updateNote(task.id, 'v1');
    await listTasks();
    const before = scans();

    const stale = await compareAndSetNote(task.id, 'not v1', 'v2');
    expect(stale.updated).toBe(false);
    expect((await updateTaskRaw('no-such-task-id', { title: 'x' })).changed).toBe(false);
    expect((await getTask(task.id)).note).toBe('v1');
    expect(scans()).toBe(before);
  });

  it('the first whole-store write after a rescan writes the changed rows only', async () => {
    const seed = await addTasksBulk(Array.from({ length: 40 }, (_, i) => ({
      title: `diff seed ${i}`, project: 'Diff', source: 'local', status: 'active', phase: 'TODO', priority: 'none',
      created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
    })) as never);
    expect(seed).toHaveLength(40);
    _dropTaskStoreCacheForTesting(); // as after a foreign commit: no snapshot, no shadow
    await listTasks();
    const before = _storeStatsForTesting();

    await addTask({ title: 'one more row', project: 'Diff', source: 'local' });
    const after = _storeStatsForTesting();
    expect(after.wholeStoreWrites).toBe(before.wholeStoreWrites + 1);
    // The new row, not the 40 seeded ones plus everything else in the store.
    expect(after.rowsWritten - before.rowsWritten).toBeLessThanOrEqual(2);
    expect(scans()).toBe(before.fullScans);
  });

  it('a whole-store write keeps the cached objects of the rows it did not write', async () => {
    const { task: a } = await addTask({ title: 'kept a', project: 'Kept', source: 'local' });
    const { task: b } = await addTask({ title: 'kept b', project: 'Kept', source: 'local' });
    await addNote(a.id, 'first'); // a whole-store write: the committed shadow is current after it
    const row = async (id: string) => (await taskStoreForReplica()).tasks.find((t) => t.id === id)!;
    const beforeA = await row(a.id);
    const beforeB = await row(b.id);
    const others = new Set((await taskStoreForReplica()).tasks.filter((t) => t.id !== a.id));

    await addNote(a.id, 'second');
    const after = (await taskStoreForReplica()).tasks;
    // The written row is a new object with the new note; every other row is the same object.
    expect(await row(a.id)).not.toBe(beforeA);
    expect((await row(a.id)).note).toContain('second');
    expect(await row(b.id)).toBe(beforeB);
    expect(after.filter((t) => t.id !== a.id).every((t) => others.has(t))).toBe(true);
    // A reader still gets a copy, never the kept object itself.
    const got = await getTask(b.id);
    expect(got).not.toBe(beforeB);
    expect(got.title).toBe('kept b');
  });

  it('a whole-store write after a rescan keeps no cached object: only a committed shadow proves a row unchanged', async () => {
    const { task: a } = await addTask({ title: 'rescan a', project: 'Kept', source: 'local' });
    const { task: b } = await addTask({ title: 'rescan b', project: 'Kept', source: 'local' });
    // A foreign commit: the rescan's snapshot is trusted, our committed shadow is not. (A bare
    // cache drop no longer stands in for one: edited rows keep their rowids, so the rescan
    // reads them in the committed order and the committed shadow rightly still holds.)
    const foreign = new Database(TASK_DB_PATH);
    foreign.pragma('journal_mode = WAL');
    foreign.prepare("INSERT OR IGNORE INTO task_projects (name, source) VALUES ('KeptForeign', 'local')").run();
    foreign.close();
    await listTasks();
    const beforeB = (await taskStoreForReplica()).tasks.find((t) => t.id === b.id)!;
    await addNote(a.id, 'after the rescan');
    expect((await taskStoreForReplica()).tasks.find((t) => t.id === b.id)).not.toBe(beforeB);
    // The next write has a committed shadow again: b keeps its object from then on.
    const keptB = (await taskStoreForReplica()).tasks.find((t) => t.id === b.id)!;
    await addNote(a.id, 'and again');
    expect((await taskStoreForReplica()).tasks.find((t) => t.id === b.id)).toBe(keptB);
  });

  it('a row changed in place under the snapshot is written and gets a new object', async () => {
    const { task: a } = await addTask({ title: 'in place a', project: 'Kept', source: 'local' });
    const { task: b } = await addTask({ title: 'in place b', project: 'Kept', source: 'local', tags: ['label:one'] });
    await addNote(a.id, 'seed');
    const cachedB = (await taskStoreForReplica()).tasks.find((t) => t.id === b.id)!;
    // What a helper that pushes into a shared nested array does to the snapshot's row.
    (cachedB.tags as string[]).push('label:two');
    const before = _storeStatsForTesting().rowsWritten;

    await addNote(a.id, 'again');
    // b's bound values differ from what was committed: it is written, not kept.
    expect(_storeStatsForTesting().rowsWritten - before).toBe(2);
    const newB = (await taskStoreForReplica()).tasks.find((t) => t.id === b.id)!;
    expect(newB).not.toBe(cachedB);
    const db = new Database(TASK_DB_PATH, { readonly: true });
    try {
      const stored = db.prepare('SELECT tags FROM tasks WHERE id = ?').get(b.id) as { tags: string };
      expect(JSON.parse(stored.tags)).toEqual(['label:one', 'label:two']);
    } finally { db.close(); }
  });

  it('the query answers the same from the cache and from SQL, for every projection', async () => {
    const stamp = Date.now().toString(36);
    const { task: withNote } = await addTask({ title: `eq note ${stamp}`, project: 'Equal', source: 'local', description: 'desc', tags: ['eq'] });
    await updateNote(withNote.id, 'note body');
    await updateTaskRaw(withNote.id, { conversation_log: 'log line', summary: 'sum', ext: { local: { id: 'x' } } as never });
    const { task: synced } = await addTask({ title: `eq synced ${stamp}`, project: 'Equal', source: 'local' });
    await updateTaskRaw(synced.id, { due_date: '2026-10-01' });
    // A raw write never gives a task an outside service, so the synced row is a fixture.
    await _setSourceForTesting(synced.id, 'remote' as never, { remote: { id: 'r1' } });
    const { task: bare } = await addTask({ title: `eq bare ${stamp}`, project: 'Equal', source: 'local' });
    await updateTaskRaw(bare.id, { ext: {} as never, conversation_log: '' });
    const { task: done } = await addTask({ title: `eq done ${stamp}`, project: 'Equal', source: 'local' });
    await updateTaskRaw(done.id, { phase: 'COMPLETE', status: 'completed', completed_at: new Date().toISOString() });

    const queries = [
      { projects: ['Equal'] },
      { projects: ['Equal'], completion: ['todo', 'in_progress'] },
      { projects: ['Equal'], q: 'eq' },
      { projects: ['Equal'], tagsAny: ['eq'] },
      { projects: ['Equal'], sort: 'title_asc' as const, limit: 2 },
      { ids: [withNote.id, synced.id, bare.id, done.id] },
    ];
    for (const query of queries) {
      await listTasks(); // warm: the cache path
      const warm = {
        full: await queryTasksPage(query as never),
        slim: await queryTasksSlimPage(query as never),
        minimal: await queryTasksSlimPage(query as never, { minimal: true }),
      };
      _dropTaskStoreCacheForTesting(); // cold: the SQL path
      const scansBefore = scans();
      const cold = {
        full: await queryTasksPage(query as never),
        slim: await queryTasksSlimPage(query as never),
        minimal: await queryTasksSlimPage(query as never, { minimal: true }),
      };
      expect(scans()).toBe(scansBefore);
      expect(cold).toEqual(warm);
      expect(warm.full.tasks.length).toBeGreaterThan(0);
    }

    // The presence flags themselves, spelled out once.
    await listTasks();
    const minimal = (await queryTasksSlimPage({ ids: [withNote.id, synced.id, bare.id] }, { minimal: true })).tasks;
    const flags = (id: string) => {
      const t = minimal.find((x) => x.id === id)!;
      return [t.has_note, t.has_conversation_log, t.has_summary, t.has_description, t.has_ext, t.has_synced];
    };
    expect(flags(withNote.id)).toEqual([true, true, true, true, true, false]);
    expect(flags(synced.id)).toEqual([false, false, false, false, true, true]);
    expect(flags(bare.id)).toEqual([false, false, false, false, false, false]);
    expect('note' in minimal[0]).toBe(false);
    expect('summary' in minimal[0]).toBe(false);
  });

  it('hands out copies: mutating a result never reaches the snapshot', async () => {
    const { task } = await addTask({ title: 'isolated', project: 'Local', source: 'local' });
    await listTasks();
    const got = await getTask(task.id);
    got.title = 'mutated in place';
    expect((await getTask(task.id)).title).toBe('isolated');
    const listed = (await listTasks()).find((t) => t.id === task.id)!;
    listed.title = 'mutated in list';
    expect((await getTask(task.id)).title).toBe('isolated');
    const queried = (await queryTasksPage({ ids: [task.id] })).tasks[0];
    queried.title = 'mutated in query';
    expect((await getTask(task.id)).title).toBe('isolated');
  });
});
