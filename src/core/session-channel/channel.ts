/**
 * The session channel between a host's service and its Walnut's leader
 * (docs/plan/one-service-every-host.md, phase 2): the host sends what its sessions did, the leader
 * confirms. The same frames run on any link, whoever dialed it (the leader over ssh, or the host
 * into the leader's door), so a host that moves to another leader resumes there from that
 * leader's own confirmed position.
 *
 *   host -> any   hello  {walnutId, hostId, logId, floor, head, now}  head: the last record taken,
 *                         durable or still buffered
 *   leader -> host resume {walnutId, hostId, permitNumber, epoch, logId, after, reads}
 *                         after: the last seq of this log the leader applied (0: none; -1: the
 *                         leader knew this host under another log, so it always gets the rows
 *                         first); a log that still holds every record after `after`
 *                         replays them, one that trimmed some sends its rows first. The leader's
 *                         standing is the pair (permitNumber, epoch), compared in that order
 *                         (comparePermit): permitNumber the write permission's record number (0
 *                         while the permit system is off), epoch the leader's claim on this host;
 *                         a resume without `epoch` (an older leader) reads as (0, permitNumber).
 *                         reads: the marks on records this leader's build reads (READS_HELD_TURN_ENDS
 *                         and lean-records.ts leaderLean; absent: an older leader that reads none),
 *                         so a host says a record again only to one that waits (stand-down-held.ts)
 *                         The host refuses a pair lower than the highest it has seen (a leader
 *                         that lost its permit replays nothing and trims nothing)
 *   listener -> host listen {walnutId}        a reader that never confirms (the cloud companion):
 *                         it gets this host's own rows as they are now, then everything live
 *   host -> reader  rows  {rows, upTo, rowsAt} the host's own rows as of record `rowsAt`, standing for
 *                         every record up to `upTo`: for a leader below what the log keeps, `upTo` is
 *                         the last record the log no longer has, and the records after it still come
 *                         as facts (their row patches up to `rowsAt` are already in the rows, so the
 *                         leader skips those); for a listener both are the head. `gone`: the
 *                         rows this host removed (gone-rows.ts), the only rows of this host a
 *                         leader deletes for not being named (rows-snapshot.ts); `rowsAt` is the
 *                         frame's position, so a frame of a replaced link is skipped whole
 *   host -> reader  facts {recs, replay?, sentAt} records in seq order; `replay`: read back from the
 *                         log, not live; `now`/`sentAt`: the host's clock, so the leader can tell
 *                         how old a record is on its own clock (late facts, below); to a leader
 *                         whose resume names this host's lean token, what the link already carried
 *                         unchanged is left out and put back on arrival (`lean`: the lean frame's
 *                         number on this link; lean-records.ts)
 *   host -> reader  flow  {sid, name, data}   a text delta: only to a reader that is caught up
 *   leader -> host  ack   {logId, upTo}       the leader applied everything up to `upTo`
 *   leader -> host  resync {sids}             rows the leader could not apply as sent (no base row, a
 *                         refused write): the host appends each one's whole row again (a `row`
 *                         record marked `resync`: applied whole, a repair, never a start)
 *   host -> reader  refuse {why}              and the host closes the link
 *
 * Only the leader confirms, and only it decides what the host may trim. A listener holds no
 * position anywhere.
 *
 * Late: a record is late when it happened more than `lateMs` before the leader applies it, as the
 * leader's clock reads it: read back after a reconnect, or live frames that waited in a link
 * while the leader was stopped. The host's clock is mapped onto the leader's by the smallest
 * (leader now - host send time) the link has seen (the transit plus the clocks' difference; a
 * frame that waited only makes it larger, so the smallest is the best), so a host whose clock is
 * off reads neither late nor fresh by mistake.
 */
