/**
 * inspectSqliteOffThread on a WAL database nobody has open, its -wal and -shm absent: the copies the restore drill and the leader
 * switch's self-check read. A Mac rehearsal (6960f5, 2026-12-10) failed its self-check on two such files: macOS's system SQLite would
 * not let a read-only connection make the -shm ("unable to open database file"). SQLite gives a read-only connection with
 * readonly_shm=1 that same answer anywhere, so that is how this machine stands in for the Mac.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Database } from 'bun:sqlite'
import { inspectSqliteOffThread } from '../../src/lib/sqlite.js'

let dir: string
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inspect-open-')) })
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }) })

/** A WAL database of `n` rows, closed, so its -wal and -shm are gone (a copy nobody has open). */
function walCopy(name: string, n: number): string {
  const file = path.join(dir, name)
  const db = new Database(file)
  db.exec('PRAGMA journal_mode = wal; CREATE TABLE t (a INTEGER)')
  for (let i = 0; i < n; i++) db.query('INSERT INTO t VALUES (?)').run(i)
  db.close()
  return file
}

describe('inspectSqliteOffThread on a WAL copy with no -wal or -shm', () => {
  it('red control: a read-only connection that may not make the -shm refuses the file, as macOS did', () => {
    const file = walCopy('usage.sqlite', 3)
    expect(fs.existsSync(`${file}-shm`)).toBe(false)
    expect(() => new Database(`file:${file}?readonly_shm=1`, { readonly: true })).toThrow(/unable to open database file/)
  })
  it('reads it whole, and leaves the file as it was, with no -wal or -shm behind', async () => {
    const file = walCopy('usage.sqlite', 3)
    const before = fs.readFileSync(file)
    const r = await inspectSqliteOffThread(file)
    expect(r).toMatchObject({ ok: true, tables: 1, rows: 3, tableRows: { t: 3 } })
    expect(fs.readFileSync(file).equals(before)).toBe(true)
    expect(fs.existsSync(`${file}-wal`)).toBe(false)
    expect(fs.existsSync(`${file}-shm`)).toBe(false)
  })
  it('a file that is not there is not made', async () => {
    const file = path.join(dir, 'missing.sqlite')
    const r = await inspectSqliteOffThread(file)
    expect(r.ok).toBe(false)
    expect(fs.existsSync(file)).toBe(false)
  })
  it('ratchet: the inspect worker never opens read-only (each caller reads a copy nobody has open)', () => {
    const src = fs.readFileSync(path.resolve(import.meta.dirname, '../../src/lib/sqlite.ts'), 'utf8')
    const worker = src.slice(src.indexOf('const INSPECT_WORKER'), src.indexOf('`', src.indexOf('const INSPECT_WORKER') + 40))
    expect(worker).toContain("new Database(workerData.file, { readwrite: true, create: false })")
    expect(worker).not.toMatch(/readonly:\s*true/)
  })
})
