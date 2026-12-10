/**
 * `dev:ephemeral` must carry today's tasks and sessions. The copy filter skips
 * every SQLite file, so the snapshot used to boot on a months-old tasks.json with
 * no sessions at all, and every "real density" check on it proved nothing. The
 * stores are now copied apart (src/commands/ephemeral-snapshot-stores.ts): written
 * with VACUUM INTO over a read-only connection, or cloned where the volume copies
 * on write. Either way rows still in the WAL ride along, and the live file is
 * never written.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Database, { type Database as DatabaseType } from '../../src/lib/sqlite.js'
import { copyDataSnapshot, snapshotSqliteStores, snapshotStoreDatabases } from '../../src/commands/ephemeral-snapshot.js'

let root: string
let home: string
let dest: string

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-snapshot-stores-'))
  home = path.join(root, 'home')
  dest = path.join(root, 'snapshot')
  fs.mkdirSync(path.join(home, 'tasks'), { recursive: true })
})

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true })
})

/** A live WAL store holding rows that have not been checkpointed yet. */
function liveStore(rel: string, rows: string[]): DatabaseType {
  const db = new Database(path.join(home, rel))
  db.pragma('journal_mode = WAL')
  db.pragma('wal_autocheckpoint = 0')
  db.exec('CREATE TABLE t (id TEXT PRIMARY KEY)')
  const put = db.prepare('INSERT INTO t (id) VALUES (?)')
  for (const r of rows) put.run(r)
  return db
}

function ids(file: string): string[] {
  const db = new Database(file, { readonly: true })
  try { return (db.prepare('SELECT id FROM t ORDER BY id').all() as Array<{ id: string }>).map((r) => r.id) } finally { db.close() }
}

describe('ephemeral snapshot stores', () => {
  it('copies the task and session stores, WAL rows included, while the owner still holds them open', () => {
    const tasks = liveStore(path.join('tasks', 'tasks.sqlite'), ['task-a', 'task-b'])
    const sessions = liveStore('sessions.sqlite', ['sess-1'])
    expect(fs.statSync(path.join(home, 'sessions.sqlite-wal')).size).toBeGreaterThan(0)
    const liveBefore = fs.statSync(path.join(home, 'tasks', 'tasks.sqlite')).mtimeMs

    copyDataSnapshot(home, dest, { clone: false })

    expect(ids(path.join(dest, 'tasks', 'tasks.sqlite'))).toEqual(['task-a', 'task-b'])
    expect(ids(path.join(dest, 'sessions.sqlite'))).toEqual(['sess-1'])
    // One self-contained file each: no WAL or shm sidecar copied beside it.
    expect(fs.existsSync(path.join(dest, 'sessions.sqlite-wal'))).toBe(false)
    // The owner keeps writing to its own file, unaffected.
    tasks.prepare('INSERT INTO t (id) VALUES (?)').run('task-c')
    expect(fs.statSync(path.join(home, 'tasks', 'tasks.sqlite')).mtimeMs).toBe(liveBefore)
    tasks.close()
    sessions.close()
  })

  it('leaves out indexes and private stores, and skips a store that is missing', () => {
    liveStore('search.sqlite', ['x']).close()
    liveStore('notes-index.sqlite', ['x']).close()

    copyDataSnapshot(home, dest, { clone: false })

    expect(fs.existsSync(path.join(dest, 'search.sqlite'))).toBe(false)
    expect(fs.existsSync(path.join(dest, 'notes-index.sqlite'))).toBe(false)
    expect(fs.existsSync(path.join(dest, 'sessions.sqlite'))).toBe(false)
  })

  it('a store that cannot be read is left out, and the rest still copies', () => {
    fs.writeFileSync(path.join(home, 'sessions.sqlite'), 'not a database')
    liveStore(path.join('tasks', 'tasks.sqlite'), ['task-a']).close()
    fs.mkdirSync(dest, { recursive: true })

    const copied = snapshotStoreDatabases(home, dest)

    expect(copied).toEqual([path.join('tasks', 'tasks.sqlite')])
    expect(fs.existsSync(path.join(dest, 'sessions.sqlite'))).toBe(false)
  })

  // 2026-11-21: the snapshot copied only tasks.sqlite and sessions.sqlite, so a data dir with the
  // Threads database (org/threads.sqlite) booted with no threads, and every "on his data" check
  // of the Threads view ran on stale JSON. Every user-data store is found by walking the dir.
  it('copies every user-data store wherever it lives, and no index, private store or backup', () => {
    const stores = [path.join('tasks', 'tasks.sqlite'), 'sessions.sqlite', path.join('org', 'threads.sqlite'),
      path.join('router', 'areas', 'area-1', 'items.sqlite'), 'usage.sqlite', path.join('plugins', 'demo', 'data', 'plugin.sqlite')]
    for (const rel of stores) { fs.mkdirSync(path.dirname(path.join(home, rel)), { recursive: true }); liveStore(rel, [`row-${path.basename(rel)}`]).close() }
    const left = ['search.sqlite', 'notes-index.sqlite', path.join('health', 'health.sqlite'), path.join('places', 'places.sqlite'),
      path.join('cache', 'applied-ops.sqlite'), path.join('tasks', 'tasks.sqlite.20261121.backup.sqlite')]
    for (const rel of left) { fs.mkdirSync(path.dirname(path.join(home, rel)), { recursive: true }); liveStore(rel, ['x']).close() }

    expect(snapshotSqliteStores(home)).toEqual([...stores].sort())
    copyDataSnapshot(home, dest, { clone: false })

    for (const rel of stores) expect(ids(path.join(dest, rel))).toEqual([`row-${path.basename(rel)}`])
    for (const rel of left) expect(fs.existsSync(path.join(dest, rel))).toBe(false)
  })
})

