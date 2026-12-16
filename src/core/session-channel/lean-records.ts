/**
 * Lean records on the session channel (channel.ts): to a leader that reads them (its resume names
 * this build's lean token, READS_LEAN_RECORDS), a host leaves out of each facts frame what it
 * already sent on the same link and has not changed since, and the leader's end puts it back
 * before anything applies the record, so every reader on the leader sees exactly the record the
 * host's log holds.
 *
 * Why (2026-12-15): one host's facts frames were 142.6 MB in ten minutes on the Mac's server
 * (3,223 frames of about 44 KB, a steady 5 a second all day, no reconnect), and the same bytes
 * again as the stream's base64 pieces (191.4 MB): each parsed twice, decoded and parsed again on
 * the leader, while its footprint climbed 3.4 GB to 6.1 GB. The heavy records are whole snapshots
 * said again on every change: the background ledger (`session:background-tasks`, every task the
 * session ever ran, about four times a second while agents work; 206 rows and 160 KB measured on a
 * page socket, src/web/ws/lean-frames.ts), and every `live` record, the session's whole mirrored
 * state with that same ledger inside it, once a second while its CLI writes.
 *
 * What is left out, per link:
 *   - a ledger (a `session:background-tasks` fact's data, a `live` state's `backgroundTasks`): its
 *     rows that did not change, by the page socket's own shaper and cache (lean-frames.ts,
 *     lib/ws-lean-cache.ts), keyed by the ledger's session;
 *   - any field of at least `minFieldBytes` of a `live` state, a ledger or another snapshot fact
 *     (SNAPSHOT_FACTS) whose JSON did not change since this link last carried it for the same
 *     session and record kind (`leanFields: {v, omit, keep, raw?}`; a field left out rides as null;
 *     `raw`: the record's own field of that name, carried inside the block so it is never misread).
 *
 * The rules (LEAN_RECORD_RULES: the kinds, the block, the version, the limits, the ledger rows'
 * own rules) are signed into the token: a host leans only to a leader whose token is its own, so
 * two builds that lean differently send each other whole records. Both ends keep the same state
 * because they see the same records in the same order and walk each one the same way (visit():
 * the same keys touched in the same order, a `drop` forgetting its session on both): the host
 * shapes each record once, as it sends it to this reader; the leader rebuilds every record of
 * every lean frame as it arrives, before any is skipped. Each lean frame is numbered (`lean: n`
 * on the facts frame, 1, 2, ... per link): the leader rebuilds only frames so marked (a host that
 * declined the token sends records as they are, a field of theirs named like the block included),
 * and only the next number, so a frame lost on a link that stays open (one that did not parse)
 * never lets an older kept value stand in for the one it missed.
 *
 * A record the leader cannot rebuild (a frame out of turn, a row or field it was never sent, a
 * block it does not know) is a broken link: it closes, the host's next link starts both ends empty
 * from the leader's own position, and that host's links carry whole records for an hour
 * (noteLeanRebuildFailed), so a failure that repeats never loops. Nothing on disk changes: the log
 * keeps whole records.
 *
 * Read only: rebuilt records share the values the leader keeps (a 200-row ledger is not copied four
 * times a second), so a reader on the leader never edits a record's data in place (channel.ts
 * AppliedFact). Nothing is frozen in production; lean-records-rules.test.ts runs the leader's
 * readers on deep-frozen rebuilt records, so one that edits in place fails there.
 */
import crypto from 'node:crypto'
import type { FactRecord } from './fact-log.js'
import { SNAPSHOT_FACTS } from './event-classes.js'
import { leanShaper, newLeanState, type LeanState } from '../../web/ws/lean-frames.js'
import { LeanFrameCache } from '../../lib/ws-lean-cache.js'
import { LEAN_BACKGROUND_EVENT, LEAN_FIELD_MIN_BYTES, LEAN_SIGNATURE, touchLru } from '../../lib/ws-lean-protocol.js'
import { noteWireText } from '../observability/wire-text.js'

