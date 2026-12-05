/**
 * Reads of a file SQLite may hold locks on go through one kept handle (src/lib/held-file-handle.ts).
 * POSIX drops every fcntl lock a process holds on a file when any of its descriptors of that file
 * closes, whichever thread holds the lock: a fresh open and close per read left the server's
 * databases unlocked, another process truncated a -shm, and the server died of SIGBUS (2026-12-05).
 */
import { afterEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Worker } from 'node:worker_threads'
import Database, { WORKER_SQLITE } from '../../src/lib/sqlite.js'
import { heldPaths, readHeld, releaseStaleHeld } from '../../src/lib/held-file-handle.js'
import { isSqliteFile } from '../../src/core/standby/scan.js'
import { walFramesPending } from '../../src/core/sqlite-wal-checkpoint.js'
import { dbLockHolder, lockProbeAvailable, shmLockHolder } from '../helpers/sqlite-lock-probe.js'

const dirs: string[] = []
afterEach(async () => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true })
  await releaseStaleHeld()
})

function tempDir(): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'held-handle-'))
  dirs.push(d)
  return d
}

/** A worker thread holding a WAL connection to `file` open until told to close it. */
async function workerHolding(file: string): Promise<{ close: () => Promise<void> }> {
  // SQLite loads in this thread first, so the worker's is the same library (src/lib/sqlite.ts).
  new Database(':memory:').close()
  const worker = new Worker(String.raw`
const { parentPort, workerData } = require('node:worker_threads')
${WORKER_SQLITE}
const db = new Database(workerData.file)
db.exec('PRAGMA journal_mode = WAL')
db.exec('CREATE TABLE IF NOT EXISTS t (id INTEGER PRIMARY KEY, body TEXT)')
for (let i = 0; i < 50; i++) db.prepare('INSERT INTO t (body) VALUES (?)').run('x'.repeat(2000))
parentPort.postMessage('ready')
parentPort.on('message', () => { db.close(); parentPort.postMessage('closed') })
`, { eval: true, workerData: { file } })
  await new Promise((resolve, reject) => { worker.once('message', resolve); worker.once('error', reject) })
  return {
    close: async () => {
      const closed = new Promise((resolve) => worker.once('message', resolve))
      worker.postMessage('close')
      await closed
      await worker.terminate()
    },
  }
}

describe('reads through a kept handle', () => {
  it.runIf(lockProbeAvailable())('a database only a worker thread has open keeps its locks through header reads of it and its -shm', async () => {
    const file = path.join(tempDir(), 'store.sqlite')
    const w = await workerHolding(file)
    try {
      expect(dbLockHolder(file)).toBe(process.pid)
      expect(shmLockHolder(file)).toBe(process.pid)
      for (let i = 0; i < 3; i++) {
        expect(await isSqliteFile(file)).toBe(true)
        expect(await walFramesPending(file)).not.toBeNull()
      }
      await releaseStaleHeld()
      expect(dbLockHolder(file)).toBe(process.pid)
      expect(shmLockHolder(file)).toBe(process.pid)
    } finally {
      await w.close()
    }
  })

  it('reads one handle per path however many reads overlap, and a file made again is read anew', async () => {
    const file = path.join(tempDir(), 'a.bin')
    fs.writeFileSync(file, 'first')
    const reads = await Promise.all(Array.from({ length: 8 }, () => readHeld(file, 5)))
    expect(reads.map((b) => b?.toString())).toEqual(Array(8).fill('first'))
    expect(heldPaths().filter((p) => p === file)).toHaveLength(1)
    fs.rmSync(file)
    fs.writeFileSync(file, 'other')
    expect((await readHeld(file, 5))?.toString()).toBe('other')
  })

  it('a file gone is null, and its handle is let go', async () => {
    const file = path.join(tempDir(), 'b.bin')
    fs.writeFileSync(file, 'x')
    expect((await readHeld(file, 1))?.toString()).toBe('x')
    fs.rmSync(file)
    await releaseStaleHeld()
    expect(heldPaths()).not.toContain(file)
    expect(await readHeld(file, 1)).toBeNull()
  })
})
