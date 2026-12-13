/**
 * The server's first load of the task store reads its rows off the loop thread
 * (task-manager.ts prewarmTaskStore, task-store-load.ts): at a host's restart on 2026-12-13 the one
 * `SELECT * FROM tasks` of the boot held the loop 4,309 ms before the server listened.
 *
 * What must hold whatever happens while the worker reads: the store a reader gets is the table's
 * rows now, never the worker's older snapshot applied over a newer commit. The read off the thread
 * is the real one (a worker on the store's file); the test steps in between it and its apply
 * through a wrapper of readTaskRowsOffThread, so every order is driven without a sleep.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMockConstants } from '../helpers/mock-constants.js';

vi.mock('../../src/constants.js', () => createMockConstants('walnut-task-boot-load'));
const between = vi.hoisted(() => ({ reads: 0, after: null as null | ((attempt: number) => void | Promise<void>), fail: false }));
vi.mock('../../src/core/task-store-load.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/core/task-store-load.js')>();
  return {
    ...actual,
    readTaskRowsOffThread: async (...args: Parameters<typeof actual.readTaskRowsOffThread>) => {
      between.reads += 1;
      if (between.fail) throw new Error('the database read worker exited with code 1');
      const rows = await actual.readTaskRowsOffThread(...args);
      await between.after?.(between.reads);
      return rows;
    },
  };
});

import Database from '../../src/lib/sqlite.js';
import * as tm from '../../src/core/task-manager.js';
import * as taskDb from '../../src/core/task-db.js';
import { _resetServerRoleForTesting } from '../../src/core/server-role.js';
import { log } from '../../src/logging/index.js';
import type { Task } from '../../src/core/types.js';

const NOW = '2026-12-13T13:28:47.000Z';

/** A server restart: a new connection, an empty cache. The rows stay in the file. */
function restart(): void {
  taskDb.closeDb();
  tm._resetForTesting();
}

async function seed(n: number): Promise<string[]> {
  const tasks = Array.from({ length: n }, (_, i) => ({
    title: `Task ${i}`, project: 'Acme', status: 'todo', phase: 'TODO', priority: 'none', source: 'local', category: '',
    note: `note ${i} ${'n'.repeat(200)}`, description: `what ${i}`, summary: '', session_ids: [`s-${i}`], tags: [],
  }));
  await tm.addTasksBulk(tasks as never);
  return (await tm.listTasks()).map((t) => t.id);
}

/** The table's rows as a fresh in-place load reads them, for comparing a store against. */
async function inPlace(): Promise<Task[]> {
  restart();
  between.after = null;
  return JSON.parse(JSON.stringify(await tm.listTasks())) as Task[];
}

const rawTitle = (id: string, title: string) => taskDb.getDb()!.prepare('UPDATE tasks SET title = ? WHERE id = ?').run(title, id);

beforeEach(async () => {
  restart();
  taskDb.getDb()!.prepare('DELETE FROM tasks').run();
  restart();
  Object.assign(between, { reads: 0, after: null, fail: false });
});

afterEach(() => {
  delete process.env.WALNUT_HOST_SERVER;
  _resetServerRoleForTesting();
  vi.restoreAllMocks();
});