/** Everything both ends must agree on to lean a link. Each key is signed into the token (leanRecordsToken). */
export interface LeanRecordRules {
  /** The record kinds leaned. */
  readonly names: readonly string[]
  /** The field block's version. */
  readonly fieldsVersion: number
  /** The field block's key (the ledger's own row block is `lean`). */
  readonly block: string
  /** A field whose JSON is shorter rides always. */
  readonly minFieldBytes: number
  /** At most this many (session, kind) field sets are kept per link, the least recently sent going first. */
  readonly maxFieldSets: number
  /** The ledger rows' own rules (version, caps, event names): lib/ws-lean-protocol.ts LEAN_SIGNATURE. */
  readonly ledger: string
}

/** This build's rules: `live` and every whole-snapshot fact. Ratchet: tests/core/session-channel/lean-records-rules.test.ts. */
export const LEAN_RECORD_RULES: LeanRecordRules = Object.freeze({
  names: Object.freeze([...new Set(['live', ...SNAPSHOT_FACTS])].sort()),
  fieldsVersion: 1,
  block: 'leanFields',
  minFieldBytes: LEAN_FIELD_MIN_BYTES,
  maxFieldSets: 500,
  ledger: LEAN_SIGNATURE,
})
export const LEAN_RECORD_NAMES: ReadonlySet<string> = new Set(LEAN_RECORD_RULES.names)
export const LEAN_MAX_FIELD_SETS = LEAN_RECORD_RULES.maxFieldSets

/** The token a leader of `rules` names on its resume: a hash over every key of the rules, the kinds in any order. */
export function leanRecordsToken(rules: LeanRecordRules): string {
  const canonical = Object.keys(rules).sort().map((k) => {
    const v = (rules as unknown as Record<string, unknown>)[k]
    return [k, k === 'names' ? [...new Set(rules.names)].sort() : v]
  })
  const sig = crypto.createHash('sha256').update(JSON.stringify(canonical)).digest('base64url').slice(0, 16)
  return `lean-records-${rules.fieldsVersion}-${sig}`
}
/** This build's token. */
export const READS_LEAN_RECORDS = leanRecordsToken(LEAN_RECORD_RULES)
const tokenOf = (rules: LeanRecordRules): string => (rules === LEAN_RECORD_RULES ? READS_LEAN_RECORDS : leanRecordsToken(rules))

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v)
const hash = (s: string): string => crypto.createHash('sha1').update(s).digest('base64')
const ledgerKey = (d: Obj): string | null => (typeof d.sessionId === 'string' ? `ledger\n${d.sessionId}` : null)
/** Every field-set key of a session (visit's keys), for a drop. */
const keysOf = (names: ReadonlySet<string>, sid: string): string[] => [...[...names].map((n) => `${n}\n${sid}`), `ledger\n${sid}`]

/** What one end does at each keyed set of a record; null: the record cannot be rebuilt. */
interface Ops {
  ledger(d: Obj): Obj | null
  fields(key: string, o: Obj, skip?: string): Obj | null
  /** A record of a kind not leaned. */
  other(r: FactRecord): FactRecord | null
  /** A `drop` of the session: everything kept for it goes (the session is gone on its host). */
  forget(sid: string): void
}

/**
 * The one walk both ends make of a record: which sets it touches, under which keys, in which order
 * (a `live` state's ledger, then its own fields). Both ends' LRUs evict alike only because they
 * touch the same keys in the same order, so neither end walks a record any other way.
 */
function visit(r: FactRecord, names: ReadonlySet<string>, ops: Ops): FactRecord | null {
  if (r?.name === 'drop' && typeof r.sid === 'string') ops.forget(r.sid)
  if (!r || !names.has(r.name) || !isObj(r.data)) return ops.other(r)
  if (r.name === 'live') {
    const state = r.data.state
    if (!isObj(state)) return r
    let s = state
    if (isObj(state.backgroundTasks)) {
      const ledger = ops.ledger(state.backgroundTasks)
      if (!ledger) return null
      s = { ...state, backgroundTasks: ledger }
    }
    const whole = ops.fields(`live\n${r.sid}`, s, 'backgroundTasks')
    return whole ? { ...r, data: { ...r.data, state: whole } } : null
  }
  if (r.name === LEAN_BACKGROUND_EVENT) {
    const ledger = ops.ledger(r.data)
    return ledger ? { ...r, data: ledger } : null
  }
  const d = ops.fields(`${r.name}\n${r.sid}`, r.data)
  return d ? { ...r, data: d } : null
}

