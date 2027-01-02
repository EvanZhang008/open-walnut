/**
 * The thread index's writes and vectors keep the server answering (experiment threads_search,
 * src/core/search/thread-index.ts):
 *   - one node's sync yields inside the node: a node with many requests (a first build, a gate wipe,
 *     the switch turned on) is not one synchronous run of upserts
 *   - a node's old closed cards are read a few at a time, with a yield between two reads
 *   - and a write on one of them is found, whenever a sync ran beside it
 *   - so two syncs of one node (a sweep, a queued sync after a write) take turns: the one that runs
 *     second reads the threads then, and the new request a write added stays in the index
 *   - the thread vector backfill takes its pause between batches from its caller (the shared walk's
 *     own pacing), and says drained only when an embedder actually walked the index
 *   - a sweep's documents share transactions, across nodes too: a transaction a document made a
 *     full-text segment a document, and a build from empty wrote a 214 MB WAL (2026-12-10)
 *
 * Real: the threads store, a search index file. Mocked: constants.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-thread-index-sync'))

/** A read of a node's threads by the sync that waits here once read (a sync paused after its read). */
const readGate = vi.hoisted(() => ({ hold: null as Promise<void> | null }))
/** Each read of closed cards past their week: how many it asked for, and the turn of the loop it ran in. */
const oldReads = vi.hoisted(() => ({ turn: 0, log: [] as Array<{ cards: number; turn: number }> }))
vi.mock('../../../src/core/org/threads-store.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../../src/core/org/threads-store.js')>()
  return {
    ...real,
    readThreads: async (...args: Parameters<typeof real.readThreads>) => {
      const file = await real.readThreads(...args)
      const hold = readGate.hold
      readGate.hold = null
      if (hold) await hold
      return file
    },
    threadsPastWeek: async (taskId: string) => {
      const past = await real.threadsPastWeek(taskId)
      return { ...past, read: (ids: readonly string[]) => { oldReads.log.push({ cards: ids.length, turn: oldReads.turn }); return past.read(ids) } }
    },
  }
})

/** A change of a file made and not stored yet: the write waits here while `hold` is set, and `made` says it got there. */
const writeGate = vi.hoisted(() => ({ hold: null as Promise<void> | null, made: () => {} }))
vi.mock('../../../src/utils/fs.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../../src/utils/fs.js')>()
  const updateJsonFile = ((file: string, fallback: unknown, mutate: (cur: unknown) => unknown, opts?: object) => real.updateJsonFile(file, fallback, async (cur) => {
    const next = await mutate(cur)
    if (writeGate.hold) { writeGate.made(); await writeGate.hold }
    return next
  }, opts)) as typeof real.updateJsonFile
  return { ...real, updateJsonFile }
})

import { WALNUT_HOME } from '../../../src/constants.js'
import { ensureProjectLead } from '../../../src/core/org/org-store.js'
import { fileThreadMessage, patchThread, threadTaskIds } from '../../../src/core/org/threads-store.js'
import { namingThreads } from '../../../src/core/org/threads-named.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import { createSearchIndex, type BackfillVectorsResult, type SearchIndex } from '../../../src/lib/hybrid-search/index.js'
import { backfillThreadVectors, sweepThreadDocs, syncThreadNodes, THREAD_SYNC_YIELD_EVERY } from '../../../src/core/search/thread-index.js'

let index: SearchIndex | null = null

beforeAll(async () => {
  await fs.mkdir(WALNUT_HOME, { recursive: true })
})

afterAll(() => {
  index?.close()
})

