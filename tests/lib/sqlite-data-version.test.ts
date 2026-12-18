/**
 * PRAGMA data_version, as the Threads store's boot read relies on it (src/core/org/threads-sync.ts
 * otherConnectionWrote): read on one connection, the number moves when another connection
 * committed since it was last read there, in this process or another, and for nothing else this
 * process does to the file:
 *
 *  - not for a commit of the connection's own;
 *  - not for a read-only connection that opens, reads in a transaction and closes (the boot read's
 *    worker thread, a second reader);
 *  - not for a PASSIVE checkpoint by another connection (the off-loop checkpointer,
 *    src/core/sqlite-wal-checkpoint.ts), nor for the connection's own write after it, which starts
 *    the WAL again.
 *
 * Were the first to fail, a node the boot read kept could stand in for rows another process wrote
 * later. Were one of the others to fail, a server's own work would make the store let go of every
 * node the read kept, and each would load in place on the loop again.
 *
 * A TRUNCATE checkpoint by another connection is reported, not judged: it starts the WAL again
 * itself, which a reader takes for a change. Nothing checkpoints the Threads database that way.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Database as Raw } from 'bun:sqlite'
import Database from '../../src/lib/sqlite.js'

let dir: string
let file: string
let main: InstanceType<typeof Database>
const version = (): number => main.pragma('data_version', { simple: true }) as number
const add = (rows = 20): void => {
  const insert = main.prepare('INSERT INTO t (body) VALUES (?)')
  main.transaction(() => { for (let i = 0; i < rows; i++) insert.run('a row of the east field') })()
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'data-version-'))
  file = path.join(dir, 'store.sqlite')
  // Opened as the Threads database is (src/core/org/threads-db.ts).
  main = new Database(file)
  main.pragma('journal_mode = WAL')
  main.pragma('busy_timeout = 5000')
  main.pragma('synchronous = NORMAL')
  main.exec('CREATE TABLE t (id INTEGER PRIMARY KEY, body TEXT)')
  add(200)
})
afterEach(() => {
  main.close()
  fs.rmSync(dir, { recursive: true, force: true })
})

describe('PRAGMA data_version on one connection', () => {
  it('moves when another connection committed, at the next read of it, and stays until the next such commit', () => {
    const before = version()
    const other = new Raw(file, { readwrite: true, create: false })
    try {
      other.exec('PRAGMA busy_timeout = 5000')
      other.query('INSERT INTO t (body) VALUES (?)').run('a row another process wrote')
      const after = version()
      expect(after).not.toBe(before)
      expect(version()).toBe(after)
      // Inside a transaction of this connection that began after the commit: seen as well.
      other.query('INSERT INTO t (body) VALUES (?)').run('and one more')
      const inside = main.transaction(() => version())()
      expect(inside).not.toBe(after)
    } finally {
      other.close()
    }
  })

  it('stays for a commit of its own', () => {
    const before = version()
    add()
    main.exec('CREATE TABLE u (id INTEGER PRIMARY KEY)')
    add()
    expect(version()).toBe(before)
    expect(main.transaction(() => { add(1); return version() })()).toBe(before)
  })

  it('stays for a read-only connection that opens, reads in a transaction and closes', () => {
    const before = version()
    const reader = new Raw(file, { readonly: true, create: false })
    reader.exec('BEGIN')
    expect((reader.query('SELECT count(*) AS n FROM t').get() as { n: number }).n).toBe(200)
    add()
    expect(version()).toBe(before)
    reader.exec('COMMIT')
    reader.close()
    add()
    expect(version()).toBe(before)
  })

  it('stays for a PASSIVE checkpoint by another connection, and for its own write after it', () => {
    add(400)
    const before = version()
    const checkpointer = new Raw(file, { readwrite: true, create: false })
    try {
      checkpointer.exec('PRAGMA busy_timeout = 0')
      const done = checkpointer.query('PRAGMA wal_checkpoint(PASSIVE)').get() as { busy: number; log: number; checkpointed: number }
      // The whole WAL went into the database file: this connection's next write starts the WAL again.
      expect(done.busy).toBe(0)
      expect(done.log).toBeGreaterThan(0)
      expect(done.checkpointed).toBe(done.log)
    } finally {
      checkpointer.close()
    }
    expect(version()).toBe(before)
    add()
    expect(version()).toBe(before)

    // Reported: a TRUNCATE by another connection.
    const truncater = new Raw(file, { readwrite: true, create: false })
    try {
      truncater.exec('PRAGMA busy_timeout = 0')
      const done = truncater.query('PRAGMA wal_checkpoint(TRUNCATE)').get() as { busy: number }
      console.log(`[data_version] a TRUNCATE checkpoint by another connection (busy ${done.busy}) moved it: ${version() !== before}`)
    } finally {
      truncater.close()
    }
  })
})
