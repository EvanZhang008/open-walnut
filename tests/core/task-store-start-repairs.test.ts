/**
 * A server's start does the task store's open work over the whole file off the loop thread
 * (task-db.ts openOffLoop, set by task-manager.ts enterTaskStoreServerMode at startServer's top):
 * - the row repairs (NULL timestamps, tags not in key:value form): the start's first open leaves
 *   them owed, the init finds their rows with one read on a worker and rewrites only those, each
 *   judged again, in batches under the lock;
 * - the WAL's truncation: on a worker's connection just before the open, when there is a WAL;
 * - the projects seed: a look on a worker whether anything is missing, before any lock.
 * One init at a time, whoever asks first, a reader or a writer (a writer waits for the init before
 * the lock, so no section holds it meanwhile). A CLI command's open, and a reopen in a running server, does
 * it all at the open, as before (a hook process opens the raw file and repairs nothing), and a host
 * replica's copy is left as it is. On a store of thousands of rows, the backfill's scan and the open's
 * TRUNCATE of a WAL left by a restart would each hold the loop long enough to stall the server.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import { createMockConstants } from '../helpers/mock-constants.js';

vi.mock('../../src/constants.js', () => createMockConstants('walnut-task-start-repairs'));
const worker = vi.hoisted(() => ({
  scans: 0, afterScan: null as null | (() => void), scanFails: false, checkpointFails: null as null | 'exits' | 'deadline', walAfter: -1,
  seedLooks: 0, seedFails: null as null | 'reject' | 'timeout', seedDeadlineMs: -1, afterSeedLook: null as null | (() => void),
}));
vi.mock('../../src/lib/sqlite-read-worker.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/lib/sqlite-read-worker.js')>();
  return {
    ...actual,
    readOffThread: async (...args: Parameters<typeof actual.readOffThread>) => {
      // The repairs' scan for ids (its warm-up read, which reads the same rows' records, is no scan).
      const repairs = args[1].some((q) => q.sql.startsWith('SELECT id FROM tasks WHERE') && q.sql.includes('created_at IS NULL'));
      const seed = args[1].some((q) => q.sql.includes('GROUP BY project, source'));
      if (repairs && worker.scanFails) throw new Error('the database read worker exited with code 1');
      if (seed) {
        worker.seedLooks += 1;
        worker.seedDeadlineMs = args[2]?.deadlineMs ?? -1;
        // As readOffThread answers: a worker that cannot start, or one that does not answer by its deadline.
        if (worker.seedFails === 'reject') throw new Error('the database read worker exited with code 1');
        if (worker.seedFails === 'timeout') throw new Error(`the database read did not finish in ${worker.seedDeadlineMs} ms`);
      }
      const rows = await actual.readOffThread(...args);
      if (repairs) { worker.scans += 1; worker.afterScan?.(); }
      if (seed) worker.afterSeedLook?.();
      return rows;
    },
  };
});
vi.mock('../../src/core/sqlite-wal-checkpoint.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/core/sqlite-wal-checkpoint.js')>();
  return {
    ...actual,
    checkpointOffThread: async (...args: Parameters<typeof actual.checkpointOffThread>) => {
      // As checkpointOffThread answers a worker that exits, and one past its deadline.
      if (worker.checkpointFails === 'exits') return { ok: false, message: 'the checkpoint worker exited with code 1' };
      if (worker.checkpointFails === 'deadline') return { ok: false, message: `the checkpoint did not finish in ${args[1]} ms` };
      const result = await actual.checkpointOffThread(...args);
      // The WAL as the open will find it (the truncation before it, not a later checkpoint).
      const { statSync } = await import('node:fs');
      if (args[2] === 'TRUNCATE') worker.walAfter = statSync(`${args[0]}-wal`, { throwIfNoEntry: false })?.size ?? -1;
      return result;
    },
  };
});

import Database, { setSqliteCallObserver } from '../../src/lib/sqlite.js';
import * as tm from '../../src/core/task-manager.js';
import * as taskDb from '../../src/core/task-db.js';
import { _resetServerRoleForTesting } from '../../src/core/server-role.js';
import { log } from '../../src/logging/index.js';
import type { Task } from '../../src/core/types.js';

const ID_AT = '2026-04-01T00:00:00.000Z'; // the time inside the id 'mnfa4g00-...'

/** Rows an older build left: NULL timestamps (a synced one and a local one), a plain-word tag, and a healthy row. */
function legacyRows(): void {
  // The schema, made by an open as any process makes it; then the rows, as an older build wrote them.
  taskDb.getDb();
  taskDb.closeDb();
  const raw = new Database(taskDb.TASK_DB_PATH);
  try {
    const add = raw.prepare(`INSERT INTO tasks (id, title, status, phase, priority, project, source, created_at, updated_at, _synced_at, tags)
      VALUES (?, ?, 'todo', 'TODO', 'none', 'Acme', ?, ?, ?, NULL, ?)`);
    add.run('mnfa4g00-4a67', 'synced, no timestamps', 'some-provider', null, null, null);
    add.run('mntq37r6-aaaa', 'local, empty timestamps', 'local', '', '', null);
    add.run('mntq37r7-bbbb', 'a plain-word tag', 'local', ID_AT, ID_AT, JSON.stringify(['urgent']));
    add.run('healthy-0001', 'healthy', 'local', '2026-01-01T00:00:00.000Z', '2026-01-02T00:00:00.000Z', JSON.stringify(['label:fine']));
  } finally {
    raw.close();
  }
}