import type { FactLog, FactRecord } from './fact-log.js'
import { FlowMerger } from './flow-merge.js'
import { noteDroppedRecords } from './dropped-records.js'
import { hostLean, leaderLean, noteLeanRebuildFailed, sampleRecordSizes, type LeanRecordRebuild, type LeanRecordRules, type LeanRecordShaper } from './lean-records.js'
import type { SessionRecord } from '../types.js'
import { comparePermit, permitOfResume, type PermitPair } from './permit-pair.js'

export type ChannelFrame =
  | { ch: 'sf'; op: 'hello'; walnutId: string; hostId: string; logId: string; floor: number; head: number; now?: number }
  | { ch: 'sf'; op: 'resume'; walnutId: string; hostId: string; permitNumber: number; epoch?: number; logId: string; after: number; reads?: string[] }
  | { ch: 'sf'; op: 'listen'; walnutId: string }
  | { ch: 'sf'; op: 'rows'; rows: SessionRecord[]; upTo: number; rowsAt: number; logId: string; gone?: string[] }
  | { ch: 'sf'; op: 'facts'; recs: FactRecord[]; replay?: true; sentAt?: number; lean?: number }
  | { ch: 'sf'; op: 'flow'; sid: string; name: string; data: unknown; to?: string[] }
  | { ch: 'sf'; op: 'ack'; logId: string; upTo: number }
  | { ch: 'sf'; op: 'resync'; sids: string[] }
  | { ch: 'sf'; op: 'refuse'; why: string }

export interface ChannelLink {
  send(frame: ChannelFrame): void
  close(why?: string): void
}

export function isChannelFrame(v: unknown): v is ChannelFrame {
  const f = v as { ch?: unknown; op?: unknown } | null
  return !!f && typeof f === 'object' && f.ch === 'sf' && typeof f.op === 'string'
}

/** A leader reads the `standDownHeld` mark on a turn end: it says nothing of one and waits for the host to say it again (stand-down-held.ts). */
export const READS_HELD_TURN_ENDS = 'stand-down-held-v1'

/** Records per facts frame when the log is read back, and about the most bytes one frame holds. */
const REPLAY_BATCH = 256
const REPLAY_FRAME_BYTES = 4 * 1024 * 1024

/** `lean`: what this reader was sent, for a leader that reads lean records (lean-records.ts); null: whole records. */
interface Reader { link: ChannelLink; leader: boolean; caughtUp: boolean; sentUpTo: number; alive: boolean; reads: ReadonlySet<string>; lean: LeanRecordShaper | null }

export interface HostChannelOptions {
  log: FactLog
  walnutId: string
  hostId: string
  /** This host's own rows as they are now (rowOwnedHere), for a `rows` frame. */
  ownRows(): Promise<SessionRecord[]>
  /** The leader asked for these rows whole again (a `resync` frame): the emitter appends them. */
  onResync?(sids: string[]): void
  /** The rows this host removed lately (gone-rows.ts), sent with every rows frame. */
  goneRows?(): string[]
  /** A leader resumed on a link (each link): what the leader keeps only in memory goes again (host-emitter.ts relive). */
  onLeaderLinked?(): void
  /** How long text and thinking deltas merge into one flow frame (flow-merge.ts; 0: each goes at once). */
  flowMergeMs?: number
  /** The rules this end leans by (default this build's; a test plays an end of another build). */
  leanRules?: LeanRecordRules
  now?: () => number
  onLog?: (level: 'info' | 'warn', msg: string, data?: Record<string, unknown>) => void
}

/** The host's end: one per Walnut this host's service runs sessions for. */
export class HostChannel {
  private readers = new Set<Reader>()
  private leaderReader: Reader | null = null
  private readonly flows: FlowMerger

  constructor(private readonly o: HostChannelOptions) {
    this.flows = new FlowMerger((sid, name, data, to) => this.sendFlow(sid, name, data, to), o.flowMergeMs)
    o.log.onDurable((recs) => this.live(recs))
  }

