/**
 * A seeded random walk of the search copy's rounds (src/core/replication/search-replica.ts), as the
 * server runs them: the leader's docs change between rounds in random order, two followers keep a
 * copy (the companion, which never rests, and a host server, which rests HOST_REST_MS after a
 * synced round), the export worker fails and recovers at random (a read that failed or was late,
 * no worker that can start), and the leader restarts now and then, which forgets what each follower
 * confirmed. Used by tests/core/search-replica-walk*.test.ts, which mock the export reads.
 *
 * Each follower is a model of the follower's side of the wire (search-replica-store.ts): its stamps
 * in a DigestMap, the docs as they came. After every round:
 *   - no doc is put twice to one follower in one round;
 *   - a follower's round that synced with no fault ends level: every key it asked for is stored at
 *     the leader's value, its digest is the leader's, and each doc it holds is the leader's export;
 *   - a round with no fault leaves no follower shown waiting, and each one that ran shows 'ready';
 *   - a follower skipped while it rests is never shown waiting.
 * At the end, the faults over and the rests run out: both followers level, both 'ready'.
 *
 * A doc's vectors are its text's here: written with the text, by a later backfill from none, or, as
 * after an edit on an index that reuses vectors, the untouched passages' first (never seq 0) and then
 * the backfill's whole layout with seq 0 last (writer.ts writeVectorsResumable). A doc's stamp
 * (search-replica-wire.ts manifestValue) says whether seq 0 is there, so that order is what sends
 * the doc again once its vectors are whole (tests/core/search-replica.test.ts pins it on a real
 * embedder). Vectors written again under the same text with other bytes, which one model never
 * does, are outside this walk: the stamp would not change.
 */
import { DigestMap } from '../../src/core/replication/search-digest.js'
import { manifestValue, type WireDoc } from '../../src/core/replication/search-replica-wire.js'
import { replicaKey } from '../../src/core/search/replica-refs.js'
import {
  HOST_REST_MS, followerSearchStatuses, noteSearchDocChange, syncSearchReplica, _resetSearchReplicaForTesting,
  type SearchReplicaDeps, type SearchReplicaRoundResult,
} from '../../src/core/replication/search-replica.js'
import { _resetRoundOutagesForTesting } from '../../src/core/replication/round-outage.js'
import { createWriter } from '../../src/lib/hybrid-search/writer.js'
import type { SearchIndex } from '../../src/lib/hybrid-search/index.js'
import type { ReplicaTarget } from '../../src/core/replication/replica-targets.js'

/** The export reads' switch the test's mock reads (search-reader.ts): reads counted from 1 in a round. */
export interface ExportFaults {
  reads: number
  failAt: number | null
  reason: 'failed' | 'late' | 'unavailable'
}

export interface ReplicaWalkSize { seed: number; docs: number; rounds: number }
export interface ReplicaWalkReport {
  rounds: number; faults: Record<string, number>; restarts: number; synced: number; skippedResting: number
  /** Edits that kept some vectors without seq 0 before the backfill. */
  partial: number
}

const HOME = '/Users/someone/.open-walnut'
const ROUND_MS = 2 * 60_000

function rng(seed: number) {
  let a = seed >>> 0
  const next = (): number => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  const int = (n: number): number => Math.floor(next() * n)
  return { next, int, pick: <T>(xs: readonly T[]): T => xs[int(xs.length)]!, chance: (p: number): boolean => next() < p }
}

/** The follower's side of the wire, in memory: what search-replica-store.ts answers, and what it holds. */
class Copy {
  readonly map = new DigestMap()
  readonly docs = new Map<string, WireDoc>()
  private readonly ids = new Map<string, number>()
  private nextId = 1
  /** This round's: the keys its manifest step asked for, and each doc put. */
  need: string[] = []
  puts: string[] = []
  constructor(readonly target: ReplicaTarget) {}

  private idOf(k: string): number {
    let id = this.ids.get(k)
    if (id === undefined) { id = this.nextId++; this.ids.set(k, id) }
    return id
  }
  private drop(k: string): void {
    const id = this.ids.get(k)
    if (id !== undefined) this.map.delete(id)
    this.docs.delete(k)
  }

