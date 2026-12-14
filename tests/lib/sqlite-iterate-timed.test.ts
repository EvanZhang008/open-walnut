/**
 * A statement's iterate() is timed by the call observer (src/lib/sqlite.ts timed, the blocking-call
 * ledger and the loop budget behind it) step by step, as get() and all() are: an iterate over a
 * table was no call at all to every loop budget guard. A loop left early ends its statement.
 */
import { afterEach, describe, expect, it } from 'vitest'
import Database, { setSqliteCallObserver } from '../../src/lib/sqlite.js'

afterEach(() => { setSqliteCallObserver(null) })

describe('iterate() under the call observer', () => {
  it('times every step, the last one included, and a loop left early ends its statement', () => {
    const db = new Database(':memory:')
    db.exec('CREATE TABLE t (id INTEGER PRIMARY KEY, v TEXT)')
    const insert = db.prepare('INSERT INTO t (v) VALUES (?)')
    for (let i = 0; i < 5; i++) insert.run(`v${i}`)
    const ended: string[] = []
    setSqliteCallObserver({ begin: () => null, end: (source) => { ended.push(source) } })
    const select = db.prepare('SELECT id, v FROM t ORDER BY id')
    const rows = [...select.iterate()] as Array<{ id: number; v: string }>
    expect(rows.map((r) => r.v)).toEqual(['v0', 'v1', 'v2', 'v3', 'v4'])
    // Five rows and the step that found none left.
    expect(ended.filter((s) => s.startsWith('SELECT id, v FROM t'))).toHaveLength(6)
    ended.length = 0
    for (const r of select.iterate() as Iterable<{ id: number }>) { if (r.id === 2) break }
    expect(ended.filter((s) => s.startsWith('SELECT id, v FROM t'))).toHaveLength(2)
    // The statement left early is reset: the same one reads from its start, and writes go through.
    expect(([...select.iterate()] as unknown[]).length).toBe(5)
    insert.run('v5')
    expect((db.prepare('SELECT count(*) AS n FROM t').get() as { n: number }).n).toBe(6)
    db.close()
  })
})
