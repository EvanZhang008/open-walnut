/**
 * A whole-store write with no trusted row shadow writes only the rows that differ from
 * what the table holds.
 *
 * Why (2026-12-10): the live server's tasks.sqlite took 121 MB of writes in ten minutes.
 * The table is about 50 MB (8.9k tasks); a whole-store write whose shadow was not trusted
 * (another connection had committed since, e.g. between a helper's read and its write, or
 * the first write after a start) re-INSERTed every row, and each such write cost about
 * 100 MB through the WAL and its checkpoint. Now the rows as stored are the shadow.
 *
 * The store cache is off here, so the only shadow writeStore can trust is the one its own
 * last commit left; a commit by another connection makes it untrusted, which is the state
 * a race in production reaches.
 */
import { describe, it, expect, vi, beforeAll } from 'vitest';

vi.hoisted(() => { process.env.WALNUT_STORE_CACHE = '0'; });

import Database from '../../src/lib/sqlite.js';
import { createMockConstants } from '../helpers/mock-constants.js';

vi.mock('../../src/constants.js', () => createMockConstants('walnut-test-untrusted-shadow'));

import {
  addTask,
  deleteTask,
  getTask,
  listTasks,
  reorderTasks,
  updateTask,
  _resetForTesting,
  _storeStatsForTesting,
} from '../../src/core/task-manager.js';
import { TASK_DB_PATH } from '../../src/core/task-db.js';

/** A commit by another connection: the shadow of our own last write is no longer trusted. */
function foreignCommit(sql: string, ...args: unknown[]): void {
  const foreign = new Database(TASK_DB_PATH);
  foreign.pragma('journal_mode = WAL');
  foreign.prepare(sql).run(...args);
  foreign.close();
}

const stats = () => _storeStatsForTesting();

describe('whole-store write with no trusted shadow', () => {
  beforeAll(() => { _resetForTesting(); });

  it('writes only the changed row after another connection committed', async () => {
    const ids: string[] = [];
    for (let i = 0; i < 30; i++) ids.push((await addTask({ title: `row ${i}`, project: 'Shadow', source: 'local' })).task.id);
    await updateTask(ids[0], { title: 'seed' });

    foreignCommit('UPDATE tasks SET title = ? WHERE id = ?', 'changed elsewhere', ids[1]);

    const before = stats();
    await updateTask(ids[2], { title: 'edited' });
    const after = stats();

    expect(after.storedShadows - before.storedShadows).toBe(1);
    expect(after.rowsWritten - before.rowsWritten).toBe(1);
    expect((await getTask(ids[2])).title).toBe('edited');
    // The commit landed before this helper's read, so its snapshot holds the other
    // connection's value and the write keeps it.
    expect((await getTask(ids[1])).title).toBe('changed elsewhere');
    expect((await getTask(ids[3])).title).toBe('row 3');
  });

  it('reads every kind of field back as it binds it, so an unchanged rich row is not written', async () => {
    const { task: rich } = await addTask({
      title: 'Rich \u4efb\u52a1 \u{1F600}',
      project: 'Shadow',
      source: 'local',
      description: 'line one\nline two \u00e9',
      priority: 'important',
      due_date: '2026-12-31',
      tags: ['team:marina', 'label:x'],
    });
    await updateTask(rich.id, { phase: 'IN_PROGRESS' });
    const { task: plain } = await addTask({ title: 'plain', project: 'Shadow', source: 'local' });

    foreignCommit("INSERT OR IGNORE INTO task_projects (name, source) VALUES ('ForeignProj', 'local')");

    const before = stats();
    await updateTask(plain.id, { title: 'plain 2' });
    const after = stats();

    expect(after.storedShadows - before.storedShadows).toBe(1);
    // Only `plain` differs from the table: every other row, the rich one included, reads
    // back exactly as its task binds it.
    expect(after.rowsWritten - before.rowsWritten).toBe(1);
    const back = await getTask(rich.id);
    expect(back.title).toBe('Rich \u4efb\u52a1 \u{1F600}');
    expect(back.description).toBe('line one\nline two \u00e9');
    expect(back.phase).toBe('IN_PROGRESS');
  });

  it('still persists a pure reorder', async () => {
    const proj = 'ShadowOrder';
    const a = (await addTask({ title: 'a', project: proj, source: 'local' })).task;
    const b = (await addTask({ title: 'b', project: proj, source: 'local' })).task;
    const c = (await addTask({ title: 'c', project: proj, source: 'local' })).task;
    foreignCommit("INSERT OR IGNORE INTO task_projects (name, source) VALUES ('ForeignProj2', 'local')");

    const before = stats();
    await reorderTasks(proj, [c.id, a.id, b.id]);
    expect(stats().storedShadows - before.storedShadows).toBe(1);

    expect((await listTasks()).filter((t) => t.project === proj).map((t) => t.id)).toEqual([c.id, a.id, b.id]);
  });

  it('still deletes a row the snapshot dropped', async () => {
    const keep = (await addTask({ title: 'keep', project: 'Shadow', source: 'local' })).task;
    const drop = (await addTask({ title: 'drop', project: 'Shadow', source: 'local' })).task;
    foreignCommit("INSERT OR IGNORE INTO task_projects (name, source) VALUES ('ForeignProj3', 'local')");

    const before = stats();
    await deleteTask(drop.id);
    expect(stats().storedShadows - before.storedShadows).toBe(1);

    const ids = (await listTasks()).map((t) => t.id);
    expect(ids).toContain(keep.id);
    expect(ids).not.toContain(drop.id);
  });
});
