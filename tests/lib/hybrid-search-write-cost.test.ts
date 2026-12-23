/**
 * What a changed doc writes to the search index, in pages (tests/helpers/wal-cost.ts).
 *
 * 2026-12-22 on the maintainer's Mac: search.sqlite took 451 MB of disk writes an hour, about 1.5 MB a
 * changed doc of 60 KB. On a made-up index of the same shape 60% of it was the full-text index merging
 * a segment again for each tenth of its rows deleted (db.ts FTS_MERGE), and a line added to a long
 * note moved the whole row to new pages (doc-row.ts).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Database from '../../src/lib/sqlite.js'
import { createSearchIndex, type Doc, type SearchIndex } from '../../src/lib/hybrid-search/index.js'
import { FTS_MERGE } from '../../src/lib/hybrid-search/db.js'
import { walCost, walReset } from '../helpers/wal-cost.js'

let dir: string
let index: SearchIndex
const file = (name = 'search') => path.join(dir, `${name}.sqlite`)
const open = (name?: string) => createSearchIndex({ dbPath: file(name), kinds: { task: { weight: 1 }, session: { weight: 0.9 } } })
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'search-write-cost-')) })
afterEach(() => { try { index.close() } catch { /* closed by the test */ } fs.rmSync(dir, { recursive: true, force: true }) })

/** Made-up text, the same on every run. */
let seed = 0
const next = (n: number) => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return Math.floor((seed / 2 ** 32) * n) }
const word = () => `w${Math.floor(Math.exp((next(1e6) / 1e6) * Math.log(6_000))).toString(36)}`
const words = (n: number) => Array.from({ length: n }, word).join(' ')
const doc = (i: number, note = words(3_000)): Doc => ({ kind: i % 2 ? 'session' : 'task', ref: `d${i}`, title: `Bed ${i}`, summary: 'Peas and beans.', note, meta: 'Project: garden', updatedAt: 1_766_000_000_000 + i, identifiers: [`d${i}`] })
const settings = () => Object.fromEntries((index.db.prepare(`SELECT k, v FROM doc_fts_config WHERE k = 'deletemerge'`).all() as { k: string; v: number }[]).map((r) => [r.k, r.v]))

/** The same docs changed the same way: a few working ones over and over, the rest left alone. */
function work(changes: number): number {
  seed = 20261222
  index.db.transaction(() => { for (let i = 0; i < 400; i++) index.upsert(doc(i)) })()
  index.optimize()
  walReset(index.db)
  let bytes = 0
  for (let n = 0; n < changes; n++) {
    index.upsert({ ...doc(next(40)), updatedAt: 1_766_100_000_000 + n })
    if (n % 25 === 24) bytes += walCost(index.db).bytes
  }
  return bytes / changes
}

const QUERIES = ['w1', 'w2 w5', 'w1 w3 w9', 'w3-w4', 'bed 12', 'w1a w2b', 'wz', 'd17', 'w10 w1']
async function answers(): Promise<unknown> {
  const out: unknown[] = []
  for (const q of QUERIES) out.push([q, await index.search(q, { limit: 20, now: 1_766_200_000_000 })])
  out.push((await index.spellingCorrections('w1aa w22 beds w5x garden')).fixes)
  return out
}

describe('the full-text index\'s merges', () => {
  it('a changed doc writes a quarter less than under FTS5\'s own settings, or better, and every search answers the same', { timeout: 60_000 }, async () => {
    index = open()
    const cost = work(300)
    const got = await answers()
    index.close()

    index = open('as-fts5')
    index.db.exec(`INSERT INTO doc_fts(doc_fts, rank) VALUES('deletemerge', 10)`)
    const before = work(300)
    expect(await answers()).toEqual(got)
    expect((got as [string, unknown[]][]).slice(0, QUERIES.length).filter(([, hits]) => hits.length > 0).length).toBeGreaterThan(5)
    // 232 KB for 343; on an index 100 times the size 653 for 977, where each merge is of more levels.
    expect(cost).toBeLessThan(before * 0.75)
  })

  it('are set in a new index, in one an older build made, and again after a rebuild', async () => {
    index = open()
    expect(settings()).toEqual(FTS_MERGE)
    await index.rebuildAll([doc(1), doc(2)])
    expect(settings()).toEqual(FTS_MERGE)
    index.close()
    // As an older build leaves the file: FTS5's own merges, no pad column.
    const raw = new Database(file())
    raw.exec(`INSERT INTO doc_fts(doc_fts, rank) VALUES('deletemerge', 10); ALTER TABLE doc DROP COLUMN row_pad`)
    raw.close()
    index = open()
    expect(settings()).toEqual(FTS_MERGE)
    index.upsert(doc(2, 'medlar and quince'))
    expect((await index.search('medlar', { now: 1_766_200_000_000 })).map((h) => h.ref)).toEqual(['d2'])
  })
})

describe('a doc\'s row', () => {
  it('a line added to a long note writes the end of the row, not the row', () => {
    index = open()
    let note = words(20_000)
    index.upsert(doc(0, note))
    index.upsert(doc(0, note += '\n\nfirst'))
    // What the row alone costs: the full-text entry is the doc's words again, whatever changed.
    const N = 12
    let frames = 0
    for (let n = 0; n < N; n++) {
      walReset(index.db)
      index.upsert({ ...doc(0, note += `\n\nline ${n}`), updatedAt: 1_766_100_000_000 + n })
      const own = new Set((index.db.prepare(`SELECT pageno FROM dbstat WHERE name = 'doc'`).all() as { pageno: number }[]).map((r) => r.pageno))
      frames += walPages().filter((p) => own.has(p)).length
    }
    expect(Buffer.byteLength(note)).toBeGreaterThan(60_000)
    // The leaf, the page the line is on and the ones behind it. Before: 17 pages and more.
    expect(frames / N).toBeLessThanOrEqual(5)
    expect(index.getDoc('task', 'd0')?.note).toBe(note)
  })

  /** The page numbers in the WAL (sqlite.org/fileformat2.html section 4). */
  function walPages(): number[] {
    const wal = fs.readFileSync(`${file()}-wal`)
    const out: number[] = []
    for (let at = 32; at + 4_120 <= wal.length && wal.subarray(at + 8, at + 16).equals(wal.subarray(16, 24)); at += 4_120) out.push(wal.readUInt32BE(at))
    return out
  }
})
