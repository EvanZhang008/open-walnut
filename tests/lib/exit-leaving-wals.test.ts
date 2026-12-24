/**
 * A restart copies no database (src/lib/exit-leaving-wals.ts). 2026-12-24: each stop of the Mac's server
 * wrote 116 to 154 MB in half a second, about a hundred times a day, because the end of a bun process
 * closes every database and the last close copies the whole WAL into the file.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const EXIT = path.join(repoRoot, 'src/lib/exit-leaving-wals.ts')
const bun = process.versions.bun ? process.execPath : 'bun'

let dir: string
let file: string
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'exit-wals-')); file = path.join(dir, 't.sqlite') })
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

/** A process that commits 200 rows more, then ends as `how` says; what it printed, its code, the WAL it left. */
function run(how: string): { code: number | null; out: string; wal: number } {
  const script = path.join(dir, 'child.ts')
  fs.writeFileSync(script, `
import Database from ${JSON.stringify(path.join(repoRoot, 'src/lib/sqlite.ts'))}
import { exitLeavingWals } from ${JSON.stringify(EXIT)}
const db = new Database(${JSON.stringify(file)})
db.exec('pragma journal_mode=wal; pragma synchronous=normal; pragma wal_autocheckpoint=0; create table if not exists t(id integer primary key, v text)')
const add = db.prepare('insert into t(v) values (?)')
for (let i = 0; i < 200; i++) add.run('x'.repeat(900))
process.once('exit', (code) => { require('node:fs').writeSync(1, 'first ' + code + ';') })
${how.includes('throws') ? "process.once('exit', () => { throw new Error('a listener') })" : ''}
process.on('exit', (code) => { require('node:fs').writeSync(1, 'last ' + code + ';') })
setTimeout(() => {}, 60_000)
${how.includes('unsynced') ? "require('node:fs').fsyncSync = () => { throw Object.assign(new Error('EIO'), { code: 'EIO' }) }" : ''}
${how.startsWith('plain') ? 'process.exit(75)' : 'exitLeavingWals(75, { always: true })'}
`)
  const r = spawnSync(bun, [script], { encoding: 'utf8', timeout: 30_000 })
  return { code: r.status, out: r.stdout, wal: fs.existsSync(`${file}-wal`) ? fs.statSync(`${file}-wal`).size : 0 }
}
const rows = () => execFileSync(bun, ['-e', `const { Database } = require('bun:sqlite'); const d = new Database(${JSON.stringify(file)}); console.log(d.query('select count(*) n from t').get().n, d.query('pragma integrity_check').get().integrity_check)`], { encoding: 'utf8' }).trim()

describe('exitLeavingWals', () => {
  it('ends with the code after every exit listener, the WAL left as it is and every commit in it', () => {
    const first = run('left')
    expect(first).toMatchObject({ code: 75, out: 'first 75;last 75;' })
    expect(first.wal).toBeGreaterThan(200 * 900)
    // The next process begins on that WAL and leaves it again: nothing was copied, nothing lost.
    const second = run('left')
    expect(second.wal).toBeGreaterThan(first.wal)
    expect(fs.statSync(file).size).toBeLessThan(200 * 900)
    expect(rows()).toBe('400 ok')
  })

  it('a store closed during a restart leaves its WAL too, and one closed in a plain stop does not', () => {
    const end = (leave: boolean) => {
      fs.writeFileSync(path.join(dir, 'store.ts'), `
import Database, { leaveWalDatabasesOpen, sqliteHasOpen, walFilesOpen } from ${JSON.stringify(path.join(repoRoot, 'src/lib/sqlite.ts'))}
import { exitLeavingWals } from ${JSON.stringify(EXIT)}
const db = new Database(${JSON.stringify(file)})
db.pragma('journal_mode = WAL'); db.pragma('wal_autocheckpoint = 0')
db.exec('create table if not exists t(id integer primary key, v text)')
const add = db.prepare('insert into t(v) values (?)')
for (let i = 0; i < 200; i++) add.run('x'.repeat(900))
leaveWalDatabasesOpen(() => ${leave})
db.close()
if (db.open) throw new Error('still open')
// SQLite's locks on it stand until the end, so a plain read of the file must still be refused, and its WAL synced.
if (sqliteHasOpen(${JSON.stringify(file)}) !== ${leave}) throw new Error('lock registry')
if (walFilesOpen().length !== (${leave} ? 1 : 0)) throw new Error('wal files')
globalThis.Bun?.gc?.(true)
exitLeavingWals(0, { always: true })
`)
      const r = spawnSync(bun, [path.join(dir, 'store.ts')], { encoding: 'utf8', timeout: 30_000 })
      expect(r.stderr).toBe('')
      expect(r.status).toBe(0)
      return fs.existsSync(`${file}-wal`) ? fs.statSync(`${file}-wal`).size : 0
    }
    expect(end(true)).toBeGreaterThan(200 * 900)
    expect(end(false)).toBe(0)
    expect(rows()).toBe('400 ok')
  })

  it('an ordinary end copies it, which is what a restart avoids', () => {
    expect(run('plain').wal).toBe(0)
    expect(fs.statSync(file).size).toBeGreaterThan(200 * 900)
    expect(rows()).toBe('200 ok')
  })

  it('closes the databases as an ordinary end does when a WAL cannot be synced', () => {
    const r = run('left unsynced')
    expect(r).toMatchObject({ code: 75, wal: 0, out: 'first 75;last 75;' })
    expect(rows()).toBe('200 ok')
  })

  it('still ends the process when a listener throws', () => {
    const r = run('left throws')
    expect(r.code).not.toBeNull()
    expect(r.out).toContain('first 75;')
    expect(rows()).toBe('200 ok')
  })
})

describe('the server\'s ends and opens', () => {
  const read = (f: string) => fs.readFileSync(path.join(repoRoot, f), 'utf8')

  it('a restart ends through it: the deploy, the handover and the self-update', () => {
    for (const f of ['src/commands/web.ts', 'src/commands/web-restart.ts']) expect(read(f), f).toMatch(/\) exitLeavingWals\((?:exitCode|code)\)\n\s*process\.exit\(/)
    // A quit, a signal and a leader switch close their databases: a home at rest is whole in its files.
    expect(read('src/commands/web.ts')).toContain('if (stopFinished && !forSwitch && serverStopWords()) exitLeavingWals(exitCode)')
  })

  it('no store empties its WAL at its open without asking whether a restart left it', () => {
    const files = execFileSync('git', ['grep', '-lE', "pragma\\('wal_checkpoint\\(TRUNCATE\\)'\\)", '--', 'src'], { cwd: repoRoot, encoding: 'utf8' }).split('\n').filter(Boolean).sort()
    // The last three empty it for their own reason (a table dropped, a value erased), never at each open.
    expect(files).toEqual(['src/core/health/db.ts', 'src/core/health/settings.ts', 'src/core/notes/locked-note-residue.ts', 'src/core/session-db.ts', 'src/core/task-db.ts'])
    for (const f of ['src/core/session-db.ts', 'src/core/task-db.ts']) expect(read(f), f).toMatch(/walLeftAtOpen\([A-Z_]+\)\) \{\n(?:\s*try \{\n)\s*checkpoint = handle\.pragma/)
  })
})
