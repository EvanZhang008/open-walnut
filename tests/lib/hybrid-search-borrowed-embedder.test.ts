/**
 * A second index embedding with another index's embedder (borrowEmbedder, borrowed-embedder.ts):
 * the borrower's documents get vectors from the lender's workers (no second worker starts), a
 * search of the borrower is rescored by meaning with the rescore read on the BORROWER's file, a
 * document no keyword lane reaches is found by the borrower's own recall over its vectors, the
 * lender's own index and ranking are untouched by the borrower's documents, and stopping the
 * borrower leaves the lender's workers running.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { createSearchIndex, type SearchIndex } from '../../src/lib/hybrid-search/index.js'
import { drainBackfill, makeTempDir, openTextIndex, type TextIndexHandle } from './text-embed-index.js'

let lender: TextIndexHandle | null = null
let borrower: SearchIndex | null = null
let dir = ''
/** In the future, so recency is exactly 1 at every reading (the lender's ranking is compared byte for byte). */
const LATER = Date.now() + 1e12

afterEach(async () => {
  try { borrower?.close() } catch { /* closed */ }
  borrower = null
  await lender?.close()
  lender = null
  if (dir) fs.rmSync(dir, { recursive: true, force: true })
})

describe('an index that borrows another index\'s embedder', () => {
  it('embeds and rescores its own documents with the lender\'s workers, and leaves the lender as it was', async () => {
    dir = makeTempDir('borrowed-embedder-')
    const rescoreLog = path.join(dir, 'rescore.log')
    lender = openTextIndex(dir, { rescoreLog })
    lender.index.upsert({ kind: 'task', ref: 't-1', title: 'Prune the apple tree', note: 'Winter pruning of the old apple', updatedAt: LATER + 1 })
    lender.index.upsert({ kind: 'task', ref: 't-2', title: 'Mulch the roses', note: 'Bark mulch around the rose bed', updatedAt: LATER + 2 })
    await drainBackfill(lender.index)
    const lenderBefore = JSON.stringify(lender.index.search('apple pruning', { kinds: ['task'] }))
    const embeddedByLender = lender.embedded().length

    borrower = createSearchIndex({ dbPath: path.join(dir, 'threads.sqlite'), kinds: { thread: { weight: 0.9 } }, borrowEmbedder: lender.index })
    borrower.upsert({ kind: 'thread', ref: 'n/th-1/m1', title: 'Apple harvest', summary: 'When are the apples ripe?', updatedAt: LATER + 3 })
    borrower.upsert({ kind: 'thread', ref: 'n/th-2/m2', title: 'Rose aphids', summary: 'Aphids on the roses again', updatedAt: LATER + 4 })
    const drained = await drainBackfill(borrower)
    // Embedded by the lender's (text fixture) worker: its log holds the borrower's passages too.
    expect(drained.embedded).toBe(2)
    expect(lender.embedded().length).toBeGreaterThan(embeddedByLender)
    expect(borrower.db.prepare('SELECT count(*) AS n FROM doc_vec').get()).toEqual({ n: 2 })

    fs.writeFileSync(rescoreLog, '')
    const hits = await borrower.searchSemantic('apples ripe', { kinds: ['thread'], semanticDeadlineMs: 5_000 })
    expect(hits[0]?.ref).toBe('n/th-1/m1')
    expect(hits[0].semantic).toBe('ok')
    expect(hits[0].components.cosine).toBeDefined()
    // The recall read and the rescore ran in the lender's worker, on the borrower's doc ids.
    const borrowerIds = (borrower.db.prepare('SELECT id FROM doc').all() as Array<{ id: number }>).map((r) => r.id)
    const logged = fs.readFileSync(rescoreLog, 'utf8').trim().split('\n').filter(Boolean)
    expect(logged.length).toBe(2)
    for (const line of logged) for (const id of line.split(',').map(Number)) expect(borrowerIds).toContain(id)

    // The lender's index holds none of the borrower's documents and ranks as before.
    expect(lender.index.docCounts().byKind.thread).toBeUndefined()
    expect(JSON.stringify(lender.index.search('apple pruning', { kinds: ['task'] }))).toBe(lenderBefore)

    // The borrower stopping or suspending is not the lender's: its workers still answer.
    await borrower.suspendEmbedder()
    await borrower.stopEmbedder()
    const again = await lender.index.searchSemantic('apple pruning', { kinds: ['task'], semanticDeadlineMs: 5_000 })
    expect(again[0]?.semantic).toBe('ok')
  }, 60_000)

  it('finds by meaning a document that shares no word with the query, through its own recall over its vectors', async () => {
    dir = makeTempDir('borrowed-embedder-recall-')
    lender = openTextIndex(dir)
    lender.index.upsert({ kind: 'task', ref: 't-1', title: 'Prune the apple tree', updatedAt: LATER + 1 })
    await drainBackfill(lender.index)
    borrower = createSearchIndex({ dbPath: path.join(dir, 'threads.sqlite'), kinds: { thread: { weight: 0.9 } }, borrowEmbedder: lender.index })
    borrower.upsert({ kind: 'thread', ref: 'n/th-1/m1', title: 'Apple harvest', summary: 'When are the apples ripe?', updatedAt: LATER + 3 })
    borrower.upsert({ kind: 'thread', ref: 'n/th-2/m2', title: 'Rose aphids', summary: 'Aphids on the roses again', updatedAt: LATER + 4 })
    await drainBackfill(borrower)
    // No keyword lane reaches either document.
    const query = 'orchard fruit picking season'
    expect(borrower.search(query, { kinds: ['thread'] })).toEqual([])
    // No statement of the search reads the vectors' table on the loop: listing the recall's docs there
    // held every request about 310 ms on an index of real size (2026-12-27).
    const onLoop: string[] = []
    const prepare = borrower.db.prepare.bind(borrower.db)
    const spy = vi.spyOn(borrower.db, 'prepare').mockImplementation((sql: string) => { onLoop.push(sql); return prepare(sql) })
    const hits = await borrower.searchSemantic(query, { kinds: ['thread'], semanticDeadlineMs: 5_000 })
    spy.mockRestore()
    expect(onLoop.filter((sql) => /doc_vec/.test(sql))).toEqual([])
    expect(hits.map((h) => h.ref).sort()).toEqual(['n/th-1/m1', 'n/th-2/m2'])
    for (const h of hits) {
      expect(h.semantic).toBe('ok')
      expect(h.components.cosine).toBeDefined()
      expect(h.components.coverage).toBe(0)
    }
    // Ranked by the invented embedder's cosine: the first hit is the closer one.
    expect(hits[0].components.cosine!).toBeGreaterThanOrEqual(hits[1].components.cosine!)

    // A recall whose work time is already over when the worker reads (the host's clock driven back,
    // so its stop time is long past): the answer has no recall and the search says it is partial.
    const realNow = Date.now.bind(Date)
    let told = 0
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => realNow() - 3_600_000)
    try {
      const cut = await borrower.searchSemantic('fruit picking in the orchard', {
        kinds: ['thread'], semanticDeadlineMs: 5_000, onRecallPartial: () => { told++ },
      })
      expect(cut).toEqual([])
    } finally {
      clock.mockRestore()
    }
    expect(told).toBe(1)
  }, 60_000)

  it('is a keyword index when the lender has no embedder', () => {
    dir = makeTempDir('borrowed-embedder-none-')
    const plain = createSearchIndex({ dbPath: path.join(dir, 'plain.sqlite') })
    borrower = createSearchIndex({ dbPath: path.join(dir, 'threads.sqlite'), borrowEmbedder: plain })
    borrower.upsert({ kind: 'thread', ref: 'n/th-1/m1', title: 'Apple harvest', updatedAt: 1 })
    expect(borrower.search('apple')[0]?.semantic).toBe('disabled')
    plain.close()
  })
})
