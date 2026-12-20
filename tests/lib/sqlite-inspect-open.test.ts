/**
 * inspectSqliteOffThread on a WAL database nobody has open, its -wal and -shm absent: the copies the restore drill and the leader
 * switch's self-check read. A Mac rehearsal (6960f5, 2026-12-10) failed its self-check on two such files, "unable to open database
 * file": the inspect was the target job's first SQLite open, so its worker loaded Apple's SQLite, which refuses a read-only open of
 * a WAL database with no -wal (src/lib/sqlite.ts). A read-only connection that may not make its files (readonly_shm=1) gives that
 * answer on any library, the stand-in here for the refusal.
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
  it('red control: a read-only connection that may not make its files refuses the file, the answer the Mac gave', () => {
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
  it('a statement that writes is refused (query_only)', async () => {
    const file = walCopy('usage.sqlite', 1)
    const r = await inspectSqliteOffThread(file, { query: 'DELETE FROM t RETURNING a' })
    expect(r.ok).toBe(true)
    expect(r.rowError).toMatch(/readonly|query_only/i)
    const db = new Database(file, { readonly: true })
    expect(db.query('SELECT COUNT(*) AS n FROM t').get()).toEqual({ n: 1 })
    db.close()
  })
  it('ratchet: only src/lib/sqlite.ts loads bun:sqlite; a worker gets it only through sqliteWorker, after the library is loaded', () => {
    const root = path.resolve(import.meta.dirname, '../../src')
    const files: string[] = []
    const walk = (d: string): void => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (/\.(ts|tsx|js|mjs|cjs)$/.test(e.name)) files.push(p) } }
    walk(root)
    const loads = /require\(\s*['"`]bun:sqlite['"`]\s*\)|from\s+['"]bun:sqlite['"]|import\(\s*['"]bun:sqlite['"]\s*\)/
    const lib = path.join(root, 'lib', 'sqlite.ts')
    expect(files.filter((f) => f !== lib && loads.test(fs.readFileSync(f, 'utf8'))).map((f) => path.relative(root, f))).toEqual([])
    const src = fs.readFileSync(lib, 'utf8')
    expect(src).not.toMatch(/export const WORKER_SQLITE/)
    expect(src).toMatch(/export function sqliteWorker\([^)]*\): Worker \{\n {2}bunSqlite\(\)\n {2}return trackWorker\(label, new Worker\(`\$\{WORKER_SQLITE\}\\n\$\{source\}`/)
    // In sqlite.ts itself, every worker starts through sqliteWorker (its own start is the one new Worker).
    expect(src.split('\n').filter((l) => /new Worker\b/.test(l)).length).toBe(1)
  })
  it('ratchet: the inspect worker never opens read-only (each caller reads a copy nobody has open)', () => {
    const src = fs.readFileSync(path.resolve(import.meta.dirname, '../../src/lib/sqlite.ts'), 'utf8')
    const worker = src.slice(src.indexOf('const INSPECT_WORKER'), src.indexOf('`', src.indexOf('const INSPECT_WORKER') + 40))
    expect(worker).toContain("new Database(workerData.file, { readwrite: true, create: false })")
    expect(worker).toContain("PRAGMA query_only = 1")
    expect(worker).not.toMatch(/readonly:\s*true/)
  })
})