describe('a node sync', () => {
  it('yields to the event loop between its documents, not only between nodes', async () => {
    const lead = await ensureProjectLead('Orchard')
    const THREADS = THREAD_SYNC_YIELD_EVERY * 3
    for (let i = 0; i < THREADS; i++) {
      await fileThreadMessage(lead.id, {
        text: `Should the pear row ${i} be pruned before the frost?`,
        via: 'chat', at: new Date().toISOString(), newThreadId: `th-sync${String(i).padStart(7, '0')}`,
      } as never)
    }
    index = createSearchIndex({ dbPath: path.join(WALNUT_HOME, 'sync-test.sqlite'), kinds: { thread: { weight: 0.9 } } })
    let written = 0
    // What a turn of the event loop saw: a turn in the middle of the node's writes is a yield.
    const seen: number[] = []
    let done = false
    const tick = () => { seen.push(written); if (!done) setImmediate(tick) }
    setImmediate(tick)
    const counts = await syncThreadNodes(index, [lead.id], (doc) => { index!.upsert(doc); written++ }, true)
    done = true
    expect(counts.written).toBe(THREADS)
    const mid = seen.filter((n) => n > 0 && n < THREADS)
    expect(mid.length).toBeGreaterThanOrEqual(2)
  }, 60_000)

  it('reads closed cards past their week a few at a time and lets the loop go between two reads, once each', async () => {
    const node = 'vp-sync-old', OLD = 70, ago = (days: number) => new Date(Date.now() - days * 24 * 3600_000).toISOString()
    await fs.mkdir(path.join(WALNUT_HOME, 'org', 'threads'), { recursive: true })
    await fs.writeFile(path.join(WALNUT_HOME, 'org', 'threads', `${node}.json`), JSON.stringify({ version: 1, taskId: node, threads: Array.from({ length: OLD }, (_, i) => ({
      id: `th-01d${String(i).padStart(7, '0')}`, title: `Bed ${i}`, titled: true, state: 'answered', createdAt: ago(40), updatedAt: ago(20), by: 'human', closed: { how: 'acked', at: ago(20), by: 'human' },
      messages: [{ id: `tm-01d${i}`, at: ago(40), text: `Which mulch for bed ${i}?`, via: 'chat', answer: { text: 'Straw.', at: ago(39) }, readAt: ago(38) }],
    })) }))
    const own = createSearchIndex({ dbPath: path.join(WALNUT_HOME, 'sync-old-test.sqlite'), kinds: { thread: { weight: 0.9 } } })
    let done = false
    const tick = () => { oldReads.turn++; if (!done) setImmediate(tick) }
    setImmediate(tick)
    oldReads.log = []
    const counts = await syncThreadNodes(own, [node], (doc) => { own.upsert(doc) }, true)
    expect(counts.written).toBe(OLD)
    const reads = oldReads.log
    expect(reads.reduce((n, r) => n + r.cards, 0)).toBe(OLD)
    expect(Math.max(...reads.map((r) => r.cards))).toBeLessThanOrEqual(20)
    expect(new Set(reads.map((r) => r.turn)).size).toBe(reads.length)
    // Their documents stand: the next pass reads none of them again.
    oldReads.log = []
    expect(await syncThreadNodes(own, [node], (doc) => { own.upsert(doc) }, true)).toEqual({ written: 0, removed: 0 })
    expect(oldReads.log).toEqual([])
    own.close()
    // An index made anew holds none of them: all are read again, though this process read them before.
    const anew = createSearchIndex({ dbPath: path.join(WALNUT_HOME, 'sync-old-anew.sqlite'), kinds: { thread: { weight: 0.9 } } })
    expect((await syncThreadNodes(anew, [node], (doc) => { anew.upsert(doc) }, true)).written).toBe(OLD)
    done = true
    anew.close()
  }, 60_000)

  it('a new title on a closed card past its week is found, also when a sync ran while the write was not stored yet (the threads files)', async () => {
    const node = 'vp-sync-title', id = 'th-01dffff00001', ago = (days: number) => new Date(Date.now() - days * 24 * 3600_000).toISOString()
    _resetThreadsBackendForTesting(false)
    await fs.mkdir(path.join(WALNUT_HOME, 'org', 'threads'), { recursive: true })
    await fs.writeFile(path.join(WALNUT_HOME, 'org', 'threads', `${node}.json`), JSON.stringify({ version: 1, taskId: node, threads: [{
      id, title: 'Bed by the gate', titled: true, state: 'answered', createdAt: ago(40), updatedAt: ago(20), by: 'human', closed: { how: 'acked', at: ago(20), by: 'human' },
      messages: [{ id: 'tm-01dffff1', at: ago(40), text: 'Which mulch?', via: 'chat', answer: { text: 'Straw.', at: ago(39) }, readAt: ago(38) }],
    }] }))
    const own = createSearchIndex({ dbPath: path.join(WALNUT_HOME, 'sync-title-test.sqlite'), kinds: { thread: { weight: 0.9 } } })
    const pass = () => syncThreadNodes(own, [node], (doc) => { own.upsert(doc) }, true)
    const titles = () => (own.db.prepare('SELECT title FROM doc').all() as Array<{ title: string }>).map((r) => r.title)
    try {
      await pass()
      expect(titles()).toEqual([expect.stringContaining('Bed by the gate')])
      let go = () => {}
      const made = new Promise<void>((resolve) => { writeGate.made = resolve })
      writeGate.hold = new Promise<void>((resolve) => { go = resolve })
      const write = namingThreads([id], () => patchThread(node, id, { title: 'Bed by the wall' }, 'human'))
      await made
      await pass()
      writeGate.hold = null
      go()
      await write
      await pass()
      expect(titles()).toEqual([expect.stringContaining('Bed by the wall')])
    } finally { writeGate.hold = null; own.close(); _resetThreadsBackendForTesting(undefined) }
  }, 60_000)
})