  /** A new link (either direction). Returns the frame handler and the close handler for it. */
  attach(link: ChannelLink): { onFrame(frame: ChannelFrame): void; onClose(): void } {
    const reader: Reader = { link, leader: false, caughtUp: false, sentUpTo: 0, alive: true, reads: new Set(), lean: null }
    const log = this.o.log
    // The head is every record this host holds now, a buffered one too: the leader is caught up
    // (onCaughtUp) only once it has them all, and a buffered one reaches it live after its flush.
    // With the durable head, a record appended just before the link opened and not flushed yet was
    // left out, and the leader read itself caught up without it (turn-ends-reconcile.test.ts, S1).
    link.send({ ch: 'sf', op: 'hello', walnutId: this.o.walnutId, hostId: this.o.hostId, logId: log.logId, floor: log.floor, head: log.keptHead, now: this.now() })
    const refuse = (why: string): void => {
      reader.alive = false
      try { link.send({ ch: 'sf', op: 'refuse', why }) } catch { /* closing anyway */ }
      link.close(why)
    }
    return {
      onFrame: (frame) => {
        if (!reader.alive) return
        if (frame.op === 'resume') void this.resume(reader, frame, refuse)
        else if (frame.op === 'listen') {
          if (frame.walnutId !== this.o.walnutId) return refuse('walnut_mismatch')
          this.readers.add(reader)
          void this.sendRows(reader, false).catch((err) => this.fail(reader, err))
        } else if (frame.op === 'ack') {
          if (reader !== this.leaderReader || frame.logId !== log.logId) return
          void log.ack(frame.upTo)
        } else if (frame.op === 'resync') {
          if (reader !== this.leaderReader || !Array.isArray(frame.sids)) return noteDroppedRecords({ where: 'host-channel', reason: reader !== this.leaderReader ? 'resync_from_no_leader' : 'resync_without_sids', hostId: this.o.hostId, sids: Array.isArray(frame.sids) ? frame.sids.filter((x): x is string => typeof x === 'string' && x !== '').slice(0, 500) : [], level: 'warn', ...(this.o.onLog ? { say: this.o.onLog } : {}) })
          const sids = frame.sids.filter((x): x is string => typeof x === 'string' && x !== '').slice(0, 500)
          try { this.o.onResync?.(sids) } catch (err) { this.o.onLog?.('warn', 'session channel: a resync failed', { error: err instanceof Error ? err.message : String(err) }) }
        }
      },
      onClose: () => {
        reader.alive = false
        this.readers.delete(reader)
        if (this.leaderReader === reader) this.leaderReader = null
      },
    }
  }

  /** A text delta: only to readers that are caught up, never kept; deltas merge for a moment (flow-merge.ts). */
  flow(sid: string, name: string, data: unknown, to?: string[]): void {
    if (!this.anyCaughtUp()) return
    this.flows.add(sid, name, data, to)
  }

  private anyCaughtUp(): boolean {
    for (const r of this.readers) if (r.caughtUp && r.alive) return true
    return false
  }

  private sendFlow(sid: string, name: string, data: unknown, to?: string[]): void {
    for (const r of this.readers) if (r.caughtUp && r.alive) r.link.send({ ch: 'sf', op: 'flow', sid, name, data, ...(to ? { to } : {}) })
  }

  private now(): number { return (this.o.now ?? Date.now)() }

  /** Is a leader connected and caught up now? */
  leaderLive(): boolean { return !!this.leaderReader?.caughtUp }

  /** Does the leader linked now read `mark` (its resume's `reads`)? */
  leaderReads(mark: string): boolean { return !!this.leaderReader?.reads.has(mark) }

