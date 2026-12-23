/**
 * The pad that keeps a large row at its size (sqlite-row-pad.ts): the size it computes is the size
 * SQLite stores, and a small change of a long row writes the pages it changed.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Database, { type Database as Db } from '../../src/lib/sqlite.js'
import { ROW_PAD, addRowPadColumn, blobSerial, rowBytes, rowChanges, rowPadFor, serialOf, setClauseOf } from '../../src/lib/sqlite-row-pad.js'
import { walCost, walReset } from '../helpers/wal-cost.js'

let dir: string
let db: Db
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'row-pad-'))
  db = new Database(path.join(dir, 't.sqlite'))
  db.pragma('journal_mode = WAL')
  db.exec('CREATE TABLE t (id TEXT PRIMARY KEY, a TEXT, n INTEGER, r REAL, note TEXT, b BLOB, tail TEXT); CREATE INDEX t_a ON t(a)')
})
afterEach(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }) })

const stored = (id: string) => db.prepare('SELECT * FROM t WHERE id = ?').get(id) as Record<string, unknown>
const put = (id: string, next: Record<string, unknown>) => {
  const changes = rowChanges(stored(id), next)
  if (changes) db.prepare(`UPDATE t SET ${setClauseOf(changes)} WHERE id = @id`).run({ ...changes, id })
  return changes
}

describe('a row\'s size', () => {
  it('is what SQLite stores, for every kind and width of value', () => {
    const texts = ['', 'x', 'y'.repeat(57), 'y'.repeat(58), '\u4efb\u52a1'.repeat(20), 'z'.repeat(8_185), 'z'.repeat(8_186), 'z'.repeat(70_000)]
    const ints = [null, 0, 1, 2, -1, 127, 128, -128, -129, 32_767, 32_768, 8_388_607, 8_388_608, 2 ** 31 - 1, 2 ** 31, 2 ** 47 - 1, 2 ** 47, -(2 ** 47), 1_766_000_000_000]
    for (let i = 0; i < Math.max(texts.length, ints.length); i++) {
      const row = [`k${i}`, texts[i % texts.length], ints[i % ints.length], i % 3 ? i + 0.5 : null, texts[(i * 3) % texts.length], i % 2 ? Buffer.alloc(i * 40) : null, null]
      db.exec('DELETE FROM t')
      db.prepare('INSERT INTO t VALUES (?, ?, ?, ?, ?, ?, ?)').run(...row as never[])
      // The payload bytes of the table's one row, its overflow pages included.
      const { bytes } = db.prepare(`SELECT sum(payload) AS bytes FROM dbstat WHERE name = 't'`).get() as { bytes: number }
      expect(rowBytes(row.map(serialOf)), JSON.stringify(row).slice(0, 80)).toBe(bytes)
    }
  })

  it('the pad makes a changed row the size it was, and starts again when it cannot', () => {
    for (const note of [3_000, 8_100, 40_000, 200_000]) {
      const own = [serialOf('k'), serialOf('n'.repeat(note))]
      // A row with no pad gets a headroom the first time it grows.
      const was = [...own, blobSerial(rowPadFor([serialOf('k'), serialOf('n'.repeat(note - 1)), 0], own))]
      for (const grown of [0, 1, 50, 100, 120, 130]) {
        const next = [serialOf('k'), serialOf('n'.repeat(note + grown))]
        expect(rowBytes([...next, blobSerial(rowPadFor(was, next))]), `${note} + ${grown}`).toBe(rowBytes(was))
      }
      const far = [serialOf('k'), serialOf('n'.repeat(note + 20_000))]
      expect(rowBytes([...far, blobSerial(rowPadFor(was, far))])).toBeGreaterThan(rowBytes(far))
    }
    // A row that fits a page has none.
    expect(rowPadFor([serialOf('k'), 0], [serialOf('kk')])).toBe(0)
  })
})

describe('a write of a long row', () => {
  it('writes the pages it changed, leaves the indexes of the other columns alone, and keeps every value', () => {
    addRowPadColumn(db, 't')
    addRowPadColumn(db, 't')
    const note = 'a line of the note. '.repeat(5_000)
    db.prepare('INSERT INTO t (id, a, note, tail) VALUES (?, ?, ?, ?)').run('k', 'name', note, 'state 0')
    put('k', { tail: 'state 10' })
    walReset(db)
    const N = 30
    for (let i = 0; i < N; i++) put('k', { a: 'name', note, tail: `state ${'x'.repeat(i % 7)}` })
    // The leaf and the page of the row's end. Without the pad: 26 pages a write.
    expect(walCost(db).frames).toBeLessThanOrEqual(N * 2)

    let grown = note
    for (let i = 0; i < N; i++) { grown += `line ${i}\n`; put('k', { note: grown }) }
    expect(walCost(db).frames).toBeLessThanOrEqual(N * 4)
    expect(stored('k')).toMatchObject({ a: 'name', note: grown, tail: `state ${'x'.repeat((N - 1) % 7)}` })
    expect(put('k', { a: 'name', note: grown })).toBeNull()
  })

  it('two processes that open the file for the first time at once both get the column', () => {
    const other = new Database(path.join(dir, 't.sqlite'))
    try {
      // The other one's ALTER lands between this one's look and its own.
      const raced = { prepare: (sql: string) => db.prepare(sql), exec: (sql: string) => { addRowPadColumn(other, 't'); return db.exec(sql) } } as unknown as Db
      expect(() => addRowPadColumn(raced, 't')).not.toThrow()
      db.prepare('INSERT INTO t (id) VALUES (?)').run('k')
      expect(stored('k')).toHaveProperty(ROW_PAD, null)
    } finally { other.close() }
    // Any other failure still says so.
    const broken = { prepare: (sql: string) => db.prepare(sql), exec: () => { throw new Error('disk I/O error') } } as unknown as Db
    db.exec('CREATE TABLE u (id TEXT)')
    expect(() => addRowPadColumn(broken, 'u')).toThrow('disk I/O error')
  })

  it('a table without the column is written as before, and an older build\'s write leaves the zeros', () => {
    db.prepare('INSERT INTO t (id, note) VALUES (?, ?)').run('k', 'n'.repeat(9_000))
    expect(put('k', { tail: 'x' })).toEqual({ tail: 'x' })
    addRowPadColumn(db, 't')
    put('k', { tail: 'xy' })
    const pad = (stored('k')[ROW_PAD] as Buffer).length
    expect(pad).toBeGreaterThan(0)
    db.prepare('UPDATE t SET note = ? WHERE id = ?').run('m'.repeat(12_000), 'k')
    expect((stored('k')[ROW_PAD] as Buffer).length).toBe(pad)
    put('k', { tail: 'xyz' })
    expect(stored('k')).toMatchObject({ note: 'm'.repeat(12_000), tail: 'xyz' })
  })
})
