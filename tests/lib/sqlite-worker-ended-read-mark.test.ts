/**
 * A worker thread ended while its SQLite connection holds a read leaves no read mark behind: the
 * mark goes when the thread ends, and the WAL of the file can be reset again.
 *
 * Why it is held: every read off the loop thread ends its worker at a deadline
 * (src/lib/sqlite-read-worker.ts readOffThread: the Threads store's boot read, the task and session
 * stores' boot loads). A worker ended inside its read never reaches its own close. Were its read
 * mark left behind, no checkpoint could reset the WAL until the process exits, and the file would
 * grow for the life of the server.
 *
 * Measured 2026-12-17 (bun 1.4.4 on Linux, a probe of four cases): the mark was gone 6 ms after
 * terminate() for a worker between two statements. A worker inside one statement is not cut short:
 * it ended when the statement returned (37 s in the probe), holding its mark until then as any
 * reader does, and left none after. A runtime that keeps the mark of an ended worker fails here.
 *
 * This test runs where Walnut's tests run (Linux). The same two cases as a standalone probe on
 * macOS, 2026-12-18 (bun 1.4.4 on Apple silicon, with the system SQLite and with the library the
 * server loads): the same. No mark was left; it was gone 22 to 23 ms after terminate() for a
 * worker running JS; and a worker inside one statement was not cut short there either: with a
 * statement long enough to tell, its thread ended 4,830 ms after terminate(), when the statement
 * returned, and the mark was gone 7 ms later. The compiled server's own runtime was not measured.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Database } from 'bun:sqlite'
import { sqliteWorker } from '../../src/lib/sqlite.js'

/** Opens its read (one snapshot, as readOffThread's worker), says so, and never closes: it runs JS until it is ended. */
const HOLDS_A_READ = String.raw`
const { parentPort, workerData } = require('node:worker_threads')
const db = new Database(workerData.file, { readonly: true, create: false })
db.exec('BEGIN')
const rows = db.query('SELECT count(*) AS n FROM t').get().n
parentPort.postMessage({ holding: true, rows })
for (;;) {}
`

let dir: string
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'worker-ended-read-')) })
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }) })

describe('a worker thread ended with a read open', () => {
  it('holds the WAL while it lives, and leaves no read mark once it has ended: the WAL resets', async () => {
    const file = path.join(dir, 'ended.sqlite')
    const main = new Database(file)
    try {
      // The writer, as a server's connection: WAL, and no checkpoint but the ones asked for here, each with no wait.
      main.exec('PRAGMA journal_mode = wal; PRAGMA wal_autocheckpoint = 0; PRAGMA busy_timeout = 0; CREATE TABLE t (id INTEGER PRIMARY KEY, body TEXT)')
      const insert = main.query('INSERT INTO t (body) VALUES (?)')
      const add = (rows: number): void => { main.transaction(() => { for (let i = 0; i < rows; i++) insert.run('a row of the east field') })() }
      const reset = (): { busy: number; walBytes: number } => {
        const r = main.query('PRAGMA wal_checkpoint(TRUNCATE)').get() as { busy: number }
        return { busy: r.busy, walBytes: fs.statSync(`${file}-wal`, { throwIfNoEntry: false })?.size ?? 0 }
      }
      add(200)
      expect(reset()).toEqual({ busy: 0, walBytes: 0 })
      // The reader's snapshot is taken with frames in the WAL, as a running server's is.
      add(20)

      const worker = sqliteWorker('test-holds-a-read', HOLDS_A_READ, { workerData: { file } })
      const exited = new Promise<void>((resolve) => { worker.once('exit', () => resolve()) })
      const said = await new Promise<{ holding?: boolean; rows?: number }>((resolve, reject) => {
        worker.once('message', resolve)
        worker.once('error', reject)
      })
      expect(said).toEqual({ holding: true, rows: 220 })
      add(50)
      // Red control: while the worker holds its read, the WAL cannot be reset, and keeps its frames.
      const held = reset()
      expect(held.busy).toBe(1)
      expect(held.walBytes).toBeGreaterThan(0)

      await worker.terminate()
      await exited
      add(50)
      expect(reset()).toEqual({ busy: 0, walBytes: 0 })
    } finally {
      main.close()
    }
  })
})