describe('the boot load of the task store, off the loop thread', () => {
  it('fills the cache from the worker\'s rows: the same store an in-place load gives, its shadow seeded, no scan on the loop', async () => {
    await seed(40);
    restart();

    expect(await tm.prewarmTaskStore()).toBe(40);

    expect(between.reads).toBe(1);
    // The one full scan was the worker's: every reader after it reads the cache.
    await tm.getTask((await tm.listTasks())[0]!.id);
    expect(tm._storeStatsForTesting().fullScans).toBe(1);
    expect(tm._rowShadowForTesting()).toEqual({ rows: 40 });
    // The shadow describes the rows as stored: a whole-store write after the load writes only its own row.
    const before = tm._storeStatsForTesting();
    await tm.appendConversationLog((await tm.listTasks())[7]!.id, '### 2026-12-13 13:30\n**User:** hi\n**AI:** done');
    const after = tm._storeStatsForTesting();
    expect(after.wholeStoreWrites - before.wholeStoreWrites).toBe(1);
    expect(after.rowsWritten - before.rowsWritten).toBe(1);
    expect(after.fingerprintedRows - before.fingerprintedRows).toBeLessThan(40);
    const loaded = JSON.parse(JSON.stringify(await tm.listTasks())) as Task[];
    expect(loaded).toEqual(await inPlace());
  });

  it('a reader that comes during the read waits for it and gets its store, with no scan of its own', async () => {
    const ids = await seed(10);
    restart();
    let early: Promise<Task> | undefined;
    between.after = () => { early = tm.getTask(ids[3]!); };

    await tm.prewarmTaskStore();

    expect((await early!).title).toBe('Task 3');
    expect(between.reads).toBe(1);
    expect(tm._storeStatsForTesting().fullScans).toBe(1);
  });

  it('a write through the store during the read waits for the load, then lands', async () => {
    const ids = await seed(10);
    restart();
    let write: Promise<unknown> | undefined;
    between.after = () => { write = tm.updateTask(ids[2]!, { title: 'renamed while loading' }); };

    await tm.prewarmTaskStore();
    await write;

    expect((await tm.getTask(ids[2]!)).title).toBe('renamed while loading');
    expect(await tm.listTasks()).toHaveLength(10);
  });

  it('a row this connection changed during the read: the rows are read again, never applied over it', async () => {
    const ids = await seed(10);
    restart();
    between.after = (attempt) => { if (attempt === 1) rawTitle(ids[5]!, 'changed under the read'); };

    await tm.prewarmTaskStore();

    expect(between.reads).toBe(2);
    expect((await tm.getTask(ids[5]!)).title).toBe('changed under the read');
    expect(tm._storeStatsForTesting().fullScans).toBe(1);
  });

  it('another connection\'s commit during the read: the rows are read again', async () => {
    const ids = await seed(10);
    restart();
    between.after = (attempt) => {
      if (attempt !== 1) return;
      const other = new Database(taskDb.TASK_DB_PATH);
      try { other.prepare('UPDATE tasks SET title = ? WHERE id = ?').run('from another process', ids[1]!); } finally { other.close(); }
    };

    await tm.prewarmTaskStore();

    expect(between.reads).toBe(2);
    expect((await tm.getTask(ids[1]!)).title).toBe('from another process');
  });

  it('a commit under every read: nothing is applied, and the first reader loads in place', async () => {
    const ids = await seed(10);
    restart();
    between.after = (attempt) => { rawTitle(ids[0]!, `write ${attempt}`); };
    const info = vi.spyOn(log.task, 'info');

    expect(await tm.prewarmTaskStore()).toBe(10);

    expect(between.reads).toBe(3);
    expect(info.mock.calls.filter((c) => String(c[0]).startsWith('task store boot load: a commit landed'))).toHaveLength(3);
    expect((await tm.getTask(ids[0]!)).title).toBe('write 3');
    // The in-place load, only.
    expect(tm._storeStatsForTesting().fullScans).toBe(1);
  });

  it('a read that fails off the thread: a warn, and the first reader loads in place', async () => {
    await seed(10);
    restart();
    between.fail = true;
    const warn = vi.spyOn(log.task, 'warn');

    expect(await tm.prewarmTaskStore()).toBe(10);

    expect(warn.mock.calls.some((c) => String(c[0]).startsWith('task store boot load failed off the loop thread'))).toBe(true);
    expect(JSON.parse(JSON.stringify(await tm.listTasks()))).toEqual(await inPlace());
  });

  it('an empty store loads empty, and the cache holds it', async () => {
    restart();

    expect(await tm.prewarmTaskStore()).toBe(0);

    expect(between.reads).toBe(1);
    expect(await tm.listTasks()).toEqual([]);
    expect(tm._storeStatsForTesting().fullScans).toBe(1);
  });

  it('a second prewarm while the cache is full reads nothing again', async () => {
    await seed(5);
    restart();
    await tm.prewarmTaskStore();
    expect(await tm.prewarmTaskStore()).toBe(5);
    expect(between.reads).toBe(1);
  });

  it('a host replica applying its leader\'s copy during the read: the rows are read again and hold the copy', async () => {
    process.env.WALNUT_HOST_SERVER = '1';
    _resetServerRoleForTesting();
    const row = (id: string, title: string) => ({
      id, title, status: 'todo', phase: 'TODO', priority: 'none', project: 'Acme', source: 'local',
      session_ids: [], description: '', summary: '', note: '', created_at: NOW, updated_at: NOW,
    }) as unknown as Task;
    // As the replica's store applies a copy (task-replica-store.ts): on its own apply connection.
    const apply = (change: Parameters<typeof tm.applyTaskReplica>[0]) => taskDb.withCopyApply(() => tm.applyTaskReplica(change));
    await apply({ rows: [row('r-1', 'first copy'), row('r-2', 'second')], order: ['r-1', 'r-2'] });
    expect(await tm.listTasks()).toHaveLength(2);
    restart();
    between.after = async (attempt) => {
      if (attempt === 1) await apply({ rows: [row('r-1', 'the next copy'), row('r-3', 'new on the leader')], order: ['r-1', 'r-2', 'r-3'] });
    };

    expect(await tm.prewarmTaskStore()).toBe(3);

    expect(between.reads).toBe(2);
    expect((await tm.listTasks()).map((t) => [t.id, t.title])).toEqual([['r-1', 'the next copy'], ['r-2', 'second'], ['r-3', 'new on the leader']]);
  });
});
