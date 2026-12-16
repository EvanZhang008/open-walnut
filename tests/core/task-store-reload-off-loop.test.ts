/**
 * A server's reload of its task store reads the rows that changed, not every row, and off the loop's
 * full scan where it can; where it cannot (too many rows changed, the log cannot answer, its time is
 * out) it reads every row in place, as before the log.
 *
 * The Mac's server log of 2026-12-15 (about 9,000 tasks): 13 loop stalls named the store's
 * `SELECT * FROM tasks` at loadStore, 3,928 ms in all, the longest 879 ms (and 2 more inside probe
 * timeouts, 424 ms). Each was a reload of a cache that was empty or stale: another connection's
 * commit (any process that opens the file through task-db.ts checkpoints its WAL with TRUNCATE,
 * which moves the server's data_version with no row changed), or one of the server's own write
 * sections that wrote with SQL of its own and did not re-seed the cache (a project's settings, a new
 * project), whose drop the lock's finally made.
 *
 * Two ways a server reloads, both driven here:
 *  - from the change log (task-db.ts taskChangeLogStatements, task-manager.ts planCatchUp, catchUp):
 *    the rows changed since the cache's position, by id, on the loop a few at a time;
 *  - every row through the worker (reloadsOffLoop), with WALNUT_TASK_CHANGE_LOG=0.
 * Either way within RELOAD_BUDGET_MS, else in place (runReload). The rules that must hold under both
 * are run under both (describe.each).
 *
 * Statements are counted on the store's shared handle (the loop thread's connection): the full scan
 * is `SELECT * FROM tasks` with nothing after it. The worker's read goes through a wrapper of
 * readTaskRowsOffThread, so a test steps in between the read and its apply without a sleep.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMockConstants } from '../helpers/mock-constants.js';

vi.mock('../../src/constants.js', () => createMockConstants('walnut-task-reload-off-loop'));
const between = vi.hoisted(() => ({ reads: 0, after: null as null | ((read: number) => void | Promise<void>), failures: 0, turn: null as null | (() => void), decode: null as null | (() => void), hang: false, deadlines: [] as number[], digestReads: 0, bytesToLoop: 0 }));
/** What a worker's answer brings to the loop: each string's characters, 8 bytes for any other value or digest. */
const bytesOf = vi.hoisted(() => (rows: readonly Record<string, unknown>[]): number => {
  let n = 0;
  for (const row of rows) for (const v of Object.values(row)) n += typeof v === 'string' ? v.length : 8;
  return n;
});
vi.mock('../../src/core/task-store-load.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/core/task-store-load.js')>();
  return {
    ...actual,
    readTaskRowsOffThread: async (...args: Parameters<typeof actual.readTaskRowsOffThread>) => {
      between.reads += 1;
      between.deadlines.push(args[1] ?? actual.BOOT_LOAD_DEADLINE_MS);
      if (between.failures > 0) { between.failures -= 1; throw new Error('the database read worker exited with code 1'); }
      // A worker that never answers: its read fails at the deadline it was given, as the real one's does.
      if (between.hang) {
        const ms = args[1] ?? actual.BOOT_LOAD_DEADLINE_MS;
        return new Promise<never>((_, reject) => { setTimeout(() => reject(new Error(`the database read did not finish in ${ms} ms`)), ms); });
      }
      const rows = await actual.readTaskRowsOffThread(...args);
      between.bytesToLoop += bytesOf(rows.rows);
      await between.after?.(between.reads);
      return rows;
    },
    // The full compare's read on the worker: only ids and digests come to the loop.
    readTaskDigestsOffThread: async (...args: Parameters<typeof actual.readTaskDigestsOffThread>) => {
      between.digestReads += 1;
      const read = await actual.readTaskDigestsOffThread(...args);
      for (const key of read.keys) between.bytesToLoop += key.length;
      between.bytesToLoop += read.digests.byteLength;
      return read;
    },
    // A load in place's decode, after its read: a test commits there.
    decodeTaskRows: (...args: Parameters<typeof actual.decodeTaskRows>) => { between.decode?.(); return actual.decodeTaskRows(...args); },
    // A catch-up's turns of the loop between its slices: a test commits in one.
    yieldLoopTurn: async () => { await actual.yieldLoopTurn(); between.turn?.(); },
  };
});

import Database from '../../src/lib/sqlite.js';
import * as tm from '../../src/core/task-manager.js';
import * as taskDb from '../../src/core/task-db.js';
import { log } from '../../src/logging/index.js';

/** The full scan of the task table, as loadStore runs it on the loop. */
const FULL_SCAN = /^\s*SELECT \* FROM tasks\s*$/i;

/** Every statement the shared handle prepares from now on (the loop thread's connection); `on` runs before one is prepared. */
function statementsOnTheLoop(on?: (sql: string) => void): string[] {
  const db = taskDb.getDb()!;
  const seen: string[] = [];
  const prepare = db.prepare.bind(db);
  vi.spyOn(db, 'prepare').mockImplementation(((sql: string) => { seen.push(sql); on?.(sql); return prepare(sql); }) as typeof db.prepare);
  return seen;
}
const fullScans = (seen: readonly string[]) => seen.filter((sql) => FULL_SCAN.test(sql)).length;

