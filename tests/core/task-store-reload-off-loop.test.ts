/**
 * A server's task store never reads the whole task table on the loop thread after its boot load
 * (task-manager.ts reloadsOffLoop), and its own registry writes do not empty the cache at all
 * (registryWritten).
 *
 * 2026-12-12 to 12-15 on the Mac (about 9,000 tasks): 67 loop stalls named the store's
 * `SELECT * FROM tasks` at loadStore, 100 to 530 ms each, 7,150 ms in all. Each was a reload of a
 * cache that was empty or stale: another connection's commit (any process that opens the file
 * through task-db.ts checkpoints its WAL with TRUNCATE, which moves the server's data_version with
 * no row changed), or one of the server's own write sections that wrote with SQL of its own and
 * did not re-seed the cache (a project's settings, a new project), whose drop the lock's finally made.
 *
 * Statements are counted on the store's shared handle (the loop thread's connection): the full scan
 * is `SELECT * FROM tasks` with nothing after it. The worker's read goes through a wrapper of
 * readTaskRowsOffThread, so a test steps in between the read and its apply without a sleep.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMockConstants } from '../helpers/mock-constants.js';

vi.mock('../../src/constants.js', () => createMockConstants('walnut-task-reload-off-loop'));
const between = vi.hoisted(() => ({ reads: 0, after: null as null | ((read: number) => void | Promise<void>), failures: 0 }));
vi.mock('../../src/core/task-store-load.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/core/task-store-load.js')>();
  return {
    ...actual,
    readTaskRowsOffThread: async (...args: Parameters<typeof actual.readTaskRowsOffThread>) => {
      between.reads += 1;
      if (between.failures > 0) { between.failures -= 1; throw new Error('the database read worker exited with code 1'); }
      const rows = await actual.readTaskRowsOffThread(...args);
      await between.after?.(between.reads);
      return rows;
    },
  };
});

import Database from '../../src/lib/sqlite.js';
import * as tm from '../../src/core/task-manager.js';
import * as taskDb from '../../src/core/task-db.js';
import { log } from '../../src/logging/index.js';

/** The full scan of the task table, as loadStore runs it on the loop. */
const FULL_SCAN = /^\s*SELECT \* FROM tasks\s*$/i;

/** Every statement the shared handle prepares from now on (the loop thread's connection). */
function statementsOnTheLoop(): string[] {
  const db = taskDb.getDb()!;
  const seen: string[] = [];
  const prepare = db.prepare.bind(db);
  vi.spyOn(db, 'prepare').mockImplementation(((sql: string) => { seen.push(sql); return prepare(sql); }) as typeof db.prepare);
  return seen;
}
const fullScans = (seen: readonly string[]) => seen.filter((sql) => FULL_SCAN.test(sql)).length;

/** Another process's connection to the store's file: `fn` runs on it, then it closes. */
function otherConnection(fn: (db: InstanceType<typeof Database>) => void): void {
  const other = new Database(taskDb.TASK_DB_PATH);
  try { fn(other); } finally { other.close(); }
}
const otherTitle = (id: string, title: string) => otherConnection((db) => { db.prepare('UPDATE tasks SET title = ? WHERE id = ?').run(title, id); });

async function seed(n: number): Promise<string[]> {
  const tasks = Array.from({ length: n }, (_, i) => ({
    title: `Task ${i}`, project: 'Acme', status: 'todo', phase: 'TODO', priority: 'none', source: 'local', category: '',
    note: `note ${i}`, description: '', summary: '', session_ids: [`s-${i}`], tags: i % 2 ? ['label:urgent'] : [],
  }));
  await tm.addTasksBulk(tasks as never);
  return (await tm.listTasks()).map((t) => t.id);
}

/** A server's start: a new connection and an empty cache, server mode, and its boot load through the worker. */
async function serverStart(): Promise<void> {
  taskDb.closeDb();
  tm._resetForTesting();
  tm.enterTaskStoreServerMode();
  await tm.listTasks();
  expect(tm._storeStatsForTesting()).toMatchObject({ offThreadLoads: 1, inPlaceLoads: 0 });
}