/** A row as the file holds it, read on a connection of its own. */
function row(id: string): Record<string, unknown> {
  const raw = new Database(taskDb.TASK_DB_PATH, { readonly: true });
  try { return raw.prepare('SELECT created_at, updated_at, _synced_at, tags FROM tasks WHERE id = ?').get(id) as Record<string, unknown>; } finally { raw.close(); }
}

/** A server's start: a new connection and an empty cache, armed as startServer arms it, then its first read. */
async function serverStart(): Promise<Task[]> {
  taskDb.closeDb();
  tm._resetForTesting();
  tm.enterTaskStoreServerMode();
  return tm.listTasks();
}

/** The statements this thread ran meanwhile (the SQLite call observer sees each). */
function loopStatements(): { sql: string[]; stop: () => void } {
  const sql: string[] = [];
  setSqliteCallObserver({ begin: () => null, end: (source) => { sql.push(String(source)); } });
  return { sql, stop: () => setSqliteCallObserver(null) };
}

beforeEach(async () => {
  // The last case's checkpoint after its rewrite (a worker on the file) has ended before the file goes.
  await taskDb._rowRepairsSettledForTesting();
  taskDb.closeDb();
  tm._resetForTesting();
  fs.rmSync(taskDb.TASK_DB_PATH, { force: true });
  fs.rmSync(`${taskDb.TASK_DB_PATH}-wal`, { force: true });
  fs.rmSync(`${taskDb.TASK_DB_PATH}-shm`, { force: true });
  Object.assign(worker, { scans: 0, afterScan: null, scanFails: false, checkpointFails: null, walAfter: -1, seedLooks: 0, seedFails: null, seedDeadlineMs: -1, afterSeedLook: null });
});

afterEach(() => {
  setSqliteCallObserver(null);
  delete process.env.WALNUT_HOST_SERVER;
  _resetServerRoleForTesting();
  vi.restoreAllMocks();
});

