/**
 * A copy round reads the docs it sends on the index's export worker, never on the loop
 * (src/core/replication/search-replica.ts sendManifest, src/lib/hybrid-search/index.ts exportOffLoop).
 *
 * Why (2026-12-15): the round ran every 2 minutes and read each doc it sent on the event loop,
 * its row, its ident and name rows and every vector: about 20,000 docs a day, 49 ms at the median
 * and up to 245 ms a call on the Mac with the pages out of the OS cache (its stall lines of
 * 2026-12-11 to 14).
 *
 * Pinned: a round of 200 session docs (100 SHAs, names, 30 vectors of 1 KB each) runs none of the
 * export's statements on this thread, by the SQLite call observer the blocking-call ledger uses;
 * the loop's longest hold in the round (its CPU between two turns, loopHoldMs) stays under the loop
 * budget; the docs sent are the docs the loop's own export reads. A worker that fails reads nothing
 * on the loop either: the round ends, no put carries a doc of the read that failed nor the digest,
 * and the next round, the worker well again, sends the same docs.
 *
 * A fault of this machine is no follower's: no worker can start ('unavailable') waits every
 * follower for the next round, one warn for all; one read that failed or was late fails only that
 * follower's round, and the others run theirs. Each follower whose copy waits says so in its status,
 * since when, with what it showed last, until a round gets through.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-search-replica-export-off-loop', { CLOUD_MODE: false }))
// The index handles' search readers, as they are, but for a switch that makes the export reads after
// the first `failFrom`, and the reads numbered in `failOnly` (from 1), reject as a worker does that
// is late, fails or cannot start (search-reader.ts SearchWorkerError, `reason`). `refs`: the refs
// each export read asked for. `opsOf`: the ops each reader was asked, by the order the readers were made.
const exportReads = vi.hoisted(() => ({
  failFrom: Infinity, failOnly: new Set<number>(), reason: 'failed' as 'late' | 'failed' | 'unavailable',
  refs: [] as string[][], opsOf: [] as Array<Set<string>>,
}))
vi.mock('../../src/lib/hybrid-search/search-reader.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/lib/hybrid-search/search-reader.js')>()
  return {
    ...real,
    searchReader: (...args: Parameters<typeof real.searchReader>) => {
      const reader = real.searchReader(...args)
      const ops = new Set<string>()
      exportReads.opsOf.push(ops)
      return Object.assign(Object.create(reader) as typeof reader, {
        read: ((req, opts) => {
          ops.add(req.op)
          if (req.op !== 'export') return reader.read(req, opts)
          exportReads.refs.push(req.keys.map((k) => k.ref))
          const n = exportReads.refs.length
          return n > exportReads.failFrom || exportReads.failOnly.has(n)
            ? Promise.reject(new real.SearchWorkerError(`the export worker ${exportReads.reason === 'unavailable' ? 'could not start' : 'failed a moment ago'}`, exportReads.reason, 1))
            : reader.read(req, opts)
        }) as typeof reader.read,
      })
    },
  }
})

import { createSearchIndex, type SearchIndex } from '../../src/lib/hybrid-search/index.js'
import { createWriter } from '../../src/lib/hybrid-search/writer.js'
import { setSqliteCallObserver } from '../../src/lib/sqlite.js'
import { LOOP_SQLITE_BUDGET_MS } from '../../src/core/sqlite-loop-budget.js'
import * as wiring from '../../src/core/search/wiring.js'
import { EXPORT_BATCH, followerSearchStatuses, noteSearchDocChange, syncSearchReplica, _resetSearchReplicaForTesting, type SearchReplicaDeps } from '../../src/core/replication/search-replica.js'
import { _resetRoundOutagesForTesting } from '../../src/core/replication/round-outage.js'
import { searchLaneOn } from '../../src/core/search/search-lane.js'
import { refOfReplicaKey } from '../../src/core/search/replica-refs.js'
import type { ReplicaTarget } from '../../src/core/replication/replica-targets.js'
import { loopHoldMs } from '../helpers/wall-clock-cures.js'
import { log } from '../../src/logging/index.js'

const HOME = '/Users/someone/.open-walnut'
const DOCS = 200
let dir = ''
let index: SearchIndex

/** What the export reads (replica.ts exportReplicaDocs), and nothing else. */
const EXPORT_SQL = /FROM ident\b|SELECT seq, vec, pkey FROM doc_vec|SELECT id, kind, ref, title, summary, note, meta/