/** Another process's connection to the store's file: `fn` runs on it, then it closes. */
function otherConnection(fn: (db: InstanceType<typeof Database>) => void): void {
  const other = new Database(taskDb.TASK_DB_PATH);
  try { fn(other); } finally { other.close(); }
}
const otherTitle = (id: string, title: string) => otherConnection((db) => { db.prepare('UPDATE tasks SET title = ? WHERE id = ?').run(title, id); });
const otherInsert = (id: string, title: string) => otherConnection((db) => {
  db.prepare('INSERT INTO tasks (id, title, status, phase, priority, project, source, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(id, title, 'todo', 'TODO', 'none', 'Acme', 'local', '2026-12-15T12:00:00.000Z', '2026-12-15T12:00:00.000Z');
});

async function seed(n: number): Promise<string[]> {
  const tasks = Array.from({ length: n }, (_, i) => ({
    title: `Task ${i}`, project: 'Acme', status: 'todo', phase: 'TODO', priority: 'none', source: 'local', category: '',
    note: `note ${i}`, description: '', summary: '', session_ids: [`s-${i}`], tags: i % 2 ? ['label:urgent'] : [],
  }));
  for (let i = 0; i < tasks.length; i += 500) await tm.addTasksBulk(tasks.slice(i, i + 500) as never);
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

/** The reloads since `before`: from the change log, through the worker, in place. */
function reloadsSince(before: ReturnType<typeof tm._storeStatsForTesting>) {
  const now = tm._storeStatsForTesting();
  return { caughtUp: now.catchUps - before.catchUps, offThread: now.offThreadLoads - before.offThreadLoads, inPlace: now.inPlaceLoads - before.inPlaceLoads };
}

beforeEach(async () => {
  taskDb.closeDb();
  tm._resetForTesting();
  taskDb.getDb()!.prepare('DELETE FROM tasks').run();
  taskDb.closeDb();
  tm._resetForTesting();
  Object.assign(between, { reads: 0, after: null, failures: 0, turn: null, decode: null, hang: false, deadlines: [], digestReads: 0, bytesToLoop: 0 });
});

afterEach(() => {
  vi.useRealTimers();
  delete process.env.WALNUT_TASK_RELOAD_OFF_LOOP;
  delete process.env.WALNUT_TASK_CHANGE_LOG;
  vi.restoreAllMocks();
});

describe.each([
  ['from the change log', '1'],
  ['every row through the worker (WALNUT_TASK_CHANGE_LOG=0)', '0'],
])('a server\'s reload, %s', (_name, changeLog) => {
  beforeEach(() => { process.env.WALNUT_TASK_CHANGE_LOG = changeLog; });
  /** One reload of the expected kind: one catch-up, or one load through the worker. */
  const one = changeLog === '1' ? { caughtUp: 1, offThread: 0, inPlace: 0 } : { caughtUp: 0, offThread: 1, inPlace: 0 };

  it('another connection\'s commit: the reader gets the row, with no full scan on the loop', async () => {
    const ids = await seed(12);
    await serverStart();
    const seen = statementsOnTheLoop();
    const before = tm._storeStatsForTesting();

    otherTitle(ids[4]!, 'from another process');
    expect((await tm.getTask(ids[4]!)).title).toBe('from another process');

    expect(fullScans(seen)).toBe(0);
    expect(reloadsSince(before)).toEqual(one);
    expect(tm._storeStatsForTesting().reusedRows - before.reusedRows).toBe(11);
    expect(await tm.listTasks()).toHaveLength(12);
  });

  it('another process\'s open of the file (its WAL checkpoint moves data_version, no row changed): every cached task is kept', async () => {
    const ids = await seed(8);
    await serverStart();
    const seen = statementsOnTheLoop();
    const before = tm._storeStatsForTesting();
    // As task-db.ts openShared runs it in a CLI process (it moves data_version: measured 2026-12-15).
    otherConnection((db) => { db.pragma('wal_checkpoint(TRUNCATE)'); });

    expect((await tm.getTask(ids[2]!)).title).toBe('Task 2');

    expect(fullScans(seen)).toBe(0);
    expect(reloadsSince(before)).toEqual(one);
    expect(tm._storeStatsForTesting().reusedRows - before.reusedRows).toBe(8);
  });

  it('readers that come at once share one reload', async () => {
    const ids = await seed(6);
    await serverStart();
    const before = tm._storeStatsForTesting();
    otherTitle(ids[0]!, 'changed');

    const [first, all, slim] = await Promise.all([tm.getTask(ids[0]!), tm.listTasks(), tm.listTasksSlim({ minimal: true })]);

    expect(first.title).toBe('changed');
    expect(all.find((t) => t.id === ids[0])?.title).toBe('changed');
    expect(slim).toHaveLength(6);
    expect(reloadsSince(before)).toEqual(one);
  });

  it('a write section that changed rows with SQL of its own (the lock\'s finally drops the cache): the next reader reloads, off the loop\'s full scan', async () => {
    const ids = await seed(5);
    await serverStart();
    const seen = statementsOnTheLoop();
    const before = tm._storeStatsForTesting();

    await tm._writeSectionForTesting(async () => {
      taskDb.getDb()!.prepare('UPDATE tasks SET title = ? WHERE id = ?').run('raw write', ids[1]!);
    });
    expect((await tm.getTask(ids[1]!)).title).toBe('raw write');

    expect(fullScans(seen)).toBe(0);
    expect(reloadsSince(before)).toEqual(one);
  });

  it('another process adds a task, then a whole-store write: the reload comes before the write, and the write keeps the row (the 2026-08-04 delete-diff)', async () => {
    const ids = await seed(4);
    await serverStart();
    const seen = statementsOnTheLoop();
    const before = tm._storeStatsForTesting();
    otherInsert('other-proc-1', 'made by another process');

    await tm.appendConversationLog(ids[0]!, '### 2026-12-15 12:01\n**User:** hi\n**AI:** done');

    expect(fullScans(seen)).toBe(0);
    expect(reloadsSince(before)).toEqual(one);
    expect(taskDb.getDb()!.prepare('SELECT title FROM tasks WHERE id = ?').get('other-proc-1')).toEqual({ title: 'made by another process' });
    expect((await tm.listTasks()).map((t) => t.id)).toContain('other-proc-1');
  });

  it('another process deletes a task: the reload drops it, and the next whole-store write deletes nothing else', async () => {
    const ids = await seed(5);
    await serverStart();
    otherConnection((db) => { db.prepare('DELETE FROM tasks WHERE id = ?').run(ids[3]!); });

    expect((await tm.listTasks()).map((t) => t.id)).toEqual(ids.filter((id) => id !== ids[3]));
    await tm.togglePin(ids[0]!);

    expect(taskDb.getDb()!.prepare('SELECT COUNT(*) AS n FROM tasks').get()).toEqual({ n: 4 });
  });

  it('a writer whose cache goes stale inside its section (a commit after it took the lock): it reads the commit, with no full scan on the loop', async () => {
    const ids = await seed(4);
    await serverStart();
    const seen = statementsOnTheLoop();
    const before = tm._storeStatsForTesting();

    const title = await tm._writeSectionForTesting(async () => {
      otherTitle(ids[3]!, 'committed under the lock');
      return (await tm._readStoreForTesting()).tasks.find((t) => t.id === ids[3])?.title;
    });

    expect(title).toBe('committed under the lock');
    expect(fullScans(seen)).toBe(0);
    expect(reloadsSince(before)).toEqual(one);
  });

  it('WALNUT_TASK_RELOAD_OFF_LOOP=0: a server\'s reload reads in place, as before; its boot load still goes through the worker', async () => {
    process.env.WALNUT_TASK_RELOAD_OFF_LOOP = '0';
    const ids = await seed(3);
    await serverStart();
    otherTitle(ids[1]!, 'in place');

    expect((await tm.getTask(ids[1]!)).title).toBe('in place');
    expect(tm._storeStatsForTesting()).toMatchObject({ offThreadLoads: 1, inPlaceLoads: 1, catchUps: 0 });
  });
});

describe('a server\'s reload from the change log', () => {
  it('this server\'s own writes are read again by the next catch-up (a cached row gone wrong is mended), and kept when still stored as cached', async () => {
    const ids = await seed(10);
    await serverStart();
    await tm.updateTask(ids[1]!, { title: 'own one' });
    await tm.togglePin(ids[2]!);
    await tm.updateTasksBulk([{ id: ids[3]!, patch: { title: 'own bulk' } }]);
    // A row of this server's own section that the cache does not hold as written (as a bug would leave it).
    const sneaked = taskDb.getDb()!.prepare('UPDATE tasks SET summary = ? WHERE id = ?');
    await tm._writeSectionForTesting(async () => { sneaked.run('not in the cache', ids[4]); tm._markStoreSeededForTesting(); });
    expect((await tm.getTask(ids[4]!)).summary).not.toBe('not in the cache');
    const before = tm._storeStatsForTesting();
    const info = vi.spyOn(log.task, 'info');

    otherTitle(ids[7]!, 'theirs');
    expect((await tm.getTask(ids[7]!)).title).toBe('theirs');

    expect(tm._storeStatsForTesting().catchUps - before.catchUps).toBe(1);
    // Ids 1 to 4 (this server's) and 7 (theirs) read again.
    expect(tm._storeStatsForTesting().caughtUpRows - before.caughtUpRows).toBe(5);
    expect((await tm.getTask(ids[4]!)).summary).toBe('not in the cache');
    expect((await tm.getTask(ids[1]!)).title).toBe('own one');
    expect((await tm.getTask(ids[3]!)).title).toBe('own bulk');
    const line = info.mock.calls.find((c) => c[0] === 'task store reloaded')?.[1] as { rowsRead: number; rowsChanged: number };
    expect(line.rowsRead).toBe(5);
  });

  it('a REPLACE on another unique key deletes a row without logging it: the table\'s ids still say it is gone', async () => {
    const ids = await seed(4);
    // A plugin's unique ext index, made before the start (a schema change after it reads every row once).
    otherConnection((db) => { db.exec('CREATE UNIQUE INDEX test_unique_title ON tasks(title)'); });
    await serverStart();
    const before = tm._storeStatsForTesting();
    // Inserts a new row and, on the title's index, deletes the row holding it: no delete trigger fires.
    otherConnection((db) => {
      db.prepare("INSERT OR REPLACE INTO tasks (id, title, status, phase, priority, project, source) VALUES ('replacer', 'Task 2', 'todo', 'TODO', 'none', 'Acme', 'local')").run();
    });

    const tasks = await tm.listTasks();

    expect(tm._storeStatsForTesting().catchUps - before.catchUps).toBe(1);
    expect(tasks.map((t) => t.id).sort()).toEqual([ids[0]!, ids[1]!, ids[3]!, 'replacer'].sort());
  });

  it('a commit between two of the catch-up\'s reads: it reads again, and the reader gets that commit too', async () => {
    const ids = await seed(5);
    await serverStart();
    let committed = false;
    statementsOnTheLoop((sql) => {
      // Between the log's read and the table's ids.
      if (!committed && sql.startsWith('SELECT rowid AS r, id FROM tasks')) { committed = true; otherTitle(ids[4]!, 'between the reads'); }
    });
    otherTitle(ids[0]!, 'first');
    const before = tm._storeStatsForTesting();

    const tasks = await tm.listTasks();

    expect(committed).toBe(true);
    expect(tasks.find((t) => t.id === ids[0])?.title).toBe('first');
    expect(tasks.find((t) => t.id === ids[4])?.title).toBe('between the reads');
    // The first plan saw the commit land under it and applied nothing; the second applied.
    expect(reloadsSince(before)).toEqual({ caughtUp: 1, offThread: 0, inPlace: 0 });
  });

  it('many rows changed: read on the loop a few at a time over several turns, readers wait for them; a commit during the turns makes one more plan, a commit under that one every row in place', async () => {
    const ids = await seed(620);
    await serverStart();
    // One statement (16 rows) a turn: the turns are counted, not timed.
    tm._setCatchUpTurnMsForTesting(0);
    const seen = statementsOnTheLoop();
    const info = vi.spyOn(log.task, 'info');
    let turns = 0;
    let commitAt: number[] = [];
    between.turn = () => { turns += 1; if (commitAt.includes(turns)) otherTitle(ids[600]!, `at turn ${turns}`); };

    otherConnection((db) => { db.prepare("UPDATE tasks SET summary = 'every row'").run(); });
    let before = tm._storeStatsForTesting();
    const [one, all] = await Promise.all([tm.getTask(ids[9]!), tm.listTasks()]);
    expect(one.summary).toBe('every row');
    expect(all.every((t) => t.summary === 'every row')).toBe(true);
    expect(reloadsSince(before)).toEqual({ caughtUp: 1, offThread: 0, inPlace: 0 });
    expect(info.mock.calls.filter((c) => c[0] === 'task store reloaded').map((c) => c[1])).toEqual([expect.objectContaining({ path: 'change log', rowsRead: 620, rowsChanged: 620 })]);
    // The rows are read by rowid, consecutive ones as a range, the statement prepared once; one
    // statement of 16 rows a turn (39 turns for 620 rows), and one turn more before the apply.
    expect(seen.filter((sql) => sql.startsWith('SELECT * FROM tasks WHERE'))).toEqual(['SELECT * FROM tasks WHERE rowid >= ? AND rowid <= ?']);
    expect(turns).toBe(Math.ceil(620 / 16) + 1);

    // A commit at the second turn: the plan applies nothing, one more plan catches up.
    otherConnection((db) => { db.prepare("UPDATE tasks SET summary = 'again'").run(); });
    turns = 0;
    commitAt = [2];
    before = tm._storeStatsForTesting();
    let tasks = await tm.listTasks();
    expect(tasks.find((t) => t.id === ids[600])?.title).toBe('at turn 2');
    expect(tasks.every((t) => t.summary === 'again')).toBe(true);
    expect(reloadsSince(before)).toEqual({ caughtUp: 1, offThread: 0, inPlace: 0 });

    // A commit at the first turn of each plan: every row in place, the one load no commit can overtake.
    otherConnection((db) => { db.prepare("UPDATE tasks SET summary = 'once more'").run(); });
    turns = 0;
    commitAt = [1, 2];
    before = tm._storeStatsForTesting();
    const reads = between.reads;
    tasks = await tm.listTasks();
    expect(tasks.find((t) => t.id === ids[600])?.title).toBe('at turn 2');
    expect(tasks.every((t) => t.summary === 'once more')).toBe(true);
    expect(reloadsSince(before)).toEqual({ caughtUp: 0, offThread: 0, inPlace: 1 });
    expect(between.reads).toBe(reads);
    expect(fullScans(seen)).toBe(1);
  });

  it('a catch-up whose time runs out mid way (RELOAD_BUDGET_MS from when the cache was found stale): the same reload reads every row in place, and its reader has the rows then', async () => {
    const ids = await seed(200);
    await serverStart();
    // One statement (16 rows) a turn: 13 turns for 200 rows, each 300 ms by the clock.
    tm._setCatchUpTurnMsForTesting(0);
    tm._setReloadBudgetMsForTesting(1_000);
    vi.useFakeTimers({ toFake: ['Date'] });
    const info = vi.spyOn(log.task, 'info');
    let turns = 0;
    between.turn = () => { turns += 1; vi.setSystemTime(Date.now() + 300); };
    otherConnection((db) => { db.prepare("UPDATE tasks SET summary = 'all of them'").run(); });
    const before = tm._storeStatsForTesting();

    const tasks = await tm.listTasks();

    expect(tasks.filter((t) => t.summary === 'all of them')).toHaveLength(ids.length);
    expect(reloadsSince(before)).toEqual({ caughtUp: 0, offThread: 0, inPlace: 1 });
    // Turns at 300, 600 and 900 ms read; the fourth, at 1,200, finds the time out.
    expect(turns).toBe(4);
    expect(info.mock.calls.filter((c) => c[0] === 'task store reloaded').map((c) => c[1])).toEqual([expect.objectContaining({ path: 'in place', why: 'out of its time' })]);
  });

  it('this server writing the same few rows again and again (as many log entries as cached tasks): the next reload catches up on those rows, never every row in place', async () => {
    const ids = await seed(12);
    await serverStart();
    tm._setCatchUpInPlaceAboveForTesting(5);
    for (let i = 0; i < 15; i++) await tm.updateTask(ids[i % 2]!, { title: `own ${i}` });
    const seen = statementsOnTheLoop();
    otherTitle(ids[5]!, 'theirs');
    const before = tm._storeStatsForTesting();

    expect((await tm.getTask(ids[5]!)).title).toBe('theirs');

    expect(reloadsSince(before)).toEqual({ caughtUp: 1, offThread: 0, inPlace: 0 });
    expect(tm._storeStatsForTesting().caughtUpRows - before.caughtUpRows).toBe(3);
    expect(fullScans(seen)).toBe(0);
    expect((await tm.getTask(ids[0]!)).title).toBe('own 14');
    expect((await tm.getTask(ids[1]!)).title).toBe('own 13');
  });

  it('more rows changed than CATCH_UP_IN_PLACE_ABOVE_ROWS: the reload reads in place, as before the log; up to it, from the log; each says its way in one line, with no task content', async () => {
    const ids = await seed(30);
    await serverStart();
    tm._setCatchUpInPlaceAboveForTesting(10);
    const seen = statementsOnTheLoop();
    const info = vi.spyOn(log.task, 'info');
    const lines = () => info.mock.calls.filter((c) => c[0] === 'task store reloaded').map((c) => c[1] as Record<string, unknown>);

    otherConnection((db) => { db.prepare("UPDATE tasks SET summary = 'ten' WHERE rowid <= 10").run(); });
    let before = tm._storeStatsForTesting();
    expect((await tm.listTasks()).filter((t) => t.summary === 'ten')).toHaveLength(10);
    expect(reloadsSince(before)).toEqual({ caughtUp: 1, offThread: 0, inPlace: 0 });
    expect(fullScans(seen)).toBe(0);

    otherConnection((db) => { db.prepare("UPDATE tasks SET summary = 'eleven' WHERE rowid <= 11").run(); });
    before = tm._storeStatsForTesting();
    expect((await tm.listTasks()).filter((t) => t.summary === 'eleven')).toHaveLength(11);
    expect(reloadsSince(before)).toEqual({ caughtUp: 0, offThread: 0, inPlace: 1 });
    expect(fullScans(seen)).toBe(1);
    // The rows the log names are decoded, the rest kept, with no row compared (read in one snapshot with the log).
    const now = tm._storeStatsForTesting();
    expect({ reused: now.reusedRows - before.reusedRows, compared: now.comparedRows - before.comparedRows }).toEqual({ reused: 19, compared: 0 });
    // No plan scanned the table's ids for it: the log's entries alone said too many.
    expect(seen.filter((sql) => sql.startsWith('SELECT rowid AS r, id FROM tasks'))).toHaveLength(1);

    // Every row changed (as many rows changed as cached tasks): every row decoded, none kept or
    // compared, and no entry read one by one.
    otherConnection((db) => { db.prepare("UPDATE tasks SET summary = 'every'").run(); });
    const entryReads = seen.filter((sql) => sql.startsWith('SELECT id FROM task_row_changes')).length;
    before = tm._storeStatsForTesting();
    expect((await tm.listTasks()).filter((t) => t.summary === 'every')).toHaveLength(30);
    expect(reloadsSince(before)).toEqual({ caughtUp: 0, offThread: 0, inPlace: 1 });
    const all = tm._storeStatsForTesting();
    expect({ reused: all.reusedRows - before.reusedRows, compared: all.comparedRows - before.comparedRows }).toEqual({ reused: 0, compared: 0 });
    expect(seen.filter((sql) => sql.startsWith('SELECT id FROM task_row_changes')).length).toBe(entryReads);

    const [byLog, inPlace, everyRow] = lines();
    expect(Object.keys(byLog!).sort()).toEqual(['entries', 'longestTurnMs', 'loopMs', 'path', 'rowsChanged', 'rowsRead', 'tasks', 'waitMs', 'why'].sort());
    expect(byLog).toMatchObject({ path: 'change log', rowsRead: 10, rowsChanged: 10, tasks: 30, entries: 10 });
    expect(inPlace).toMatchObject({ path: 'in place', why: 'more than 10 rows changed', rowsRead: 30, rowsChanged: 11, tasks: 30, entries: 11 });
    expect(everyRow).toMatchObject({ path: 'in place', why: 'as many rows changed as cached tasks', rowsRead: 30, rowsChanged: 30, tasks: 30, entries: 30 });
    for (const line of [byLog!, inPlace!, everyRow!]) {
      for (const key of ['waitMs', 'longestTurnMs', 'loopMs']) expect(typeof line[key]).toBe('number');
      expect(line.longestTurnMs as number).toBeLessThanOrEqual(line.loopMs as number);
      expect(JSON.stringify(line)).not.toMatch(/Task \d|eleven|ten|every/);
    }
    expect(lines()).toHaveLength(3);
  });

  it('rows changed apart from each other: read by a list of rowids, sixteen a statement, prepared once', async () => {
    const ids = await seed(200);
    await serverStart();
    const seen = statementsOnTheLoop();
    // Every other task: 100 rowids, none next to another.
    otherConnection((db) => { db.prepare("UPDATE tasks SET summary = 'apart' WHERE rowid % 2 = 0").run(); });
    const before = tm._storeStatsForTesting();

    const tasks = await tm.listTasks();

    expect(tasks.filter((t) => t.summary === 'apart')).toHaveLength(100);
    expect(tasks.map((t) => t.id)).toEqual(ids);
    expect(reloadsSince(before)).toEqual({ caughtUp: 1, offThread: 0, inPlace: 0 });
    expect(tm._storeStatsForTesting().reusedRows - before.reusedRows).toBe(100);
    // 100 = 6 x 16 + 4: the statement of sixteen once, and one of four.
    const lists = seen.filter((sql) => sql.startsWith('SELECT * FROM tasks WHERE rowid IN'));
    expect(lists.map((sql) => sql.split('?').length - 1)).toEqual([16, 4]);
  });

  it('every insert into the log drops the entry the cap before it: the log stays small, with nothing else pruning it', async () => {
    const ids = await seed(3);
    otherConnection((db) => {
      for (const t of taskDb.TASK_CHANGE_LOG_TRIGGERS) db.exec(`DROP TRIGGER ${t}`);
      db.exec(taskDb.taskChangeLogSql(5));
      for (let i = 0; i < 12; i++) db.prepare('UPDATE tasks SET title = ? WHERE id = ?').run(`t ${i}`, ids[i % 3]);
      db.prepare('DELETE FROM tasks WHERE id = ?').run(ids[0]);
      const { low, high, n } = db.prepare('SELECT MIN(seq) AS low, MAX(seq) AS high, COUNT(*) AS n FROM task_row_changes').get() as { low: number; high: number; n: number };
      expect(n).toBe(5);
      expect(high - low).toBe(4);
      expect(db.prepare("SELECT id FROM task_row_changes WHERE seq = ?").pluck().get(high)).toBe(ids[0]);
    });
  });

  it('when the log cannot answer, the reload reads every row in place, as before the log (its reader waits no longer than then): entries pruned past the position, the triggers dropped', async () => {
    const ids = await seed(20);
    await serverStart();
    const seen = statementsOnTheLoop();
    const info = vi.spyOn(log.task, 'info');
    let before = tm._storeStatsForTesting();

    // Another reader pruned entries this server has not read yet (all but the newest, which no delete removes).
    otherTitle(ids[1]!, 'after the prune');
    otherTitle(ids[2]!, 'the newest entry');
    otherConnection((db) => { db.prepare('DELETE FROM task_row_changes').run(); });
    before = tm._storeStatsForTesting();
    expect((await tm.getTask(ids[1]!)).title).toBe('after the prune');
    expect(reloadsSince(before)).toEqual({ caughtUp: 0, offThread: 0, inPlace: 1 });
    // Nor does the load in place trust it: every row is compared with the object kept for it.
    expect(tm._storeStatsForTesting().comparedRows - before.comparedRows).toBe(20);

    // An older build rebuilt the table (its triggers gone): its writes are not in the log.
    otherConnection((db) => { db.exec('DROP TRIGGER task_row_changes_v1_update'); db.prepare('UPDATE tasks SET title = ? WHERE id = ?').run('unlogged', ids[2]!); });
    before = tm._storeStatsForTesting();
    expect((await tm.getTask(ids[2]!)).title).toBe('unlogged');
    expect(reloadsSince(before)).toEqual({ caughtUp: 0, offThread: 0, inPlace: 1 });
    expect(tm._storeStatsForTesting().comparedRows - before.comparedRows).toBe(20);

    expect(fullScans(seen)).toBe(2);
    expect(info.mock.calls.filter((c) => c[0] === 'task store reloaded').map((c) => (c[1] as { path: string; why: string })))
      .toEqual([
        expect.objectContaining({ path: 'in place', why: 'the change log cannot answer: entries lost past the position' }),
        // Dropping a trigger moves schema_version: that is what the plan sees first.
        expect.objectContaining({ path: 'in place', why: 'the change log cannot answer: the schema changed' }),
      ]);
  });

  it('every writer of the file logs: the table and its triggers are in it after an open', async () => {
    await seed(1);
    const names = (db: InstanceType<typeof Database>) => (db.prepare("SELECT name FROM sqlite_master WHERE name LIKE 'task_row_changes%' ORDER BY name").all() as { name: string }[]).map((r) => r.name);
    expect(names(taskDb.getDb()!)).toEqual(['task_row_changes', 'task_row_changes_v1_delete', 'task_row_changes_v1_insert', 'task_row_changes_v1_keep_newest', 'task_row_changes_v1_update']);
  });
});

describe('a server\'s reload through the worker', () => {
  beforeEach(() => { process.env.WALNUT_TASK_CHANGE_LOG = '0'; });

  it('a write section that meets a reload waits RELOAD_JOIN_IN_LOCK_MS (1.5 s, not the boot load\'s 5 s), then loads in place; a later read in the same section does not wait for the load still in flight', async () => {
    const ids = await seed(5);
    await serverStart();
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    // The worker's read is held until the section is done: a slow read.
    let reading = false;
    between.after = async (read) => { if (read === 2) { reading = true; await held; } };
    const warn = vi.spyOn(log.task, 'warn');
    // Fake time for the section's bound (setTimeout) only; the reload's own time (Date) is real and far from out.
    const realTimeout = globalThis.setTimeout;
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });

    let done = false;
    const section = tm._writeSectionForTesting(async () => {
      otherTitle(ids[2]!, 'committed under the lock');
      const first = (await tm._readStoreForTesting()).tasks.find((t) => t.id === ids[2])?.title;
      const second = (await tm._readStoreForTesting()).tasks.find((t) => t.id === ids[2])?.title;
      return [first, second];
    }).finally(() => { done = true; });
    // The worker's read, in real time (a real timer between two looks).
    for (let i = 0; i < 6_000 && !reading; i++) await new Promise<void>((resolve) => { realTimeout(resolve, 10); });
    expect(reading).toBe(true);
    await vi.advanceTimersByTimeAsync(1_499);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    // Its load in place, in real time; with a longer bound it would still be waiting.
    for (let i = 0; i < 600 && !done; i++) await new Promise<void>((resolve) => { realTimeout(resolve, 10); });
    expect(done).toBe(true);
    const titles = await section;
    vi.useRealTimers();
    const inFlight = tm._storeLoadInFlightForTesting();
    release();
    await tm.listTasks();
    // The load the section gave up on ends applying nothing (the cache is current by then).
    await inFlight;

    expect(titles).toEqual(['committed under the lock', 'committed under the lock']);
    // Its bound once: the second read found the cache current and joined nothing.
    expect(warn.mock.calls.filter((c) => String(c[0]).startsWith('task store boot load: a write section waited its bound')).map((c) => c[1])).toEqual([{ load: 'reload', waitedMs: 1_500 }]);
    expect(inFlight).not.toBeNull();
    expect(tm._storeStatsForTesting()).toMatchObject({ offThreadLoads: 1, inPlaceLoads: 1 });
    expect(between.reads).toBe(2);
  });

  it('a row this process writes during the reload\'s read: the read is not applied over the write; the reload reads every row in place', async () => {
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

    expect(between.reads).toBe(2);
    expect(tasks.find((t) => t.id === ids[5])?.title).toBe('written during the read');
    expect((await tm.getTask(ids[5]!)).title).toBe('written during the read');
    expect((await tm.getTask(ids[2]!)).title).toBe('queued behind the reload');
    expect((await tm.getTask(ids[0]!)).title).toBe('from another process');
    expect(tm._storeStatsForTesting()).toMatchObject({ offThreadLoads: 1, inPlaceLoads: 1 });
  });

  it('another connection\'s commit during the reload\'s read: every row in place; a row it adds survives the next whole-store write', async () => {
    const ids = await seed(5);
    await serverStart();
    otherTitle(ids[0]!, 'first');
    between.after = (read) => { if (read === 2) otherInsert('other-proc-2', 'added during the read'); };

    expect((await tm.listTasks()).map((t) => t.id)).toContain('other-proc-2');
    await tm.togglePin(ids[1]!);

    expect(between.reads).toBe(2);
    expect(taskDb.getDb()!.prepare('SELECT COUNT(*) AS n FROM tasks').get()).toEqual({ n: 6 });
    expect((await tm.listTasks()).map((t) => t.id)).toContain('other-proc-2');
    expect(tm._storeStatsForTesting()).toMatchObject({ offThreadLoads: 1, inPlaceLoads: 1 });
  });

  it('a reload whose worker read fails: the same reload reads every row in place (no second worker read), and the next goes through the worker again', async () => {
    const ids = await seed(4);
    await serverStart();
    const warn = vi.spyOn(log.task, 'warn');
    const info = vi.spyOn(log.task, 'info');
    otherTitle(ids[0]!, 'one');
    between.failures = 1;

    expect((await tm.getTask(ids[0]!)).title).toBe('one');
    expect(tm._storeStatsForTesting()).toMatchObject({ offThreadLoads: 1, inPlaceLoads: 1 });
    expect(between.reads).toBe(2);
    expect(warn.mock.calls.filter((c) => c[0] === 'task store reload off the loop failed; it reads every row in place')).toHaveLength(1);
    expect(info.mock.calls.filter((c) => c[0] === 'task store reloaded').map((c) => c[1])).toEqual([expect.objectContaining({ path: 'in place', why: 'the change log is off; its read failed' })]);

    otherTitle(ids[0]!, 'two');
    expect((await tm.getTask(ids[0]!)).title).toBe('two');
    expect(tm._storeStatsForTesting()).toMatchObject({ offThreadLoads: 2, inPlaceLoads: 1 });
  });

  it('a worker that never answers: the reload\'s read is given RELOAD_BUDGET_MS, and when it is out the reload reads in place; its reader has the row then, not after the boot load\'s 2 x 30 s', async () => {
    const ids = await seed(4);
    await serverStart();
    between.hang = true;
    between.deadlines = [];
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    otherTitle(ids[1]!, 'after the hang');

    let title: string | null = null;
    const read = tm.getTask(ids[1]!).then((t) => { title = t.title; });
    for (let i = 0; i < 100_000 && between.deadlines.length === 0; i++) await new Promise<void>((resolve) => setImmediate(resolve));
    expect(between.deadlines).toEqual([tm.RELOAD_BUDGET_MS]);
    await vi.advanceTimersByTimeAsync(tm.RELOAD_BUDGET_MS - 1);
    expect(title).toBeNull();
    await vi.advanceTimersByTimeAsync(1);
    await read;

    expect(title).toBe('after the hang');
    expect(between.reads).toBe(2);
    expect(tm._storeStatsForTesting()).toMatchObject({ offThreadLoads: 1, inPlaceLoads: 1 });
  });

  it('a commit that lands during a reload\'s load in place: its reader reads it in place, with no second reload (it waits for one reload\'s bound at most, not two)', async () => {
    const ids = await seed(4);
    await serverStart();
    between.hang = true;
    between.deadlines = [];
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    otherTitle(ids[1]!, 'before the reload');
    let committed = false;
    // The reload's load in place, after its worker's time ran out: another process commits during its decode.
    between.decode = () => { if (!committed) { committed = true; otherTitle(ids[2]!, 'during the load in place'); } };

    let tasks: Awaited<ReturnType<typeof tm.listTasks>> | null = null;
    const read = tm.listTasks().then((t) => { tasks = t; });
    for (let i = 0; i < 100_000 && between.deadlines.length === 0; i++) await new Promise<void>((resolve) => setImmediate(resolve));
    expect(between.deadlines).toEqual([tm.RELOAD_BUDGET_MS]);
    await vi.advanceTimersByTimeAsync(tm.RELOAD_BUDGET_MS);
    // Before 2026-12-16 a second reload started here: one more worker read, and one more bound to wait out.
    for (let i = 0; i < 10_000 && tasks === null; i++) await new Promise<void>((resolve) => setImmediate(resolve));
    const withinOneBound = tasks !== null;
    // A second reload's bound, if one started, so its reader ends either way.
    await vi.advanceTimersByTimeAsync(tm.RELOAD_BUDGET_MS);
    await read;

    expect(withinOneBound).toBe(true);
    expect(committed).toBe(true);
    expect(tasks!.find((t) => t.id === ids[1])?.title).toBe('before the reload');
    expect(tasks!.find((t) => t.id === ids[2])?.title).toBe('during the load in place');
    expect(between.reads).toBe(2);
    expect(tm._storeStatsForTesting()).toMatchObject({ offThreadLoads: 1, inPlaceLoads: 2 });
  });

  it('the rows a worker read are tagged with the data_version its read began at: a commit just before the apply is read by the next reader', async () => {
    const ids = await seed(4);
    await serverStart();
    otherTitle(ids[0]!, 'first');
    // After the worker's read and the decode, past the apply's last check (markHolds): another process
    // commits there, before the cache is tagged.
    let committed = false;
    tm._onOffThreadApplyForTesting(() => { if (!committed) { committed = true; otherTitle(ids[3]!, 'just before the apply'); } });

    expect((await tm.getTask(ids[0]!)).title).toBe('first');
    expect(committed).toBe(true);
    expect((await tm.getTask(ids[3]!)).title).toBe('just before the apply');
  });
});

