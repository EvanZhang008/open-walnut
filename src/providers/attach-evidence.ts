/**
 * The host reads an attach makes before it takes the session's stream: the
 * cost state (the cost watermark's seed) and the stream file's tail fold (did
 * the current turn end). Both are optional: when either is missing the attach
 * already degrades (an unknown cost baseline, the task phase as the turn's
 * proxy), and neither is needed to write a line into the live CLI.
 *
 * A send or a person waits on an on-demand attach (processNext rehydrating a
 * session this server has not held since its restart, getOrAttachLiveSession),
 * so there the two reads run together and get one budget
 * (ON_DEMAND_ATTACH_EVIDENCE_MS); what has not answered by then counts as not
 * known and the read goes on unheeded. 2026-11-12, the send.delivery alarm:
 * after a Mac reboot the clouddev link was flooded with history refreshes for
 * 172 sessions, and the first sends into two live sessions there waited 37 s
 * and 102 s on these reads (one until the link dropped) before their lines
 * were written.
 *
 * A read that misses the budget is not dropped: `late` hands its answer over
 * when it comes, and the attach applies what is still safe to apply then (a cost
 * baseline no result seeded yet, a dead file's watermark no event consumed past).
 *
 * The startup attach (no budget) waits for them as before, one after the other.
 *
 * attachToExisting makes these two reads only through readAttachEvidence
 * (tests/providers/attach-evidence-ratchet.test.ts). Its authoritative downgrade
 * (reconcileProcessStatus) still asks the daemon for its view, bounded at 3 s, and
 * only when the evidence came back in time and shows the turn ended.
 */

import { DaemonFileReader } from '../core/daemon-file-reader.js'
import type { SessionRecord } from '../core/types.js'
import { log } from '../logging/index.js'
import { readHostOf } from '../core/sessions/session-row-owner.js'
import { sameStreamEpoch } from './stream-epoch-core.js'

/** How long a send waits, in all, for an on-demand attach's optional host reads. */
export const ON_DEMAND_ATTACH_EVIDENCE_MS = 5_000

/** The stream evidence when the budget ran out first (a string, as the other "no evidence" reasons). */
export const EVIDENCE_TIMEOUT = 'evidence-timeout'

export type StreamEvidence = Awaited<ReturnType<typeof import('../core/session-reconcile.js')['fetchStreamTailFold']>>

export type CostEvidence =
  | { kind: 'read'; value: { totalCostUsd: number } | null }
  | { kind: 'failed'; error: string }
  | { kind: 'timeout' }
  | { kind: 'not-needed' }

export interface AttachEvidence {
  cost: CostEvidence
  /** The fold, or why there is none ('evidence-fetch-threw', EVIDENCE_TIMEOUT, the fetch's own reasons). */
  stream: StreamEvidence
  /** The answers of the reads that missed the budget, when they come (never rejects). */
  late?: { cost?: Promise<CostEvidence>; stream?: Promise<StreamEvidence> }
}

export interface AttachEvidenceDeps {
  readCostState: (host: string, sessionId: string, cwd: string | undefined) => Promise<{ totalCostUsd: number } | null>
  fetchStreamTailFold: (sessionId: string, host: string | null | undefined, opts: { consumedOffset?: number }) => Promise<StreamEvidence>
  now: () => number
}

const REAL_DEPS: AttachEvidenceDeps = {
  readCostState: (host, sid, cwd) => new DaemonFileReader(host).readCostState(sid, cwd),
  fetchStreamTailFold: async (sid, host, opts) => {
    const { fetchStreamTailFold } = await import('../core/session-reconcile.js')
    return fetchStreamTailFold(sid, host, opts)
  },
  now: () => Date.now(),
}

type Timed<T> = { done: true; value: T } | { done: false }