/**
 * The host's end for a reader whose resume named `reads`: a shaper when its token is this host's
 * own, else null (whole records). A new one on each resume: a host that forgot what it sent only
 * sends more, never less.
 */
export function hostLean(reads: ReadonlySet<string>, rules: LeanRecordRules = LEAN_RECORD_RULES): LeanRecordShaper | null {
  return reads.has(tokenOf(rules)) ? new LeanRecordShaper(rules) : null
}

/** The host's end, one per reader that reads lean records. */
export class LeanRecordShaper {
  private readonly ledgers: LeanState = newLeanState()
  private readonly fields = new Map<string, Map<string, string>>()
  private readonly names: ReadonlySet<string>
  private readonly ops: Ops
  private frames = 0
  /**
   * Within one frame: the ledger shaper and the JSON hash of each object already worked out (a
   * change's ledger rides in its fact and again in the `live` record after it). Never kept past
   * the frame: an object the host edits in place between frames is hashed again.
   */
  private shapers = new WeakMap<object, ReturnType<typeof leanShaper>>()
  private hashes = new WeakMap<object, string | null>()

  constructor(private readonly rules: LeanRecordRules = LEAN_RECORD_RULES) {
    this.names = new Set(rules.names)
    this.ops = {
      ledger: (d) => this.ledger(d), fields: (k, o, skip) => this.leanFields(k, o, skip), other: (r) => this.other(r),
      forget: (sid) => { for (const k of keysOf(this.names, sid)) this.fields.delete(k); this.ledgers.bg.delete(sid) },
    }
  }

  /** One facts frame of `recs` as this reader gets them (`lean`: the frame's number on this link). */
  frame(recs: readonly FactRecord[]): { recs: FactRecord[]; lean: number } {
    return { recs: this.shape(recs), lean: ++this.frames }
  }

  /** `recs` with each record that has something to leave out leaned, the rest as they are (frame() numbers them). */
  private shape(recs: readonly FactRecord[]): FactRecord[] {
    try {
      return recs.map((r) => visit(r, this.names, this.ops)!)
    } finally {
      this.shapers = new WeakMap()
      this.hashes = new WeakMap()
    }
  }

  /** The hash of `v`'s JSON when it is at least minFieldBytes long, else null. */
  private bigHash(v: unknown): string | null {
    const memo = typeof v === 'object' && v !== null
    if (memo && this.hashes.has(v)) return this.hashes.get(v) ?? null
    const json = JSON.stringify(v)
    const h = json !== undefined && json.length >= this.rules.minFieldBytes ? hash(json) : null
    if (memo) this.hashes.set(v, h)
    return h
  }

  /** A record not leaned rides as it is, unless it has a field named like the block: that one rides inside a block. */
  private other(r: FactRecord): FactRecord {
    const b = this.rules.block
    if (!isObj(r?.data) || !(b in r.data)) return r
    return { ...r, data: { ...r.data, [b]: { v: this.rules.fieldsVersion, omit: [], keep: [], raw: r.data[b] } } }
  }

  private ledger(d: Obj): Obj {
    if (!this.shapers.has(d)) this.shapers.set(d, leanShaper(LEAN_BACKGROUND_EVENT, d))
    const shaper = this.shapers.get(d)
    const rows = shaper ? shaper(this.ledgers) as Obj : d
    const key = ledgerKey(d)
    return key ? this.leanFields(key, rows, 'lean') : rows
  }