describe('a reload under a stream of commits', () => {
  it('a commit under every catch-up turn: two plans, then every row in place in the same reload; no worker read (before 2026-12-16: 4 catch-ups and 6 worker reads)', async () => {
    const ids = await seed(40);
    await serverStart();
    tm._setCatchUpTurnMsForTesting(0);
    const seen = statementsOnTheLoop();
    let n = 0;
    let stream = true;
    // Each turn of a catch-up meets a commit of another process.
    between.turn = () => { if (stream) otherTitle(ids[n++ % 40]!, `commit ${n}`); };
    between.decode = () => { stream = false; };
    otherConnection((db) => { db.prepare("UPDATE tasks SET summary = 'changed' WHERE rowid <= 20").run(); });
    const reads = between.reads;
    const before = tm._storeStatsForTesting();

    const tasks = await tm.listTasks();

    expect(tasks.filter((t) => t.summary === 'changed')).toHaveLength(20);
    expect(between.reads).toBe(reads);
    expect(reloadsSince(before)).toEqual({ caughtUp: 0, offThread: 0, inPlace: 1 });
    // One scan of the ids per plan: the first, the one after a commit landed between its reads, at most.
    expect(seen.filter((sql) => sql.startsWith('SELECT rowid AS r, id FROM tasks')).length).toBeLessThanOrEqual(3);
    // What the stream committed is in the cache: it is the file's.
    const file = new Map((taskDb.getDb()!.prepare('SELECT id, title FROM tasks').all() as { id: string; title: string }[]).map((r) => [r.id, r.title]));
    for (const t of await tm.listTasks()) expect(t.title).toBe(file.get(t.id));
  });
});