describe('two syncs of one node', () => {
  it('take turns, so a sync that read the threads before a write never removes what the write added', async () => {
    const lead = await ensureProjectLead('Vineyard')
    const THREADS = THREAD_SYNC_YIELD_EVERY * 3
    for (let i = 0; i < THREADS; i++) {
      await fileThreadMessage(lead.id, {
        text: `Is the grape row ${i} ready for netting?`,
        via: 'chat', at: new Date().toISOString(), newThreadId: `th-vine${String(i).padStart(7, '0')}`,
      } as never)
    }
    const turns = createSearchIndex({ dbPath: path.join(WALNUT_HOME, 'turns-test.sqlite'), kinds: { thread: { weight: 0.9 } } })
    try {
      // The first sync (a sweep) reads the node's threads, then waits there until the write below has landed.
      let open = () => {}
      readGate.hold = new Promise<void>((resolve) => { open = resolve })
      const first = syncThreadNodes(turns, [lead.id], (doc) => { turns.upsert(doc) }, true, { skipUnchanged: true })
      while (readGate.hold) await new Promise((resolve) => setImmediate(resolve))
      await fileThreadMessage(lead.id, {
        text: 'Should the new trellis go up before the buds open?',
        via: 'chat', at: new Date().toISOString(), newThreadId: 'th-vine9999999',
      } as never)
      // The queued sync after that write. Taking turns, it waits for the first; without turns it
      // runs to its end now, and the first, let go after it, wrote the old threads over it.
      const second = syncThreadNodes(turns, [lead.id], (doc) => { turns.upsert(doc) }, true)
      await Promise.race([second, new Promise((resolve) => setTimeout(resolve, 3_000))])
      open()
      await Promise.all([first, second])
      const refs = (turns.db.prepare('SELECT ref FROM doc WHERE kind = ?').all('thread') as Array<{ ref: string }>).map((r) => r.ref)
      expect(refs).toHaveLength(THREADS + 1)
      // The new request's document is the one the write added (found by its words).
      expect(turns.search('trellis', { kinds: ['thread'] })).toHaveLength(1)
      // And the node is recorded as synced at its new threads: a sweep now skips it and writes nothing.
      expect(await syncThreadNodes(turns, [lead.id], () => { throw new Error('rewritten') }, true, { skipUnchanged: true })).toEqual({ written: 0, removed: 0 })
    } finally {
      turns.close()
    }
  }, 60_000)
})

/** The transactions a WAL holds: its frames that end one (their header's database size is not 0). */
function walCommits(wal: string): number {
  const buf = readFileSync(wal)
  if (buf.length < 32) return 0
  const pageSize = buf.readUInt32BE(8)
  let commits = 0
  for (let at = 32; at + 24 + pageSize <= buf.length; at += 24 + pageSize) if (buf.readUInt32BE(at + 4) !== 0) commits++
  return commits
}