// 2026-12-10: every test server on the maintainer's data wrote its 1.8 GB usage store whole at its
// start (VACUUM INTO), on a volume where the rest of the snapshot was a clone that cost nothing;
// two of them took 10 GB of free disk in an hour. Where the volume copies on write a store in WAL
// mode is cloned; one that cannot be cloned whole is written as before.
describe('ephemeral snapshot stores, on a volume that copies on write', () => {
  /** A clone, as far as its content goes: what the file holds at this instant. */
  const copyNow = (src: string, dst: string) => fs.copyFileSync(src, dst)
  const check = (file: string): unknown => {
    const db = new Database(file, { readonly: true })
    try { return db.pragma('integrity_check', { simple: true }) } finally { db.close() }
  }

  it('clones a live store with the rows still in its WAL, and never writes the live file', () => {
    const tasks = liveStore(path.join('tasks', 'tasks.sqlite'), ['task-a', 'task-b'])
    const live = path.join(home, 'tasks', 'tasks.sqlite')
    const before = { file: fs.statSync(live), wal: fs.statSync(`${live}-wal`) }
    const cloned: string[] = []

    const copied = snapshotStoreDatabases(home, dest, undefined, { clone: true, cloneFile: (src, dst) => { cloned.push(path.basename(src)); copyNow(src, dst) } })

    expect(copied).toEqual([path.join('tasks', 'tasks.sqlite')])
    expect(cloned).toEqual(['tasks.sqlite', 'tasks.sqlite-wal'])
    expect(ids(path.join(dest, 'tasks', 'tasks.sqlite'))).toEqual(['task-a', 'task-b'])
    expect(check(path.join(dest, 'tasks', 'tasks.sqlite'))).toBe('ok')
    const after = { file: fs.statSync(live), wal: fs.statSync(`${live}-wal`) }
    expect([after.file.size, after.file.mtimeMs, after.wal.size, after.wal.mtimeMs]).toEqual([before.file.size, before.file.mtimeMs, before.wal.size, before.wal.mtimeMs])
    // The owner goes on writing its own file; the copy keeps what it held.
    tasks.prepare('INSERT INTO t (id) VALUES (?)').run('task-c')
    expect(ids(path.join(dest, 'tasks', 'tasks.sqlite'))).toEqual(['task-a', 'task-b'])
    tasks.close()
  })

  it('a commit and a checkpoint of the owner between the two clones leave a whole copy', () => {
    const rows = Array.from({ length: 400 }, (_, i) => `row-${String(i).padStart(4, '0')}`)
    const owner = liveStore('sessions.sqlite', rows)
    const live = path.join(home, 'sessions.sqlite')

    snapshotStoreDatabases(home, dest, ['sessions.sqlite'], { clone: true, cloneFile: (src, dst) => {
      copyNow(src, dst)
      if (src !== live) return
      // After the store's file was cloned and before its WAL is: the owner commits, then asks for
      // a checkpoint that would start the WAL again (held back by the snapshot's read).
      owner.prepare('INSERT INTO t (id) VALUES (?)').run('row-late')
      owner.exec("DELETE FROM t WHERE id < 'row-0200'")
      try { owner.pragma('wal_checkpoint(TRUNCATE)') } catch { /* busy: the read holds it */ }
    } })

    const copy = path.join(dest, 'sessions.sqlite')
    expect(check(copy)).toBe('ok')
    // The store as it was at the read, or with the owner's commits whole: never half of one.
    const got = ids(copy)
    expect([rows, [...rows.slice(200), 'row-late'], [...rows, 'row-late'].sort()]).toContainEqual(got)
    owner.close()
  })

  it('a store whose WAL was fully copied in and emptied is cloned with its empty WAL', () => {
    const owner = liveStore('sessions.sqlite', ['sess-1'])
    owner.pragma('wal_checkpoint(TRUNCATE)')
    const cloned: string[] = []
    snapshotStoreDatabases(home, dest, ['sessions.sqlite'], { clone: true, cloneFile: (src, dst) => { cloned.push(path.basename(src)); copyNow(src, dst) } })
    expect(cloned).toEqual(['sessions.sqlite', 'sessions.sqlite-wal'])
    expect(ids(path.join(dest, 'sessions.sqlite'))).toEqual(['sess-1'])
    owner.close()
  })

  it('a WAL the owner started again between the two clones: the store is written, with the owner\'s commit', () => {
    const owner = liveStore('sessions.sqlite', ['sess-1'])
    owner.pragma('wal_checkpoint(TRUNCATE)')
    const live = path.join(home, 'sessions.sqlite')
    snapshotStoreDatabases(home, dest, ['sessions.sqlite'], { clone: true, cloneFile: (src, dst) => {
      copyNow(src, dst)
      // The read found the WAL empty; the owner's next commit starts it again, with another header.
      if (src === live) owner.prepare('INSERT INTO t (id) VALUES (?)').run('sess-late')
    } })
    expect(ids(path.join(dest, 'sessions.sqlite'))).toEqual(['sess-1', 'sess-late'])
    expect(fs.existsSync(path.join(dest, 'sessions.sqlite-wal'))).toBe(false)
    owner.close()
  })

  it('an owner that closed its store between the two clones (its WAL copied in and gone): the store is written', () => {
    const owner = liveStore('sessions.sqlite', ['sess-1', 'sess-2'])
    const live = path.join(home, 'sessions.sqlite')
    snapshotStoreDatabases(home, dest, ['sessions.sqlite'], { clone: true, cloneFile: (src, dst) => {
      // As on Linux, where cloning the file drops this process's lock on it: the WAL is gone before its clone.
      if (src.endsWith('-wal')) { fs.rmSync(src); throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' }) }
      copyNow(src, dst)
      if (src === live) owner.pragma('wal_checkpoint(PASSIVE)')
    } })
    expect(check(path.join(dest, 'sessions.sqlite'))).toBe('ok')
    expect(fs.existsSync(path.join(dest, 'sessions.sqlite-wal'))).toBe(false)
    owner.close()
  })

  it('a store with a rollback journal is written, never cloned: only a file lock guards it from its writer', () => {
    const db = new Database(path.join(home, 'usage.sqlite'))
    db.exec('CREATE TABLE t (id TEXT PRIMARY KEY)')
    db.prepare('INSERT INTO t (id) VALUES (?)').run('u-1')
    const cloned: string[] = []
    snapshotStoreDatabases(home, dest, ['usage.sqlite'], { clone: true, cloneFile: (src, dst) => { cloned.push(path.basename(src)); copyNow(src, dst) } })
    expect(cloned).toEqual([])
    expect(ids(path.join(dest, 'usage.sqlite'))).toEqual(['u-1'])
    db.close()
  })

  it('a store that will not clone is written instead, with no half clone left beside it', () => {
    liveStore('sessions.sqlite', ['sess-1']).close()
    const owner = liveStore(path.join('tasks', 'tasks.sqlite'), ['task-a'])
    const copied = snapshotStoreDatabases(home, dest, undefined, { clone: true, cloneFile: (src, dst) => {
      if (src.endsWith('-wal')) throw new Error('this volume cannot clone')
      copyNow(src, dst)
    } })
    expect(copied).toEqual(['sessions.sqlite', path.join('tasks', 'tasks.sqlite')])
    expect(ids(path.join(dest, 'tasks', 'tasks.sqlite'))).toEqual(['task-a'])
    expect(fs.existsSync(path.join(dest, 'tasks', 'tasks.sqlite-wal'))).toBe(false)
    owner.close()
  })

  it('a clone that does not open is thrown away and the store is written', () => {
    const owner = liveStore('sessions.sqlite', ['sess-1'])
    snapshotStoreDatabases(home, dest, ['sessions.sqlite'], { clone: true, cloneFile: (src, dst) => {
      if (src.endsWith('-wal')) copyNow(src, dst); else fs.writeFileSync(dst, 'not a database')
    } })
    expect(ids(path.join(dest, 'sessions.sqlite'))).toEqual(['sess-1'])
    owner.close()
  })

  it('the indexes stay out of a cloned snapshot too: their rows name files of the live data dir', () => {
    liveStore('search.sqlite', ['x']).close()
    liveStore('notes-index.sqlite', ['x']).close()
    fs.mkdirSync(path.join(home, 'cache'))
    liveStore(path.join('cache', 'thread-search.sqlite'), ['x']).close()
    const owner = liveStore('sessions.sqlite', ['sess-1'])
    const copied = snapshotStoreDatabases(home, dest, undefined, { clone: true, cloneFile: copyNow })
    expect(copied).toEqual(['sessions.sqlite'])
    for (const rel of ['search.sqlite', 'notes-index.sqlite', path.join('cache', 'thread-search.sqlite')]) expect(fs.existsSync(path.join(dest, rel))).toBe(false)
    owner.close()
  })
})