describe('a reload and this process\'s own write', () => {
  it('a row this process writes on its own connection during a catch-up\'s turns: the catch-up applies nothing over it, and the reader gets the row as written', async () => {
    const ids = await seed(40);
    await serverStart();
    tm._setCatchUpTurnMsForTesting(0);
    let wrote = false;
    between.turn = () => {
      if (!wrote) { wrote = true; taskDb.getDb()!.prepare('UPDATE tasks SET title = ? WHERE id = ?').run('own write during the turns', ids[30]!); }
    };
    otherConnection((db) => { db.prepare("UPDATE tasks SET summary = 'changed' WHERE rowid <= 20").run(); });

    const tasks = await tm.listTasks();

    expect(wrote).toBe(true);
    expect(tasks.find((t) => t.id === ids[30])?.title).toBe('own write during the turns');
    expect(tasks.filter((t) => t.summary === 'changed')).toHaveLength(20);
  });
});

describe('the full compare (the change log checked)', () => {
  /** Another process changes `id`'s title, and the entry it logged is made to name `named` (as a writer the log cannot see would leave it). */
  const unlogged = (id: string, title: string, named: string) => otherConnection((db) => {
    db.prepare('UPDATE tasks SET title = ? WHERE id = ?').run(title, id);
    db.prepare('UPDATE task_row_changes SET id = ? WHERE seq = (SELECT MAX(seq) FROM task_row_changes)').run(named);
  });
  const gaveUp = (info: { mock: { calls: unknown[][] } }) => info.mock.calls.filter((c) => c[0] === 'task store full compare gave up; tried again later').map((c) => c[1] as { reason: string; giveUps: number; retryInMs: number });
  const comparedLines = (spy: { mock: { calls: unknown[][] } }) => spy.mock.calls.filter((c) => String(c[0]).startsWith('task store compared with every row')).map((c) => c[1] as Record<string, unknown>);

  it('a row changed with no entry of its own in the log: the next catch-up keeps the old object, and the full compare after it finds the row, reads only it, warns, and the cache has it', async () => {
    const ids = await seed(6);
    await serverStart();
    tm._setFullCompareForTesting(tm.FULL_COMPARE_EVERY_MS);
    const warn = vi.spyOn(log.task, 'warn');
    unlogged(ids[2]!, 'unlogged', ids[4]!);

    expect((await tm.getTask(ids[2]!)).title).toBe('Task 2');
    const compare = tm._fullCompareForTesting();
    expect(compare).not.toBeNull();
    await compare;

    expect((await tm.getTask(ids[2]!)).title).toBe('unlogged');
    expect(tm._storeStatsForTesting()).toMatchObject({ fullCompares: 1, fullCompareMismatches: 1 });
    expect(comparedLines(warn)).toEqual([expect.objectContaining({ rows: 6, compared: 6, digestsDiffered: 1, rowsRead: 1, differed: 1, added: 0, gone: 0, sameOrder: true })]);
  });

  it('once after the first reload of a start, then not again before FULL_COMPARE_EVERY_MS; a compare that finds every row as cached logs that, with no warning, and changes no cached object', async () => {
    const ids = await seed(5);
    await serverStart();
    tm._setFullCompareForTesting(tm.FULL_COMPARE_EVERY_MS);
    const info = vi.spyOn(log.task, 'info');
    const warn = vi.spyOn(log.task, 'warn');
    otherTitle(ids[0]!, 'one');
    expect((await tm.getTask(ids[0]!)).title).toBe('one');
    const scans = tm._storeStatsForTesting().fullScans;
    await tm._fullCompareForTesting();
    // Nothing applied: no load's snapshot replaced the cache.
    expect(tm._storeStatsForTesting().fullScans).toBe(scans);
    otherTitle(ids[1]!, 'two');
    expect((await tm.getTask(ids[1]!)).title).toBe('two');

    expect(tm._fullCompareForTesting()).toBeNull();
    expect(between.digestReads).toBe(1);
    expect(tm._storeStatsForTesting()).toMatchObject({ fullCompares: 1, fullCompareMismatches: 0 });
    expect(comparedLines(info)).toEqual([expect.objectContaining({ rows: 5, compared: 5, digestsDiffered: 0, rowsRead: 0, differed: 0 })]);
    expect(warn.mock.calls.filter((c) => String(c[0]).startsWith('task store compared'))).toEqual([]);
  });

  it('a compare where nothing changed: only each row\'s id and digest come to the loop (at most 64 bytes a row, whatever the rows hold), and the loop reads no row', async () => {
    const ids = await seed(30);
    // Rows of about 8 KB each: the rows themselves would bring the loop 240 KB.
    otherConnection((db) => { db.prepare("UPDATE tasks SET note = id || ?").run('x'.repeat(8_000)); });
    await serverStart();
    tm._setFullCompareForTesting(tm.FULL_COMPARE_EVERY_MS);
    const info = vi.spyOn(log.task, 'info');
    otherTitle(ids[0]!, 'one');
    expect((await tm.getTask(ids[0]!)).title).toBe('one');
    const seen = statementsOnTheLoop();
    between.bytesToLoop = 0;
    const reads = between.reads;

    await tm._fullCompareForTesting();

    expect(between.bytesToLoop).toBeLessThanOrEqual(30 * 64);
    expect(between.bytesToLoop).toBeGreaterThan(0);
    expect(between.reads).toBe(reads);
    expect(between.digestReads).toBe(1);
    expect(seen.filter((sql) => /\bFROM tasks\b/.test(sql))).toEqual([]);
    const [line] = comparedLines(info);
    expect(line).toMatchObject({ rows: 30, compared: 30, digestsDiffered: 0, rowsRead: 0, differed: 0, bytesToLoop: between.bytesToLoop });
    expect(line!.longestTurnMs as number).toBeLessThanOrEqual(line!.loopMs as number);
  });

  it('a compare that gives up says why, and the next starts only after its wait (5 min, twice as long after each give-up in a row), by its timer, not at the next reload; when none finished for long, one warning', async () => {
    const ids = await seed(5);
    await serverStart();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    tm._setFullCompareForTesting(tm.FULL_COMPARE_EVERY_MS, { retryMs: 60_000, staleMs: 100_000 });
    const info = vi.spyOn(log.task, 'info');
    const warn = vi.spyOn(log.task, 'warn');
    // This server writes a row during each compare's read.
    let writes = 0;
    let writing = true;
    tm._onFullCompareStepForTesting(async (step) => { if (step === 'read' && writing) { writes += 1; await tm.updateTask(ids[1]!, { title: `own ${writes}` }); } });
    otherTitle(ids[0]!, 'one');
    expect((await tm.getTask(ids[0]!)).title).toBe('one');
    await tm._fullCompareForTesting();
    expect(gaveUp(info)).toEqual([{ reason: 'a write landed during its read', giveUps: 1, retryInMs: 60_000 }]);

    // The next reload starts none: the wait is not over.
    otherTitle(ids[2]!, 'two');
    expect((await tm.getTask(ids[2]!)).title).toBe('two');
    expect(tm._fullCompareForTesting()).toBeNull();
    expect(between.digestReads).toBe(1);

    // Its timer starts the next at the wait's end, with no reload; it gives up again.
    await vi.advanceTimersByTimeAsync(59_999);
    expect(between.digestReads).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    await tm._fullCompareForTesting();
    expect(between.digestReads).toBe(2);
    expect(gaveUp(info).at(-1)).toEqual({ reason: 'a write landed during its read', giveUps: 2, retryInMs: 120_000 });
    expect(warn.mock.calls.filter((c) => String(c[0]).startsWith('task store full compare'))).toEqual([]);

    // None finished for 180 s, past the 100 s: one warning.
    await vi.advanceTimersByTimeAsync(120_000);
    await tm._fullCompareForTesting();
    expect(gaveUp(info).at(-1)).toEqual({ reason: 'a write landed during its read', giveUps: 3, retryInMs: 240_000 });
    expect(warn.mock.calls.filter((c) => String(c[0]).startsWith('task store full compare')).map((c) => c[1]))
      .toEqual([{ sinceMs: 180_000, giveUps: 3, lastReason: 'a write landed during its read' }]);

    // One that finishes: the next is FULL_COMPARE_EVERY_MS away.
    writing = false;
    await vi.advanceTimersByTimeAsync(240_000);
    await tm._fullCompareForTesting();
    expect(comparedLines(info)).toEqual([expect.objectContaining({ rows: 5, differed: 0 })]);
    expect((await tm.getTask(ids[1]!)).title).toBe('own 3');
    await vi.advanceTimersByTimeAsync(tm.FULL_COMPARE_EVERY_MS - 1);
    expect(between.digestReads).toBe(4);
    await vi.advanceTimersByTimeAsync(1);
    await tm._fullCompareForTesting();
    expect(between.digestReads).toBe(5);
    expect(gaveUp(info)).toHaveLength(3);
  });

  it('a row this server wrote with SQL of its own that holds a form the decoder fills in (a NULL note): the next compare finds it as stored, with no warning', async () => {
    const ids = await seed(4);
    otherConnection((db) => { db.prepare('UPDATE tasks SET note = NULL WHERE id = ?').run(ids[1]!); });
    await serverStart();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    tm._setFullCompareForTesting(60_000);
    const info = vi.spyOn(log.task, 'info');
    const warn = vi.spyOn(log.task, 'warn');
    otherTitle(ids[0]!, 'one');
    expect((await tm.getTask(ids[0]!)).title).toBe('one');
    await tm._fullCompareForTesting();
    // A targeted write of another column: the row is patched into the cache, its note still NULL in the file.
    await tm.updateTaskRaw(ids[1]!, { title: 'raw' });
    expect(taskDb.getDb()!.prepare('SELECT note FROM tasks WHERE id = ?').pluck().get(ids[1]!)).toBeNull();

    await vi.advanceTimersByTimeAsync(60_000);
    await tm._fullCompareForTesting();

    expect(comparedLines(warn)).toEqual([]);
    expect(comparedLines(info)).toEqual([expect.objectContaining({ rows: 4, differed: 0 }), expect.objectContaining({ rows: 4, compared: 4, digestsDiffered: 0, differed: 0 })]);
    expect((await tm.getTask(ids[1]!)).title).toBe('raw');
  });

  it('another process commits right after the compare\'s last check: the cache\'s log position is the one of the rows applied, so the next reload reads that commit, and a whole-store write keeps it', async () => {
    const ids = await seed(6);
    await serverStart();
    tm._setFullCompareForTesting(tm.FULL_COMPARE_EVERY_MS);
    let committed = false;
    tm._onFullCompareApplyForTesting(() => { if (!committed) { committed = true; otherTitle(ids[5]!, 'after the check'); } });
    unlogged(ids[2]!, 'unlogged', ids[4]!);
    expect((await tm.getTask(ids[2]!)).title).toBe('Task 2');

    await tm._fullCompareForTesting();

    expect(committed).toBe(true);
    expect(tm._storeStatsForTesting()).toMatchObject({ fullCompares: 1, fullCompareMismatches: 1 });
    expect((await tm.getTask(ids[5]!)).title).toBe('after the check');
    await tm._writeStoreForTesting(await tm._readStoreForTesting());
    expect(taskDb.getDb()!.prepare('SELECT title FROM tasks WHERE id = ?').pluck().get(ids[5]!)).toBe('after the check');
    expect((await tm.getTask(ids[2]!)).title).toBe('unlogged');
  });

  it('a compare its timer starts on a stale cache reads nothing and is no give-up; the next reload starts it', async () => {
    const ids = await seed(4);
    await serverStart();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    tm._setFullCompareForTesting(60_000);
    const info = vi.spyOn(log.task, 'info');
    otherTitle(ids[0]!, 'one');
    expect((await tm.getTask(ids[0]!)).title).toBe('one');
    await tm._fullCompareForTesting();
    expect(between.digestReads).toBe(1);
    // Another process commits and nobody reads: the cache stays stale when the timer fires.
    otherTitle(ids[1]!, 'two');
    await vi.advanceTimersByTimeAsync(60_000);
    await tm._fullCompareForTesting();
    expect(between.digestReads).toBe(1);
    expect(gaveUp(info)).toEqual([]);
    // No timer left to find it stale again: the next reload starts the compare.
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(between.digestReads).toBe(1);
    expect((await tm.getTask(ids[1]!)).title).toBe('two');
    await tm._fullCompareForTesting();
    expect(between.digestReads).toBe(2);
    expect(comparedLines(info)).toHaveLength(2);
    expect(gaveUp(info)).toEqual([]);
  });

  it('a compare still running when the compare\'s state is reset (a test\'s reset) leaves the new state alone', async () => {
    const ids = await seed(4);
    await serverStart();
    tm._setFullCompareForTesting(tm.FULL_COMPARE_EVERY_MS);
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    tm._onFullCompareStepForTesting(async (step) => { if (step === 'read') await held; });
    otherTitle(ids[0]!, 'one');
    expect((await tm.getTask(ids[0]!)).title).toBe('one');
    const stale = tm._fullCompareForTesting();
    expect(stale).not.toBeNull();
    for (let i = 0; i < 100_000 && between.digestReads === 0; i++) await new Promise<void>((resolve) => setImmediate(resolve));
    expect(between.digestReads).toBe(1);

    tm._setFullCompareForTesting(tm.FULL_COMPARE_EVERY_MS);
    release();
    await stale;

    // The new state's first compare is still due at the next reload.
    otherTitle(ids[1]!, 'two');
    expect((await tm.getTask(ids[1]!)).title).toBe('two');
    await tm._fullCompareForTesting();
    expect(between.digestReads).toBe(2);
  });

  it('a write section open at the compare\'s apply (it read the store, has written nothing): the compare gives up, and the section\'s whole-store write leaves the row another process changed as the file has it', async () => {
    const ids = await seed(6);
    await serverStart();
    tm._setFullCompareForTesting(tm.FULL_COMPARE_EVERY_MS);
    const info = vi.spyOn(log.task, 'info');
    // The first section of a start does its one-off work here, not under the compare.
    await tm._writeSectionForTesting(async () => {});
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    let section: Promise<void> | null = null;
    tm._onFullCompareStepForTesting(async (step) => {
      if (step !== 'read' || section) return;
      // A helper's section: its copy of the store, then a wait before its write.
      await new Promise<void>((hasRead) => {
        section = tm._writeSectionForTesting(async () => {
          const store = await tm._readStoreForTesting();
          hasRead();
          await gate;
          await tm._writeStoreInSectionForTesting(store);
        });
      });
    });
    unlogged(ids[2]!, 'unlogged', ids[4]!);
    expect((await tm.getTask(ids[2]!)).title).toBe('Task 2');

    await tm._fullCompareForTesting();
    release();
    await section;

    // The section wrote its copy of the whole store: the other process's row is still the file's.
    expect(taskDb.getDb()!.prepare('SELECT title FROM tasks WHERE id = ?').pluck().get(ids[2]!)).toBe('unlogged');
    expect(gaveUp(info).map((g) => g.reason)).toEqual(['a write section was open at its apply']);
    expect(tm._storeStatsForTesting()).toMatchObject({ fullCompares: 0, fullCompareMismatches: 0 });
  });

  /**
   * A compare that would apply (a row changed unlogged), and a write at one of its steps: it gives up
   * there, says so, and the write is in the cache. Each step's check, deleted, makes its test red: the
   * reason is the next check's, and at the apply the write is lost (the cache would hold the row as
   * the compare read it, and the next whole-store write would write it back).
   */
  it.each([
    ['read', 'this server writes a row during the compare\'s read', 'a write landed during its read'],
    ['compare', 'another process adds a row during the compare of the digests', 'a write landed during its compare'],
    ['fetch', 'another process changes a row while the rows that differed are read', 'a write landed while it read the rows that differed'],
    ['apply', 'this server writes a row just before the apply', 'a write landed before its apply'],
  ] as const)('a write at its %s step (%s): it gives up, says why, and applies nothing over the write', async (step, _what, reason) => {
    const ids = await seed(6);
    await serverStart();
    tm._setFullCompareForTesting(tm.FULL_COMPARE_EVERY_MS);
    // One row a slice of the compare: its slices are counted, not timed.
    tm._setCatchUpTurnMsForTesting(0);
    const info = vi.spyOn(log.task, 'info');
    let wrote = false;
    tm._onFullCompareStepForTesting(async (at) => {
      if (at !== step || wrote) return;
      wrote = true;
      if (step === 'read' || step === 'apply') await tm.updateTask(ids[1]!, { title: `own write at ${step}` });
      else if (step === 'compare') otherInsert('other-proc', `added at ${step}`);
      else otherTitle(ids[5]!, `theirs at ${step}`);
    });
    unlogged(ids[2]!, 'unlogged', ids[4]!);
    expect((await tm.getTask(ids[2]!)).title).toBe('Task 2');

    await tm._fullCompareForTesting();

    expect(wrote).toBe(true);
    expect(gaveUp(info).map((g) => g.reason)).toEqual([reason]);
    expect(tm._storeStatsForTesting()).toMatchObject({ fullCompares: 0, fullCompareMismatches: 0 });
    // The write survives a whole-store write of what the cache holds.
    await tm._writeStoreForTesting(await tm._readStoreForTesting());
    const [id, title] = step === 'compare' ? ['other-proc', 'added at compare'] : step === 'fetch' ? [ids[5]!, 'theirs at fetch'] : [ids[1]!, `own write at ${step}`];
    expect(taskDb.getDb()!.prepare('SELECT title FROM tasks WHERE id = ?').pluck().get(id)).toBe(title);
    expect((await tm.getTask(id)).title).toBe(title);
  });
});