describe('a server\'s start, the task store\'s open work off the loop thread', () => {
  it('repairs an older build\'s rows once: the open leaves them, the init finds them on a worker and rewrites only those', async () => {
    legacyRows();
    const info = vi.spyOn(log.task, 'info');
    tm._resetForTesting();
    tm.enterTaskStoreServerMode();
    const loop = loopStatements();

    // The open alone: nothing repaired yet.
    taskDb.getDb();
    expect(row('mnfa4g00-4a67').created_at).toBeNull();
    const tasks = await tm.listTasks();
    loop.stop();

    expect(worker.scans).toBe(1);
    expect(row('mnfa4g00-4a67')).toEqual({ created_at: ID_AT, updated_at: ID_AT, _synced_at: ID_AT, tags: null });
    expect(row('mntq37r6-aaaa')).toMatchObject({ created_at: expect.stringMatching(/^2026-/), _synced_at: null });
    expect(row('mntq37r7-bbbb').tags).toBe(JSON.stringify(['label:urgent']));
    expect(row('healthy-0001')).toEqual({ created_at: '2026-01-01T00:00:00.000Z', updated_at: '2026-01-02T00:00:00.000Z', _synced_at: null, tags: JSON.stringify(['label:fine']) });
    // The store the start loaded holds the repaired rows.
    expect(tasks.find((t) => t.id === 'mnfa4g00-4a67')?.created_at).toBe(ID_AT);
    expect(info.mock.calls.filter((c) => c[0] === 'task-db: backfilled NULL timestamps (LWW threshold repair)')).toHaveLength(1);
    expect(info.mock.calls.filter((c) => c[0] === 'task-db: stored tags normalized')).toHaveLength(1);
    // On this thread only the rows it named were read: never the scans of the whole table.
    expect(loop.sql.filter((s) => s.includes('created_at IS NULL') && !s.includes('id = ?'))).toEqual([]);
    expect(loop.sql.filter((s) => s.includes('json_each') && !s.includes('id = ?'))).toEqual([]);

    // The next start finds nothing: its scan runs on the worker again, and nothing is written.
    info.mockClear();
    await serverStart();
    expect(worker.scans).toBe(2);
    expect(info.mock.calls.filter((c) => String(c[0]).startsWith('task-db: backfilled') || String(c[0]).startsWith('task-db: stored tags'))).toEqual([]);
  });

  it('a row written between the scan and the rewrite is judged again by the repair\'s predicate, never rewritten; one nulled after the scan waits for the next start', async () => {
    legacyRows();
    // Every UPDATE of a task row, whoever makes it, as the file records it.
    const audit = new Database(taskDb.TASK_DB_PATH);
    audit.exec(`CREATE TABLE rewrite_audit (id TEXT);
      CREATE TRIGGER rewrite_audit_tasks AFTER UPDATE ON tasks BEGIN INSERT INTO rewrite_audit VALUES (new.id); END;`);
    audit.close();
    worker.afterScan = () => {
      const raw = new Database(taskDb.TASK_DB_PATH);
      try {
        // Another process fixes one row the scan found, and an older build blanks a healthy one.
        raw.prepare('UPDATE tasks SET created_at = ?, updated_at = ?, _synced_at = ? WHERE id = ?').run('2026-05-01T00:00:00.000Z', '2026-05-01T00:00:00.000Z', '2026-05-01T00:00:00.000Z', 'mnfa4g00-4a67');
        raw.prepare("UPDATE tasks SET updated_at = NULL WHERE id = 'healthy-0001'").run();
        raw.exec('DELETE FROM rewrite_audit');
      } finally {
        raw.close();
      }
      worker.afterScan = null;
    };
    const info = vi.spyOn(log.task, 'info');

    await serverStart();

    // The rows the start rewrote: the two still owed. The row fixed meanwhile is out of form no more,
    // so the repair's read by id with its predicate found nothing to rewrite (a rewrite of the row as
    // it now is would have written the same values, and shown here).
    const rewritten = (() => { const raw = new Database(taskDb.TASK_DB_PATH, { readonly: true }); try { return (raw.prepare('SELECT id FROM rewrite_audit ORDER BY id').all() as { id: string }[]).map((r) => r.id); } finally { raw.close(); } })();
    expect(rewritten).toEqual(['mntq37r6-aaaa', 'mntq37r7-bbbb']);
    expect(info.mock.calls.find((c) => c[0] === 'task-db: backfilled NULL timestamps (LWW threshold repair)')?.[1]).toMatchObject({ rows: 1 });
    expect(row('mnfa4g00-4a67')).toMatchObject({ created_at: '2026-05-01T00:00:00.000Z', _synced_at: '2026-05-01T00:00:00.000Z' });
    expect(row('healthy-0001').updated_at).toBeNull();
    await serverStart();
    expect(row('healthy-0001').updated_at).toBe('2026-01-01T00:00:00.000Z');
  });

  it('a fresh store: no WAL, so no truncation worker; the scan finds nothing, so no lock and no rewrite', async () => {
    const info = vi.spyOn(log.task, 'info');

    expect(await serverStart()).toEqual([]);

    expect(taskDb._rowRepairStatsForTesting()).toEqual({ truncations: 0, scans: 1, rewrites: 0 });
    expect(worker.walAfter).toBe(-1);
    expect(info.mock.calls.filter((c) => String(c[0]).startsWith('task-db: backfilled') || String(c[0]).startsWith('task-db: stored tags'))).toEqual([]);
  });

  for (const first of ['read', 'write'] as const) {
  it(`a start whose first call is a ${first}: the rows found are rewritten in batches, each under the lock, with a turn of the loop between two, and logged in one line`, async () => {
    legacyRows();
    const raw = new Database(taskDb.TASK_DB_PATH);
    try {
      const add = raw.prepare(`INSERT INTO tasks (id, title, status, phase, priority, project, source, created_at, updated_at, tags)
        VALUES (?, 'old', 'todo', 'TODO', 'none', 'Acme', 'local', NULL, NULL, NULL)`);
      raw.transaction(() => { for (let i = 0; i < 2 * taskDb.REPAIR_BATCH_ROWS + 19; i++) add.run(`mntq3${String(i).padStart(3, '0')}-cccc`); })();
      // Every write of a task row, in the order the file takes them.
      raw.exec(`CREATE TABLE write_audit (n INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT);
        CREATE TRIGGER write_audit_update AFTER UPDATE ON tasks BEGIN INSERT INTO write_audit (id) VALUES (new.id); END;
        CREATE TRIGGER write_audit_insert AFTER INSERT ON tasks BEGIN INSERT INTO write_audit (id) VALUES (new.id); END;`);
    } finally {
      raw.close();
    }
    const owed = 2 * taskDb.REPAIR_BATCH_ROWS + 19 + 2;
    const info = vi.spyOn(log.task, 'info');
    const loop = loopStatements();
    // A mark each time the loop runs its immediate callbacks.
    let on = true;
    const turn = () => { loop.sql.push('TURN'); if (on) setImmediate(turn); };
    setImmediate(turn);
    try {
      if (first === 'read') {
        await serverStart();
      } else {
        taskDb.closeDb();
        tm._resetForTesting();
        tm.enterTaskStoreServerMode();
        // A write before any read: it waits for the init (which takes the lock once per batch), then
        // takes the lock itself.
        await tm.updateTask('healthy-0001', { title: 'renamed first' });
      }
    } finally {
      on = false;
      loop.stop();
    }

    // The timestamp rewrites, grouped by the loop's turns between them.
    const groups: number[] = [];
    let run = 0;
    for (const sql of loop.sql) {
      if (sql.startsWith('UPDATE tasks SET created_at')) run += 1;
      else if (sql === 'TURN' && run > 0) { groups.push(run); run = 0; }
    }
    if (run > 0) groups.push(run);
    const full = Math.floor(owed / taskDb.REPAIR_BATCH_ROWS);
    expect(groups).toEqual([...Array.from({ length: full }, () => taskDb.REPAIR_BATCH_ROWS), owed - full * taskDb.REPAIR_BATCH_ROWS]);
    const lines = info.mock.calls.filter((c) => c[0] === 'task-db: backfilled NULL timestamps (LWW threshold repair)');
    expect(lines).toHaveLength(1);
    expect(lines[0]![1]).toMatchObject({ rows: owed });
    expect(info.mock.calls.filter((c) => String(c[0]).startsWith('task-db: tags'))).toEqual([]);
    expect(info.mock.calls.filter((c) => c[0] === 'task-db: stored tags normalized')).toHaveLength(1);
    // Logged once its batches are done: the timestamps' groups; the tag line counts its own batch too.
    expect(lines[0]![1]).toMatchObject({ batches: groups.length });
    expect(info.mock.calls.find((c) => c[0] === 'task-db: stored tags normalized')?.[1]).toMatchObject({ batches: groups.length + 1 });
    expect(row('mnfa4g00-4a67').created_at).toBe(ID_AT);
    if (first === 'write') {
      expect((await tm.getTask('healthy-0001')).title).toBe('renamed first');
      // The write landed after the rewrite's last batch (the tag row's), never between two batches.
      const order = (() => { const r = new Database(taskDb.TASK_DB_PATH, { readonly: true }); try { return (r.prepare('SELECT id FROM write_audit ORDER BY n').all() as { id: string }[]).map((x) => x.id); } finally { r.close(); } })();
      const write = order.indexOf('healthy-0001');
      expect(write).toBeGreaterThan(order.lastIndexOf('mntq37r7-bbbb'));
      expect(order.slice(write).filter((id) => id !== 'healthy-0001')).toEqual([]);
    }
  }, 30_000);
  }

  it('the rewrite gives the loop a turn between two batches by itself, whatever the lock does', async () => {
    legacyRows();
    const raw = new Database(taskDb.TASK_DB_PATH);
    try {
      const add = raw.prepare(`INSERT INTO tasks (id, title, status, phase, priority, project, source, created_at, updated_at, tags)
        VALUES (?, 'old', 'todo', 'TODO', 'none', 'Acme', 'local', NULL, NULL, NULL)`);
      raw.transaction(() => { for (let i = 0; i < taskDb.REPAIR_BATCH_ROWS; i++) add.run(`mntq4${String(i).padStart(3, '0')}-dddd`); })();
    } finally {
      raw.close();
    }
    tm._resetForTesting();
    tm.enterTaskStoreServerMode();
    taskDb.getDb();
    // The loop's turns so far, and the count at each batch's start.
    let turns = 0;
    let on = true;
    const turn = () => { turns += 1; if (on) setImmediate(turn); };
    setImmediate(turn);
    const atBatch: number[] = [];
    try {
      // A lock that never waits (no I/O of its own, unlike the file lock): any turn between two batches is the rewrite's.
      const fixed = await taskDb.repairOwedRows(async (fn) => { atBatch.push(turns); return fn(); });
      expect(fixed).toEqual({ timestamps: taskDb.REPAIR_BATCH_ROWS + 2, tags: 1 });
    } finally {
      on = false;
    }
    // Three batches (a full one, the timestamps' rest, the tag row), each after a turn of its own.
    expect(atBatch).toHaveLength(3);
    expect(atBatch[1]).toBeGreaterThan(atBatch[0]!);
    expect(atBatch[2]).toBeGreaterThan(atBatch[1]!);
  });

  it('a close of the file between two batches stops the rewrite: no error, and no repair in place on the loop', async () => {
    legacyRows();
    const raw = new Database(taskDb.TASK_DB_PATH);
    try {
      const add = raw.prepare(`INSERT INTO tasks (id, title, status, phase, priority, project, source, created_at, updated_at, tags)
        VALUES (?, 'old', 'todo', 'TODO', 'none', 'Acme', 'local', NULL, NULL, NULL)`);
      raw.transaction(() => { for (let i = 0; i < taskDb.REPAIR_BATCH_ROWS; i++) add.run(`mntq5${String(i).padStart(3, '0')}-eeee`); })();
    } finally {
      raw.close();
    }
    tm._resetForTesting();
    tm.enterTaskStoreServerMode();
    taskDb.getDb();
    let batches = 0;
    const loop = loopStatements();
    let fixed: unknown;
    try {
      // As the write lock does (task-manager.ts totalChanges): its section asks for the handle, which a closed file reopens.
      fixed = await taskDb.repairOwedRows(async (fn) => {
        taskDb.getDb();
        const out = await fn();
        // A stop during the start: the file closes after the first batch.
        if (++batches === 1) taskDb.closeDb();
        return out;
      });
    } finally {
      loop.stop();
    }
    expect(fixed).toBeNull();
    expect(batches).toBe(1);
    // Nothing reopened the file to repair the rest in place: no scan of the whole table on this thread.
    expect(loop.sql.filter((s) => s.includes('created_at IS NULL') && !s.includes('id = ?'))).toEqual([]);
    expect(row('mnfa4g00-4a67').created_at).toBe(ID_AT);
    expect(row('mntq5024-eeee').created_at).toBeNull();
  });

  it('writes keep their call order across the end of the init: one asked during it, one right as it ends', async () => {
    legacyRows();
    // A start before: the registry seeded, so the next start's last step is the seed's look, on a worker.
    await serverStart();
    taskDb.closeDb();
    tm._resetForTesting();
    tm.enterTaskStoreServerMode();
    let second: Promise<unknown> | null = null;
    // From the look's answer on, the rest of the init runs in microtasks: B is asked on the first one
    // that finds the init ended, before A (asked during the init) has run on.
    worker.afterSeedLook = () => {
      const spin = () => { if (tm._initializedForTesting()) second = tm.updateTask('healthy-0001', { title: 'B' }); else queueMicrotask(spin); };
      queueMicrotask(spin);
    };
    const first = tm.updateTask('healthy-0001', { title: 'A' });
    await first;
    for (let i = 0; i < 20 && !second; i++) await new Promise((resolve) => setImmediate(resolve));
    expect(second).not.toBeNull();
    await second;

    expect((await tm.getTask('healthy-0001')).title).toBe('B');
  });

  it('a server that opened the file before it armed the start repairs a later reopen at the open: nothing is left owed', async () => {
    legacyRows();
    tm._resetForTesting();
    // Opened first (the CLI's way: repaired at the open), then armed as a server's start.
    taskDb.getDb();
    tm.enterTaskStoreServerMode();
    const raw = new Database(taskDb.TASK_DB_PATH);
    try { raw.prepare("UPDATE tasks SET created_at = NULL WHERE id = 'healthy-0001'").run(); } finally { raw.close(); }

    taskDb.closeDb();
    taskDb.getDb();

    expect(row('healthy-0001').created_at).toBe('2026-01-02T00:00:00.000Z');
    expect(taskDb.rowRepairsLeft()).toMatchObject({ owed: false });
    expect(worker.scans).toBe(0);
  });

  it('a reopen in a running server repairs at the open, as before; only the start\'s first open defers', async () => {
    legacyRows();
    await serverStart();
    expect(worker.scans).toBe(1);
    // Another process (an older build) leaves a row owed again; then the server's handle is closed and opened again.
    const raw = new Database(taskDb.TASK_DB_PATH);
    try { raw.prepare("UPDATE tasks SET created_at = NULL WHERE id = 'healthy-0001'").run(); } finally { raw.close(); }

    taskDb.closeDb();
    taskDb.getDb();

    // Its id holds no time, so its created_at comes from its updated_at, as the open's repair makes it.
    expect(row('healthy-0001').created_at).toBe('2026-01-02T00:00:00.000Z');
    expect(worker.scans).toBe(1);
  });

  it('a failed scan warns with what is left, and the next start repairs it', async () => {
    legacyRows();
    worker.scanFails = true;
    const warn = vi.spyOn(log.task, 'warn');

    await serverStart();

    expect(warn.mock.calls.find((c) => c[0] === 'task store row repairs failed; what is left waits for the next start')?.[1])
      .toMatchObject({ error: expect.stringContaining('exited'), left: { owed: true, timestamps: null, tags: null } });
    expect(row('mnfa4g00-4a67').created_at).toBeNull();
    worker.scanFails = false;
    await serverStart();
    expect(row('mnfa4g00-4a67').created_at).toBe(ID_AT);
  });

  it('first calls that arrive together, reads and writes, share one init: one truncation, one scan, one rewrite, one seed look', async () => {
    legacyRows();
    const writer = new Database(taskDb.TASK_DB_PATH);
    try {
      writer.exec('PRAGMA wal_autocheckpoint = 0');
      for (let i = 0; i < 20; i++) writer.prepare('UPDATE tasks SET note = ? WHERE id = ?').run(`n ${i} ${'x'.repeat(4000)}`, 'healthy-0001');
      taskDb.closeDb();
      tm._resetForTesting();
      tm.enterTaskStoreServerMode();

      // Each step of the init runs once per run of it (no step keeps a single flight of its own):
      // these counts hold only while every caller shares the one init.
      const answers = await Promise.all(Array.from({ length: 6 }, (_, i) => (
        i % 3 === 0 ? tm.listTasks() : i % 3 === 1 ? tm.getTask('healthy-0001') : tm.updateTask('mntq37r7-bbbb', { title: `write ${i}` }))));

      expect(answers).toHaveLength(6);
      expect(taskDb._rowRepairStatsForTesting()).toEqual({ truncations: 1, scans: 1, rewrites: 1 });
      expect(worker.seedLooks).toBe(1);
      expect(row('mnfa4g00-4a67').created_at).toBe(ID_AT);
      expect((await tm.getTask('mntq37r7-bbbb')).title).toBe('write 5');
    } finally {
      writer.close();
    }
  });

  it('a WAL a killed process left behind is truncated on a worker before the open, never on the loop', async () => {
    legacyRows();
    // A writer whose WAL was never checkpointed (as a process killed mid-life leaves it), still open.
    const raw = new Database(taskDb.TASK_DB_PATH);
    const info = vi.spyOn(log.task, 'info');
    const loop = loopStatements();
    try {
      raw.exec('PRAGMA wal_autocheckpoint = 0');
      for (let i = 0; i < 200; i++) raw.prepare('UPDATE tasks SET note = ? WHERE id = ?').run(`n ${i} ${'x'.repeat(4000)}`, 'healthy-0001');
      expect(fs.statSync(`${taskDb.TASK_DB_PATH}-wal`).size).toBeGreaterThan(400_000);
      loop.sql.length = 0;
      await serverStart();
    } finally {
      loop.stop();
      raw.close();
    }

    // The WAL was emptied on the worker before the open; nothing of it on this thread.
    expect(worker.walAfter).toBe(0);
    expect(info.mock.calls.find((c) => c[0] === 'task-db: WAL checkpoint on open')?.[1]).toMatchObject({ result: { ok: true, offThread: true, busy: 0 } });
    expect(loop.sql.filter((s) => /wal_checkpoint/i.test(s))).toEqual([]);
  });

  for (const fails of ['exits', 'deadline'] as const) {
  it(`when the worker's truncation ${fails === 'exits' ? 'fails' : 'passes its deadline'}, the open runs none on the loop: the WAL waits for a later checkpoint`, async () => {
    legacyRows();
    const writer = new Database(taskDb.TASK_DB_PATH);
    const warn = vi.spyOn(log.task, 'warn');
    const loop = loopStatements();
    try {
      writer.exec('PRAGMA wal_autocheckpoint = 0');
      writer.prepare("UPDATE tasks SET note = 'n' WHERE id = 'healthy-0001'").run();
      worker.checkpointFails = fails;
      loop.sql.length = 0;
      await serverStart();
    } finally {
      loop.stop();
      writer.close();
    }

    expect(warn.mock.calls.find((c) => c[0] === 'task-db: WAL checkpoint before open failed off the loop; the open leaves the WAL to a later checkpoint')?.[1])
      .toMatchObject({ error: fails === 'exits' ? expect.stringContaining('exited') : expect.stringContaining('did not finish') });
    expect(loop.sql.filter((s) => /wal_checkpoint/i.test(s))).toEqual([]);
  });
  }

  it('when another connection still reads the WAL, the worker\'s busy truncation counts for the start: the open neither truncates nor waits again', async () => {
    legacyRows();
    const writer = new Database(taskDb.TASK_DB_PATH);
    writer.exec('PRAGMA wal_autocheckpoint = 0');
    for (let i = 0; i < 20; i++) writer.prepare('UPDATE tasks SET note = ? WHERE id = ?').run(`n ${i} ${'x'.repeat(4000)}`, 'healthy-0001');
    // A read transaction held open across the start, on a snapshot that ends in the WAL.
    const reader = new Database(taskDb.TASK_DB_PATH);
    reader.exec('BEGIN');
    reader.prepare('SELECT COUNT(*) AS n FROM tasks').get();
    const warn = vi.spyOn(log.task, 'warn');
    const info = vi.spyOn(log.task, 'info');
    const loop = loopStatements();
    try {
      await serverStart();
    } finally {
      loop.stop();
      reader.exec('COMMIT');
      reader.close();
      writer.close();
    }

    expect(warn.mock.calls.find((c) => String(c[0]).startsWith('task-db: WAL checkpoint before open was busy'))?.[1]).toMatchObject({ framesLeft: expect.any(Number) });
    expect(info.mock.calls.find((c) => c[0] === 'task-db: WAL checkpoint on open')?.[1]).toMatchObject({ result: { ok: true, offThread: true, busy: 1 } });
    // The one wait was the worker's (SQLite's busy timeout, 5 s): the open ran no truncation of its
    // own on the loop, which would have waited as long again on the same reader.
    expect(taskDb._rowRepairStatsForTesting().truncations).toBe(1);
    expect(loop.sql.filter((s) => /wal_checkpoint/i.test(s))).toEqual([]);
  }, 30_000);

  it('a process that is no server (the CLI) repairs at the open, as before', async () => {
    legacyRows();
    tm._resetForTesting();

    taskDb.getDb();

    expect(row('mnfa4g00-4a67').created_at).toBe(ID_AT);
    expect(row('mntq37r7-bbbb').tags).toBe(JSON.stringify(['label:urgent']));
    expect(worker.scans).toBe(0);
  });

  it('a host replica leaves its copy\'s rows as they are', async () => {
    legacyRows();
    process.env.WALNUT_HOST_SERVER = '1';
    _resetServerRoleForTesting();

    await serverStart();

    expect(worker.scans).toBe(0);
    expect(row('mnfa4g00-4a67').created_at).toBeNull();
    expect(row('mntq37r7-bbbb').tags).toBe(JSON.stringify(['urgent']));
  });
});