const shas = (d: number): string[] => Array.from({ length: 100 }, (_, i) => `${d}-${i}`.padStart(40, 'c'))
const vec1k = (d: number, s: number): Int8Array => Int8Array.from({ length: 1024 }, (_, i) => ((d * 31 + s * 7 + i) % 120) + 1)
const turns = (d: number): string => Array.from({ length: 30 }, (_, t) => `turn ${t} of session ${d}: the marina lantern rota and the cedar dock paint`).join('\n\n')

beforeAll(() => {
  // A process's first log line sets up its stderr stream and the redaction patterns, about 20 ms
  // of this thread once (measured 2026-12-15; every later line costs under 1 ms). The server has
  // written many lines before its first copy round; this test's worker has written none.
  log.memory.info('search replica export test: the logger is set up before the round')
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wn-replica-export-'))
  index = createSearchIndex({ dbPath: path.join(dir, 'search.sqlite'), kinds: wiring.SEARCH_V2_KIND_WEIGHTS })
  const writer = createWriter(index.db)
  index.db.transaction(() => {
    for (let d = 0; d < DOCS; d++) {
      const { docId } = index.upsert({
        kind: 'session', ref: `sess-${d}`, title: `Session ${d}`, summary: 'A session', note: turns(d), meta: 'Project: harbour',
        updatedAt: 1_000 + d, identifiers: [`sess-${d}`, ...shas(d)], names: [`file-${d}.ts`, `notes-${d}.md`],
      })
      writer.writeVectors(docId, Array.from({ length: 30 }, (_, s) => vec1k(d, s)))
    }
  })()
}, 120_000)

afterAll(() => {
  index.close()
  fs.rmSync(dir, { recursive: true, force: true })
})

afterEach(() => {
  exportReads.failFrom = Infinity
  exportReads.failOnly = new Set()
  exportReads.reason = 'failed'
  exportReads.refs = []
  _resetRoundOutagesForTesting()
  vi.restoreAllMocks()
  setSqliteCallObserver(null)
  _resetSearchReplicaForTesting()
})

/** A follower that needs every doc and keeps nothing: what crossed is in `sent`, each put in `puts`. */
function follower(sent: Array<Record<string, unknown>>, puts: Array<{ docs: number; digest: boolean }> = [], id = 'companion'): ReplicaTarget {
  return {
    id, kind: id === 'companion' ? 'companion' : 'host', label: id,
    available: async () => true,
    post: async (payload) => {
      const body = JSON.parse(JSON.stringify(payload)) as Record<string, unknown>
      if (body.op === 'status') return { ok: true, reply: { ok: true, enabled: true, digest: 'never', docs: 0, vectored: 0 } }
      if (body.op === 'sync') return { ok: true, reply: { ok: true, need: (body.entries as Array<{ k: string }>).map((e) => e.k), removed: 0 } }
      const docs = body.docs as Array<Record<string, unknown>>
      sent.push(...docs)
      puts.push({ docs: docs.length, digest: body.digest !== undefined })
      return { ok: true, reply: { ok: true, stored: docs.length, inSync: body.digest !== undefined } }
    },
  } as ReplicaTarget
}

function deps(...targets: ReplicaTarget[]): SearchReplicaDeps {
  return { index: () => index, model: () => 'fake/model', home: HOME, mode: async () => 'on', targets: () => targets, pause: () => new Promise<void>((r) => setImmediate(r)), restMs: () => 0 }
}

/**
 * A doc changed since the followers synced, so the next round has a doc to export (a round that
 * finds nothing changed sends only its digest, and no export runs). The server tells the round of a
 * changed doc (wiring.ts onDocChange); this index has no wiring.
 */
let edits = 0
const touch = (_n?: number) => noteSearchDocChange(index.upsert({
  kind: 'session', ref: 'sess-0', title: 'Session 0', summary: 'A session', note: `${turns(0)}\n\nedit ${++edits}`, meta: 'Project: harbour',
  updatedAt: 5_000 + edits, identifiers: ['sess-0', ...shas(0)], names: ['file-0.ts', 'notes-0.md'],
}).docId)

/** The SQL each call on this thread ran, as the blocking-call ledger sees it. */
function loopCalls(): string[] {
  const calls: string[] = []
  setSqliteCallObserver({ begin: () => null, end: (source) => { calls.push(source) } })
  return calls
}

/** The docs as the loop's own export reads them, by key, in the wire's terms. */
function expectedWire(sent: Array<Record<string, unknown>>): Array<Record<string, unknown>> {
  return sent.map((w) => {
    const at = refOfReplicaKey(String(w.k), HOME)!
    const [doc] = index.replica.exportDocs([at])
    return {
      k: w.k, h: w.h, title: doc!.title, summary: doc!.summary, note: doc!.note, meta: doc!.meta, updatedAt: doc!.updatedAt, hash: doc!.hash,
      idents: doc!.idents, names: doc!.names, vectors: doc!.vectors.map((v) => ({ s: v.seq, b: v.vec.toString('base64') })),
    }
  })
}

