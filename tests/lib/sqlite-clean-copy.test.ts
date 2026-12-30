/**
 * writeCleanCopy (src/lib/sqlite-clean-copy.ts): the copy holds every row and none of the text the
 * database let go of, wherever SQLite kept it, and the database itself is never locked or written.
 * Temp databases of the test's own, made-up text only.
 */
import { afterEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Database from '../../src/lib/sqlite.js'
import { churned, DROPPED } from '../helpers/churned-db.js'
import { cleanCopyMiddle, writeCleanCopy } from '../../src/lib/sqlite-clean-copy.js'

const dirs: string[] = []
afterEach(() => { for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true }) })
const tempDir = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'clean-copy-')); dirs.push(d); return d }
const holds = (file: string) => fs.existsSync(file) && fs.readFileSync(file).includes(DROPPED)

describe('writeCleanCopy', () => {
  it('leaves no dropped word in the copy and every row that stays, and leaves the database as it was', async () => {
    for (let seed = 1; seed <= 6; seed++) {
      const dir = tempDir()
      const file = path.join(dir, 'index.sqlite')
      const dest = path.join(dir, 'index.sqlite.clean')
      const db = churned(file, seed)
      expect(holds(file) || holds(`${file}-wal`), `seed ${seed}: SQLite kept the word`).toBe(true)
      // What a stopped process left in the way is written over.
      fs.writeFileSync(dest, 'left over')
      fs.writeFileSync(cleanCopyMiddle(dest), 'left over')
      await writeCleanCopy(file, dest, ['t'])
      expect(fs.readdirSync(dir).filter((f) => f.includes('.clean'))).toEqual(['index.sqlite.clean'])
      expect(fs.statSync(dest).mode & 0o777).toBe(0o600)
      expect(holds(dest), `seed ${seed}: the copy`).toBe(false)
      const copy = new Database(dest)
      expect(copy.pragma('integrity_check', { simple: true })).toBe('ok')
      expect(copy.prepare('SELECT * FROM d ORDER BY id').all()).toEqual(db.prepare('SELECT * FROM d ORDER BY id').all())
      const plain = `SELECT rowid FROM t WHERE t MATCH 'plain' ORDER BY rowid`
      expect(copy.prepare(plain).all()).toEqual(db.prepare(plain).all())
      copy.close()
      db.close()
    }
  })

  it('waits for no writer and holds none up: another connection keeps the write lock throughout', async () => {
    const dir = tempDir()
    const file = path.join(dir, 'index.sqlite')
    const db = churned(file, 7)
    db.exec('BEGIN IMMEDIATE')
    db.prepare('INSERT INTO d VALUES (?, ?, ?)').run(90_000, 'late', 'not committed yet')
    await writeCleanCopy(file, path.join(dir, 'out'), ['t'], 0)
    db.exec('COMMIT')
    const copy = new Database(path.join(dir, 'out'))
    expect(copy.prepare('SELECT count(*) AS n FROM d WHERE id = 90000').get()).toEqual({ n: 0 })
    copy.close()
    db.close()
  })

  it('a failure throws and leaves no file', async () => {
    const dir = tempDir()
    const file = path.join(dir, 'index.sqlite')
    churned(file, 8).close()
    await expect(writeCleanCopy(file, path.join(dir, 'out'), ['no_such_table'])).rejects.toThrow(/no_such_table/)
    expect(fs.readdirSync(dir).filter((f) => f.startsWith('out'))).toEqual([])
  })
})