  private async resume(reader: Reader, f: Extract<ChannelFrame, { op: 'resume' }>, refuse: (why: string) => void): Promise<void> {
    const log = this.o.log
    if (f.walnutId !== this.o.walnutId) return refuse('walnut_mismatch')
    if (f.hostId !== this.o.hostId) return refuse('host_mismatch')
    const pair = permitOfResume(f)
    if (!pair || comparePermit(pair, log.permitPair) < 0) return refuse('stale_permit')
    await log.notePermit(pair)
    // One leader at a time: a newer resume (same or higher permit) replaces the link before it.
    if (this.leaderReader && this.leaderReader !== reader) {
      const old = this.leaderReader
      old.alive = false
      try { old.link.send({ ch: 'sf', op: 'refuse', why: 'replaced' }) } catch { /* gone */ }
      old.link.close('replaced')
      this.readers.delete(old)
    }
    reader.leader = true
    reader.reads = new Set(Array.isArray(f.reads) ? f.reads.filter((x): x is string => typeof x === 'string') : [])
    reader.lean = hostLean(reader.reads, this.o.leanRules)
    this.leaderReader = reader
    this.readers.add(reader)
    try {
      // -1: a leader that does not know this log (a host set up again under a new log id): it
      // gets this host's rows first, whatever the log still holds, so nothing it missed stays missed.
      const after = f.logId === log.logId && Number.isSafeInteger(f.after) && f.after >= 0 ? f.after : -1
      if (after < 0 || after + 1 < log.floor) await this.sendRows(reader, true)
      else {
        reader.sentUpTo = after
        await this.replay(reader)
      }
      if (reader.alive && this.leaderReader === reader) {
        try { this.o.onLeaderLinked?.() } catch (err) { this.o.onLog?.('warn', 'session channel: resending the live state failed', { error: err instanceof Error ? err.message : String(err) }) }
      }
    } catch (err) {
      this.fail(reader, err)
    }
  }

  private async sendRows(reader: Reader, leader: boolean): Promise<void> {
    const log = this.o.log
    await log.flush()
    const rowsAt = log.head
    const rows = await this.o.ownRows()
    if (!reader.alive) return
    // A leader still gets every fact the log keeps; a listener starts at the head.
    const upTo = leader ? Math.min(rowsAt, Math.max(0, log.floor - 1)) : rowsAt
    const gone = leader ? (this.o.goneRows?.() ?? []) : []
    reader.link.send({ ch: 'sf', op: 'rows', rows, upTo, rowsAt, logId: log.logId, ...(gone.length ? { gone } : {}) })
    reader.sentUpTo = upTo
    await this.replay(reader)
  }

  /** Read the log back from `sentUpTo` until this reader holds the durable head, then go live. */
  private async replay(reader: Reader): Promise<void> {
    const log = this.o.log
    reader.caughtUp = false
    while (reader.alive && reader.sentUpTo < log.head) {
      const head = log.head
      // One read of the file per pass, sent in frames: a read per frame parsed the whole file each
      // time, so a large unread log took longer to read back than the leader waited (2026-11-25).
      const recs = await log.read(reader.sentUpTo)
      if (!reader.alive) return
      // None kept up to the head read before it (a record the file lost): this reader holds all
      // there is up to it. Never left short of caught up, so live() and onLeaderLinked's
      // payOwed (stand-down-held.ts) still reach it.
      if (recs.length === 0) { reader.sentUpTo = Math.max(reader.sentUpTo, head); continue }
      for (const frame of replayFrames(recs)) {
        if (!reader.alive) return
        // Leaned frame by frame, in order: a long read-back never shapes all of it in one turn.
        reader.link.send({ ch: 'sf', op: 'facts', ...(reader.lean ? reader.lean.frame(frame) : { recs: frame }), replay: true, sentAt: this.now() })
        reader.sentUpTo = frame[frame.length - 1].seq
        // The event loop between frames: a large read-back never holds this service for its whole length.
        await new Promise<void>((resolve) => setImmediate(resolve))
      }
    }
    // Same tick as the head check: any batch made durable from here on reaches live().
    if (reader.alive && reader.sentUpTo >= log.head) reader.caughtUp = true
  }