beforeEach(async () => {
  taskDb.closeDb();
  tm._resetForTesting();
  taskDb.getDb()!.prepare('DELETE FROM tasks').run();
  taskDb.closeDb();
  tm._resetForTesting();
  Object.assign(between, { reads: 0, after: null, failures: 0 });
});

afterEach(() => {
  delete process.env.WALNUT_TASK_RELOAD_OFF_LOOP;
  vi.restoreAllMocks();
});

describe('a server\'s reload of the task store, off the loop thread', () => {
  it('another connection\'s commit: the reader waits for a load through the worker, no full scan on the loop, and only the changed row is decoded', async () => {
    const ids = await seed(12);
    await serverStart();
    const seen = statementsOnTheLoop();

    otherTitle(ids[4]!, 'from another process');
    expect((await tm.getTask(ids[4]!)).title).toBe('from another process');

    expect(fullScans(seen)).toBe(0);
    expect(between.reads).toBe(2);
    expect(tm._storeStatsForTesting()).toMatchObject({ offThreadLoads: 2, inPlaceLoads: 0, reusedRows: 11 });
    expect(await tm.listTasks()).toHaveLength(12);
  });

  it('another process\'s open of the file (its WAL checkpoint moves data_version, no row changed): one load through the worker that keeps every cached task', async () => {
    const ids = await seed(8);
    await serverStart();
    const seen = statementsOnTheLoop();
    // As task-db.ts openShared runs it in a CLI process: proven to move data_version (evidence/task-reload).
    otherConnection((db) => { db.pragma('wal_checkpoint(TRUNCATE)'); });

    expect((await tm.getTask(ids[2]!)).title).toBe('Task 2');

    expect(fullScans(seen)).toBe(0);
    expect(tm._storeStatsForTesting()).toMatchObject({ offThreadLoads: 2, inPlaceLoads: 0, reusedRows: 8 });
  });

  it('readers that come during the reload share its one read', async () => {
    const ids = await seed(6);
    await serverStart();
    otherTitle(ids[0]!, 'changed');

    const [one, all, slim] = await Promise.all([tm.getTask(ids[0]!), tm.listTasks(), tm.listTasksSlim({ minimal: true })]);

    expect(one.title).toBe('changed');
    expect(all.find((t) => t.id === ids[0])?.title).toBe('changed');
    expect(slim).toHaveLength(6);
    expect(between.reads).toBe(2);
    expect(tm._storeStatsForTesting()).toMatchObject({ fullScans: 2, inPlaceLoads: 0 });
  });

  it('a write section that changed rows with SQL of its own (the lock\'s finally drops the cache): the next reader reloads through the worker', async () => {
    const ids = await seed(5);
    await serverStart();
    const seen = statementsOnTheLoop();

    await tm._writeSectionForTesting(async () => {
      taskDb.getDb()!.prepare('UPDATE tasks SET title = ? WHERE id = ?').run('raw write', ids[1]!);
    });
    expect((await tm.getTask(ids[1]!)).title).toBe('raw write');

    expect(fullScans(seen)).toBe(0);
    expect(tm._storeStatsForTesting()).toMatchObject({ offThreadLoads: 2, inPlaceLoads: 0, reusedRows: 4 });
  });

  it('a writer after another connection\'s commit: the reload runs before its file lock, and its whole-store write keeps the other process\'s new row', async () => {
    const ids = await seed(4);
    await serverStart();
    const seen = statementsOnTheLoop();
    // Another process creates a task (the 2026-08-04 case: a stale snapshot's delete-diff erased such rows).
    otherConnection((db) => {
      db.prepare('INSERT INTO tasks (id, title, status, phase, priority, project, source, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run('other-proc-1', 'made by another process', 'todo', 'TODO', 'none', 'Acme', 'local', '2026-12-15T12:00:00.000Z', '2026-12-15T12:00:00.000Z');
    });

    await tm.appendConversationLog(ids[0]!, '### 2026-12-15 12:01\n**User:** hi\n**AI:** done');

    expect(fullScans(seen)).toBe(0);
    expect(tm._storeStatsForTesting()).toMatchObject({ offThreadLoads: 2, inPlaceLoads: 0 });
    expect(taskDb.getDb()!.prepare('SELECT title FROM tasks WHERE id = ?').get('other-proc-1')).toEqual({ title: 'made by another process' });
    expect((await tm.listTasks()).map((t) => t.id)).toContain('other-proc-1');
  });

  it('a writer whose cache goes stale inside its section (a commit after it took the lock): the reload runs off the loop while it holds the lock, and it reads the commit', async () => {
    const ids = await seed(4);
    await serverStart();
    const seen = statementsOnTheLoop();

    const title = await tm._writeSectionForTesting(async () => {
      otherTitle(ids[3]!, 'committed under the lock');
      return (await tm._readStoreForTesting()).tasks.find((t) => t.id === ids[3])?.title;
    });

    expect(title).toBe('committed under the lock');
    expect(fullScans(seen)).toBe(0);
    expect(tm._storeStatsForTesting()).toMatchObject({ offThreadLoads: 2, inPlaceLoads: 0 });
  });

  it('a write section that waits out its bound and loads in place: a later read in the same section does not wait for the load still in flight', async () => {
    const ids = await seed(5);
    await serverStart();
    tm._setBootLoadJoinInLockMsForTesting(100);
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    // The worker's read is held until the section is done: a slow read.
    between.after = async (read) => { if (read === 2) await held; };
    const warn = vi.spyOn(log.task, 'warn');

    const titles = await tm._writeSectionForTesting(async () => {
      otherTitle(ids[2]!, 'committed under the lock');
      const first = (await tm._readStoreForTesting()).tasks.find((t) => t.id === ids[2])?.title;
      const second = (await tm._readStoreForTesting()).tasks.find((t) => t.id === ids[2])?.title;
      return [first, second];
    });
    const inFlight = tm._storeLoadInFlightForTesting();
    release();
    await tm.listTasks();
    // The load the section gave up on ends applying nothing (the cache is current by then).
    await inFlight;

    expect(titles).toEqual(['committed under the lock', 'committed under the lock']);
    // Its bound once: the second read found the cache current and joined nothing.
    expect(warn.mock.calls.filter((c) => String(c[0]).startsWith('task store boot load: a write section waited its bound')).map((c) => c[1])).toEqual([{ load: 'reload', waitedMs: 100 }]);
    expect(inFlight).not.toBeNull();
    expect(tm._storeStatsForTesting()).toMatchObject({ offThreadLoads: 1, inPlaceLoads: 1 });
    expect(between.reads).toBe(2);
  });

  it('a row this process writes during the reload\'s read: the rows are read again, never applied over the write', async () => {
    const ids = await seed(6);
    await serverStart();
    otherTitle(ids[0]!, 'from another process');
    let write: Promise<unknown> | undefined;
    // The write waits for the reload before its lock; a raw write on the shared handle does not.
    between.after = (read) => {
      if (read === 2) taskDb.getDb()!.prepare('UPDATE tasks SET title = ? WHERE id = ?').run('written during the read', ids[5]!);
      if (read === 2) write = tm.updateTask(ids[2]!, { title: 'queued behind the reload' });
    };

    const tasks = await tm.listTasks();
    await write;

    expect(between.reads).toBe(3);
    expect(tasks.find((t) => t.id === ids[5])?.title).toBe('written during the read');
    expect((await tm.getTask(ids[5]!)).title).toBe('written during the read');
    expect((await tm.getTask(ids[2]!)).title).toBe('queued behind the reload');
    expect((await tm.getTask(ids[0]!)).title).toBe('from another process');
    expect(tm._storeStatsForTesting()).toMatchObject({ inPlaceLoads: 0 });
  });

  it('another connection\'s commit during the reload\'s read: read again; a row it adds survives the next whole-store write', async () => {
    const ids = await seed(5);
    await serverStart();
    otherTitle(ids[0]!, 'first');
    between.after = (read) => {
      if (read !== 2) return;
      otherConnection((db) => {
        db.prepare('INSERT INTO tasks (id, title, status, phase, priority, project, source, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
          .run('other-proc-2', 'added during the read', 'todo', 'TODO', 'none', 'Acme', 'local', '2026-12-15T12:00:00.000Z', '2026-12-15T12:00:00.000Z');
      });
    };

    expect((await tm.listTasks()).map((t) => t.id)).toContain('other-proc-2');
    await tm.togglePin(ids[1]!);

    expect(between.reads).toBe(3);
    expect(taskDb.getDb()!.prepare('SELECT COUNT(*) AS n FROM tasks').get()).toEqual({ n: 6 });
    expect((await tm.listTasks()).map((t) => t.id)).toContain('other-proc-2');
    expect(tm._storeStatsForTesting()).toMatchObject({ inPlaceLoads: 0 });
  });

  it('reloads through the worker that fail twice: the next reader loads in place once, and the one after that goes through the worker again', async () => {
    const ids = await seed(4);
    await serverStart();
    const warn = vi.spyOn(log.task, 'warn');
    otherTitle(ids[0]!, 'one');
    between.failures = 2;

    expect((await tm.getTask(ids[0]!)).title).toBe('one');
    expect(tm._storeStatsForTesting()).toMatchObject({ offThreadLoads: 1, inPlaceLoads: 1 });
    expect(warn.mock.calls.filter((c) => c[0] === 'task store boot load failed off the loop thread').map((c) => (c[1] as { load: string }).load)).toEqual(['reload', 'reload']);

    otherTitle(ids[0]!, 'two');
    expect((await tm.getTask(ids[0]!)).title).toBe('two');
    expect(tm._storeStatsForTesting()).toMatchObject({ offThreadLoads: 2, inPlaceLoads: 1 });
  });

  it('WALNUT_TASK_RELOAD_OFF_LOOP=0: a server\'s reload reads in place, as before; its boot load still goes through the worker', async () => {
    process.env.WALNUT_TASK_RELOAD_OFF_LOOP = '0';
    const ids = await seed(3);
    await serverStart();
    otherTitle(ids[1]!, 'in place');

    expect((await tm.getTask(ids[1]!)).title).toBe('in place');
    expect(tm._storeStatsForTesting()).toMatchObject({ offThreadLoads: 1, inPlaceLoads: 1 });
  });
});

describe('the server\'s own registry writes keep the cache', () => {
  it('a project\'s settings, a new project, a folder\'s project and a launch\'s project: no reload, and the cache holds what they wrote', async () => {
    const ids = await seed(4);
    await serverStart();
    const seen = statementsOnTheLoop();
    const before = tm._storeStatsForTesting();

    // POST /api/v1/projects, then PUT /api/v1/projects/<name>/metadata (the Mac, 2026-12-15T12:47Z).
    await tm.ensureProject('Fresh', 'local', { human: true });
    await tm.setProjectMetadata('Fresh', { default_cwd: '/work/fresh' });
    await tm.setProjectMetadata('Acme', { default_host: 'devbox' });
    // A launch from a folder no project owns yet (POST /api/sessions/quick-start's project).
    const launched = await tm.ensureFolderProject('/work/launched-here', null);
    // Tasks filed into a project that does not exist yet.
    await tm.fileTasksIntoProject('Filed', [{ id: ids[0]! }]);

    expect(launched.created).toBe(true);
    expect(await tm.getProjectMetadata('Fresh')).toEqual({ default_cwd: '/work/fresh' });
    expect(await tm.getProjectMetadata('Acme')).toEqual({ default_host: 'devbox' });
    expect(await tm.getProjectRecord(launched.name)).toMatchObject({ metadata: { default_cwd: '/work/launched-here' } });
    expect(await tm.getProjectRecord('Filed')).toMatchObject({ name: 'Filed', source: 'local' });
    expect((await tm.getTask(ids[0]!)).project).toBe('Filed');
    const after = tm._storeStatsForTesting();
    expect(after.fullScans - before.fullScans).toBe(0);
    expect(between.reads).toBe(1);
    expect(fullScans(seen)).toBe(0);
  });
});