  answer(body: Record<string, unknown>): Record<string, unknown> {
    if (body.op === 'status') {
      return { ok: true, enabled: true, reason: 'on', digest: this.map.digest, inSync: body.digest === this.map.digest, docs: this.map.size, vectored: this.map.countValues((v) => !v.endsWith('n')), syncedAt: null }
    }
    if (body.op === 'sync') {
      const wanted = new Map((body.entries as Array<{ k: string; h: string }>).map((e) => [e.k, e.h]))
      const removes = body.partial === true ? new Set((body.removes as string[] | undefined) ?? []) : null
      const dropped = new Set((body.drop as string[] | undefined) ?? [])
      const need = [...wanted].filter(([k, h]) => this.map.valueOfKey(k) !== h).map(([k]) => k)
      const gone = this.map.entries().filter((e) => (removes ? removes.has(e.key) || dropped.has(e.key) : true) && !wanted.has(e.key))
      for (const e of gone) this.drop(e.key)
      this.need.push(...need)
      return { ok: true, need, removed: gone.length }
    }
    if (body.op === 'put') {
      const docs = body.docs as WireDoc[]
      for (const d of docs) {
        this.puts.push(d.k)
        this.map.set(this.idOf(d.k), d.k, d.h)
        this.docs.set(d.k, d)
      }
      return { ok: true, stored: docs.length, inSync: typeof body.digest === 'string' && body.digest === this.map.digest }
    }
    return { ok: false, error: 'unknown_op' }
  }
}

function copyTarget(id: string): Copy {
  const target = {
    id, kind: id === 'companion' ? 'companion' : 'host', label: id,
    available: async () => true,
    post: async (payload: unknown) => ({ ok: true, reply: copy.answer(JSON.parse(JSON.stringify(payload)) as Record<string, unknown>) }),
  } as unknown as ReplicaTarget
  const copy = new Copy(target)
  return copy
}

class WalkMismatch extends Error {}