describe('a write of many rows', () => {
  it('prepares each of its statements once, however many rows (each prepare of a task write compiles the change log\'s triggers into it)', async () => {
    const ids = await seed(40);
    const seen = statementsOnTheLoop();
    const writes = () => seen.filter((sql) => /^\s*UPDATE tasks\b/i.test(sql));

    await tm.updateTasksBulk(ids.map((id) => ({ id, patch: { summary: 'bulk' } })));
    expect(writes().length).toBeGreaterThan(0);
    expect(writes().length).toBeLessThanOrEqual(2);
    expect(writes().length).toBe(new Set(writes()).size);

    seen.length = 0;
    await tm.fileTasksIntoProject('Filed', ids.map((id) => ({ id })));
    expect(writes().length).toBeGreaterThan(0);
    expect(writes().length).toBeLessThanOrEqual(2);
    expect(writes().length).toBe(new Set(writes()).size);
    expect((await tm.listTasks()).filter((t) => t.project === 'Filed' && t.summary === 'bulk')).toHaveLength(40);
  });
});

describe('the server\'s own registry writes keep the cache', () => {
  it('a project\'s settings, a new project, a launch\'s project and tasks filed into a new project: no reload, and the cache holds what they wrote', async () => {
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
    expect(reloadsSince(before)).toEqual({ caughtUp: 0, offThread: 0, inPlace: 0 });
    expect(between.reads).toBe(1);
    expect(fullScans(seen)).toBe(0);
  });

  it('tasks filed into a folder whose project row is gone: the row is made again and the cache keeps it, with no reload', async () => {
    const ids = await seed(3);
    await serverStart();
    const folder = await tm.createFolder('Robot runs', 'Team');
    // The folder's project row goes (another process); the server catches up to it.
    otherConnection((db) => { db.prepare("DELETE FROM task_projects WHERE name = 'Team'").run(); });
    expect(await tm.getProjectRecord('Team')).toBeNull();
    const before = tm._storeStatsForTesting();

    const filed = await tm.fileTasksIntoFolder(folder.group_id, [{ id: ids[1]! }]);

    expect(filed.filed.map((t) => t.id)).toEqual([ids[1]]);
    expect(await tm.getProjectRecord('Team')).toMatchObject({ name: 'Team', source: 'local' });
    expect((await tm.getTask(ids[1]!)).group_id).toBe(folder.group_id);
    expect(reloadsSince(before)).toEqual({ caughtUp: 0, offThread: 0, inPlace: 0 });
  });
});

describe('a load in place', () => {
  it('a commit during its decode: the cache is never taken as current with the rows before it', async () => {
    process.env.WALNUT_TASK_RELOAD_OFF_LOOP = '0';
    const ids = await seed(6);
    await serverStart();
    otherTitle(ids[0]!, 'first');
    let committed = false;
    between.decode = () => { if (!committed) { committed = true; otherTitle(ids[2]!, 'during the decode'); } };

    expect((await tm.getTask(ids[0]!)).title).toBe('first');
    expect(committed).toBe(true);
    between.decode = null;
    expect((await tm.getTask(ids[2]!)).title).toBe('during the decode');
    expect(tm._storeStatsForTesting().inPlaceLoads).toBe(2);
  });
});