  private live(recs: FactRecord[]): void {
    // A session's deltas said before these facts go before them.
    for (const sid of new Set(recs.map((x) => x.sid))) this.flows.flush(sid)
    for (const r of this.readers) {
      if (!r.alive || !r.caughtUp) continue
      const fresh = recs.filter((x) => x.seq > r.sentUpTo)
      if (fresh.length === 0) continue
      r.link.send({ ch: 'sf', op: 'facts', ...(r.lean ? r.lean.frame(fresh) : { recs: fresh }), sentAt: this.now() })
      r.sentUpTo = fresh[fresh.length - 1].seq
    }
  }

  private fail(reader: Reader, err: unknown): void {
    this.o.onLog?.('warn', 'session channel: a reader failed', { error: err instanceof Error ? err.message : String(err) })
    reader.alive = false
    this.readers.delete(reader)
    if (this.leaderReader === reader) this.leaderReader = null
    reader.link.close('error')
  }
}

/** Records in order, cut into facts frames of at most REPLAY_BATCH records and about REPLAY_FRAME_BYTES each (one record at least). */
export function replayFrames(recs: readonly FactRecord[], maxRecs = REPLAY_BATCH, maxBytes = REPLAY_FRAME_BYTES): FactRecord[][] {
  const out: FactRecord[][] = []
  let cur: FactRecord[] = []
  let bytes = 0
  for (const r of recs) {
    const size = JSON.stringify(r).length
    if (cur.length > 0 && (cur.length >= maxRecs || bytes + size > maxBytes)) { out.push(cur); cur = []; bytes = 0 }
    cur.push(r)
    bytes += size
  }
  if (cur.length > 0) out.push(cur)
  return out
}

export interface ChannelCursor { logId: string; seq: number }

/**
 * One applied record, as the leader's handler gets it. `happenedAt`: when it happened, on this
 * leader's clock (the host's `at` moved by the link's offset), the time a late fact is counted by.
 * Read only: its `data` may share values with later records of the link (lean-records.ts), so a
 * reader copies what it would change, never edits it in place.
 */
export interface AppliedFact extends FactRecord { late: boolean; happenedAt: number }

export interface LeaderChannelOptions {
  walnutId: string
  /** The host this link should be ('' accepts the host the hello names: tests, a door that already authenticated it). */
  hostId: string
  /** This leader's standing now (comparePermit), sent in each resume. */
  permit(): PermitPair
  loadCursor(hostId: string): Promise<ChannelCursor | null>
  /** Apply records in order and keep `next` as the new position, atomically with their effects. */
  apply(hostId: string, recs: AppliedFact[], next: ChannelCursor): Promise<void>
  /**
   * The host's own rows as of record `at`, standing for every record up to `next.seq`: apply them
   * and keep `next`. `gone`: the rows the host says it removed (rows-snapshot.ts).
   */
  applyRows(hostId: string, rows: SessionRecord[], next: ChannelCursor, frame: { at: number; gone: string[] }): Promise<void>
  onFlow?(hostId: string, sid: string, name: string, data: unknown, to?: string[]): void
  /**
   * Once per link: what the host's log held at its hello is applied here (the position reached its
   * head), so the leader's rows of that host are current. Called inside the apply chain, after the
   * apply that got there.
   */
  onCaughtUp?(hostId: string): void
  /** How old a record must be, on this leader's clock, when it is applied to read as late (default 60 s). */
  lateMs?: number
  ackEveryMs?: number
  /** The rules this end rebuilds lean records by (default this build's; a test plays an end of another build). */
  leanRules?: LeanRecordRules
  now?: () => number
  onLog?: (level: 'info' | 'warn', msg: string, data?: Record<string, unknown>) => void
}

/** At most this many facts frames apply in one call on the leader (a bound on one transaction). */
const COALESCE_MAX_FRAMES = 64

