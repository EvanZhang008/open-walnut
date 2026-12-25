/**
 * The leader's followers embed for it (the wire: search-embed-wire.ts): what the search index's
 * embedder asks while its own query worker is not warm, and before its own passage worker
 * (hybrid-search embed-elsewhere.ts). A follower qualifies while its copy of the index is on, which
 * its last copy round said (search-replica.ts): same model, enough memory, the setting not off.
 *
 *  - A query goes to the companion alone, never to a host's server.
 *  - Passages are background work: they go to the companion, or to a host with the always-on tag
 *    (hosts/capabilities.ts), never to a machine someone carries about. A tag not known is a no.
 *  - A doc's passages go to a follower whose copy may hold that doc (search-copy-filter.ts, the copy
 *    rounds' own answer, asked again for every batch). `passages` takes the doc, not a verdict, so no
 *    caller can skip it. The fastest box first (`ready`), one batch at a time, and the rest it asks for kept.
 *  - Before a follower's first passages are kept, it embeds a few this index already has vectors for,
 *    and they must agree: int8 inference rounds differently on different CPU families, and vectors of
 *    another space beside this index's would rank wrong without a word. Asked again every day, and of a
 *    follower that is another machine now. A no is kept in the index (`verdicts`), so it outlives a
 *    restart: with some 100 starts a day each one compared again, 60 s before the first passage (2026-12-25). An index with no vectors yet has nothing to compare with:
 *    its first ones are made here.
 *  - A text that ends the follower's worker rests its passages alone, and the worker proves itself on
 *    the same known passages before the next one, so a failure after that is the text's: a doc that
 *    fails twice in a row is left for this pass (`kept`), and the next pass tries it once again.
 *  - A follower that fails rests, 30 s doubling to 10 minutes; one that says why it cannot, a time
 *    that fits. One log line when it stops embedding and one when it embeds again.
 */
import { log } from '../../logging/index.js'
import { cosineInt8 } from '../../lib/hybrid-search/doc-vec-cosine.js'
import type { EmbedElsewhere, EmbedSpace, PassageSource, PassagesElsewhere } from '../../lib/hybrid-search/embed-elsewhere.js'
import type { StoredPassage } from '../../lib/hybrid-search/index.js'
import { meteredWork } from '../observability/work-memory.js'
import { replicaKey } from '../search/replica-refs.js'
import type { CloudReplicaReply } from '../cloud-ingest.js'
import type { ReplicaTarget } from './replica-targets.js'
import { noteRoundFailure, noteRoundReached } from './round-outage.js'
import type { SearchCopyFilter } from './search-copy-filter.js'
import { SEND_WITHDRAWN } from './send-withdrawn.js'
import { EMBED_MAX_CHARS, EMBED_MAX_TEXTS, vectorsFromWire, type EmbedRole } from './search-embed-wire.js'

const SCOPE = 'search embed'
/** A query's answer may take this long (a follower's model loads); its caller stops waiting long before. */
const QUERY_WAIT_MS = 20_000
const PASSAGE_TIMEOUT_MS = 60_000
const MAX_QUERIES = 4
const FAIL_REST_MS = 30_000
const FAIL_REST_MAX_MS = 10 * 60_000
/** A follower without this step (an older build), or without the memory for it. */
const LONG_REST_MS = 30 * 60_000
/** The filter or the setting could not be read here: nobody is asked for this long. */
const UNREAD_REST_MS = 30_000
/** A doc no follower could embed this often in a row is left alone: first for less than the 10 minutes to the next
 *  pass, then twice as long after each failure. A fixed time would run out for the first docs of a screen while the
 *  last ones still fail, and the walk would never get past that screen. */
const DOC_TRIES = 2
const DOC_LEFT_MS = 5 * 60_000
const DOC_LEFT_MAX_MS = 60 * 60_000
const DOCS_LEFT_MAX = 200
const REFUSED_REST_MS = 2 * 60_000
/** A follower's last answers all took longer than a caller waits: that caller's own model loads instead, for this long. */
const SLOW_FOR_MS = 30 * 60_000
const TIMES_KEPT = 3
/** Passages compared before a follower's first batch, and how alike each must be: the same up to
 *  rounding. Same model, same CPU family: 1. Another CPU family, or a build that embeds several texts
 *  in one run (0.90 at worst on 20 texts, measured 2026-12-24), can be far below. */
