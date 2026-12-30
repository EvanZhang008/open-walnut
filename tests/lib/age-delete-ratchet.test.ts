/**
 * Ratchet: every delete of rows by their age in one of the server's SQLite stores is listed here,
 * with what drives it.
 *
 * Such a delete reads rows nobody has touched for weeks, so their pages are not in the OS cache:
 * it waits for the disk a page at a time. Run inside a write, it holds that write and the loop with
 * it: the applied-ops ledger's held the Mac 1,803 ms inside the first write after a start
 * (2026-12-12), and the handed queue rows' 518 ms inside the first note after a wake (2026-12-15).
 * Both now run on a clock of their own: out of every write, their rows found or read ahead on a
 * worker, a small batch a transaction, each tick in a background turn (src/core/background-turns.ts)
 * so it waits its turn after a wake.
 *
 * A new one fails here. Put it on a clock of its own the same way and list it with `turn: true`;
 * the file must then ask for a background turn. The ones listed without it were there on
 * 2026-12-15 and no stall line of the Mac's named them from 2026-12-12 to 12-15; each says what
 * runs it. That list may only shrink.
 *
 * What is read: `DELETE FROM <table> ... <column> < ?` or `<= ?` in a string of src/, where the
 * column's name is or ends in a time word (at, applied_at, until, date, hour, day, time, ts), or
 * the compared value is a COALESCE, IFNULL, MAX or MIN of columns. Not read: the process manager's
 * modules (*-core.ts: another process, not the server's loop) and a delete built from parts.
 */
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { loadSources } from '../helpers/source-files.js'

const ROOT = path.resolve(import.meta.dirname, '../..')

interface Known { turn?: true; drivenBy: string }
/** `file: table` of every age delete in src/. */
const KNOWN: Record<string, Known> = {
  'src/core/offline-merge/ledger.ts: applied_ops': { turn: true, drivenBy: 'its prune timer, a batch at a time, by keys a worker found and read ahead' },
  'src/core/offline-merge/ledger.ts: create_remap': { turn: true, drivenBy: 'the hourly look of the same prune: a few rows at most' },
  'src/core/session-channel/handed-sessions.ts: session_host_lines': { turn: true, drivenBy: 'its prune timer: rows found on a worker, deleted by id' },
  'src/core/session-channel/handed-sessions.ts: session_host_hands': { drivenBy: 'each start handed to a host (handStart), in that write: a day of hands, a handful of rows' },
  'src/core/org/host-held-lines.ts: session_host_held': { drivenBy: 'sweepStore: after the first read of the held rows, then at most once an hour inside a write of held rows: a day of rows' },
  'src/core/usage/tracker.ts: usage': { drivenBy: 'once, at the server\'s start (web/server.ts)' },
  'src/core/usage-watch/store.ts: alive': { drivenBy: 'pruneStore, once an hour inside a record of use (usage-watch/record.ts)' },
  'src/core/usage-watch/store.ts: client_failures': { drivenBy: 'pruneStore' },
  'src/core/usage-watch/store.ts: companion_batches': { drivenBy: 'pruneStore' },
  'src/core/usage-watch/store.ts: events': { drivenBy: 'pruneStore' },
  'src/core/usage-watch/store.ts: hours': { drivenBy: 'pruneStore' },
  'src/core/usage-watch/store.ts: page_uses': { drivenBy: 'pruneStore' },
  'src/core/usage-watch/store.ts: sends': { drivenBy: 'pruneStore' },
  'src/core/usage-watch/store.ts: tool_errors': { drivenBy: 'pruneStore' },
  'src/lib/hybrid-search/stored-typos.ts: spelling_fix': { drivenBy: 'the load of the kept spelling verdicts, without waiting for the write lock (writeWithoutWaiting): an hour of rows' },
}

const AGE_DELETE = /DELETE\s+FROM\s+(\w+)\b[^'"`;]*?\b(?:(?:\w+_)?(?:at|until|date|hour|day|time|ts)|(?:COALESCE|IFNULL|MAX|MIN)\([^()]*\))\s*<=?\s*(?:\?|\$\{)/gi

/** The tables `text` deletes from by age. */
function ageDeletes(text: string): string[] {
  return [...new Set([...text.replace(/\s+/g, ' ').matchAll(AGE_DELETE)].map((m) => m[1]!))].sort()
}

describe('a delete of rows by their age', () => {
  it('is one of the listed ones, and the ones on a clock of their own ask for a background turn', async () => {
    const sources = await loadSources(ROOT, ['src'])
    const found = sources.filesWith(/DELETE\s+FROM/i)
      .filter((f) => !/-core\.ts$/.test(f))
      .flatMap((f) => ageDeletes(sources.code(f)).map((table) => `${f}: ${table}`))
    expect(found.filter((k) => !(k in KNOWN)), 'age deletes not listed: put each on a clock of its own that asks for a background turn, and list it').toEqual([])
    expect(Object.keys(KNOWN).filter((k) => !found.includes(k)), 'listed and gone: take it off the list').toEqual([])
    const noTurn = Object.entries(KNOWN).filter(([, v]) => v.turn)
      .map(([k]) => k.split(': ')[0]!)
      .filter((f) => !/(?<![\w.$])(?:backgroundTurn|withBackgroundTurn|runPeriodic)\(/.test(sources.code(f)))
    expect(noTurn, 'listed as asking for a background turn, but the file asks for none').toEqual([])
  })

  it('the scan sees a delete by age, one spread over lines, and no other delete', () => {
    expect(ageDeletes("db.prepare('DELETE FROM rows WHERE at <= ?').run(now - TTL)")).toEqual(['rows'])
    expect(ageDeletes('db.prepare(`DELETE FROM ops WHERE (a, b) IN\n  (SELECT a, b FROM ops WHERE applied_at < ? ORDER BY applied_at LIMIT ?)`)')).toEqual(['ops'])
    expect(ageDeletes("db.prepare('DELETE FROM rows WHERE id = ? AND at <= ?')")).toEqual(['rows'])
    expect(ageDeletes('db.prepare(`DELETE FROM seen WHERE day < ${cutoff}`)')).toEqual(['seen'])
    expect(ageDeletes("db.prepare('DELETE FROM rows WHERE id = ?'); db.prepare('SELECT 1 FROM rows WHERE at <= ?')")).toEqual([])
    expect(ageDeletes("db.prepare('DELETE FROM rows WHERE format < ?')")).toEqual([])
    expect(ageDeletes("db.prepare('DELETE FROM held WHERE COALESCE(gone, kept) <= ?')")).toEqual(['held'])
  })
})