  /** `o` with each large field this link already carried, unchanged, left out (null) and named in the block. */
  private leanFields(key: string, o: Obj, skip?: string): Obj {
    const b = this.rules.block
    const raw = b in o
    const big = new Map<string, string>()
    for (const [k, v] of Object.entries(o)) {
      if (k === skip || k === b || v === undefined || v === null) continue
      const h = this.bigHash(v)
      if (h !== null) big.set(k, h)
    }
    if (big.size === 0 && !raw) { this.fields.delete(key); return o }
    const sent = this.fields.get(key)
    const out: Obj = {}
    const omit: string[] = []
    const keep: string[] = []
    for (const [k, v] of Object.entries(o)) {
      const h = big.get(k)
      // The record's own field of the block's name keeps its place; its value rides in the block.
      if (k === b) out[k] = null
      else if (h === undefined) out[k] = v
      else if (sent?.get(k) === h) { omit.push(k); out[k] = null }
      else { keep.push(k); out[k] = v }
    }
    touchLru(this.fields, key, big, this.rules.maxFieldSets)
    out[b] = { v: this.rules.fieldsVersion, omit, keep, ...(raw ? { raw: o[b] } : {}) }
    return out
  }
}

interface Block { omit: string[]; keep: string[]; hasRaw: boolean; raw: unknown }
const strings = (x: unknown): x is string[] => Array.isArray(x) && x.every((s) => typeof s === 'string')

/** The leader's end, one per link. */
export class LeanRecordRebuild {
  // Rebuilt records share the fields and rows kept here instead of copying 200 rows each time: read only (the header).
  private readonly ledgers = new LeanFrameCache({ copy: 'none' })
  private readonly fields = new Map<string, Map<string, unknown>>()
  private readonly names: ReadonlySet<string>
  private readonly ops: Ops
  private frames = 0

  constructor(private readonly rules: LeanRecordRules = LEAN_RECORD_RULES) {
    this.names = new Set(rules.names)
    this.ops = {
      ledger: (d) => this.ledger(d), fields: (k, o) => this.wholeFields(k, o), other: (r) => this.other(r),
      forget: (sid) => { for (const k of keysOf(this.names, sid)) this.fields.delete(k); this.ledgers.forgetSession(sid) },
    }
  }

  /**
   * The records of a facts frame whose mark is `lean`, whole again, in order, or null when the
   * frame cannot be rebuilt (the link is broken): it is not the next lean frame of this link (one
   * before it was lost), or one of its records cannot be rebuilt.
   */
  frame(lean: unknown, recs: readonly FactRecord[]): FactRecord[] | null {
    if (lean !== this.frames + 1) return null
    this.frames++
    const out: FactRecord[] = []
    for (const r of recs) {
      const whole = visit(r, this.names, this.ops)
      if (whole === null) return null
      out.push(whole)
    }
    return out
  }

  /** A block this end handles (its version, well formed), or null. */
  private block(x: unknown): Block | null {
    if (!isObj(x) || x.v !== this.rules.fieldsVersion || !strings(x.omit) || !strings(x.keep)) return null
    return { omit: x.omit, keep: x.keep, hasRaw: 'raw' in x, raw: x.raw }
  }

  /** A kind this end does not lean: a block on it may only carry the record's own field back (anything else: a host of other rules). */
  private other(r: FactRecord): FactRecord | null {
    const b = this.rules.block
    if (!isObj(r?.data) || !(b in r.data)) return r
    const block = this.block(r.data[b])
    if (!block || block.omit.length > 0 || block.keep.length > 0 || !block.hasRaw) return null
    return { ...r, data: { ...r.data, [b]: block.raw } }
  }

  private ledger(d: Obj): Obj | null {
    const key = ledgerKey(d)
    const rows = key ? this.wholeFields(key, d) : d
    if (!rows) return null
    const whole = this.ledgers.rebuild(LEAN_BACKGROUND_EVENT, rows)
    return isObj(whole) ? whole : null
  }