/** `p`'s outcome, or not done when `deadlineAt` passes first. A late rejection is swallowed. */
function until<T>(p: Promise<T>, deadlineAt: number | undefined, now: () => number): Promise<Timed<T>> {
  const settled = p.then((value) => ({ done: true as const, value }))
  if (deadlineAt === undefined) return settled
  const left = deadlineAt - now()
  if (left <= 0) {
    settled.catch(() => {})
    return Promise.resolve({ done: false })
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<Timed<T>>((resolve) => {
    timer = setTimeout(() => resolve({ done: false }), left)
    timer.unref?.()
  })
  settled.catch(() => {})
  return Promise.race([settled, timeout]).finally(() => clearTimeout(timer))
}

export async function readAttachEvidence(
  record: Pick<SessionRecord, 'claudeSessionId' | 'host' | 'cwd' | 'consumedOffset'>,
  opts: { needCost: boolean; budgetMs?: number },
  deps: AttachEvidenceDeps = REAL_DEPS,
): Promise<AttachEvidence> {
  const sid = record.claudeSessionId
  // Its cost is read through hosts/link.ts: the row's own name (session-row-owner.ts readHostOf).
  const host = readHostOf(record) ?? '__local__'
  const deadlineAt = opts.budgetMs !== undefined ? deps.now() + opts.budgetMs : undefined
  const startedAt = deps.now()

  const late: NonNullable<AttachEvidence['late']> = {}
  const costOf = (p: Promise<{ totalCostUsd: number } | null>): Promise<CostEvidence> => p.then(
    (value) => ({ kind: 'read' as const, value }),
    (error) => {
      log.session.warn('attached cost state unavailable', { sessionId: sid, error: String(error) })
      return { kind: 'failed' as const, error: String(error) }
    })
  const streamOf = (p: Promise<StreamEvidence>): Promise<StreamEvidence> => p.catch((err) => {
    log.session.warn('attachToExisting: stream evidence fetch failed', {
      sessionId: sid, error: err instanceof Error ? err.message : String(err),
    })
    return 'evidence-fetch-threw'
  })
  const costRead = async (): Promise<CostEvidence> => {
    if (!opts.needCost) return { kind: 'not-needed' }
    const read = costOf(Promise.resolve().then(() => deps.readCostState(host, sid, record.cwd)))
    const r = await until(read, deadlineAt, deps.now)
    if (r.done) return r.value
    late.cost = read
    return { kind: 'timeout' }
  }
  const streamRead = async (): Promise<StreamEvidence> => {
    // consumedOffset arms the whale-turn watermark fallback (incident 57b125ab).
    const read = streamOf(Promise.resolve().then(() => deps.fetchStreamTailFold(sid, record.host, { consumedOffset: record.consumedOffset })))
    const r = await until(read, deadlineAt, deps.now)
    if (r.done) return r.value
    late.stream = read
    return EVIDENCE_TIMEOUT
  }

  let cost: CostEvidence
  let stream: StreamEvidence
  if (deadlineAt === undefined) {
    // Startup: one after the other, as before (a restart attaches every session at once).
    cost = await costRead()
    stream = await streamRead()
  } else {
    ;[cost, stream] = await Promise.all([costRead(), streamRead()])
  }
  if (cost.kind === 'timeout' || stream === EVIDENCE_TIMEOUT) {
    log.session.warn('attachToExisting: host evidence not back within the send budget, attaching without it', {
      sessionId: sid, host, budgetMs: opts.budgetMs, waitedMs: deps.now() - startedAt,
      costTimedOut: cost.kind === 'timeout', streamTimedOut: stream === EVIDENCE_TIMEOUT,
    })
  }
  return { cost, stream, ...(late.cost || late.stream ? { late } : {}) }
}

/** Does `told` name a position in this file (its epoch, when both know one; else not after the stale-watermark heal)? */
function toldInFile(told: { epoch?: string } | null | undefined, at: { streamEpoch?: string } | null, healed: boolean): boolean {
  return !!told && !!at && (told.epoch && at.streamEpoch ? sameStreamEpoch(told.epoch, at.streamEpoch) : !healed)
}

/**
 * A told line of this very file (its epoch) past the file's end: no line of the file is there. A
 * runner that kept the read position of the file before a compaction stamped its facts with it and
 * the new file's epoch, and the fact log keeps the furthest line of an epoch, so the told line never
 * moves again (claude-code-session.ts _forgetStreamPositionsPast): the attach forgets it
 * (fact-log.ts forgetLines), so the facts after it place it again.
 */
export function toldPastItsFile(
  told: { epoch?: string; v: number } | null | undefined, evidence: StreamEvidence,
  file?: { fileSize: number; streamEpoch?: string } | null, healed = false,
): boolean {
  const at = typeof evidence === 'string' ? file ?? null : evidence
  return !!told && !!at && !!told.epoch && !!at.streamEpoch && toldInFile(told, at, healed) && Number.isSafeInteger(told.v) && told.v > at.fileSize
}

/**
 * Where an attach of a session this host judges itself (session-row-owner.ts rowOwnedHere, and the
 * host not standing down for an older leader) reads its stream on from, so what its CLI wrote while
 * no runner read it (a restart of the host's service, a line written by the daemon or the host's
 * server directly) is said once, and nothing the leader already heard is said again
 * (2026-11-23: a same-host send's turn ended before the runner attached again, and the future-only
 * attach skipped it for good):
 *
 *   told     the furthest line a durable fact of the session came from (fact-log.ts toldLine): every
 *            line up to it was handled and told, every line past it was not, so the attach reads on
 *            from exactly there, a turn that was running at the restart included. Used when it is a
 *            position in this file: within its size, and of its epoch when both know one (a told line
 *            with no epoch is not trusted once the stale-watermark heal found the file recreated).
 *   judged   with no told line (a log from before it, a session that never said a fact here): the
 *            last turn end its runner judged (the record's consumedOffset), when the stream proves a
 *            result was written past it.
 *
 * `atTurnEnd`: the floor is a result's own line (a judged floor always; a told one when its fact was the
 * turn end), so the next line replayed is that result's companion idle: the attach owes it, and the
 * turn it closes was handled (claude-code-session.ts: resultEmitted, and a host's own read owes one idle).
 *
 * Null otherwise: the attach subscribes to what comes next, as before. The floor is also the attach's
 * replay watermark: a result past it is new, a line at or below it was handled. `watermark` is the
 * in-memory one after the stale-watermark heal (-1 when there is none, or when it belongs to a dead
 * file), so the judged floor is never a position in another file.
 *
 * `leader`: a session this server runs and judges itself that is not a host's own row (the leader's
 * own sessions, experiment sessions_attach_read_on; 2026-12-04: a reply and its result written while
 * the leader restarted for a deploy were never read). It has no told line, so only the judged floor
 * applies, under more bounds: the record's stream epoch is this file's when both know one; the
 * watermark is past 0 (a turn end's line never ends at 0, and the stale-watermark heal writes 0 for a
 * new file: reading on from it would say every old turn end again); the floor is taken for a turn
 * still running past it too (its words streamed before the restart are read again, so its end is
 * read with them); and the stretch to read again is at most `maxSpan` bytes. Each refusal is null,
 * today's attach, and `skipped` says why. The caller then takes a slot of the read-on bound
 * (createReadOnBudget). The lines of that stretch are read again for the session's state and the
 * turn's words only (claude-code-session.ts catch-up).
 */
export function judgedReplayFloor(
  ownHostJudged: boolean, watermark: number, evidence: StreamEvidence, told?: { epoch?: string; v: number; end?: true } | null,
  /** The stream file's size and epoch when the evidence has none (a fold with no verdict): enough for the told line. */
  file?: { fileSize: number; streamEpoch?: string } | null,
  /** The stale-watermark heal found the record's watermark past this file (a new file). */
  healed = false,
  leader?: { recordEpoch?: string; maxSpan: number; skipped?: (why: 'zero-watermark' | 'over-cap', span: number) => void },
): { floor: number; from: 'told' | 'judged'; atTurnEnd: boolean } | null {
  if (!ownHostJudged && !leader) return null
  const at = typeof evidence === 'string' ? file ?? null : evidence
  const sameFile = toldInFile(told, at, healed)
  if (!leader && told && at && sameFile && Number.isSafeInteger(told.v) && told.v >= 0 && told.v <= at.fileSize) return { floor: told.v, from: 'told', atTurnEnd: told.end === true }
  if (typeof evidence === 'string') return null
  if (!Number.isInteger(watermark) || watermark < 0 || watermark >= evidence.fileSize) return null
  const end = evidence.fold.lastResult?.endOffset
  const resultPast = typeof end === 'number' && end > watermark
  if (!leader) return resultPast ? { floor: watermark, from: 'judged', atTurnEnd: true } : null
  if (leader.recordEpoch && evidence.streamEpoch && !sameStreamEpoch(leader.recordEpoch, evidence.streamEpoch)) return null
  if (!resultPast && evidence.fold.turnEnded) return null
  const span = evidence.fileSize - watermark
  if (watermark === 0) { leader.skipped?.('zero-watermark', span); return null }
  if (span > leader.maxSpan) { leader.skipped?.('over-cap', span); return null }
  return { floor: watermark, from: 'judged', atTurnEnd: true }
}

/**
 * The most a leader's attach reads again (judgedReplayFloor `leader`): the daemon's own catch-up cap
 * (daemon-session-tailer.ts REPLAY_BACKFILL_MAX_BYTES), so the daemon never cuts a read-on short (a
 * cut one would start past the turn's first line). The daemon reads that stretch in one go and sends
 * it one line per ws frame; the leader's ws receiver handles every frame of one socket read in one
 * task, so the leader's event loop takes it a socket read at a time (measured: 8.4 MB of lines,
 * 183 ms of handling in all), never as one 8 MB block.
 */
export const LEADER_READ_ON_MAX_BYTES = 8 * 1024 * 1024
/**
 * The bound on read-ons open at once (S5 of the 2026-12-04 review; S-a of its round 2): each one's
 * daemon reads its stretch in one block and this server handles its lines, so at most this many run
 * together, which also bounds the bytes in flight: 4 stretches of at most LEADER_READ_ON_MAX_BYTES,
 * 32 MB, about three quarters of a second of handling by the measure above (a deploy's read-on is a
 * few sessions of about a megabyte; the 2026-12-04 one: 1.06 MB). Only read-ons open now count, so a
 * leader that runs for days and attaches again many times keeps reading on.
 */
export const LEADER_READ_ON_MAX_OPEN = 4
/**
 * How long one more read-on waits for a slot when LEADER_READ_ON_MAX_OPEN read now: a stretch of
 * 8 MB is handled in about 0.2 s once its lines arrive, so a slot comes back well within this unless
 * a host's link stalls. After it, today's attach with one log row; and while a wait has run out with
 * no slot back since, the next read-on does not wait either, so stalled read-ons never hold the
 * boot's attaches (which run one after another) for more than this once.
 */
export const LEADER_READ_ON_WAIT_MS = 5_000
/**
 * The longest a read-on keeps its slot (claude-code-session.ts openCatchUp): its stretch of at most
 * LEADER_READ_ON_MAX_BYTES is sent in one go and handled in about 0.2 s once it arrives, and even a
 * link moving 1 MB/s brings it in about 8 s, so a window still open after this is one whose link hangs
 * without dropping. Its slot then comes back (the window stays open), so hung links never hold the
 * bound for good.
 */
export const LEADER_READ_ON_HOLD_MS = 60_000

/** This process's read-ons: how many read now, their bytes, and a slot for one more. */
export interface ReadOnBudget {
  /**
   * A slot for a read-on of `span` bytes: at once while fewer than the bound read, else when one
   * ends, waiting at most `waitMs`. Null when none came in time. The release (callable more than
   * once) gives the slot back.
   */
  take(span: number, waitMs?: number): Promise<(() => void) | null>
  readonly reading: number
  /** Bytes of the read-ons open now. */
  readonly bytes: number
  readonly waiting: number
}

export function createReadOnBudget(maxOpen = LEADER_READ_ON_MAX_OPEN, defaultWaitMs = LEADER_READ_ON_WAIT_MS): ReadOnBudget {
  let reading = 0
  let bytes = 0
  let stalled = false
  const waiters: Array<{ span: number; grant: (release: () => void) => void }> = []
  const slot = (span: number): (() => void) => {
    reading++
    bytes += span
    let given = false
    return () => {
      if (given) return
      given = true
      reading = Math.max(0, reading - 1)
      bytes = Math.max(0, bytes - span)
      stalled = false
      const next = waiters.shift()
      if (next) next.grant(slot(next.span))
    }
  }
  return {
    take(span, waitMs = defaultWaitMs) {
      if (reading < maxOpen && !waiters.length) return Promise.resolve(slot(span))
      if (stalled || waitMs <= 0) return Promise.resolve(null)
      return new Promise((resolve) => {
        const waiter = {
          span,
          grant: (release: () => void) => { clearTimeout(timer); resolve(release) },
        }
        const timer = setTimeout(() => {
          const at = waiters.indexOf(waiter)
          if (at >= 0) waiters.splice(at, 1)
          stalled = true
          resolve(null)
        }, waitMs)
        timer.unref?.()
        waiters.push(waiter)
      })
    },
    get reading() { return reading },
    get bytes() { return bytes },
    get waiting() { return waiters.length },
  }
}

/** How long a leader's read-on waits for its fold past a tail window with no anchor (readOnPastTailWindow) on a startup attach (an on-demand one has its attach's one deadline). */
export const LEADER_READ_ON_FOLD_MS = 5_000

export interface PastTailWindowDeps {
  stat: (sessionId: string, host: string | null | undefined) => Promise<{ path: string; size: number; epoch?: string } | string>
  /** The fold of exactly [watermark, file.size), stopped between its steps once `signal` aborts. */
  fold: (sessionId: string, host: string | null | undefined, file: { path: string; size: number; epoch?: string }, watermark: number, signal: AbortSignal) => Promise<StreamEvidence>
  now: () => number
}

const PAST_DEPS: PastTailWindowDeps = {
  stat: async (sid, host) => (await import('../core/session-reconcile.js')).statStreamFile(sid, host),
  fold: async (sid, host, file, watermark, signal) => (await import('../core/session-reconcile.js')).foldAfterWatermark(sid, host, file, watermark, {
    signal, label: 'attachToExisting: read-on fold after the watermark',
  }),
  now: () => Date.now(),
}

/**
 * A leader's read-on when the evidence had no verdict because its tail window held no turn anchor
 * ('tail-window-exhausted': a turn of more than 2 MB since the last real user line, with more than
 * the reconciler's 2 MB after the watermark, or none): 2026-12-04, the first restart with the read-on
 * on logged this for 2 of 9 sessions, so a long turn that ended in the restart gap was read by nobody.
 * The file itself proves the watermark is a position of it (the record's epoch and the file's, both
 * known and the same; 0 < watermark < size), so the stretch after it is folded, up to the read-on's
 * own cap and with a slot of its bound, and the attach reads on from it with that fold as its
 * evidence. The reconciler's own fold (fetchStreamTailFold) is unchanged for its other callers.
 *
 * The fold reads exactly the stretch the stat measured, the window the read-on then opens. One that
 * is not back in time is cancelled (it stops at its next step) and keeps its slot until it has
 * stopped: cancelling stops its bytes, and keeping the slot that long keeps the bound exact (at most
 * LEADER_READ_ON_MAX_OPEN stretches in flight); a step that never comes back is bounded by the
 * link's own request timeout.
 *
 * `deadlineAt`: an on-demand attach's one deadline (a send waits on it: ON_DEMAND_ATTACH_EVIDENCE_MS
 * from the attach's start, the evidence included). The stat, the slot wait and the fold all end
 * there; the step that runs out names itself in the row. A startup attach has none: its stat waits
 * as the evidence's read does, and its fold LEADER_READ_ON_FOLD_MS.
 *
 * Null: today's attach, and one row says why. Nothing after the watermark (it is at the file's end:
 * an idle session) is an info row; every other refusal skipped something and is a warn, the stretch
 * over the cap with its span.
 */
export async function readOnPastTailWindow(
  record: Pick<SessionRecord, 'claudeSessionId' | 'host' | 'streamEpoch'>,
  watermark: number,
  opts: { maxBytes: number; slot: (span: number, deadlineAt?: number) => Promise<(() => void) | null>; deadlineAt?: number },
  deps: PastTailWindowDeps = PAST_DEPS,
): Promise<{ evidence: Exclude<StreamEvidence, string>; release: () => void } | null> {
  const sessionId = record.claudeSessionId
  const host = record.host // the file the evidence's own fold looked at (readAttachEvidence)
  const skip = (why: string, more: Record<string, unknown> = {}): null => {
    log.session.warn('attachToExisting: no stream evidence to read on from: future lines only, as before', {
      sessionId, reason: 'tail-window-exhausted', why, floor: watermark, ...more,
    })
    return null
  }
  const statRead = Promise.resolve().then(() => deps.stat(sessionId, host)).catch((err: unknown) => (err instanceof Error ? err.message : String(err)))
  const stat = await until(statRead, opts.deadlineAt, deps.now)
  if (!stat.done) return skip('stat-timeout', { onDemand: true })
  const file = stat.value
  if (typeof file === 'string') return skip('stat', { error: file })
  if (watermark === file.size) {
    log.session.info('attachToExisting: nothing after the watermark to read on from', { sessionId, floor: watermark, fileSize: file.size })
    return null
  }
  if (!Number.isSafeInteger(watermark) || watermark <= 0 || watermark > file.size) return skip('not-a-position-of-this-file', { fileSize: file.size })
  if (!record.streamEpoch || !file.epoch || !sameStreamEpoch(record.streamEpoch, file.epoch)) {
    return skip('epoch', { recordEpoch: record.streamEpoch ?? null, fileEpoch: file.epoch ?? null })
  }
  const span = file.size - watermark
  if (span > opts.maxBytes) {
    log.session.warn('attachToExisting: the stretch to read on is over the cap: future lines only, as before', {
      sessionId, span, cap: opts.maxBytes, floor: watermark, reason: 'tail-window-exhausted',
    })
    return null
  }
  const release = await opts.slot(span, opts.deadlineAt)
  if (!release) return null // readOnSlot logged it
  const cancel = new AbortController()
  const read = Promise.resolve().then(() => deps.fold(sessionId, host, file, watermark, cancel.signal)).catch((err: unknown) => (err instanceof Error ? err.message : String(err)))
  const r = await until(read, opts.deadlineAt ?? deps.now() + LEADER_READ_ON_FOLD_MS, deps.now)
  if (!r.done) {
    cancel.abort()
    void read.then(release)
    return skip('fold-timeout', { span, ...(opts.deadlineAt !== undefined ? { onDemand: true } : { waitedMs: LEADER_READ_ON_FOLD_MS }) })
  }
  if (typeof r.value === 'string') {
    release()
    return skip('fold', { error: r.value, span })
  }
  return { evidence: r.value, release }
}
