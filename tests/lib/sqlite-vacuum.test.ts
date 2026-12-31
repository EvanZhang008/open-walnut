/**
 * vacuumOffThread (src/lib/sqlite-vacuum.ts): the file and its log hold every row and none of the text
 * the database let go of, readers read on, and a write refused meanwhile goes in when it ends.
 * Temp databases of the test's own, made-up text only.
 */
import { afterEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Database, { isSqliteBusy } from '../../src/lib/sqlite.js'
import { churned, DROPPED } from '../helpers/churned-db.js'
import { vacuumOffThread, vacuumRunning } from '../../src/lib/sqlite-vacuum.js'

const dirs: string[] = []
afterEach(() => { for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true }) })
const tempFile = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'vacuum-')); dirs.push(d); return path.join(d, 'index.sqlite') }
const holds = (file: string) => fs.existsSync(file) && fs.readFileSync(file).includes(DROPPED)

describe('vacuumOffThread', () => {
  it('leaves no dropped word in the file or its log, and every row, on a database that stays open', async () => {
    for (let seed = 1; seed <= 6; seed++) {
      const file = tempFile()
      const db = churned(file, seed)
      expect(holds(file) || holds(`${file}-wal`), `seed ${seed}: SQLite kept the word`).toBe(true)
      db.exec(`INSERT INTO t(t) VALUES('optimize')`)
      const rows = db.prepare('SELECT rowid AS r, * FROM d ORDER BY id').all()
      const plain = `SELECT rowid FROM t WHERE t MATCH 'plain' ORDER BY rowid`
      const found = db.prepare(plain).all()
      expect(await vacuumOffThread(file)).toBe(true)
      expect(holds(file) || holds(`${file}-wal`), `seed ${seed}`).toBe(false)
      expect(db.prepare('SELECT rowid AS r, * FROM d ORDER BY id').all()).toEqual(rows)
      expect(db.prepare(plain).all()).toEqual(found)
      expect(db.pragma('integrity_check', { simple: true })).toBe('ok')
      db.close()
    }
  })

  it('a write refused while it runs goes in once vacuumRunning settles, and a reader reads on', async () => {
    const file = tempFile()
    const db = churned(file, 7)
    db.pragma('busy_timeout = 0')
    const count = db.prepare('SELECT count(*) AS n FROM d').get() as { n: number }
    const work = vacuumOffThread(file)
    const held = vacuumRunning(file)
    expect(held).not.toBeNull()
    await expect(vacuumOffThread(file)).rejects.toThrow(/already/)
    expect(db.prepare('SELECT count(*) AS n FROM d').get()).toEqual(count)
    await held
    db.prepare('INSERT INTO d VALUES (?, ?, ?)').run(90_000, 'late', 'written after')
    expect(await work).toBe(true)
    expect(vacuumRunning(file)).toBeNull()
    expect(db.prepare('SELECT count(*) AS n FROM d').get()).toEqual({ n: count.n + 1 })
    db.close()
  })

  it('empties the log once a reader that held it ends, and holds no writer up meanwhile', async () => {
    const file = tempFile()
    const db = churned(file, 9)
    db.pragma('busy_timeout = 0')
    const reader = new Database(file, { readonly: true })
    reader.exec('BEGIN')
    reader.prepare('SELECT count(*) FROM d').get()
    const work = vacuumOffThread(file)
    await vacuumRunning(file)
    let ended = false
    void work.then(() => { ended = true })
    db.prepare('INSERT INTO d VALUES (?, ?, ?)').run(90_001, 'late', 'written while the reader reads')
    expect(ended).toBe(false)
    reader.exec('COMMIT')
    reader.close()
    expect(await work).toBe(true)
    expect(holds(`${file}-wal`)).toBe(false)
    expect(db.prepare('SELECT count(*) AS n FROM d WHERE id = 90001').get()).toEqual({ n: 1 })
    db.close()
  })

  it('fails with the database as it was while another connection writes', async () => {
    const file = tempFile()
    const db = churned(file, 8)
    db.exec('BEGIN IMMEDIATE')
    const failed = await vacuumOffThread(file, undefined, { busyTimeout: 0 }).then(() => null, (err: unknown) => err)
    expect(isSqliteBusy(failed) || /locked/.test(String(failed))).toBe(true)
    expect(vacuumRunning(file)).toBeNull()
    db.exec('COMMIT')
    expect(db.pragma('integrity_check', { simple: true })).toBe('ok')
    db.close()
  })
})