  /** `o` with its left-out fields put back (a copy), or null when one was never sent on this link or the block is not one this end knows. */
  private wholeFields(key: string, o: Obj): Obj | null {
    const b = this.rules.block
    if (!(b in o)) { this.fields.delete(key); return { ...o } }
    const block = this.block(o[b])
    if (!block) return null
    const out: Obj = {}
    for (const [k, v] of Object.entries(o)) {
      if (k !== b) out[k] = v
      else if (block.hasRaw) out[k] = block.raw
    }
    const had = this.fields.get(key)
    const next = new Map<string, unknown>()
    for (const k of block.omit) {
      if (!had || !had.has(k) || out[k] !== null) return null
      out[k] = had.get(k)
      next.set(k, out[k])
    }
    for (const k of block.keep) {
      if (!(k in out)) return null
      next.set(k, out[k])
    }
    touchLru(this.fields, key, next, this.rules.maxFieldSets)
    return out
  }
}

/** How long a host's links carry whole records after its lean records failed here; then lean is asked again. */
export const LEAN_OFF_MS = 60 * 60_000
/** Hosts whose lean records failed to rebuild here, and until when their links carry whole records. */
const leanOff = new Map<string, number>()
const LEAN_OFF_MAX = 1000
const isOff = (hostId: string, now: number): boolean => {
  const until = leanOff.get(hostId)
  if (until !== undefined && now >= until) leanOff.delete(hostId)
  return until !== undefined && now < until
}

/** The leader's end for a link to `hostId`: what its resume names, and the rebuild when it names the lean token. */
export function leaderLean(hostId: string, rules: LeanRecordRules = LEAN_RECORD_RULES, now = Date.now()): { reads: string[]; rebuild: LeanRecordRebuild | null } {
  if (isOff(hostId, now)) return { reads: [], rebuild: null }
  return { reads: [tokenOf(rules)], rebuild: new LeanRecordRebuild(rules) }
}

/**
 * A lean frame of `hostId` could not be rebuilt: the link closes, and its links ask for whole
 * records for LEAN_OFF_MS, so a cause that repeats (a host bug, rules that differ in a way the
 * token missed) costs bytes and one retry an hour, never a link that closes and reconnects
 * forever. Said once per such hour.
 */
export function noteLeanRebuildFailed(hostId: string, log?: (msg: string, data: Record<string, unknown>) => void, now = Date.now()): void {
  if (isOff(hostId, now)) return
  leanOff.delete(hostId)
  leanOff.set(hostId, now + LEAN_OFF_MS)
  if (leanOff.size > LEAN_OFF_MAX) leanOff.delete(leanOff.keys().next().value as string)
  log?.('session channel: a lean frame could not be rebuilt; the link closes and starts over from the last applied record, and this host\'s links carry whole records for an hour', { hostId, minutes: LEAN_OFF_MS / 60_000 })
}

/** One facts frame in SAMPLE_EVERY is measured record by record (`channel-rec`: a sample of what crossed, by host and record kind). */
const SAMPLE_EVERY = 8
let framesSeen = 0

/**
 * The size of each record of a sampled facts frame as it crossed the wire, by host and record
 * kind: the frame meter (`channel-in <host> facts`) says how much, this sample says which records
 * (its label says it is one frame in SAMPLE_EVERY: multiply to estimate the traffic). Only the
 * whole-snapshot kinds (LEAN_RECORD_NAMES, the heavy ones) have a label of their own and every
 * other kind is summed in one, so a host takes at most six labels of the wire meter's 400 a
 * minute and never pushes another wire's into its "other".
 */
export function sampleRecordSizes(hostId: string, recs: readonly FactRecord[]): void {
  if (++framesSeen % SAMPLE_EVERY !== 0) return
  for (const r of recs) {
    let n = 0
    try { n = JSON.stringify(r)?.length ?? 0 } catch { continue }
    const kind = typeof r?.name === 'string' && LEAN_RECORD_NAMES.has(r.name) ? r.name : 'other kinds'
    noteWireText('channel-rec', `sample 1/${SAMPLE_EVERY}: ${hostId || '?'} ${kind}`, n)
  }
}