/** The leader's end of one link to one host. */
export function attachLeaderChannel(link: ChannelLink, o: LeaderChannelOptions): { onFrame(frame: ChannelFrame): void; onClose(): void; resync(sids: string[]): void; idle(): Promise<void> } {
  const now = o.now ?? Date.now
  const lateMs = o.lateMs ?? 60_000
  let hostId = ''
  let cursor: ChannelCursor | null = null
  /** The record the last rows frame was taken at: row patches up to it are already applied. */
  let rowsAt = 0
  /** Leader clock minus host clock, the smallest seen on this link (null: no host clock yet). */
  let offset: number | null = null
  const noteHostClock = (hostNow: unknown): void => {
    if (typeof hostNow !== 'number' || !Number.isFinite(hostNow)) return
    const d = now() - hostNow
    offset = offset === null ? d : Math.min(offset, d)
  }
  let chain: Promise<void> = Promise.resolve()
  /** What the host left out of this link's records (lean-records.ts), put back as each frame arrives; null: the resume asked for whole records. */
  let lean: LeanRecordRebuild | null = null
  let ackTimer: ReturnType<typeof setTimeout> | null = null
  let open = true
  /** The host log's head its hello named, until the position reaches it (then null: said once). */
  let helloHead: number | null = null
  /** A record of the host's this link does not apply, said once per session and reason (dropped-records.ts). */
  const dropped = (reason: string, sids: readonly string[], level: 'info' | 'warn', extra?: Record<string, unknown>): void =>
    noteDroppedRecords({ where: 'leader-channel', reason, hostId, sids, level, ...(extra ? { extra } : {}), ...(o.onLog ? { say: o.onLog } : {}) })
  const noteCaughtUp = (): void => {
    if (helloHead === null || !cursor || cursor.seq < helloHead) return
    helloHead = null
    try { o.onCaughtUp?.(hostId) } catch (err) { o.onLog?.('warn', 'session channel: the caught-up handler failed', { hostId, error: err instanceof Error ? err.message : String(err) }) }
  }
  /**
   * The facts frames queued behind the apply that runs now, not started yet: a facts frame that
   * arrives while they wait joins them, so they apply in one call (one transaction on the leader),
   * in order, the position the last one's. Any other frame queued after them closes the batch.
   */
  let waiting: Array<Extract<ChannelFrame, { op: 'facts' }>> | null = null
  const serial = (fn: () => Promise<void>): void => {
    if (waiting) waiting = null
    chain = chain.then(() => (open ? fn() : undefined)).catch((err: unknown) => {
      o.onLog?.('warn', 'session channel: applying failed; the link is closed and resumes from the last applied record', { hostId, error: err instanceof Error ? err.message : String(err) })
      open = false
      link.close('apply_failed')
    })
  }
  const scheduleAck = (): void => {
    if (ackTimer || !cursor) return
    ackTimer = setTimeout(() => {
      ackTimer = null
      if (open && cursor) link.send({ ch: 'sf', op: 'ack', logId: cursor.logId, upTo: cursor.seq })
    }, o.ackEveryMs ?? 100)
  }
  return {
    onFrame(frame) {
      if (!open) return
      if (frame.op === 'hello') {
        if (frame.walnutId !== o.walnutId || (o.hostId && frame.hostId !== o.hostId)) { dropped('hello_mismatch', [], 'warn', { said: frame.hostId }); open = false; link.close('mismatch'); return }
        hostId = frame.hostId
        noteHostClock(frame.now)
        const logId = frame.logId
        serial(async () => {
          const c = await o.loadCursor(hostId)
          const known = !!c && c.logId === logId
          cursor = known ? c! : { logId, seq: 0 }
          // A host this leader knew under another log (set up again, its log lost): -1, so it sends
          // its rows first (channel header). A host it never heard of replays its log from the start.
          const p = o.permit()
          const after = known || !c ? cursor.seq : -1
          const leanEnd = leaderLean(hostId, o.leanRules, now())
          lean = leanEnd.rebuild
          link.send({ ch: 'sf', op: 'resume', walnutId: o.walnutId, hostId, permitNumber: p.permitNumber, epoch: p.epoch, logId, after, reads: [READS_HELD_TURN_ENDS, ...leanEnd.reads] })
          helloHead = Number.isFinite(frame.head) ? frame.head : 0
          // A rows frame comes first when the leader asked for them (-1), whatever the position.
          if (after >= 0) noteCaughtUp()
        })
      } else if (frame.op === 'rows') {
        serial(async () => {
          if (!cursor || frame.logId !== cursor.logId) return dropped(cursor ? 'rows_of_another_log' : 'rows_before_position', Array.isArray(frame.rows) ? frame.rows.map((r) => r?.claudeSessionId ?? '') : [], 'warn', { logId: frame.logId })
          const next = { logId: cursor.logId, seq: frame.upTo }
          const gone = Array.isArray(frame.gone) ? frame.gone.filter((x): x is string => typeof x === 'string' && x !== '') : []
          await o.applyRows(hostId, frame.rows, next, { at: Number(frame.rowsAt) || frame.upTo, gone })
          cursor = next
          rowsAt = Math.max(rowsAt, Number(frame.rowsAt) || 0)
          scheduleAck()
          noteCaughtUp()
        })
      } else if (frame.op === 'facts') {
        noteHostClock(frame.sentAt)
        const sent = Array.isArray(frame.recs) ? frame.recs : []
        sampleRecordSizes(hostId, sent)
        // Every lean frame, in arrival order, before any is skipped: both ends keep the same state.
        const recs = frame.lean === undefined ? sent : lean ? lean.frame(frame.lean, sent) : null
        if (!recs) {
          noteLeanRebuildFailed(hostId, (msg, data) => o.onLog?.('warn', msg, data), now())
          open = false
          link.close('lean_rebuild_failed')
          return
        }
        const whole = { ...frame, recs }
        if (waiting && waiting.length < COALESCE_MAX_FRAMES) { waiting.push(whole); return }
        const batch = [whole]
        serial(async () => {
          if (waiting === batch) waiting = null
          const all = batch.flatMap((f) => f.recs)
          if (!cursor) return dropped('facts_before_position', all.map((r) => r.sid), 'warn')
          const c = cursor
          let upTo = c.seq
          const fresh = all.filter((r) => (r.seq > upTo ? (upTo = r.seq, true) : false))
          // At or below the applied position (or out of order): applied before, never twice; said, since
          // a host log that went back under the same id would lose every record here.
          if (fresh.length < all.length) { const kept = new Set(fresh); dropped('at_or_below_position', all.filter((r) => !kept.has(r)).map((r) => r.sid), 'info', { position: c.seq }) }
          if (fresh.length === 0) return
          const at = now()
          // Late: older than lateMs on this leader's clock (a leader that was away or stopped).
          const off = offset ?? 0
          const recs = fresh
            .filter((r) => !(r.name === 'row' && r.seq <= rowsAt))
            .map((r) => {
              // Never after now: a host clock read on a fast link may round past it.
              const happenedAt = Math.min(at, r.at + off)
              return { ...r, late: at - happenedAt > lateMs, happenedAt }
            })
          const next = { logId: c.logId, seq: fresh[fresh.length - 1].seq }
          await o.apply(hostId, recs, next)
          cursor = next
          scheduleAck()
          noteCaughtUp()
        })
        waiting = batch
      } else if (frame.op === 'flow') {
        o.onFlow?.(hostId, frame.sid, frame.name, frame.data, frame.to)
      } else if (frame.op === 'refuse') {
        o.onLog?.('warn', 'session channel: the host refused this leader', { hostId, why: frame.why })
        open = false
      }
    },
    onClose() {
      open = false
      if (ackTimer) { clearTimeout(ackTimer); ackTimer = null }
    },
    resync(sids: string[]) {
      if (sids.length === 0) return
      if (!open) return dropped('resync_ask_on_closed_link', sids, 'warn')
      link.send({ ch: 'sf', op: 'resync', sids })
    },
    idle: () => chain,
  }
}