describe('a copy round reads the docs it sends off the loop', () => {
  it('200 session docs: no export statement on this thread, no turn of the loop over the budget, the same docs', async () => {
    const sent: Array<Record<string, unknown>> = []
    const calls = loopCalls()
    const hold = loopHoldMs()
    const [r] = await syncSearchReplica(deps(follower(sent)))
    const heldMost = hold.stop()
    setSqliteCallObserver(null)
    expect(r).toMatchObject({ action: 'synced', need: DOCS, sent: DOCS, inSync: true })
    expect(calls.filter((sql) => EXPORT_SQL.test(sql))).toEqual([])
    expect(heldMost).toBeLessThan(LOOP_SQLITE_BUDGET_MS) // wall-clock-ok: loopHoldMs reads the loop thread's CPU clock
    expect(sent).toHaveLength(DOCS)
    expect(sent).toEqual(expectedWire(sent))
    expect((sent[0]!.idents as string[]).length).toBe(101)
    expect((sent[0]!.vectors as unknown[]).length).toBe(30)
    // EXPORT_SQL still names the export's statements: the loop's own export of one doc runs all four
    // here (a reworded statement would let the check above pass while the loop read it).
    const control = loopCalls()
    index.replica.exportDocs([{ kind: 'session', ref: 'sess-7' }])
    setSqliteCallObserver(null)
    expect(control.filter((sql) => EXPORT_SQL.test(sql))).toHaveLength(4)
  }, 120_000)

  it('an export and a search never share a worker: the export has a reader of its own', async () => {
    const sent: Array<Record<string, unknown>> = []
    const round = syncSearchReplica(deps(follower(sent)))
    // A search while the round exports, as he types one.
    await searchLaneOn(index, 'marina lantern', { limit: 5, semanticDeadlineMs: 0 })
    const [r] = await round
    expect(r).toMatchObject({ action: 'synced', sent: DOCS })
    const exporting = exportReads.opsOf.filter((ops) => ops.has('export'))
    expect(exporting).toHaveLength(1)
    expect([...exporting[0]!]).toEqual(['export'])
    expect(exportReads.opsOf.some((ops) => ops.has('keyword'))).toBe(true)
  }, 120_000)

  it('a worker that fails every read: nothing is read here, nothing is put, the round fails', async () => {
    exportReads.failFrom = 0
    const sent: Array<Record<string, unknown>> = []
    const puts: Array<{ docs: number; digest: boolean }> = []
    const calls = loopCalls()
    const [r] = await syncSearchReplica(deps(follower(sent, puts)))
    setSqliteCallObserver(null)
    expect(r).toMatchObject({ action: 'failed', error: expect.stringContaining('nothing is read on the loop') })
    expect(calls.filter((sql) => EXPORT_SQL.test(sql))).toEqual([])
    expect(puts).toEqual([])
  }, 120_000)

  it('a worker that fails partway: no doc of the failed read and no digest goes, and the next round sends the same docs', async () => {
    exportReads.failFrom = 1
    const sent: Array<Record<string, unknown>> = []
    const puts: Array<{ docs: number; digest: boolean }> = []
    const calls = loopCalls()
    const [r] = await syncSearchReplica(deps(follower(sent, puts)))
    setSqliteCallObserver(null)
    expect(r).toMatchObject({ action: 'failed' })
    expect(calls.filter((sql) => EXPORT_SQL.test(sql))).toEqual([])
    // The first read's docs went whole (each the loop's own export of it), none of the second's.
    const [first, second] = exportReads.refs
    expect(EXPORT_BATCH).toBe(16)
    expect(first).toHaveLength(EXPORT_BATCH)
    expect(second).toHaveLength(EXPORT_BATCH)
    expect(puts.length).toBeGreaterThan(0)
    expect(puts.every((p) => !p.digest)).toBe(true)
    expect(sent.length).toBeGreaterThan(0)
    expect(sent.every((w) => first!.includes(refOfReplicaKey(String(w.k), HOME)!.ref))).toBe(true)
    expect(sent).toEqual(expectedWire(sent))

    // The worker well again: the next round sends every doc, the same as the loop's export.
    exportReads.failFrom = Infinity
    const again: Array<Record<string, unknown>> = []
    const calls2 = loopCalls()
    const [r2] = await syncSearchReplica(deps(follower(again)))
    setSqliteCallObserver(null)
    expect(r2).toMatchObject({ action: 'synced', sent: DOCS, inSync: true })
    expect(calls2.filter((sql) => EXPORT_SQL.test(sql))).toEqual([])
    expect(again).toHaveLength(DOCS)
    expect(again).toEqual(expectedWire(again))
  }, 120_000)

  it('no export worker can start: one warn for every follower, not a round failed on each, and ends with one info', async () => {
    const warns: Array<[string, Record<string, unknown> | undefined]> = []
    const infos: string[] = []
    vi.spyOn(log.memory, 'warn').mockImplementation((m: string, meta?: Record<string, unknown>) => { warns.push([m, meta]) })
    vi.spyOn(log.memory, 'info').mockImplementation((m: string) => { infos.push(m) })
    exportReads.failFrom = 0
    exportReads.reason = 'unavailable'
    const companionSent: Array<Record<string, unknown>> = []
    const hostSent: Array<Record<string, unknown>> = []
    const companion = follower(companionSent)
    const host = follower(hostSent, [], 'host:box-1')
    const hostPosts = vi.spyOn(host, 'post')
    for (let round = 0; round < 3; round++) {
      const results = await syncSearchReplica(deps(companion, host))
      expect(results).toEqual([
        expect.objectContaining({ target: 'companion', action: 'failed', local: 'unavailable' }),
        expect.objectContaining({ target: 'host:box-1', action: 'failed', local: 'unavailable' }),
      ])
    }
    // One warn in three rounds of two followers, naming no follower; no "round failed".
    expect(warns.filter(([m]) => m.startsWith('search replica'))).toEqual([
      ['search replica: this machine cannot read the docs to copy (its export worker), the rounds wait for it', { error: expect.stringContaining('nothing is read on the loop') }],
    ])
    expect(warns.map(([, meta]) => meta?.error)).toEqual([expect.stringContaining('the export worker could not start')])
    // The second follower is not asked at all while this machine cannot export, nor shown as failing.
    expect(hostPosts).not.toHaveBeenCalled()
    expect(followerSearchStatuses().map((st) => st.state)).not.toContain('error')

    exportReads.failFrom = Infinity
    const results = await syncSearchReplica(deps(companion, host))
    expect(results.map((r) => r.action)).toEqual(['synced', 'synced'])
    expect(infos.filter((m) => m === 'search replica: this machine runs its rounds again')).toHaveLength(1)
    expect(companionSent).toHaveLength(DOCS)
    expect(hostSent).toHaveLength(DOCS)
  }, 120_000)

  it('one follower\'s read fails: only its round fails, the next follower syncs in the same round, and its fault ends with its next round', async () => {
    const warns: Array<[string, Record<string, unknown> | undefined]> = []
    const infos: string[] = []
    vi.spyOn(log.memory, 'warn').mockImplementation((m: string, meta?: Record<string, unknown>) => { warns.push([m, meta]) })
    vi.spyOn(log.memory, 'info').mockImplementation((m: string) => { infos.push(m) })
    // The first export read of the round, the companion's, fails; every other read is well.
    exportReads.failOnly = new Set([1])
    const companionSent: Array<Record<string, unknown>> = []
    const hostSent: Array<Record<string, unknown>> = []
    const results = await syncSearchReplica(deps(follower(companionSent), follower(hostSent, [], 'host:box-1')))
    expect(results).toEqual([
      expect.objectContaining({ target: 'companion', action: 'failed', local: 'failed' }),
      expect.objectContaining({ target: 'host:box-1', action: 'synced', sent: DOCS, inSync: true }),
    ])
    expect(companionSent).toEqual([])
    expect(hostSent).toHaveLength(DOCS)
    expect(warns.filter(([m]) => m.startsWith('search replica'))).toEqual([
      ['search replica: this machine could not read docs a follower needs (its export worker), its next round tries again', expect.objectContaining({ target: 'companion', reason: 'failed' })],
    ])
    const [companion, host] = followerSearchStatuses()
    expect(companion).toMatchObject({ id: 'companion', state: 'syncing', waitingSince: expect.any(Number), error: expect.stringContaining('the export worker failed') })
    expect(host).toMatchObject({ id: 'host:box-1', state: 'ready', docs: DOCS })
    expect(host!.waitingSince).toBeUndefined()

    exportReads.failOnly = new Set()
    const again = await syncSearchReplica(deps(follower(companionSent), follower(hostSent, [], 'host:box-1')))
    expect(again.map((r) => r.action)).toEqual(['synced', 'synced'])
    expect(companionSent).toHaveLength(DOCS)
    expect(infos.filter((m) => m === 'search replica (companion): this machine runs its rounds again')).toHaveLength(1)
    expect(followerSearchStatuses()[0]).toMatchObject({ state: 'ready', docs: DOCS })
    expect(followerSearchStatuses()[0]!.waitingSince).toBeUndefined()
  }, 120_000)

  it('while this machine cannot export, every follower, the one that met it and the ones skipped, says its copy waits, since when, with its last sync, until a round gets through', async () => {
    const companion = follower([])
    const host = follower([], [], 'host:box-1')
    const first = await syncSearchReplica(deps(companion, host))
    expect(first.map((r) => r.action)).toEqual(['synced', 'synced'])
    const synced = followerSearchStatuses()
    expect(synced.map((st) => st.state)).toEqual(['ready', 'ready'])
    const lastSync = synced.map((st) => st.syncedAt)
    expect(lastSync.every((t) => typeof t === 'number' && t > 0)).toBe(true)

    exportReads.failFrom = exportReads.refs.length
    exportReads.reason = 'unavailable'
    const waiting: number[] = []
    for (let round = 0; round < 2; round++) {
      touch(round)
      await syncSearchReplica(deps(companion, host))
      const statuses = followerSearchStatuses()
      expect(statuses).toEqual([
        expect.objectContaining({ id: 'companion', state: 'syncing', docs: DOCS, syncedAt: lastSync[0], waitingSince: expect.any(Number), error: expect.stringContaining('could not start') }),
        expect.objectContaining({ id: 'host:box-1', state: 'syncing', docs: DOCS, syncedAt: lastSync[1], waitingSince: expect.any(Number), error: expect.stringContaining('could not start') }),
      ])
      waiting.push(...statuses.map((st) => st.waitingSince!))
    }
    // One fault, since its first round.
    expect(new Set(waiting).size).toBe(1)

    exportReads.failFrom = Infinity
    await syncSearchReplica(deps(companion, host))
    const back = followerSearchStatuses()
    expect(back.map((st) => [st.state, st.waitingSince, st.error])).toEqual([['ready', undefined, undefined], ['ready', undefined, undefined]])
    expect(back.every((st, i) => st.syncedAt! >= lastSync[i]!)).toBe(true)
  }, 120_000)

  it('a follower that showed no copy before the round (off) and meets the fault in it says its copy waits, not its old state', async () => {
    let enabled = false
    const companion = follower([])
    const post = companion.post.bind(companion)
    companion.post = (async (payload: Record<string, unknown>) => {
      if (payload.op === 'status' && !enabled) return { ok: true, reply: { ok: true, enabled: false, reason: 'off' } }
      return post(payload as never)
    }) as typeof companion.post
    await syncSearchReplica(deps(companion))
    expect(followerSearchStatuses()[0]).toMatchObject({ state: 'off' })

    // Turned on: this round reaches it, it asks for every doc, and the export fails.
    enabled = true
    exportReads.failFrom = exportReads.refs.length
    const [r] = await syncSearchReplica(deps(companion))
    expect(r).toMatchObject({ action: 'failed', local: 'failed' })
    expect(followerSearchStatuses()[0]).toMatchObject({ state: 'syncing', waitingSince: expect.any(Number), error: expect.stringContaining('the export worker failed') })
  }, 120_000)

  it('a host the round skips while it rests is not shown waiting, so the end of the fault leaves no stale wait', async () => {
    const companion = follower([])
    const host = follower([], [], 'host:box-1')
    // As the server's: a host rests 10 minutes after a sync (searchReplicaRestFor), the companion not.
    const resting = (): SearchReplicaDeps => ({ ...deps(companion, host), restMs: (t) => (t.kind === 'host' ? 10 * 60_000 : 0) })
    expect((await syncSearchReplica(resting())).map((r) => r.action)).toEqual(['synced', 'synced'])

    touch()
    exportReads.failFrom = exportReads.refs.length
    exportReads.reason = 'unavailable'
    const during = await syncSearchReplica(resting())
    expect(during).toEqual([
      expect.objectContaining({ target: 'companion', action: 'failed', local: 'unavailable' }),
      { target: 'host:box-1', action: 'resting' },
    ])
    const [, hostDuring] = followerSearchStatuses()
    expect(hostDuring).toMatchObject({ state: 'ready', docs: DOCS })
    expect(hostDuring!.waitingSince).toBeUndefined()

    exportReads.failFrom = Infinity
    const after = await syncSearchReplica(resting())
    expect(after.map((r) => r.action)).toEqual(['synced', 'resting'])
    expect(followerSearchStatuses().map((st) => [st.state, st.waitingSince])).toEqual([['ready', undefined], ['ready', undefined]])
  }, 120_000)
})