describe('a sweep that builds the index from empty', () => {
  it('writes its documents a batch a transaction, nodes of a few threads sharing them', async () => {
    const NODES = 30
    for (let n = 0; n < NODES; n++) {
      const lead = await ensureProjectLead(`Hedgerow ${n}`)
      for (let i = 0; i < 3; i++) {
        await fileThreadMessage(lead.id, {
          text: `Does hedge ${n} need its cut number ${i} this month?`,
          via: 'chat', at: new Date().toISOString(), newThreadId: `th-hedge${String(n * 10 + i).padStart(6, '0')}`,
        } as never)
      }
    }
    const dbPath = path.join(WALNUT_HOME, 'sweep-test.sqlite')
    const sweep = createSearchIndex({ dbPath, kinds: { thread: { weight: 0.9 } } })
    try {
      // No checkpoint moves the WAL's start back: it holds every transaction of the sweep.
      sweep.db.pragma('wal_autocheckpoint = 0')
      sweep.db.pragma('wal_checkpoint(TRUNCATE)')
      const nodes = (await threadTaskIds()).length
      expect(nodes).toBeGreaterThanOrEqual(NODES)
      const counts = await sweepThreadDocs(sweep, (doc) => { sweep.upsert(doc) }, true, { force: true })
      expect(counts.written).toBeGreaterThanOrEqual(NODES * 3)
      const refs = sweep.db.prepare('SELECT COUNT(*) n FROM doc WHERE kind = ?').get('thread') as { n: number }
      expect(refs.n).toBe(counts.written)
      // At most a transaction per full batch, and one more per group of nodes read together: a
      // transaction a document (or a node) is several times that.
      const commits = walCommits(`${dbPath}-wal`)
      expect(commits).toBeGreaterThan(0)
      expect(commits).toBeLessThanOrEqual(Math.ceil(counts.written / THREAD_SYNC_YIELD_EVERY) + Math.ceil(nodes / 25))
      expect(commits).toBeLessThan(nodes)
      // A second sweep changes no document.
      let changed = 0
      await sweepThreadDocs(sweep, (doc) => { if (sweep.upsert(doc).changed) changed++ }, true, { force: true })
      expect(changed).toBe(0)
    } finally {
      sweep.close()
    }
  }, 120_000)

  it('a document the index refuses takes none of its batch with it: those before it are kept, and it throws as it did', async () => {
    const lead = await ensureProjectLead('Orchard')
    for (let i = 0; i < 4; i++) {
      await fileThreadMessage(lead.id, {
        text: `Is row ${i} of the orchard pruned?`, via: 'chat', at: new Date().toISOString(), newThreadId: `th-orchard${String(i).padStart(5, '0')}`,
      } as never)
    }
    const dbPath = path.join(WALNUT_HOME, 'refused-test.sqlite')
    const refusing = createSearchIndex({ dbPath, kinds: { thread: { weight: 0.9 } } })
    try {
      // The third document of the one batch is refused: in the batch, and when it is tried alone.
      let seen = 0
      let refusedRef = ''
      const write = (doc: Parameters<SearchIndex['upsert']>[0]) => {
        if (++seen === 3 && !refusedRef) refusedRef = doc.ref
        if (doc.ref === refusedRef) throw new Error('refused')
        refusing.upsert(doc)
      }
      await expect(syncThreadNodes(refusing, [lead.id], write, true)).rejects.toThrow('refused')
      const kept = refusing.db.prepare('SELECT COUNT(*) n FROM doc WHERE kind = ?').get('thread') as { n: number }
      // The two before it are in the index, as when every document was its own write.
      expect(kept.n).toBe(2)
    } finally {
      refusing.close()
    }
  })
})

describe('the thread vector backfill', () => {
  const answer = (over: Partial<BackfillVectorsResult>): BackfillVectorsResult => ({ embedded: 0, drained: false, cursor: null, ...over })

  it('pauses between batches by its caller\'s pacing and reports drained', async () => {
    const replies = [
      answer({ embedded: 16, scanned: 16, cursor: { updatedAt: 1, id: 1 } }),
      answer({ embedded: 16, scanned: 16, cursor: { updatedAt: 2, id: 2 } }),
      answer({ embedded: 3, scanned: 3, drained: true }),
    ]
    const fake = { backfillVectors: vi.fn(async () => replies.shift()!) } as unknown as SearchIndex
    // After a batch: the walk's pause (1 ms); before the first and after each wait: nothing owed.
    const pace = vi.fn((last: BackfillVectorsResult | null) => (last ? 1 : 0))
    expect(await backfillThreadVectors(fake, () => false, pace)).toEqual({ embedded: 35, drained: true })
    expect(pace.mock.calls.filter(([last]) => last !== null)).toHaveLength(2)
  })

  it('waits before its first batch, and after each pause, while the walk still owes a wait (the person at work)', async () => {
    const fake = { backfillVectors: vi.fn(async () => answer({ embedded: 1, scanned: 1, drained: true })) } as unknown as SearchIndex
    const owed = [120_000, 30_000, 0]
    const slept: number[] = []
    const pace = (last: BackfillVectorsResult | null) => (last ? 1 : owed.shift()!)
    expect(await backfillThreadVectors(fake, () => false, pace, async (ms) => { slept.push(ms) })).toEqual({ embedded: 1, drained: true })
    expect(slept).toEqual([120_000, 30_000])
    expect(fake.backfillVectors).toHaveBeenCalledTimes(1)
  })

  it('a stop during a wait ends the backfill without another batch', async () => {
    let stopped = false
    const fake = { backfillVectors: vi.fn(async () => answer({ embedded: 1, scanned: 1, cursor: { updatedAt: 1, id: 1 } })) } as unknown as SearchIndex
    const r = await backfillThreadVectors(fake, () => stopped, (last) => (last ? 120_000 : 0), async () => { stopped = true })
    expect(r).toEqual({ embedded: 1, drained: false })
    expect(fake.backfillVectors).toHaveBeenCalledTimes(1)
  })

  it('is not drained when the index has no embedder (nothing was scanned)', async () => {
    const fake = { backfillVectors: vi.fn(async () => answer({ drained: true })) } as unknown as SearchIndex
    expect(await backfillThreadVectors(fake, () => false, () => 0)).toEqual({ embedded: 0, drained: false })
  })
})