describe('the projects seed at a server start', () => {
  /** The registry's names as the file holds them. */
  const registry = (): string[] => {
    const raw = new Database(taskDb.TASK_DB_PATH, { readonly: true });
    try { return (raw.prepare('SELECT name FROM task_projects ORDER BY name').all() as { name: string }[]).map((r) => r.name); } finally { raw.close(); }
  };
  /** The seed's scan of the tasks' projects, run on this thread. */
  const seedScans = (sql: string[]) => sql.filter((s) => s.includes('GROUP BY project, source'));

  it('looks on a worker first: with nothing missing it takes no lock and scans nothing on the loop', async () => {
    legacyRows();
    await serverStart();
    expect(registry()).toContain('Acme');
    worker.seedLooks = 0;
    const loop = loopStatements();
    try {
      await serverStart();
    } finally {
      loop.stop();
    }

    expect(worker.seedLooks).toBe(1);
    expect(worker.seedDeadlineMs).toBeGreaterThan(0);
    expect(worker.seedDeadlineMs).toBeLessThanOrEqual(5_000);
    expect(seedScans(loop.sql)).toEqual([]);
    // No lock taken: the seed's locked transaction reads the registry first, and never ran.
    expect(loop.sql.filter((s) => s.startsWith('SELECT name FROM task_projects'))).toEqual([]);
  });

  it('with a project missing, the seed adds it under the lock, each name judged again by the registry and the project index', async () => {
    legacyRows();
    const loop = loopStatements();
    try {
      await serverStart();
    } finally {
      loop.stop();
    }

    expect(worker.seedLooks).toBe(1);
    // Judged again by the project index, never by the scan of every row.
    expect(seedScans(loop.sql)).toEqual([]);
    expect(loop.sql.filter((s) => s.startsWith('SELECT 1 FROM tasks WHERE project = ?'))).toHaveLength(1);
    expect(registry()).toContain('Acme');
  });

  for (const fails of ['reject', 'timeout'] as const) {
    it(`a look whose worker ${fails === 'reject' ? 'fails' : 'does not answer by its deadline'} is logged, and the seed runs on the loop as before`, async () => {
      legacyRows();
      worker.seedFails = fails;
      const warn = vi.spyOn(log.task, 'warn');

      await serverStart();

      expect(warn.mock.calls.find((c) => c[0] === 'seedProjectsFromConfig: the look off the loop failed; the seed reads on the loop')?.[1])
        .toMatchObject({ error: fails === 'reject' ? expect.stringContaining('exited') : expect.stringContaining('did not finish') });
      expect(registry()).toContain('Acme');
    });
  }

  it('a process that is no server (the CLI) seeds on the loop as before, with no worker', async () => {
    legacyRows();
    tm._resetForTesting();
    const loop = loopStatements();
    try {
      await tm.listTasks();
    } finally {
      loop.stop();
    }

    expect(worker.seedLooks).toBe(0);
    expect(seedScans(loop.sql)).toHaveLength(1);
    expect(registry()).toContain('Acme');
  });
});