const PROOF_TEXTS = 4
export const PROOF_MIN_COSINE = 0.999
const DIFFERENT_REST_MS = 24 * 60 * 60_000
/** Nothing to compare with yet (a new index): nothing is embedded there, looked again after this, doubling to the next. */
const UNPROVEN_REST_MS = 60_000
const UNPROVEN_REST_MAX_MS = 10 * 60_000
/** Whether a follower may take background work is read again after this for `passagesReady`; before every batch anyway. */
const BACKGROUND_KNOWN_MS = 60_000
const PROVEN_FOR_MS = 24 * 60 * 60_000
/** A follower's measured speed counts this long; then it is measured again. */
const MEASURED_FOR_MS = 30 * 60_000
/** A batch waits at most this long for the rest a follower asked for; a longer one is `busy`. */
const PACE_WAIT_MAX_MS = 12_000

/** What the copy round knows of a follower (search-replica.ts FollowerSearchStatus). */
export interface EmbedFollowerStatus { id: string; state: string; totalMb?: number; cpus?: number }

export interface SearchEmbedLeaderDeps {
  targets: () => ReplicaTarget[]
  statuses: () => EmbedFollowerStatus[]
  /** The setting is off: nobody is asked, before the next copy round says so too. */
  off: () => Promise<boolean>
  filterFor: (target: ReplicaTarget) => Promise<SearchCopyFilter>
  /** Passages this index has vectors for (SearchIndex.storedPassages). */
  storedPassages: (limit: number, allow: (doc: { kind: string; ref: string }) => boolean) => Promise<StoredPassage[]>
  /** The follower may be given background work: the companion, or a host that stays on. Not known: false. */
  takesBackground: (target: ReplicaTarget) => Promise<boolean>
  /** Where the followers whose vectors differ are kept for the next process (the index's host meta). */
  verdicts?: { read: () => string | null; write: (value: string) => void }
  home: string
  now?: () => number
  sleep?: (ms: number) => Promise<void>
}

interface Follower {
  restUntil: Record<EmbedRole, number>
  failures: number
  /** Why it does not embed now, as the log said; null: it does. */
  resting: string | null
  /** How long its last warm queries took, newest last, and when the last was. */
  times: number[]
  timedAt: number
  /** Its vectors were compared with this index's: good until then, for the model and the machine it was then. */
  provenUntil: number
  provenAs: string
  /** Its worker failed on a passage: compared again before the next text, which also proves it works. */
  recheck: boolean
  /** Passage steps that failed in a row. */
  passageFailures: number
  /** Looks in a row that found nothing to compare it with. */
  unproven: number
  /** It may be given background work, as last read. */
  background: boolean
  backgroundAt: number
  /** The rest it asked for after its last batch ends then. */
  paceUntil: number
  /** How long a passage took there, its rest included (a moving mean); 0: not measured, or not lately. */
  passageMs: number
  measuredAt: number
}

type StepOutcome = { ok: true; vectors: Int8Array[]; reply: Record<string, unknown> }
  | { ok: false; busy: boolean; /** The step itself failed, whoever's fault. */ failed?: boolean; /** Its model was not loaded. */ cold?: boolean; /** Nothing was sent: it may not read these texts now. */ withdrawn?: boolean }

const plainSleep = (ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms).unref?.() })

