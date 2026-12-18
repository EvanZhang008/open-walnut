/**
 * Another connection, on a thread of its own, that holds a database's write lock: for a test of a
 * transaction that must wait for it (tests/core/org/threads-db-immediate-transactions.test.ts; the
 * task store's guard, tests/core/task-store-immediate-transactions.test.ts, has the same holder
 * inline).
 *
 * It holds from the moment holdWriteLock resolves until the test says it is about to write
 * (aboutToWrite) and `holdMs` more: longer than the steps a writer takes before its transaction on
 * a loaded machine, so a deferred transaction still meets the lock held. It writes nothing, so its
 * commit is no change another connection sees (PRAGMA data_version stays).
 */
import { Worker } from 'node:worker_threads'

const LOCK_HOLDER = String.raw`
const { parentPort, workerData } = require('node:worker_threads')
const { Database } = require('bun:sqlite')
const db = new Database(workerData.file, { readwrite: true, create: false })
db.exec('PRAGMA busy_timeout = 5000')
db.exec('BEGIN IMMEDIATE')
parentPort.postMessage('locked')
const flags = new Int32Array(workerData.flags)
Atomics.wait(flags, 0, 0)
Atomics.wait(flags, 1, 0, workerData.holdMs)
Atomics.store(flags, 2, 1)
db.exec('COMMIT')
db.close()
parentPort.postMessage('released')
`

export interface WriteLockHolder {
  /** This thread is about to write: the holder lets go `holdMs` from now. */
  aboutToWrite(): void
  /** The holder is past its hold: about to commit, or done. False: the lock is still held. */
  lettingGo(): boolean
  /** Lets go now when it has not yet, and ends the thread. */
  end(): Promise<void>
}

/** Resolves once the other thread holds `file`'s write lock. */
export async function holdWriteLock(file: string, holdMs: number): Promise<WriteLockHolder> {
  const shared = new SharedArrayBuffer(12)
  const flags = new Int32Array(shared)
  const worker = new Worker(LOCK_HOLDER, { eval: true, workerData: { file, flags: shared, holdMs } })
  let locked!: () => void
  let released!: () => void
  const isLocked = new Promise<void>((resolve) => { locked = resolve })
  const isReleased = new Promise<void>((resolve) => { released = resolve })
  const failed = new Promise<never>((_, reject) => { worker.once('error', reject) })
  // A failure after the lock was taken is asked for at end(): never an unhandled rejection meanwhile.
  failed.catch(() => {})
  worker.on('message', (m) => { if (m === 'locked') locked(); if (m === 'released') released() })
  await Promise.race([isLocked, failed])
  const aboutToWrite = (): void => {
    Atomics.store(flags, 0, 1)
    Atomics.notify(flags, 0)
  }
  return {
    aboutToWrite,
    lettingGo: () => Atomics.load(flags, 2) === 1,
    end: async () => {
      aboutToWrite()
      Atomics.store(flags, 1, 1)
      Atomics.notify(flags, 1)
      await Promise.race([isReleased, failed])
      await worker.terminate()
    },
  }
}
