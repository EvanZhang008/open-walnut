/**
 * Every statement the loop thread's Threads connection runs that returns thread or message bodies,
 * with how many rows it returned: what a load of a node in place is made of (threads-db.ts
 * readNodeRows), and what a server's start must not do on the loop (the boot read reads them on a
 * worker thread, threads-sync.ts). The start guards of the boot read share it
 * (tests/core/org/threads-boot-read-budget.test.ts, tests/core/org/threads-boot-read-start.test.ts).
 *
 * It wraps `prepare` on the connection `threadsDb()` gives now, which stays the store's connection
 * until it is closed, so it sees a read whoever makes it and however it fetches (all, get, iterate).
 * A read on another connection of the file is not seen here: the blocking-call ledger judges those
 * by their cost (tests/helpers/loop-sqlite-verdict.ts).
 */
import { vi } from 'vitest'
import { threadsDb } from '../../src/core/org/threads-db.js'

export interface BodyRead { sql: string; rows: number }

const READS_BODIES = (sql: string): boolean => /\bbody\b/.test(sql) && /\bFROM\s+(threads|thread_messages)\b/.test(sql)

export function watchBodyReads(): { calls: BodyRead[]; db: ReturnType<typeof threadsDb>; restore: () => void } {
  const h = threadsDb()
  const prepare = h.prepare.bind(h)
  const calls: BodyRead[] = []
  const spy = vi.spyOn(h, 'prepare').mockImplementation(((sql: string) => {
    const stmt = prepare(sql)
    if (!READS_BODIES(sql)) return stmt
    const note = (rows: number): BodyRead => { const call = { sql: sql.replace(/\s+/g, ' ').slice(0, 80), rows }; calls.push(call); return call }
    const all = stmt.all.bind(stmt)
    const get = stmt.get.bind(stmt)
    const iterate = stmt.iterate.bind(stmt)
    stmt.all = ((...args: unknown[]) => { const rows = all(...(args as [])); note(rows.length); return rows }) as typeof stmt.all
    stmt.get = ((...args: unknown[]) => { const row = get(...(args as [])); note(row === undefined || row === null ? 0 : 1); return row }) as typeof stmt.get
    stmt.iterate = ((...args: unknown[]) => {
      const call = note(0)
      const rows = iterate(...(args as []))
      return (function* () { for (const row of rows) { call.rows++; yield row } })()
    }) as typeof stmt.iterate
    return stmt
  }) as typeof h.prepare)
  return { calls, db: h, restore: () => spy.mockRestore() }
}