export async function runReplicaWalk(index: SearchIndex, faults: ExportFaults, size: ReplicaWalkSize): Promise<ReplicaWalkReport> {
  const r = rng(size.seed)
  const writer = createWriter(index.db)
  const report: ReplicaWalkReport = { rounds: 0, faults: {}, restarts: 0, synced: 0, skippedResting: 0, partial: 0 }
  let clock = 1_800_000_000_000
  let round = -1
  let what = 'load'
  const fail = (msg: string, detail: unknown): never => {
    throw new WalkMismatch(`seed ${size.seed}, round ${round} (${what}): ${msg}\n${JSON.stringify(detail, null, 1).slice(0, 3000)}`)
  }

  // The leader's docs: sessions with identifiers, names and vectors, and some tasks.
  // A doc's vectors are its text's (one model): a new text drops them (this index is keyword only),
  // and the backfill writes them now or a round later. An edit may keep some vectors first, as reuse
  // does: never seq 0, which the backfill writes after every other seq.
  const refs: Array<{ kind: string; ref: string; live: boolean; turns: number; vectored: boolean }> = []
  let partial = 0
  const vec = (k: number, s: number, turns: number): Int8Array => Int8Array.from({ length: 64 }, (_, i) => ((k * 31 + s * 7 + i + turns) % 120) + 1)
  const embed = (i: number, docId: number): void => {
    const d = refs[i]!
    const total = 1 + (d.turns % 6)
    writer.writeVectorsResumable(docId, new Map(Array.from({ length: total }, (_, s) => [s, vec(i, s, d.turns)] as const)), total)
    d.vectored = true
  }
  /** What reuse leaves after an edit: some passages' vectors, never seq 0 (the stamp says 'n'). */
  const keepSome = (i: number, docId: number): boolean => {
    const d = refs[i]!
    const total = 1 + (d.turns % 6)
    const kept = Array.from({ length: total - 1 }, (_, k) => k + 1).filter(() => r.chance(0.6))
    if (!kept.length || kept.length === total - 1) return false
    writer.writeVectorsResumable(docId, new Map(kept.map((s) => [s, vec(i, s, d.turns)] as const)), total)
    return true
  }
  const write = (i: number, embedNow: boolean): void => {
    const d = refs[i]!
    const { docId, changed } = index.upsert({
      kind: d.kind, ref: d.ref, title: `${d.kind} ${i}`, summary: 'A doc', meta: 'Project: harbour', updatedAt: 1_000 + d.turns,
      note: Array.from({ length: d.turns }, (_, t) => `turn ${t} of ${d.ref}: the marina lantern rota`).join('\n\n'),
      identifiers: [d.ref, ...Array.from({ length: 5 + (i % 20) }, (_, s) => `${i}-${s}`.padStart(40, 'c'))],
      names: d.kind === 'session' ? [`file-${i}.ts`] : [],
    })
    if (changed) d.vectored = false
    if (changed && embedNow) embed(i, docId)
    else if (changed && r.chance(0.4) && keepSome(i, docId)) partial++
    noteSearchDocChange(docId)
    d.live = true
  }
  for (let i = 0; i < size.docs; i++) {
    refs.push({ kind: i % 4 === 3 ? 'task' : 'session', ref: i % 4 === 3 ? `task-${i}` : `sess-${i}`, live: false, turns: 1 + r.int(8), vectored: false })
    write(i, r.chance(0.9))
  }
  const idOf = (i: number): number | null =>
    (index.db.prepare('SELECT id FROM doc WHERE kind = ? AND ref = ?').get(refs[i]!.kind, refs[i]!.ref) as { id: number } | undefined)?.id ?? null

  /** The leader's manifest now, and each doc as its export reads it (on this thread: the test's truth). */
  const truth = (): Map<string, string> => {
    const out = new Map<string, string>()
    for (let after = 0; ;) {
      const rows = index.replica.states(after, 500)
      if (!rows.length) break
      for (const s of rows) { const k = replicaKey(s.kind, s.ref, HOME); if (k) out.set(k, manifestValue(s.hash, s.vec)) }
      after = rows[rows.length - 1]!.id
    }
    return out
  }
  const level = (c: Copy, want: Map<string, string>, why: string): void => {
    const have = new Map(c.map.entries().map((e) => [e.key, e.value]))
    const missing = [...want].filter(([k, v]) => have.get(k) !== v).map(([k]) => k)
    const extra = [...have.keys()].filter((k) => !want.has(k))
    if (missing.length || extra.length) fail(`${c.target.id} is not level ${why}`, { missing: missing.slice(0, 20), extra: extra.slice(0, 20), missingCount: missing.length, extraCount: extra.length })
    // Each doc it holds is the leader's, as the export reads it.
    const keys = [...want.keys()]
    for (let i = 0; i < keys.length; i += 200) {
      const slice = keys.slice(i, i + 200).map((k) => { const at = k.indexOf(':'); return { key: k, kind: k.slice(0, at), ref: k.slice(at + 1) } })
      const docs = index.replica.exportDocs(slice.map(({ kind, ref }) => ({ kind, ref })))
      for (const d of docs) {
        const k = `${d.kind}:${d.ref}`
        const got = c.docs.get(k)
        const same = !!got && got.title === d.title && got.note === d.note && got.hash === d.hash && got.updatedAt === d.updatedAt
          && JSON.stringify(got.idents) === JSON.stringify(d.idents) && JSON.stringify(got.names ?? []) === JSON.stringify(d.names ?? [])
          && JSON.stringify(got.vectors) === JSON.stringify(d.vectors.map((v) => ({ s: v.seq, b: v.vec.toString('base64') })))
        if (!same) fail(`${c.target.id} holds another version of ${k} ${why}`, { held: got ? { hash: got.hash, vectors: got.vectors.length } : null, leader: { hash: d.hash, vectors: d.vectors.length } })
      }
    }
  }

  const companion = copyTarget('companion')
  const host = copyTarget('box-1')
  const copies = [companion, host]
  const deps: SearchReplicaDeps = {
    index: () => index, model: () => 'fake/model', home: HOME, mode: async () => 'on',
    targets: () => copies.map((c) => c.target), pause: () => new Promise<void>((res) => setImmediate(res)),
    restMs: (t) => (t.kind === 'companion' ? 0 : HOST_REST_MS), now: () => clock,
  }
  const statusOf = (id: string) => followerSearchStatuses(copies.map((c) => c.target)).find((s) => s.id === id)

  const oneRound = async (faulty: boolean): Promise<SearchReplicaRoundResult[]> => {
    for (const c of copies) { c.need = []; c.puts = [] }
    faults.reads = 0
    if (faulty) {
      const roll = r.next()
      if (roll < 0.25) { faults.reason = 'failed'; faults.failAt = 1 + r.int(4) }
      else if (roll < 0.35) { faults.reason = 'late'; faults.failAt = 1 + r.int(4) }
      else if (roll < 0.5) { faults.reason = 'unavailable'; faults.failAt = 1 + r.int(3) }
      else faults.failAt = null
    } else faults.failAt = null
    const planned = faults.failAt === null ? 'none' : faults.reason
    const results = await syncSearchReplica(deps)
    // A fault planned past the round's last read never happened.
    const hit = faults.failAt !== null && faults.reads >= faults.failAt
    const fault = hit ? planned : 'none'
    report.faults[fault] = (report.faults[fault] ?? 0) + 1
    const want = truth()
    for (const c of copies) {
      const res = results.find((x) => x.target === c.target.id)!
      const twice = c.puts.filter((k, i) => c.puts.indexOf(k) !== i)
      if (twice.length) fail(`${c.target.id} was sent a doc twice in one round`, { twice: twice.slice(0, 10) })
      const st = statusOf(c.target.id)
      if (res.action === 'synced' && !('local' in res && res.local)) {
        report.synced++
        const r2 = res as { inSync: boolean }
        if (!r2.inSync) fail(`${c.target.id}'s round synced with no fault and did not end level`, { result: res, need: c.need.length, puts: c.puts.length })
        const notSent = c.need.filter((k) => want.has(k) && c.map.valueOfKey(k) !== want.get(k))
        if (notSent.length) fail(`${c.target.id} asked for docs it was not sent`, { notSent: notSent.slice(0, 10), count: notSent.length })
        level(c, want, 'after its synced round')
      }
      if (res.action === 'in-sync') level(c, want, 'after a round that found it in sync')
      if ((res.action === 'synced' && (res as { inSync: boolean }).inSync) || res.action === 'in-sync') {
        if (st?.state !== 'ready' || st.waitingSince !== undefined) fail(`${c.target.id} is level and not shown ready`, { status: st })
      }
      if (res.action === 'resting') {
        report.skippedResting++
        // Resting, it is sent nothing: its copy waits for nothing, and Settings never says it does
        // unless an earlier round of its own met the fault and has not synced since.
      }
      if (fault === 'none' && st?.waitingSince !== undefined) fail(`${c.target.id} is shown waiting after a round with no fault`, { status: st, result: res })
    }
    return results
  }

  for (round = 0; round < size.rounds; round++) {
    // Changes in random order: new turns, new vectors, removes, docs back, writes of nothing new.
    const n = r.int(8)
    const did: string[] = []
    for (let k = 0; k < n; k++) {
      const i = r.int(refs.length)
      const d = refs[i]!
      const roll = r.next()
      if (!d.live) { d.turns++; write(i, r.chance(0.6)); did.push('back') }
      else if (roll < 0.1) {
        const id = idOf(i)
        if (id !== null) { noteSearchDocChange(id); writer.remove(d.kind, d.ref); d.live = false; did.push('removed') }
      } else if (roll < 0.3 && !d.vectored) { const id = idOf(i)!; embed(i, id); noteSearchDocChange(id); did.push('embedded later') }
      else if (roll < 0.4) { write(i, false); did.push('unchanged') }
      else { d.turns++; write(i, r.chance(0.6)); did.push('turn') }
    }
    if (r.chance(0.08)) {
      // A leader restart: what each follower confirmed, and the faults it knew, are gone; the copies stay.
      _resetSearchReplicaForTesting()
      _resetRoundOutagesForTesting()
      report.restarts++
      did.push('restart')
    }
    what = did.join(', ') || 'no change'
    clock += ROUND_MS
    await oneRound(true)
    report.rounds++
  }
  // The faults over, the host's rest run out: both level and ready.
  round = size.rounds
  what = 'the end'
  clock += HOST_REST_MS + ROUND_MS
  await oneRound(false)
  await oneRound(false)
  const want = truth()
  for (const c of copies) {
    level(c, want, 'at the end')
    const st = statusOf(c.target.id)
    if (st?.state !== 'ready' || st.waitingSince !== undefined) fail(`${c.target.id} is not ready at the end`, { status: st })
  }
  report.partial = partial
  return report
}
