/**
 * Every transaction on the task store's connection begins IMMEDIATE: one that reads and then
 * writes is never refused because another connection holds the write lock for a moment.
 *
 * A deferred transaction takes the write lock at its first write, and SQLite does not wait there
 * (busy_timeout is not asked once a transaction is open): "database is locked", at once. A server
 * has such other connections: a WAL checkpoint on a worker thread (sqlite-wal-checkpoint.ts), a hook
 * process. 2026-12-14: the registry seed of a server's start was refused that way under a
 * checkpoint after the row repairs (tests/core/task-store-start-repairs.test.ts, a land's guards).
 *
 * Here a worker thread holds the write lock until this thread has said it is about to write, and
 * for a moment more. Deferred, the write is refused while the lock is held, whatever the timing;
 * immediate, BEGIN waits for the lock (the worker lets go within busy_timeout unless the machine
 * gives it no turn for 5 s).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import { Worker } from 'node:worker_threads';
import { createMockConstants } from '../helpers/mock-constants.js';

vi.mock('../../src/constants.js', () => createMockConstants('walnut-task-immediate-tx'));

import * as tm from '../../src/core/task-manager.js';
import * as taskDb from '../../src/core/task-db.js';
import { _resetServerRoleForTesting } from '../../src/core/server-role.js';

/**
 * Holds the write lock of `file` from its 'locked' message until `go[0]` is set, and HOLD_MS more:
 * longer than the steps a writer takes before its transaction (the write lock, the file lock) on a
 * loaded machine, so a deferred transaction still meets the lock held.
 */
const HOLD_MS = 1_500;
const LOCK_HOLDER = String.raw`
const { parentPort, workerData } = require('node:worker_threads')
const { Database } = require('bun:sqlite')
const db = new Database(workerData.file, { readwrite: true, create: false })
db.exec('PRAGMA busy_timeout = 5000')
db.exec('BEGIN IMMEDIATE')
parentPort.postMessage('locked')
const go = new Int32Array(workerData.go)
Atomics.wait(go, 0, 0)
Atomics.wait(go, 1, 0, workerData.holdMs)
db.exec('COMMIT')
db.close()
parentPort.postMessage('released')
`;

interface Holder { go: Int32Array; released: Promise<void>; worker: Worker }

async function holdWriteLock(): Promise<Holder> {
  const shared = new SharedArrayBuffer(8);
  const worker = new Worker(LOCK_HOLDER, { eval: true, workerData: { file: taskDb.TASK_DB_PATH, go: shared, holdMs: HOLD_MS } });
  let locked!: () => void;
  let released!: () => void;
  const isLocked = new Promise<void>((resolve) => { locked = resolve; });
  const isReleased = new Promise<void>((resolve) => { released = resolve; });
  const failed = new Promise<never>((_, reject) => { worker.once('error', reject); });
  worker.on('message', (m) => { if (m === 'locked') locked(); if (m === 'released') released(); });
  await Promise.race([isLocked, failed]);
  return { go: new Int32Array(shared), released: Promise.race([isReleased, failed]), worker };
}

/** This thread is about to write: the holder lets go HOLD_MS from now. */
function aboutToWrite(holder: Holder): void {
  Atomics.store(holder.go, 0, 1);
  Atomics.notify(holder.go, 0);
}

describe('a task store transaction that reads then writes while another connection holds the write lock', () => {
  let holder: Holder | null = null;
  let taskId = '';

  beforeEach(async () => {
    taskDb.closeDb();
    tm._resetForTesting();
    for (const suffix of ['', '-wal', '-shm']) fs.rmSync(`${taskDb.TASK_DB_PATH}${suffix}`, { force: true });
    taskId = (await tm.addTask({ title: 'before' })).task.id;
  });

  afterEach(async () => {
    if (holder) {
      aboutToWrite(holder);
      await holder.released;
      await holder.worker.terminate();
      holder = null;
    }
    delete process.env.WALNUT_HOST_SERVER;
    _resetServerRoleForTesting();
    taskDb.closeDb();
    tm._resetForTesting();
  });

  const title = (): string => (taskDb.getDb()!.prepare('SELECT title FROM tasks WHERE id = ?').get(taskId) as { title: string }).title;

  it('the store\'s own transaction() waits for the lock and commits', async () => {
    holder = await holdWriteLock();
    aboutToWrite(holder);
    taskDb.transaction((db) => {
      expect((db.prepare('SELECT COUNT(*) AS n FROM tasks').get() as { n: number }).n).toBe(1);
      db.prepare("UPDATE tasks SET title = 'after' WHERE id = ?").run(taskId);
    });
    expect(title()).toBe('after');
  });

  it('a transaction made on the store\'s handle itself waits too (a migration, a repair batch, a ledger import)', async () => {
    holder = await holdWriteLock();
    const handle = taskDb.getDb()!;
    const run = handle.transaction(() => {
      handle.prepare('SELECT COUNT(*) AS n FROM tasks').get();
      handle.prepare("UPDATE tasks SET title = 'after' WHERE id = ?").run(taskId);
    });
    aboutToWrite(holder);
    run();
    expect(title()).toBe('after');
  });

  it('a writer of the store (updateTask) ends while the lock is held at its start', async () => {
    holder = await holdWriteLock();
    aboutToWrite(holder);
    await tm.updateTask(taskId, { title: 'after' });
    expect(title()).toBe('after');
  });

  describe('on a host replica (the shared handle read only, the apply connection the one writer)', () => {
    // The task was made by a leader's store (the outer beforeEach); the file is now a host's copy.
    beforeEach(() => {
      taskDb.closeDb();
      tm._resetForTesting();
      process.env.WALNUT_HOST_SERVER = '1';
      _resetServerRoleForTesting();
      taskDb.getDb();
    });

    it('a transaction on the shared handle that writes nothing still commits (BEGIN IMMEDIATE is refused on a read-only handle)', () => {
      const seen = taskDb.transaction((db) => (db.prepare('SELECT COUNT(*) AS n FROM tasks').get() as { n: number }).n);
      expect(seen).toBe(1);
      expect(() => taskDb.getDb()!.transaction(() => 1).immediate()).toThrow(/readonly/);
    });

    it('the apply connection\'s transaction waits for the lock and commits', async () => {
      holder = await holdWriteLock();
      const held = holder;
      await taskDb.withCopyApply(async () => {
        aboutToWrite(held);
        taskDb.transaction((db) => {
          db.prepare('SELECT COUNT(*) AS n FROM tasks').get();
          db.prepare("UPDATE tasks SET title = 'after' WHERE id = ?").run(taskId);
        });
      });
      expect(title()).toBe('after');
    });
  });

  it('self-check: a deferred transaction is refused at once there, so the cases above do test the kind of BEGIN', async () => {
    holder = await holdWriteLock();
    const handle = taskDb.getDb()!;
    const run = handle.transaction(() => {
      handle.prepare('SELECT COUNT(*) AS n FROM tasks').get();
      handle.prepare("UPDATE tasks SET title = 'after' WHERE id = ?").run(taskId);
    });
    aboutToWrite(holder);
    expect(() => run.deferred()).toThrow(/database is locked/);
    expect(title()).toBe('before');
  });
});
