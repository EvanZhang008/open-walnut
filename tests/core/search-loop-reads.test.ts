/**
 * A search runs no index read on the server's loop thread, and holds no loop turn past the loop
 * budget, on an index of a real user's size with its pages out of the OS cache.
 *
 * Until 2026-12-15 the keyword search ran whole on the loop: 40 to 45 statements in one turn (the
 * bm25 lanes, the df gate, the word forms' vocabulary reads, the candidates' cards), 286 ms of CPU
 * at the median and 701 ms at most on this index; on the Mac one lane held the loop 368 ms in a
 * stall of 598 ms. Every read of a search now runs on the handle's search worker
 * (src/lib/hybrid-search/search-reader.ts).
 *
 * A class guard, not a list: every statement the loop thread runs on the index file while a search
 * runs fails it, whatever its caller, so a new read added to the search path on the loop fails here.
 * And by two clocks a loaded machine does not lengthen (src/core/sqlite-loop-budget.ts): no loop turn
 * while the searches run spends more thread CPU than the loop budget, or reads more bytes from files
 * than its read budget. A turn is the gap between two ticks of a 1 ms timer.
 *
 * The searches go through searchLaneOn (src/core/search/search-lane.ts), as the server's do: the
 * keyword search, then the hits' texts for their snippets.
 *
 * Linux only: the bytes clock reads /proc/thread-self/io, and the eviction is posix_fadvise.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { LOOP_SQLITE_BUDGET_MS, LOOP_SQLITE_READ_BUDGET_BYTES } from '../../src/core/sqlite-loop-budget.js'
import { setSqliteCallObserver } from '../../src/lib/sqlite.js'
import { evictFromOsCache, fillSearchIndex } from '../helpers/real-size-home.js'

let dir = ''
let file = ''

beforeAll(async () => {
  if (process.platform !== 'linux') return
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wn-search-loop-reads-'))
  file = path.join(dir, 'search.sqlite')
  await fillSearchIndex(file)
}, 600_000)

afterAll(() => {
  if (dir) fs.rmSync(dir, { recursive: true, force: true })
})

/** This thread's bytes read from files so far (rchar). */
function bytesRead(): number {
  return Number(/rchar:\s*(\d+)/.exec(fs.readFileSync('/proc/thread-self/io', 'utf8'))?.[1] ?? NaN)
}
const threadCpuMs = (): number => { const c = process.threadCpuUsage(); return (c.user + c.system) / 1000 }

interface Turns { maxCpuMs: number; maxReadBytes: number }

/** The heaviest loop turn while `fn` runs, by thread CPU and by bytes read. */
async function heaviestTurn<T>(fn: () => Promise<T>): Promise<{ result: T; turns: Turns }> {
  const turns: Turns = { maxCpuMs: 0, maxReadBytes: 0 }
  let cpu = threadCpuMs()
  let read = bytesRead()
  let on = true
  let timer: ReturnType<typeof setTimeout> | undefined
  const tick = (): void => {
    const c = threadCpuMs()
    const r = bytesRead()
    turns.maxCpuMs = Math.max(turns.maxCpuMs, c - cpu)
    turns.maxReadBytes = Math.max(turns.maxReadBytes, r - read)
    // The tick's own reads (this file) are not the turn's.
    cpu = threadCpuMs()
    read = bytesRead()
    if (on) timer = setTimeout(tick, 1)
  }
  timer = setTimeout(tick, 1)
  try {
    const result = await fn()
    tick()
    return { result, turns }
  } finally {
    on = false
    clearTimeout(timer)
  }
}

/** Searches he types: common words, a typo, a name, a one-word query, and the web's task lane (kinds task, limit 80). */
const SEARCHES: Array<{ q: string; kinds?: string[]; limit?: number; refPrefixes?: string[] }> = [
  { q: 'please check the sessoin status' },
  { q: 'review the build plan for the project' },
  { q: 'fix the test that failed on the host' },
  { q: 'how does the replica sync work' },
  { q: 'search worker loop', kinds: ['task'], limit: 80 },
  { q: 'sqlite stall tracker', kinds: ['task'], limit: 80 },
  { q: 'permisison daemon' },
  { q: 'the', kinds: ['task'], limit: 80 },
  // A scope (the thread index's searches): its doc ids are read too.
  { q: 'review the build plan', kinds: ['task'], refPrefixes: ['task-1'] },
]

describe.skipIf(process.platform !== 'linux')('a search on an index of a real user\'s size, its pages out of the OS cache', () => {
  it('runs no statement on the index on the loop thread, and no loop turn passes the budget', async () => {
    const { createSearchIndex } = await import('../../src/lib/hybrid-search/index.js')
    const { searchLaneOn } = await import('../../src/core/search/search-lane.js')
    const index = createSearchIndex({ dbPath: file, kinds: { task: { weight: 1, noteOnlyCoverage: 0.5 }, session: { weight: 0.8 }, note: { weight: 1 } } })
    const onLoop: string[] = []
    const real = fs.realpathSync(file)
    const names = new Map<string, boolean>()
    const isIndex = (on: string): boolean => {
      let hit = names.get(on)
      if (hit === undefined) { hit = on === file || (fs.existsSync(on) && fs.realpathSync(on) === real); names.set(on, hit) }
      return hit
    }
    const seen: Array<{ q: string; hits: number; turns: Turns; statements: number }> = []
    try {
      expect(await evictFromOsCache([file, `${file}-wal`]), 'the OS cache could not be emptied on this filesystem (tmpfs?)').toBe(true)
      // The index build's garbage is not a search's: collected before the clocks start.
      Bun.gc(true)
      setSqliteCallObserver({
        begin: () => null,
        end: (source, _token, _writes, on) => { if (on && isIndex(on)) onLoop.push(source.replace(/\s+/g, ' ').slice(0, 90)) },
      })
      for (const s of SEARCHES) {
        const before = onLoop.length
        const { result, turns } = await heaviestTurn(() => searchLaneOn(index, s.q, { kinds: s.kinds, limit: s.limit ?? 20, semanticDeadlineMs: 0, ...(s.refPrefixes ? { refPrefixes: s.refPrefixes } : {}) }))
        seen.push({ q: s.q, hits: result.length, turns, statements: onLoop.length - before })
      }
    } finally {
      setSqliteCallObserver(null)
      index.close()
    }
    const report = seen.map((s) => `${s.q}: ${s.hits} hits, ${s.statements} statements on the loop, heaviest turn ${s.turns.maxCpuMs.toFixed(1)} ms CPU, ${Math.round(s.turns.maxReadBytes / 1024)} KB read`).join('\n')
    console.info(report)
    // Each finds something: a search that failed would pass every check below unseen.
    for (const s of seen) expect(s.hits, s.q).toBeGreaterThan(0)
    expect([...new Set(onLoop)], `index statements on the loop thread during a search:\n${report}`).toEqual([])
    for (const s of seen) {
      expect(s.turns.maxCpuMs, `${s.q}: a loop turn's CPU\n${report}`).toBeLessThan(LOOP_SQLITE_BUDGET_MS)
      expect(s.turns.maxReadBytes, `${s.q}: a loop turn's bytes read\n${report}`).toBeLessThan(LOOP_SQLITE_READ_BUDGET_BYTES)
    }
  }, 300_000)
})