export function createSearchEmbedLeader(deps: SearchEmbedLeaderDeps): EmbedElsewhere {
  const now = deps.now ?? Date.now
  const sleep = deps.sleep ?? plainSleep
  const followers = new Map<string, Follower>()
  let queries = 0
  let batchRunning = false
  /** Nobody is asked for passages before this (UNREAD_REST_MS), and why, as the log said. */
  let unread: { until: number; why: string } = { until: 0, why: '' }
  /** Docs the followers failed on, by `kind ref`: how often in a row, and left alone until when. */
  const docsLeft = new Map<string, { times: number; until: number }>()

  const stateOf = (id: string): Follower => {
    let f = followers.get(id)
    if (!f) followers.set(id, f = { restUntil: { query: 0, passage: 0 }, failures: 0, resting: null, times: [], timedAt: 0, provenUntil: 0, provenAs: '', recheck: false, passageFailures: 0, unproven: 0, background: false, backgroundAt: -Infinity, paceUntil: 0, passageMs: 0, measuredAt: 0 })
    return f
  }

  /** Read before every batch: a host can lose its tag at any time. */
  async function takesBackground(target: ReplicaTarget): Promise<boolean> {
    const f = stateOf(target.id)
    f.backgroundAt = now()
    f.background = await deps.takesBackground(target).catch(() => false)
    return f.background
  }

  /** The followers for passages, from what is known without I/O; one not read lately is read for the next look. */
  function readyForPassages(): ReplicaTarget[] {
    if (now() < unread.until) return []
    return ready('passage').filter((t) => {
      const f = stateOf(t.id)
      if (now() - f.backgroundAt >= BACKGROUND_KNOWN_MS) void takesBackground(t)
      return f.background
    })
  }

  /** The followers whose copy is on and who do not rest from `role`: one whose speed is not known yet
   *  before the others, the biggest box first; then the fastest. A big box others keep busy is slower
   *  than a small idle one (measured: 20 s a passage on 48 CPUs under a load of 170). */
  function ready(role: EmbedRole): ReplicaTarget[] {
    const on = new Map(deps.statuses().filter((s) => s.state === 'ready' || s.state === 'syncing').map((s) => [s.id, s]))
    if (on.size === 0) return []
    const size = (t: ReplicaTarget) => (on.get(t.id)?.cpus ?? 0) * 1_000_000 + (on.get(t.id)?.totalMb ?? 0)
    const speed = (t: ReplicaTarget) => { const f = stateOf(t.id); return now() - f.measuredAt < MEASURED_FOR_MS ? f.passageMs : 0 }
    return deps.targets()
      .filter((t) => on.has(t.id) && (role === 'passage' || t.kind === 'companion') && now() >= stateOf(t.id).restUntil[role])
      .sort((a, b) => speed(a) - speed(b) || size(b) - size(a))
  }

  function rest(target: ReplicaTarget, roles: readonly EmbedRole[], ms: number, why: string): void {
    const f = stateOf(target.id)
    for (const role of roles) f.restUntil[role] = now() + ms
    if (f.resting === why) return
    f.resting = why
    log.memory.info('search embed: a follower does not embed for this server now', { target: target.id, roles: roles.join(','), why, restMs: ms })
  }

  /** The follower did not do its part: a fault of the way there, or of its embedder. */
  function failed(target: ReplicaTarget, r: CloudReplicaReply & { ok: false }): void {
    const f = stateOf(target.id)
    f.failures++
    const ms = Math.min(FAIL_REST_MAX_MS, FAIL_REST_MS * 2 ** (f.failures - 1))
    f.restUntil = { query: now() + ms, passage: now() + ms }
    if (f.resting !== null) return
    const error = r.error ?? (r.status ? `HTTP ${r.status}` : r.outcome)
    f.resting = error
    noteRoundFailure(log.memory, SCOPE, target.id, error, {}, { message: 'search embed: a follower failed, it rests', answered: r.status !== undefined && r.status > 0 })
  }

  /** Its worker failed on the texts of a passage step; its queries run on another one and go on. */
  function failedPassage(target: ReplicaTarget, why: string): void {
    const f = stateOf(target.id)
    f.recheck = true
    rest(target, ['passage'], Math.min(FAIL_REST_MAX_MS, FAIL_REST_MS * 2 ** f.passageFailures++), why)
  }

  /** The followers failed on this doc's text: left alone after DOC_TRIES in a row. */
  function docFailed(key: string): boolean {
    const times = (docsLeft.get(key)?.times ?? 0) + 1
    docsLeft.delete(key)
    docsLeft.set(key, { times, until: times >= DOC_TRIES ? now() + Math.min(DOC_LEFT_MAX_MS, DOC_LEFT_MS * 2 ** (times - DOC_TRIES)) : 0 })
    if (docsLeft.size > DOCS_LEFT_MAX) for (const oldest of docsLeft.keys()) { docsLeft.delete(oldest); break }
    return times >= DOC_TRIES
  }

  async function step(target: ReplicaTarget, role: EmbedRole, texts: string[], space: EmbedSpace, stillMay?: () => Promise<boolean>): Promise<StepOutcome> {
    const r = await meteredWork('copies search embed', () => target.post(
      { kind: 'search', op: 'embed', role, space, texts, ...(role === 'query' ? { waitMs: QUERY_WAIT_MS } : {}) },
      { timeoutMs: role === 'query' ? QUERY_WAIT_MS + 2_000 : PASSAGE_TIMEOUT_MS, direct: true, // Not readable just then is a no: nothing left, and the follower did nothing wrong.
        ...(stillMay ? { stillMay: () => stillMay().catch(() => false) } : {}) },
    )).catch((err): CloudReplicaReply => ({ ok: false, outcome: 'failed', error: err instanceof Error ? err.message : String(err) }))
    if (r.ok) {
      const vectors = vectorsFromWire(r.reply.vectors, texts.length, space.dims)
      if (!vectors) { failed(target, { ok: false, outcome: 'failed', status: 200, error: 'its answer held no vectors of this space' }); return { ok: false, busy: false, failed: true } }
      const f = stateOf(target.id)
      f.failures = 0
      if (role === 'passage') f.passageFailures = 0
      noteRoundReached(log.memory, SCOPE, target.id)
      // A query it answers says nothing of a rest its passages still take.
      const back = f.resting !== null && now() >= Math.max(f.restUntil.query, f.restUntil.passage)
      if (back) log.memory.info('search embed: a follower embeds for this server again', { target: target.id, was: f.resting })
      if (back) f.resting = null
      return { ok: true, vectors, reply: r.reply }
    }
    switch (r.error) {
      case SEND_WITHDRAWN: return { ok: false, busy: false, withdrawn: true }
      case 'embed_busy': {
        if (role === 'passage') stateOf(target.id).paceUntil = now() + (Number(r.body?.retryMs) || 1_000)
        return { ok: false, busy: true, cold: r.body?.cold === true }
      }
      // An older build (the route says it knows no such step), or a copy that is off.
      case 'unknown_op': case 'unknown_kind': rest(target, ['query', 'passage'], LONG_REST_MS, r.error); break
      case 'embed_other_model': case 'search_copy_off': case 'embed_shedding': rest(target, ['query', 'passage'], REFUSED_REST_MS, r.error); break
      // Of a passage: its passage worker is closed, and its query worker is another one.
      case 'embed_unavailable': rest(target, role === 'passage' ? ['passage'] : ['query', 'passage'], REFUSED_REST_MS, r.error); break
      case 'embed_failed':
        if (role === 'passage') failedPassage(target, r.error)
        else failed(target, r)
        return { ok: false, busy: false, failed: true }
      case 'embed_no_memory': rest(target, ['passage'], LONG_REST_MS, r.error); break
      default:
        if (r.outcome === 'unsupported') rest(target, ['query', 'passage'], REFUSED_REST_MS, r.error ?? 'unsupported')
        else {
          failed(target, r)
          return { ok: false, busy: false, failed: true }
        }
    }
    return { ok: false, busy: false }
  }

  /** Who may read what at this moment: asked again before every text that leaves, since a doc can be
   *  kept local while a batch waits. */
  async function readerOf(target: ReplicaTarget): Promise<(doc: { kind: string; ref: string }) => boolean> {
    const filter = await deps.filterFor(target)
    return (d) => {
      const key = replicaKey(d.kind, d.ref, deps.home)
      return key !== null && filter.mayHold(key)
    }
  }

  /** Followers whose vectors differed, by id: what was compared (`as`), and until when that stands. */
  function differing(): Record<string, { as: string; until: number }> {
    try {
      const read = JSON.parse(deps.verdicts?.read() ?? '{}') as Record<string, { as: string; until: number }> | null
      return Object.fromEntries(Object.entries(read ?? {}).filter(([, v]) => typeof v?.as === 'string' && v.until > now() && v.until <= now() + DIFFERENT_REST_MS))
    } catch { return {} } // Not readable: compared again.
  }

  function keepDiffering(id: string, as: string): void {
    try {
      deps.verdicts?.write(JSON.stringify({ ...differing(), [id]: { as, until: now() + DIFFERENT_REST_MS } }))
    } catch (err) {
      log.memory.warn('search embed: a comparison could not be kept; the next start makes it again', { target: id, error: err instanceof Error ? err.message : String(err) })
    }
  }

  /** `target` makes this index's vectors: compared with a few it already has (the module comment). */
  async function proven(target: ReplicaTarget, space: EmbedSpace): Promise<'yes' | 'no' | 'busy'> {
    const f = stateOf(target.id)
    const box = deps.statuses().find((s) => s.id === target.id)
    const as = JSON.stringify([space, box?.cpus, box?.totalMb])
    const known = now() < f.provenUntil && f.provenAs === as
    if (known && !f.recheck) return 'yes'
    const no = differing()[target.id]
    if (no?.as === as) { rest(target, ['passage'], no.until - now(), 'other vectors'); return 'no' }
    let sample = await deps.storedPassages(PROOF_TEXTS, await readerOf(target))
    let compared = 0
    let least = 1
    while (sample.length > 0) {
      await waitForPace(f)
      sample = sample.filter(await readerOf(target))
      if (sample.length === 0) break
      const sending = sample
      const r = await step(target, 'passage', sample.map((p) => p.text.slice(0, EMBED_MAX_CHARS)), space, async () => sending.every(await readerOf(target)))
      // One of them may not go there any more: asked again without it.
      if (!r.ok && r.withdrawn) continue
      if (!r.ok) return r.busy ? 'busy' : 'no'
      pace(f, r.reply)
      r.vectors.forEach((vec, i) => { least = Math.min(least, cosineInt8(vec, sample[i]!.vec)) })
      compared += r.vectors.length
      sample = sample.slice(r.vectors.length)
    }
    // Not a fault of the follower's, so no log line.
    if (compared === 0) {
      f.restUntil.passage = now() + Math.min(UNPROVEN_REST_MAX_MS, UNPROVEN_REST_MS * 2 ** f.unproven++)
      return 'no'
    }
    f.unproven = 0
    const same = least >= PROOF_MIN_COSINE
    if (!known || !same) log.memory[same ? 'info' : 'warn'](same
      ? 'search embed: a follower makes the same vectors as this index has'
      : 'search embed: a follower makes other vectors than this index has; no text is embedded there', {
      target: target.id, texts: compared, leastCosine: Math.round(least * 10_000) / 10_000,
    })
    // Its queries go on: they are stored nowhere, and it searches its own copy of these vectors with them.
    if (!same) {
      keepDiffering(target.id, as)
      rest(target, ['passage'], DIFFERENT_REST_MS, 'other vectors')
      return 'no'
    }
    f.recheck = false
    f.provenUntil = now() + PROVEN_FOR_MS
    f.provenAs = as
    return 'yes'
  }

  function pace(f: Follower, reply: Record<string, unknown>): void {
    const ms = Number(reply.restMs)
    f.paceUntil = Number.isFinite(ms) && ms > 0 ? now() + Math.min(ms, PASSAGE_TIMEOUT_MS) : 0
  }

  async function waitForPace(f: Follower): Promise<void> {
    const left = f.paceUntil - now()
    if (left > 0) await sleep(Math.min(left, PACE_WAIT_MAX_MS))
  }

  async function batch(texts: string[], doc: PassageSource, space: EmbedSpace): Promise<PassagesElsewhere> {
    if (now() < unread.until || await deps.off()) return null
    let kept = false
    let busy = false
    let failed = false
    const crashed: Follower[] = []
    const key = `${doc.kind} ${doc.ref}`
    const left = now() < (docsLeft.get(key)?.until ?? 0)
    for (const target of ready('passage')) {
      if (!await takesBackground(target)) continue
      if (left || !(await readerOf(target))(doc)) { kept = true; continue }
      const f = stateOf(target.id)
      // One that has no room now leaves the doc to the next one.
      if (f.paceUntil - now() > PACE_WAIT_MAX_MS) { busy = true; continue }
      await waitForPace(f)
      const proof = await proven(target, space)
      if (proof !== 'yes') { busy ||= proof === 'busy'; continue }
      // Asked before the way there is opened, and once more when it is, right before the text is written
      // (`stillMay`: a host's stream can wait 25 s for its lane).
      const mayRead = async (): Promise<boolean> => (await readerOf(target))(doc)
      if (!await mayRead()) { kept = true; continue }
      const since = now()
      const r = await step(target, 'passage', texts.slice(0, EMBED_MAX_TEXTS), space, mayRead)
      if (r.ok) {
        pace(f, r.reply)
        // A cold one is its model's load, not its speed.
        if (r.reply.cold !== true) {
          const each = (now() - since + Math.max(0, f.paceUntil - now())) / r.vectors.length
          f.passageMs = f.passageMs > 0 && now() - f.measuredAt < MEASURED_FOR_MS ? f.passageMs * 0.7 + each * 0.3 : each
          f.measuredAt = now()
        }
        docsLeft.delete(key)
        return { rows: r.vectors, by: target.id }
      }
      kept ||= r.withdrawn === true
      busy ||= r.busy
      failed ||= r.failed === true
      if (f.recheck) crashed.push(f)
    }
    if (failed && docFailed(key)) {
      kept = true
      // The text's fault, not theirs: the docs after it go on at once, once the worker proved itself again.
      for (const f of crashed) f.restUntil.passage = 0
    }
    return busy ? 'busy' : kept ? 'kept' : null
  }

  return {
    queryReady(withinMs) {
      if (queries >= MAX_QUERIES) return false
      const [companion] = ready('query')
      if (!companion) return false
      const f = stateOf(companion.id)
      const slow = f.times.length >= TIMES_KEPT && Math.min(...f.times) > withinMs && now() - f.timedAt < SLOW_FOR_MS
      return !slow
    },
    async query(text, space) {
      const [companion] = ready('query')
      if (!companion || queries >= MAX_QUERIES) return null
      queries++
      try {
        if (await deps.off()) return null
        const since = now()
        const r = await step(companion, 'query', [text.slice(0, EMBED_MAX_CHARS)], space)
        const took = now() - since
        // A cold answer is its model's load, not what the next one takes. No answer after the whole wait
        // it was given is a slow one (a refusal at once says nothing of its speed).
        if (r.ok ? r.reply.cold !== true : r.busy && !r.cold && took >= QUERY_WAIT_MS * 0.9) {
          const f = stateOf(companion.id)
          f.times = [...f.times, took].slice(-TIMES_KEPT)
          f.timedAt = now()
        }
        if (!r.ok) return null
        return { vec: r.vectors[0]!, by: companion.id }
      } catch (err) {
        log.memory.warn('search embed: a query could not be sent', { error: err instanceof Error ? err.message : String(err) })
        return null
      } finally {
        queries--
      }
    },
    passagesReady: () => readyForPassages().length > 0,
    async passages(texts, doc, space) {
      if (batchRunning) return 'busy'
      batchRunning = true
      try {
        return await batch(texts, doc, space)
      } catch (err) {
        // This server's own reads failed (the filter, the setting): asked again at once, it would be
        // four times a second.
        const why = err instanceof Error ? err.message : String(err)
        if (why !== unread.why || now() - unread.until > UNREAD_REST_MS * 4) log.memory.warn('search embed: passages could not be sent; asked again in 30 s', { error: why })
        unread = { until: now() + UNREAD_REST_MS, why }
        return null
      } finally {
        batchRunning = false
      }
    },
  }
}
