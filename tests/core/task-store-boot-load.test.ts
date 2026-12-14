/**
 * The server's first load of the task store reads its rows off the loop thread
 * (task-manager.ts armTaskStoreBootLoad, prewarmTaskStore; task-store-load.ts): at a host's restart on 2026-12-13 the one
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
const between = vi.hoisted(() => ({ reads: 0, after: null as null | ((attempt: number) => void | Promise<void>), fail: false, failures: 0, failAfterMs: 0, deadlines: [] as number[] }));
vi.mock('../../src/core/task-store-load.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/core/task-store-load.js')>();
  return {
    ...actual,
    readTaskRowsOffThread: async (...args: Parameters<typeof actual.readTaskRowsOffThread>) => {
      between.reads += 1;
      between.deadlines.push(args[1] as number);
      if (between.failAfterMs > 0) await new Promise((resolve) => setTimeout(resolve, between.failAfterMs));
      if (between.fail || between.failures-- > 0) throw new Error('the database read worker exited with code 1');
      const rows = await actual.readTaskRowsOffThread(...args);
      await between.after?.(between.reads);
      return rows;
    },
  };
});

import fs from 'node:fs';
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
    // Every kind of column a row holds: JSON (ext, tags), a boolean (pinned), a payload key, and
    // text past ASCII (test data: an accented letter and two CJK characters).
    note: `note ${i} \u00e9\u4e2d\u6587 ${'n'.repeat(200)}`, description: `what ${i}`, summary: '', session_ids: [`s-${i}`],
    tags: i % 2 ? ['label:urgent', `label:t${i}`] : [], ...(i % 3 === 0 ? { pinned: true } : {}),
    ext: { tracker: { id: `ext-${i}`, url: `https://tracker.example/${i}` } }, boot_load_probe: `payload ${i}`,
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
  Object.assign(between, { reads: 0, after: null, fail: false, failures: 0, failAfterMs: 0, deadlines: [] });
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
    expect(tm._storeStatsForTesting()).toMatchObject({ fullScans: 1, offThreadLoads: 1, inPlaceLoads: 0 });
    const first = await tm.getTask((await tm.listTasks())[0]!.id) as Task & Record<string, unknown>;
    expect(first).toMatchObject({ pinned: true, boot_load_probe: 'payload 0', ext: { tracker: { id: 'ext-0' } } });
    expect(first.note).toContain('\u00e9\u4e2d\u6587');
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
    expect(tm._storeStatsForTesting()).toMatchObject({ fullScans: 1, offThreadLoads: 1, inPlaceLoads: 0 });
  });

  it('a write through the store during the read waits for the load, then lands', async () => {
    const ids = await seed(10);
    restart();
    let write: Promise<unknown> | undefined;
    between.after = () => { write = tm.updateTask(ids[2]!, { title: 'renamed while loading' }); };

    await tm.prewarmTaskStore();
    await write;

    // It waited for the load (one read, applied), then wrote its row to the file.
    expect(between.reads).toBe(1);
    expect(tm._storeStatsForTesting()).toMatchObject({ offThreadLoads: 1, inPlaceLoads: 0 });
    expect((await tm.getTask(ids[2]!)).title).toBe('renamed while loading');
    expect(taskDb.getDb()!.prepare('SELECT title FROM tasks WHERE id = ?').get(ids[2]!)).toEqual({ title: 'renamed while loading' });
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

  it('a commit under every read of two loads: nothing is applied, and the reader loads in place, saying why', async () => {
    const ids = await seed(10);
    restart();
    between.after = (attempt) => { rawTitle(ids[0]!, `write ${attempt}`); };
    const info = vi.spyOn(log.task, 'info');
    const warn = vi.spyOn(log.task, 'warn');

    expect(await tm.prewarmTaskStore()).toBe(10);

    // Two loads of three reads each: the one more armed when the first applied nothing.
    expect(between.reads).toBe(6);
    const landed = (calls: unknown[][]) => calls.filter((c) => String(c[0]).startsWith('task store boot load: a commit landed'));
    expect(landed(info.mock.calls)).toHaveLength(4);
    // The last read of each load is a warn, with how long each read took.
    expect(landed(warn.mock.calls)).toHaveLength(2);
    expect(landed(warn.mock.calls)[0]![1]).toMatchObject({ readMs: [expect.any(Number), expect.any(Number), expect.any(Number)] });
    expect(warn.mock.calls.map((c) => c[0]).filter((m) => String(m).startsWith('task store boot load applied nothing'))).toEqual([
      'task store boot load applied nothing; another load off the loop is armed',
      'task store boot load applied nothing again, or its time is out; the next reader loads in place on the loop',
    ]);
    expect((await tm.getTask(ids[0]!)).title).toBe('write 6');
    // The in-place load, only.
    expect(tm._storeStatsForTesting()).toMatchObject({ fullScans: 1, offThreadLoads: 0, inPlaceLoads: 1 });
  });

  it('a read that fails off the thread twice: a warn each time, and the reader loads in place', async () => {
    await seed(10);
    restart();
    between.fail = true;
    const warn = vi.spyOn(log.task, 'warn');

    expect(await tm.prewarmTaskStore()).toBe(10);

    expect(between.reads).toBe(2);
    expect(warn.mock.calls.filter((c) => String(c[0]).startsWith('task store boot load failed off the loop thread'))).toHaveLength(2);
    expect(tm._storeStatsForTesting()).toMatchObject({ offThreadLoads: 0, inPlaceLoads: 1 });
    expect(JSON.parse(JSON.stringify(await tm.listTasks()))).toEqual(await inPlace());
  });

  it('a read that fails once: the reader waiting for it gets the next load off the loop, never one in place', async () => {
    await seed(10);
    restart();
    tm.enterTaskStoreServerMode();
    // The first read fails; the one more the load arms reads.
    between.failures = 1;

    expect((await tm.listTasks()).length).toBe(10);

    expect(between.reads).toBe(2);
    expect(tm._storeStatsForTesting()).toMatchObject({ offThreadLoads: 1, inPlaceLoads: 0 });
  });

  it('an arm while the one more load runs allows no third: two loads, then the reader loads in place', async () => {
    const ids = await seed(10);
    restart();
    tm.enterTaskStoreServerMode();
    between.after = (attempt) => {
      rawTitle(ids[0]!, `write ${attempt}`);
      // A second caller arms during the one more (a prewarm, a start's load).
      if (attempt === 4) tm.armTaskStoreBootLoad();
    };

    const warn = vi.spyOn(log.task, 'warn');
    expect(await tm.listTasks()).toHaveLength(10);
    // The next reader too: nothing armed is left for it.
    await tm.getTask(ids[1]!);

    // The one more's end arms nothing, the arm made during it included.
    expect(warn.mock.calls.map((c) => c[0]).filter((m) => String(m).startsWith('task store boot load applied nothing'))).toEqual([
      'task store boot load applied nothing; another load off the loop is armed',
      'task store boot load applied nothing again, or its time is out; the next reader loads in place on the loop',
    ]);
    expect(between.reads).toBe(6);
    expect(tm._storeStatsForTesting()).toMatchObject({ offThreadLoads: 0, inPlaceLoads: 1 });
    expect((await tm.getTask(ids[0]!)).title).toBe('write 6');
  });

  it('a load that applied arms no more, even when a write dropped its cache before the load ended', async () => {
    await seed(10);
    restart();
    const info = vi.spyOn(log.task, 'info').mockImplementation(((msg: string) => {
      // Right after the apply, before the load's end: a write section that drops the cache.
      if (msg === 'task store loaded off the loop thread') tm._dropTaskStoreCacheForTesting();
    }) as never);
    const warn = vi.spyOn(log.task, 'warn');

    expect(await tm.prewarmTaskStore()).toBe(10);
    info.mockRestore();

    expect(between.reads).toBe(1);
    expect(warn.mock.calls.filter((c) => String(c[0]).startsWith('task store boot load applied nothing'))).toEqual([]);
  });

  it('a load and its one more read within one budget: a read that fails past it arms no more, and each read\'s deadline is what is left', async () => {
    await seed(10);
    restart();
    tm._setBootLoadBudgetMsForTesting(400);
    // A fast failure: the one more is armed, its read given what is left of the 400 ms.
    between.failures = 1;
    expect(await tm.prewarmTaskStore()).toBe(10);
    expect(between.reads).toBe(2);
    expect(between.deadlines[0]).toBeLessThanOrEqual(400);
    expect(between.deadlines[1]).toBeLessThanOrEqual(400);
    expect(tm._storeStatsForTesting()).toMatchObject({ offThreadLoads: 1, inPlaceLoads: 0 });

    // A read that fails once the budget is spent (a read at its deadline): no more load, the reader loads in place.
    restart();
    tm._setBootLoadBudgetMsForTesting(200);
    Object.assign(between, { reads: 0, failures: 1, failAfterMs: 300, deadlines: [] });
    const warn = vi.spyOn(log.task, 'warn');
    expect(await tm.prewarmTaskStore()).toBe(10);
    expect(between.reads).toBe(1);
    expect(warn.mock.calls.map((c) => c[0]).filter((m) => String(m).startsWith('task store boot load applied nothing'))).toEqual([
      'task store boot load applied nothing again, or its time is out; the next reader loads in place on the loop',
    ]);
    expect(tm._storeStatsForTesting()).toMatchObject({ offThreadLoads: 0, inPlaceLoads: 1 });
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

  it('armed as a server arms it, the first reader of any kind loads through the worker', async () => {
    const ids = await seed(6);
    restart();
    tm.armTaskStoreBootLoad();

    expect((await tm.getTask(ids[4]!)).title).toBe('Task 4');

    expect(between.reads).toBe(1);
    expect(tm._storeStatsForTesting()).toMatchObject({ offThreadLoads: 1, inPlaceLoads: 0 });
  });

  it('two prewarms at once share one load', async () => {
    await seed(8);
    restart();

    expect(await Promise.all([tm.prewarmTaskStore(), tm.prewarmTaskStore()])).toEqual([8, 8]);

    expect(between.reads).toBe(1);
    expect(tm._storeStatsForTesting()).toMatchObject({ fullScans: 1, offThreadLoads: 1, inPlaceLoads: 0 });
  });

  it('the readers with an SQL path of their own wait for the load and answer from its store', async () => {
    const ids = await seed(9);
    restart();
    const answeredAfterLoad: Record<string, number> = {};
    const loadsWhen = (name: string) => () => { answeredAfterLoad[name] = tm._storeStatsForTesting().offThreadLoads; };
    let readers: Promise<unknown>[] = [];
    between.after = () => {
      readers = [
        tm.listTasksSlim({ minimal: true }).then(loadsWhen('listTasksSlim')),
        tm.queryTasks({}).then(loadsWhen('queryTasks')),
        tm.listOpenTaskViews(50).then(loadsWhen('listOpenTaskViews')),
      ];
    };

    await tm.prewarmTaskStore();
    await Promise.all(readers);

    // Each answered once the load was applied: none ran its own scan beside it.
    expect(answeredAfterLoad).toEqual({ listTasksSlim: 1, queryTasks: 1, listOpenTaskViews: 1 });
    expect((await tm.listTasksSlim({ minimal: true })).map((t) => t.id).sort()).toEqual([...ids].sort());
  });

  it('a writer that comes during the load waits for it without holding the cross-process file lock', async () => {
    const ids = await seed(5);
    restart();
    const { TASKS_FILE } = await import('../../src/constants.js');
    const lockDir = `${TASKS_FILE}.lock`;
    let write: Promise<unknown> | undefined;
    let lockedWhileWaiting: boolean | undefined;
    between.after = async () => {
      write = tm.updateTask(ids[1]!, { title: 'written after the load' });
      // Taking the lock is file I/O off the loop (mkdir on the thread pool), so the writer gets 300 ms
      // to reach it, watched every turn: a writer that takes it before it waits shows it in a few ms.
      const until = Date.now() + 300;
      lockedWhileWaiting = false;
      while (!lockedWhileWaiting && Date.now() < until) {
        await new Promise<void>((resolve) => setImmediate(resolve));
        lockedWhileWaiting = fs.existsSync(lockDir);
      }
    };

    await tm.prewarmTaskStore();
    await write;

    expect(lockedWhileWaiting).toBe(false);
    expect((await tm.getTask(ids[1]!)).title).toBe('written after the load');
  });

  it('a prewarm on a cache another process made stale loads through the worker again', async () => {
    const ids = await seed(4);
    restart();
    await tm.prewarmTaskStore();
    const other = new Database(taskDb.TASK_DB_PATH);
    try { other.prepare('UPDATE tasks SET title = ? WHERE id = ?').run('from another process', ids[0]!); } finally { other.close(); }

    await tm.prewarmTaskStore();

    expect(between.reads).toBe(2);
    expect(tm._storeStatsForTesting()).toMatchObject({ offThreadLoads: 2, inPlaceLoads: 0 });
    expect((await tm.getTask(ids[0]!)).title).toBe('from another process');
  });

  it('after the start\'s load nothing is left armed: a cache made stale later reloads in place, and a writer starts no worker load', async () => {
    const ids = await seed(5);
    restart();
    // As a real start: a boot step loads first, then the prewarm before listen finds the cache full and arms again.
    tm.armTaskStoreBootLoad();
    await tm.listTasks();
    await tm.prewarmTaskStore();
    const foreign = (title: string) => {
      const other = new Database(taskDb.TASK_DB_PATH);
      try { other.prepare('UPDATE tasks SET title = ? WHERE id = ?').run(title, ids[0]!); } finally { other.close(); }
    };

    foreign('a hook wrote this');
    expect((await tm.getTask(ids[0]!)).title).toBe('a hook wrote this');
    foreign('and this');
    await tm.updateTask(ids[1]!, { title: 'written after' });

    expect(between.reads).toBe(1);
    expect(tm._storeStatsForTesting()).toMatchObject({ offThreadLoads: 1, inPlaceLoads: 2 });
    expect((await tm.getTask(ids[0]!)).title).toBe('and this');
    expect((await tm.getTask(ids[1]!)).title).toBe('written after');
  });

  it('a writer that is the first to touch the store waits for the init, then for the boot load on a worker, before it takes the lock', async () => {
    const ids = await seed(5);
    restart();
    tm.armTaskStoreBootLoad();

    // updateTask asks for the write lock before anything inits the store: it waits for the init
    // first, then joins the armed load (outside the lock), so nothing loads in place on the loop.
    await tm.updateTask(ids[3]!, { title: 'the first call' });

    expect(between.reads).toBe(1);
    expect(tm._storeStatsForTesting()).toMatchObject({ offThreadLoads: 1, inPlaceLoads: 0 });
    expect((await tm.getTask(ids[3]!)).title).toBe('the first call');
    expect(taskDb.getDb()!.prepare('SELECT title FROM tasks WHERE id = ?').get(ids[3]!)).toEqual({ title: 'the first call' });
    // Disarmed by that load: a later stale cache is no boot load either.
    await tm.listTasks();
    expect(between.reads).toBe(1);
  });

  it('a writer that gets inside the file lock while a load is in flight waits its bound, then loads in place, and the load applies nothing over it', async () => {
    const ids = await seed(6);
    restart();
    await tm.prewarmTaskStore();
    tm._dropTaskStoreCacheForTesting();
    tm._setBootLoadJoinInLockMsForTesting(150);
    const { withFileLock } = await import('../../src/utils/file-lock.js');
    const { TASKS_FILE } = await import('../../src/constants.js');
    // A hook process holds the store's lock: the writer passes the check outside it (nothing armed
    // yet), then waits for the lock.
    let releaseHook!: () => void;
    const hookHolds = new Promise<void>((resolve) => { releaseHook = resolve; });
    let hookTook!: () => void;
    const took = new Promise<void>((resolve) => { hookTook = resolve; });
    const hook = withFileLock(TASKS_FILE, async () => { hookTook(); await hookHolds; });
    await took;
    let writeDone = false;
    const write = tm.updateTask(ids[2]!, { title: 'written inside the lock' }).then(() => { writeDone = true; });
    for (let i = 0; i < 5; i++) await new Promise<void>((resolve) => setImmediate(resolve));
    // Then a load starts, outside any lock (a reader), and the hook lets go during its read; the
    // read is held until the writer is done.
    tm.armTaskStoreBootLoad();
    let doneDuringTheRead: boolean | undefined;
    between.after = async () => {
      releaseHook();
      const until = Date.now() + 10_000;
      while (!writeDone && Date.now() < until) await new Promise<void>((resolve) => setTimeout(resolve, 5));
      doneDuringTheRead = writeDone;
    };
    const warn = vi.spyOn(log.task, 'warn');

    const tasks = await tm.listTasks();
    await Promise.all([write, hook]);

    // The writer did not hold the lock for the read: it finished while the read still ran.
    expect(doneDuringTheRead).toBe(true);
    // Its bound once: a second wait on the same load would hold the file lock twice as long, as long
    // as a hook waits for it (a 5 s bound, 10 s).
    expect(warn.mock.calls.filter((c) => String(c[0]).startsWith('task store boot load: a write section waited its bound'))).toHaveLength(1);
    expect(between.reads).toBe(2);
    expect(tm._storeStatsForTesting()).toMatchObject({ offThreadLoads: 1, inPlaceLoads: 1 });
    expect(tasks.find((t) => t.id === ids[2]!)?.title).toBe('written inside the lock');
    expect((await tm.getTask(ids[2]!)).title).toBe('written inside the lock');
    expect(taskDb.getDb()!.prepare('SELECT title FROM tasks WHERE id = ?').get(ids[2]!)).toEqual({ title: 'written inside the lock' });
  });

  it('a host replica: its leader\'s copy that comes during the read waits for the load, then lands; another process\'s commit makes it read again', async () => {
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
    let copy: Promise<unknown> | undefined;
    between.after = (attempt) => {
      // The copy's apply is a writer: it joins the load (never awaited here, the load would wait on it).
      if (attempt === 1) copy = apply({ rows: [row('r-1', 'the next copy'), row('r-3', 'new on the leader')], order: ['r-1', 'r-2', 'r-3'] });
      // A session's stop hook writes the copy from its own process.
      if (attempt === 1) {
        const other = new Database(taskDb.TASK_DB_PATH);
        try { other.prepare('UPDATE tasks SET title = ? WHERE id = ?').run('from a hook', 'r-2'); } finally { other.close(); }
      }
    };

    expect(await tm.prewarmTaskStore()).toBe(2);
    await copy;

    expect(between.reads).toBe(2);
    expect(tm._storeStatsForTesting()).toMatchObject({ offThreadLoads: 1, inPlaceLoads: 0 });
    expect((await tm.listTasks()).map((t) => [t.id, t.title])).toEqual([['r-1', 'the next copy'], ['r-2', 'from a hook'], ['r-3', 'new on the leader']]);
  });
});
