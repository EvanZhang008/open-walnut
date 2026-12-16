/**
 * One compiled statement per connection and SQL text (src/lib/sqlite-prepared.ts): the same text
 * gives the same statement, a plucked one is its own, and another connection compiles its own.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Database from '../../src/lib/sqlite.js'
import { prepared } from '../../src/lib/sqlite-prepared.js'

describe('prepared', () => {
  it('compiles a text once per connection; pluck is its own entry; results are as a fresh statement gives them', () => {
    const a = new Database(':memory:')
    const b = new Database(':memory:')
    try {
      for (const db of [a, b]) {
        db.exec('CREATE TABLE t (k TEXT, v INTEGER)')
        db.prepare('INSERT INTO t VALUES (?, ?)').run('x', 1)
      }
      const sql = 'SELECT v FROM t WHERE k = ?'
      expect(prepared(a, sql)).toBe(prepared(a, sql))
      expect(prepared(a, sql, 'pluck')).not.toBe(prepared(a, sql))
      expect(prepared(b, sql)).not.toBe(prepared(a, sql))
      expect(prepared(a, sql).get('x')).toEqual({ v: 1 })
      expect(prepared(a, sql, 'pluck').get('x')).toBe(1)
      // The plain one is still plain after the plucked one ran.
      expect(prepared(a, sql).get('x')).toEqual({ v: 1 })
      expect(prepared(a, sql).get('nope')).toBeUndefined()
    } finally {
      a.close()
      b.close()
    }
  })

  it('a kept statement reads a column another connection added after it was compiled', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-prepared-'))
    const file = path.join(dir, 'store.db')
    const a = new Database(file)
    let b: Database | null = null
    try {
      a.exec('CREATE TABLE t (k TEXT PRIMARY KEY, v INTEGER)')
      a.prepare('INSERT INTO t VALUES (?, ?)').run('x', 1)
      const sql = 'SELECT * FROM t WHERE k = ?'
      const kept = prepared(a, sql)
      expect(kept.get('x')).toEqual({ k: 'x', v: 1 })
      // Another connection (a migration, another process) changes the schema and the row.
      b = new Database(file)
      b.exec("ALTER TABLE t ADD COLUMN w TEXT; UPDATE t SET v = 2, w = 'new' WHERE k = 'x'")
      expect(prepared(a, sql)).toBe(kept)
      expect(kept.get('x')).toEqual({ k: 'x', v: 2, w: 'new' })
    } finally {
      b?.close()
      a.close()
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('a kept statement of a closed connection throws; the next connection compiles its own', () => {
    const open = () => {
      const db = new Database(':memory:')
      db.exec("CREATE TABLE t (k TEXT, v INTEGER); INSERT INTO t VALUES ('x', 1)")
      return db
    }
    const a = open()
    const sql = 'SELECT v FROM t WHERE k = ?'
    const kept = prepared(a, sql)
    expect(kept.get('x')).toEqual({ v: 1 })
    a.close()
    expect(() => kept.get('x')).toThrow()
    expect(() => prepared(a, sql).get('x')).toThrow()
    const b = open()
    try {
      expect(prepared(b, sql)).not.toBe(kept)
      expect(prepared(b, sql).get('x')).toEqual({ v: 1 })
    } finally { b.close() }
  })
})
