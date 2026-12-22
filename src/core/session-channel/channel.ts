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
 *                         reads: the marks on records this leader's build reads (LEADER_READS
 *                         and lean-records.ts leaderLean; absent: an older leader that reads none),
 *                         so a host says a record again only to one that waits (stand-down-held.ts)
 *                         The host refuses a pair lower than the highest it has seen (a leader
 *                         that lost its permit replays nothing and trims nothing)
 *   listener -> host listen {walnutId, reads}  a reader that never confirms (the cloud companion):
 *                         it gets this host's own rows as they are now, then everything live;
 *                         `reads` as a resume's (absent: an older listener that reads none)
 *   host -> reader  rows  {rows, upTo, rowsAt} the host's own rows as of record `rowsAt`, standing for
 *                         every record up to `upTo`: for a leader below what the log keeps, `upTo` is
 *                         the last record the log no longer has, and the records after it still come
 *                         as facts (their row patches up to `rowsAt` are already in the rows, so the
 *                         leader skips those); for a listener both are the head. `gone`: the
 *                         rows this host removed (gone-rows.ts), the only rows of this host a
 *                         leader deletes for not being named (rows-snapshot.ts); `rowsAt` is the
 *                         frame's position, so a frame of a replaced link is skipped whole. Sent
 *                         this way only to a reader that does not read rows-parts-v1, and refused
 *                         with `rows_over_cap` when it passes what the link takes (rows over the cap)
 *   host -> reader  rows-part {rid, k, logId, rowsAt, rows}  the same rows in parts, to a reader that
 *                         reads READS_ROWS_PARTS: `rid` one id per send, `k` 0, 1, 2 ... with no gap;
 *                         each part is about ROWS_PART_BYTES (UTF-8) or ROWS_PART_ROWS rows, a row is
 *                         never cut. A part's rows are applied whole as they come; nothing is
 *                         deleted, marked stopped or moved past before the end
 *   host -> reader  rows-end {rid, parts, count, upTo, rowsAt, logId, gone}  the send is whole: as the
 *                         rows frame's fields after its rows. Nothing else goes to the reader between
 *                         a send's first part and its end; on the ordered link any surprise (a part
 *                         out of order, another rid, an end whose parts or count differ, any other
 *                         frame while a send is open) is a fault, and the reader closes the link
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
 *   host -> leader  resynced {sids}           a resync was taken (its rows, if this host has them, come
 *                         as `row` records): only to a leader that reads READS_RESYNC_ACK and is caught
 *                         up, so an ask for rows the host lacks still gets a frame back (silent-channel.ts)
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
import crypto from 'node:crypto'
import type { FactLog, FactRecord } from './fact-log.js'
import { FlowMerger } from './flow-merge.js'
import { noteDroppedRecords } from './dropped-records.js'
import { hostLean, leaderLean, noteLeanRebuildFailed, sampleRecordSizes, type LeanRecordRebuild, type LeanRecordRules, type LeanRecordShaper } from './lean-records.js'
import { recordText } from './record-text.js'
import { startLoopBudget } from './start-budget.js'
import type { SessionRecord } from '../types.js'
import { comparePermit, permitOfResume, type PermitPair } from './permit-pair.js'
import { hostReaderTrace, leaderLinkTrace, tracedLink, type HostReaderTrace } from './channel-trace.js'

export type ChannelFrame =
  | { ch: 'sf'; op: 'hello'; walnutId: string; hostId: string; logId: string; floor: number; head: number; now?: number }
  | { ch: 'sf'; op: 'resume'; walnutId: string; hostId: string; permitNumber: number; epoch?: number; logId: string; after: number; reads?: string[] }
  | { ch: 'sf'; op: 'listen'; walnutId: string; reads?: string[] }
  | { ch: 'sf'; op: 'rows'; rows: SessionRecord[]; upTo: number; rowsAt: number; logId: string; gone?: string[] }
  | { ch: 'sf'; op: 'rows-part'; rid: string; k: number; logId: string; rowsAt: number; rows: SessionRecord[] }
  | { ch: 'sf'; op: 'rows-end'; rid: string; parts: number; count: number; upTo: number; rowsAt: number; logId: string; gone?: string[] }
  | { ch: 'sf'; op: 'facts'; recs: FactRecord[]; replay?: true; sentAt?: number; lean?: number }
  | { ch: 'sf'; op: 'flow'; sid: string; name: string; data: unknown; to?: string[] }
  | { ch: 'sf'; op: 'ack'; logId: string; upTo: number }
  | { ch: 'sf'; op: 'resync'; sids: string[] }
  | { ch: 'sf'; op: 'resynced'; sids: string[] }
  | { ch: 'sf'; op: 'refuse'; why: string }

export interface ChannelLink {
  send(frame: ChannelFrame): void
  close(why?: string): void
  /** A frame whose JSON is made already (a rows part, made row by row): sent as it is. Absent: parsed back and sent with `send`. */
  sendText?(text: string): void
  /** The bytes this link holds that its socket has not written yet (ws bufferedAmount). Absent: 0. */
  buffered?(): number
  /** The largest frame the far side takes (its ws maxPayload). Absent: ROWS_LINK_CAP_BYTES. */
  peerMaxBytes?: number
  /** Who dials or answers on the far side, when the transport knows it: rows over the cap hold off that role's next links. */
  role?: 'leader' | 'listener'
  /**
   * The marks the far side named before its hello (a leader's dial: leader-links.ts dialOverStream
   * `?reads=`): a far side that reads rows parts is never held off for an older one's rows over the cap.
   */
  readsAhead?: ReadonlySet<string>
  /** This host dialed the link (host-dialer.ts, companion-dialer.ts): its own dialer backs off, so a hold is judged at the resume or listen. */
  dialedHere?: boolean
}

export function isChannelFrame(v: unknown): v is ChannelFrame {
  const f = v as { ch?: unknown; op?: unknown } | null
  return !!f && typeof f === 'object' && f.ch === 'sf' && typeof f.op === 'string'
}

/** A leader reads the `standDownHeld` mark on a turn end: it says nothing of one and waits for the host to say it again (stand-down-held.ts). */
export const READS_HELD_TURN_ENDS = 'stand-down-held-v1'
/** A reader takes a host's rows as rows-part frames and a rows-end (channel header), never the one rows frame. */
export const READS_ROWS_PARTS = 'rows-parts-v1'
/** What this build's leader names on its resume (`reads`): rows-parts-v1 only when it applies parts (LeaderChannelOptions). */
/** A leader takes a `resynced` frame for each resync the host took (a frame back even for rows it lacks). */
export const READS_RESYNC_ACK = 'resync-ack-v1'
export const LEADER_READS: readonly string[] = [READS_HELD_TURN_ENDS, READS_ROWS_PARTS, READS_RESYNC_ACK]

/**
 * Records per facts frame when the log is read back, and about the most UTF-8 bytes one frame holds:
 * a rows part's size, since the emitter's start puts each own row whole in the log (a `resync`
 * record with its prompt), so a read-back after a rows send can be every row again. At 4 MB a frame
 * was about 45 ms of the host's loop to make and mask, and the leader merged 64 of them, 17 MB of
 * whole rows, into one transaction of 1,135 ms (2026-12-15, rows-parts-loop.test.ts).
 */
export const REPLAY_BATCH = 256
export const REPLAY_FRAME_BYTES = 512 * 1024

/**
 * One rows part: about this many UTF-8 bytes or this many rows, whichever comes first (a row larger
 * alone is a part of its own, never cut). At the busy dev host's 20 KB spawn prompts one part is
 * about 25 rows, a ws send of about 3 ms and a parse of about 2 ms on the far side, where the one
 * frame of its 872 rows was 38.2 MB: 406 to 444 ms of the host's loop to send and 115 to 126 ms to
 * parse (2026-12-15, restart/c17-frame.log).
 */
export const ROWS_PART_BYTES = 512 * 1024
export const ROWS_PART_ROWS = 64
/** A send waits before its next part while the link holds more than this unwritten (the far side reads slower than the host makes parts). */
export const ROWS_SEND_HIGH_BYTES = 1024 * 1024
/**
 * A link whose unwritten bytes have not gone down for this long while a send waits on them is
 * stuck: the reader is closed (its next link resumes from what the leader applied), never left
 * waiting with every record after it unsent (2026-12-17, channel-trace.ts).
 */
export const SEND_STALL_MS = 30_000
/**
 * ...and at least this long for each byte it holds (256 KB/s): a socket counts a frame as written
 * only once the whole frame is, so an older reader's one rows frame (tens of MB) on a slow link
 * holds the same count for a long while and is no stall.
 */
export const SEND_STALL_MIN_BYTES_PER_MS = 256
/** The far side's frame cap when the link does not name one: every ws link of the channel takes 64 MB (host-dialer.ts, host-door.ts, listener-door.ts). */
export const ROWS_LINK_CAP_BYTES = 64 * 1024 * 1024
/** Room a frame keeps under the far side's cap (its fields other than the rows, the ws header). */
const ROWS_CAP_MARGIN_BYTES = 1024 * 1024
/**
 * After rows passed the cap of a reader that takes only the one frame, links of the same role are
 * refused for this long before the host says its hello, doubling at each refusal to the most below:
 * a leader-dialed link of an older leader starts its backoff over at every hello (leader-side.ts),
 * so a refusal after the hello would bring it back at once, again and again.
 */
export const ROWS_CAP_HOLD_MS = 30_000
export const ROWS_CAP_HOLD_MAX_MS = 10 * 60_000

type ReaderRole = 'leader' | 'listener'

/** `lean`: what this reader was sent, for a leader that reads lean records (lean-records.ts); null: whole records. */
interface Reader {
  link: ChannelLink; leader: boolean; caughtUp: boolean; sentUpTo: number; alive: boolean; reads: ReadonlySet<string>; lean: LeanRecordShaper | null; started: boolean
  /**
   * Live frames not sent yet, in order: the rest of a durable batch past its first frame (records),
   * and the flows that came after it. Sent a slice of frames a turn (drainOutbox).
   */
  outbox: Array<FactRecord[] | ChannelFrame>
  draining: boolean
  /** Its resume passed the link's start, not its checks yet: a resync that comes meanwhile waits for them (`asked`). */
  resuming: boolean
  asked: string[]
  /** What the log says of this reader: its first frame after the resume, its catch-up (channel-trace.ts). */
  trace: HostReaderTrace
}

/** The marks a resume or listen names, as a set (anything but strings left out). */
function readsOf(v: unknown): ReadonlySet<string> {
  return new Set(Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [])
}

/**
 * A later turn of the loop, with the timers and I/O due before it run first: two immediates, since
 * one set from a timer or I/O callback runs in the same iteration's check phase, before any timer
 * (2026-12-15, bun 1.4.4: a send's slices after a socket's message or a drain wait ran back to back,
 * 17 to 20 ms of the loop with no timer between them).
 */
export const nextTurn = (): Promise<void> => new Promise<void>((resolve) => { setImmediate(() => { setImmediate(resolve) }) })

/** A frame's JSON, made already, on `link` (a link with no sendText takes the frame). */
function sendTextOn(link: ChannelLink, text: string): void {
  if (link.sendText) link.sendText(text)
  else link.send(JSON.parse(text) as ChannelFrame)
}

/**
 * Rows that passed what a reader's link takes (channel header, rows over the cap): the one rows
 * frame of a reader that reads no parts, or, with `sessionId`, one row that no part can carry.
 */
export interface RowsOverCap { role: ReaderRole; rows: number; bytes: number; capBytes: number; holdMs: number; sessionId?: string }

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
  /**
   * Rows passed the cap of a reader that takes only the one rows frame (it was refused and closed),
   * or, with null, a rows send to that role went whole again: a Health item says so (rows-cap-health.ts).
   */
  onRowsCap?(role: ReaderRole, over: RowsOverCap | null): void
  /** How long a send waits on a link whose unwritten bytes do not go down before it closes the link (SEND_STALL_MS, SEND_STALL_MIN_BYTES_PER_MS; tests: less). */
  sendStall?: { ms: number; bytesPerMs: number }
  now?: () => number
  onLog?: (level: 'info' | 'warn', msg: string, data?: Record<string, unknown>) => void
}

/** The host's end: one per Walnut this host's service runs sessions for. */
export class HostChannel {
  private readers = new Set<Reader>()
  private leaderReader: Reader | null = null
  /** Counts resumes that passed their checks: only the last to arrive takes the leader's place. */
  private resumeTurn = 0
  private readonly flows: FlowMerger
  /**
   * Per role, after rows over the cap: links refused until `until` (ROWS_CAP_HOLD_MS); `row`: one
   * row passed it, which holds off a reader of parts too; `bytes`: what did not pass, so a link
   * whose far side takes that much (a leader's own dial takes 100 MiB, the host's dial 64 MB) is
   * never held for a link that takes less.
   */
  private readonly capHolds = new Map<ReaderRole, { until: number; ms: number; row: boolean; bytes: number }>()

  constructor(private readonly o: HostChannelOptions) {
    this.flows = new FlowMerger((sid, name, data, to) => this.sendFlow(sid, name, data, to), o.flowMergeMs)
    o.log.onDurable((recs) => this.live(recs))
  }

  /** A new link (either direction). Returns the frame handler and the close handler for it. */
  attach(raw: ChannelLink): { onFrame(frame: ChannelFrame): void; onClose(): void } {
    const trace = hostReaderTrace(raw, this.o.onLog)
    const link = tracedLink(raw, () => trace.sent())
    const reader: Reader = { link, leader: false, caughtUp: false, sentUpTo: 0, alive: true, reads: new Set(), lean: null, started: false, outbox: [], draining: false, resuming: false, asked: [], trace }
    const log = this.o.log
    // Rows of this role passed its cap a moment ago: refused before the hello, so a leader that
    // starts its backoff over at each hello (an older leader-side.ts) backs off instead of dialing
    // again at once; after the hold the next link tries the rows again. Not a link this host dialed
    // (its dialer backs off itself: judged at the resume or listen, held), nor a far side that said
    // it reads parts, unless one row passed the cap.
    const hold = this.heldFor(link.role, !link.dialedHere && !link.readsAhead?.has(READS_ROWS_PARTS), this.capOf(link))
    if (hold) {
      try { link.send({ ch: 'sf', op: 'refuse', why: hold }) } catch { /* closing anyway */ }
      link.close(hold)
      return { onFrame: () => {}, onClose: () => {} }
    }
    // The head is every record this host holds now, a buffered one too: the leader is caught up
    // (onCaughtUp) only once it has them all, and a buffered one reaches it live after its flush.
    // With the durable head, a record appended just before the link opened and not flushed yet was
    // left out, and the leader read itself caught up without it (turn-ends-reconcile.test.ts, S1).
    link.send({ ch: 'sf', op: 'hello', walnutId: this.o.walnutId, hostId: this.o.hostId, logId: log.logId, floor: log.floor, head: log.keptHead, now: this.now() })
    const refuse = (why: string): void => {
      reader.alive = false
      reader.resuming = false
      this.dropAsked(reader, why)
      try { link.send({ ch: 'sf', op: 'refuse', why }) } catch { /* closing anyway */ }
      link.close(why)
    }
    return {
      onFrame: (frame) => {
        if (!reader.alive) return
        if (frame.op === 'resume' || frame.op === 'listen') {
          // One resume or listen a link: a second would start a second send of rows beside the first.
          if (reader.started) return refuse(`${frame.op}_again`)
          reader.started = true
          reader.trace.started(frame.op, frame.op === 'resume' ? { after: frame.after, logId: frame.logId === log.logId ? 'same' : 'other', floor: log.floor, head: log.head } : {})
        }
        if (frame.op === 'resume') { reader.resuming = true; void this.resume(reader, frame, refuse) }
        else if (frame.op === 'listen') {
          if (frame.walnutId !== this.o.walnutId) return refuse('walnut_mismatch')
          // What the listener reads decides how its rows go, so it is read before they go.
          reader.reads = readsOf(frame.reads)
          this.readers.add(reader)
          void this.sendRows(reader, false).catch((err) => this.fail(reader, err))
        } else if (frame.op === 'ack') {
          if (reader !== this.leaderReader || frame.logId !== log.logId) return
          void log.ack(frame.upTo)
        } else if (frame.op === 'resync') {
          // Its resume still passing its checks (the permit's write): the ask waits for them, never dropped for it.
          if (reader.resuming && reader !== this.leaderReader && Array.isArray(frame.sids)) { reader.asked.push(...frame.sids.filter((x): x is string => typeof x === 'string' && x !== '').slice(0, 500)); return }
          if (reader !== this.leaderReader || !Array.isArray(frame.sids)) return noteDroppedRecords({ where: 'host-channel', reason: reader !== this.leaderReader ? 'resync_from_no_leader' : 'resync_without_sids', hostId: this.o.hostId, sids: Array.isArray(frame.sids) ? frame.sids.filter((x): x is string => typeof x === 'string' && x !== '').slice(0, 500) : [], level: 'warn', ...(this.o.onLog ? { say: this.o.onLog } : {}) })
          const sids = frame.sids.filter((x): x is string => typeof x === 'string' && x !== '').slice(0, 500)
          try { this.o.onResync?.(sids) } catch (err) { this.o.onLog?.('warn', 'session channel: a resync failed', { error: err instanceof Error ? err.message : String(err) }) }
          this.ackResync(reader, sids)
        }
      },
      onClose: () => {
        reader.alive = false
        this.dropAsked(reader, 'link_closed')
        this.readers.delete(reader)
        if (this.leaderReader === reader) this.leaderReader = null
      },
    }
  }

  /** The asks kept for a resume that never linked (refused, or its link closed): said, as a resync from no leader was. */
  private dropAsked(reader: Reader, why: string): void {
    if (reader.asked.length === 0) return
    const sids = [...new Set(reader.asked)]
    reader.asked = []
    noteDroppedRecords({ where: 'host-channel', reason: 'resync_before_resume_linked', hostId: this.o.hostId, sids, level: 'warn', extra: { why }, ...(this.o.onLog ? { say: this.o.onLog } : {}) })
  }

  /** The asks that came while the resume passed its checks, now that this reader is the leader. */
  private askedMeanwhile(reader: Reader): void {
    const sids = [...new Set(reader.asked)]
    reader.asked = []
    if (sids.length === 0) return
    try { this.o.onResync?.(sids) } catch (err) { this.o.onLog?.('warn', 'session channel: a resync failed', { error: err instanceof Error ? err.message : String(err) }) }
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

  /**
   * A resync taken, said back to a leader that reads it, once caught up (never between a rows send's
   * parts; a reader still reading back hears its replay instead), behind the live facts already queued.
   */
  private ackResync(r: Reader, sids: string[]): void {
    if (!r.alive || !r.caughtUp || !r.reads.has(READS_RESYNC_ACK)) return
    const frame: ChannelFrame = { ch: 'sf', op: 'resynced', sids }
    if (r.outbox.length > 0 || r.draining) r.outbox.push(frame)
    else r.link.send(frame)
  }

  private sendFlow(sid: string, name: string, data: unknown, to?: string[]): void {
    for (const r of this.readers) {
      if (!r.caughtUp || !r.alive) continue
      const frame: ChannelFrame = { ch: 'sf', op: 'flow', sid, name, data, ...(to ? { to } : {}) }
      // Behind the live facts still going out: a delta never passes the facts said before it.
      if (r.outbox.length > 0 || r.draining) r.outbox.push(frame)
      else r.link.send(frame)
    }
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
    if (!pair || comparePermit(pair, log.permitPair) < 0) { reader.resuming = false; return refuse('stale_permit') }
    const turn = ++this.resumeTurn
    // The pair is written in the log's chain (behind a flush or a compaction when it rose): the link
    // may have closed meanwhile, and a resume that came after this one may have linked. Neither is
    // replaced by this one (review round 3: a dead link was the leader until the leader dialed again).
    try { await log.notePermit(pair) } finally { reader.resuming = false }
    if (!reader.alive) return
    if (turn !== this.resumeTurn) return refuse('replaced')
    // One leader at a time: a newer resume (same or higher permit) replaces the link before it.
    if (this.leaderReader && this.leaderReader !== reader) {
      const old = this.leaderReader
      old.alive = false
      try { old.link.send({ ch: 'sf', op: 'refuse', why: 'replaced' }) } catch { /* gone */ }
      old.link.close('replaced')
      this.readers.delete(old)
    }
    reader.leader = true
    reader.reads = readsOf(f.reads)
    reader.lean = hostLean(reader.reads, this.o.leanRules)
    this.leaderReader = reader
    this.readers.add(reader)
    this.askedMeanwhile(reader)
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

  /**
   * The refusal a link of `role` that takes `capBytes` gets now (a hold, ROWS_CAP_HOLD_MS), or null;
   * `frame`: a frame hold counts too.
   */
  private heldFor(role: ReaderRole | undefined, frame: boolean, capBytes: number): string | null {
    const hold = role ? this.capHolds.get(role) : undefined
    if (!hold || hold.until <= this.now() || capBytes >= hold.bytes) return null
    if (hold.row) return 'row_over_cap'
    return frame ? 'rows_over_cap' : null
  }

  private async sendRows(reader: Reader, leader: boolean): Promise<void> {
    // Nothing live reaches the reader while its rows go (live() and flows wait for caughtUp): a
    // send in parts takes many turns, and a fact between two parts would be applied before the end.
    reader.caughtUp = false
    const role: ReaderRole = leader ? 'leader' : 'listener'
    // Held off (a link this host dialed, or one that came while the hold ran): refused before any
    // row is made; a reader of parts passes a hold of the one frame.
    const held = this.heldFor(role, !reader.reads.has(READS_ROWS_PARTS), this.capOf(reader.link))
    if (held) return this.refuseHeld(reader, held)
    const log = this.o.log
    await log.flush()
    const rowsAt = log.head
    const rows = await this.o.ownRows()
    if (!reader.alive) return
    // A leader still gets every fact the log keeps; a listener starts at the head.
    const upTo = leader ? Math.min(rowsAt, Math.max(0, log.floor - 1)) : rowsAt
    const gone = leader ? (this.o.goneRows?.() ?? []) : []
    const end = { upTo, rowsAt, logId: log.logId, gone }
    reader.trace.rows(rows.length)
    const sent = reader.reads.has(READS_ROWS_PARTS) ? await this.sendRowsInParts(reader, rows, end, role) : await this.sendRowsWhole(reader, rows, end, role)
    if (!sent || !reader.alive) return
    // A send that went over a link taking less than what did not pass (the rows are smaller now),
    // or with no hold: the hold ends and the item clears, one raised before a restart of this host
    // too (it is kept, the hold is not). One over a link that takes more says nothing of the links
    // that take less: their hold stays.
    const hold = this.capHolds.get(role)
    if (!hold || this.capOf(reader.link) < hold.bytes) {
      this.capHolds.delete(role)
      this.tellRowsCap(role, null)
    }
    reader.sentUpTo = upTo
    await this.replay(reader)
  }

  /** The largest frame `link`'s far side takes, less the room the rest of a frame needs. */
  private capOf(link: ChannelLink): number {
    return (link.peerMaxBytes ?? ROWS_LINK_CAP_BYTES) - ROWS_CAP_MARGIN_BYTES
  }

  /** Each row's JSON and its UTF-8 size, made under the session side's budget (start-budget.ts), a turn between slices. */
  private async rowText(reader: Reader, row: SessionRecord): Promise<{ text: string; bytes: number } | null> {
    if (startLoopBudget.over()) await nextTurn()
    if (!reader.alive) return null
    const text = JSON.stringify(row)
    return { text, bytes: Buffer.byteLength(text) }
  }

  /**
   * Until the link has written all but ROWS_SEND_HIGH_BYTES (true), or the reader is gone (false).
   * A link whose unwritten bytes do not go down for SEND_STALL_MS is closed (false): a wait with no
   * end left the reader short of caught up for as long as the link stayed open, every record after
   * it unsent, the leader's asks for rows among them.
   */
  private async drained(reader: Reader): Promise<boolean> {
    let waitMs = 2
    let held = 0
    let last = Number.POSITIVE_INFINITY
    let since = Date.now()
    while (reader.alive && (held = reader.link.buffered?.() ?? 0) > ROWS_SEND_HIGH_BYTES) {
      // Progress is any drop since the last look: other frames on the same socket (door replies) can
      // grow what it holds between looks, so a new low alone would miss a link that writes.
      const wrote = held < last
      last = held
      if (wrote) since = Date.now()
      // Closed: the reader is gone, so the wait answers false below.
      else if (Date.now() - since >= this.stallBoundMs(held)) { this.stalled(reader, held, Date.now() - since); break }
      await new Promise<void>((resolve) => setTimeout(resolve, waitMs))
      // Not past 10 ms: a socket written out waits no longer than that for the next frame.
      waitMs = Math.min(waitMs * 2, 10)
    }
    return reader.alive
  }

  /** How long a link holding `held` unwritten bytes may write none of them. */
  private stallBoundMs(held: number): number {
    const st = this.o.sendStall ?? { ms: SEND_STALL_MS, bytesPerMs: SEND_STALL_MIN_BYTES_PER_MS }
    return Math.max(st.ms, held / st.bytesPerMs)
  }

  /** The link wrote nothing of what it holds for its bound: closed, so the reader's next link resumes. */
  private stalled(reader: Reader, held: number, ms: number): void {
    this.o.onLog?.('warn', 'session channel: the link to a reader wrote none of what it holds for too long; it is closed so the reader links again', { leader: reader.leader, heldBytes: held, stalledMs: ms, caughtUp: reader.caughtUp, sentUpTo: reader.sentUpTo, head: this.o.log.head })
    reader.alive = false
    this.readers.delete(reader)
    if (this.leaderReader === reader) this.leaderReader = null
    reader.link.close('send_stalled')
  }

  /**
   * Room for a facts frame in this turn: the session side's slice not spent (start-budget.ts: shared
   * with its other work of the turn, the emitter's appends and the log's reads and writes) and the
   * link holding no more than ROWS_SEND_HIGH_BYTES unwritten. A frame a turn made a read-back of the
   * emitter's start 20 to 80 percent longer than one send of it; frames on a slice of their own,
   * beside the emitter's 8 ms of appends in the same turn, came to 25.4 to 28.4 ms (2026-12-16,
   * restart/c64-alt.log, c79-all.log, c83-live.log).
   */
  private roomNow(reader: Reader): boolean {
    return reader.alive && !startLoopBudget.over() && (reader.link.buffered?.() ?? 0) <= ROWS_SEND_HIGH_BYTES
  }

  /** The rows as rows-part frames and a rows-end, a part at a time as the link writes them (channel header). */
  private async sendRowsInParts(reader: Reader, rows: readonly SessionRecord[], end: { upTo: number; rowsAt: number; logId: string; gone: string[] }, role: ReaderRole): Promise<boolean> {
    const rid = crypto.randomBytes(8).toString('hex')
    const head = `{"ch":"sf","op":"rows-part","rid":"${rid}","logId":${JSON.stringify(end.logId)},"rowsAt":${end.rowsAt},"k":`
    const cap = this.capOf(reader.link)
    let k = 0
    let part: string[] = []
    let bytes = 0
    const put = async (): Promise<boolean> => {
      // Each part's send (its text joined, then ws.send: about 3 ms of mask for 512 KB) starts a
      // turn of its own and counts in that turn's budget, so the rows made after it stop in time.
      await nextTurn()
      if (!(await this.drained(reader))) return false
      startLoopBudget.over()
      sendTextOn(reader.link, `${head}${k},"rows":[${part.join(',')}]}`)
      k++
      part = []
      bytes = 0
      return reader.alive
    }
    for (const row of rows) {
      const one = await this.rowText(reader, row)
      if (!one) return false
      // One row past what the link takes: no part can carry it.
      if (one.bytes > cap) { this.refuseOverCap(reader, role, rows.length, one.bytes, cap, row.claudeSessionId); return false }
      if (part.length > 0 && (part.length >= ROWS_PART_ROWS || bytes + one.bytes > ROWS_PART_BYTES) && !(await put())) return false
      part.push(one.text)
      bytes += one.bytes
    }
    if (part.length > 0 && !(await put())) return false
    if (!(await this.drained(reader))) return false
    reader.link.send({ ch: 'sf', op: 'rows-end', rid, parts: k, count: rows.length, upTo: end.upTo, rowsAt: end.rowsAt, logId: end.logId, ...(end.gone.length ? { gone: end.gone } : {}) })
    return reader.alive
  }

  /**
   * The rows as the one rows frame, to a reader that reads no parts (an older leader or companion).
   * Its text is made row by row under the budget; past what the link takes it is never sent (the far
   * side would close the link on it, at every link after it): the reader is refused (rows over the cap).
   */
  private async sendRowsWhole(reader: Reader, rows: readonly SessionRecord[], end: { upTo: number; rowsAt: number; logId: string; gone: string[] }, role: ReaderRole): Promise<boolean> {
    const head = `{"ch":"sf","op":"rows","upTo":${end.upTo},"rowsAt":${end.rowsAt},"logId":${JSON.stringify(end.logId)}${end.gone.length ? `,"gone":${JSON.stringify(end.gone)}` : ''},"rows":[`
    const cap = this.capOf(reader.link)
    const texts: string[] = []
    let bytes = Buffer.byteLength(head) + 2
    for (const row of rows) {
      const one = await this.rowText(reader, row)
      if (!one) return false
      texts.push(one.text)
      bytes += one.bytes + 1
      if (bytes > cap) { this.refuseOverCap(reader, role, rows.length, bytes, cap); return false }
    }
    // One ws send of the whole text (its mask about 200 ms of the loop for 38 MB, restart/c17-frame.log),
    // in a turn of its own: only a reader that reads no parts gets it.
    await nextTurn()
    if (!reader.alive) return false
    sendTextOn(reader.link, `${head}${texts.join(',')}]}`)
    return reader.alive
  }

  /**
   * Rows over the cap of a reader that takes the one frame, or one row (`sessionId`) over it that
   * no part can carry: refused and closed (never facts alone, which would move a leader past rows
   * it never got, and never rows without their prompts, which would lose the prompts of rows it
   * lacks); its role's next links wait a growing hold, a reader of parts too when one row passed.
   */
  private refuseOverCap(reader: Reader, role: ReaderRole, rows: number, bytes: number, capBytes: number, sessionId?: string): void {
    const before = this.capHolds.get(role)
    const ms = before ? Math.min(before.ms * 2, ROWS_CAP_HOLD_MAX_MS) : ROWS_CAP_HOLD_MS
    // The most that did not pass while the hold before still ran: a link that takes less fails again.
    const most = before && before.until > this.now() ? Math.max(before.bytes, bytes) : bytes
    this.capHolds.set(role, { until: this.now() + ms, ms, row: sessionId !== undefined || (!!before?.row && before.until > this.now()), bytes: most })
    if (sessionId !== undefined) this.o.onLog?.('warn', 'session channel: one of this host\'s rows passes what the reader\'s link takes in one frame; no part can carry it, so the rows do not go until it is smaller', { role, sessionId, bytes, capBytes, holdMs: ms })
    else this.o.onLog?.('warn', 'session channel: this host\'s rows pass what the reader\'s link takes in one frame, and the reader reads no rows parts; refused until it is updated', { role, rows, bytes, capBytes, holdMs: ms })
    this.tellRowsCap(role, { role, rows, bytes, capBytes, holdMs: ms, ...(sessionId !== undefined ? { sessionId } : {}) })
    this.refuseHeld(reader, sessionId !== undefined ? 'row_over_cap' : 'rows_over_cap')
  }

  /** Refused and closed for a hold (refuseOverCap). */
  private refuseHeld(reader: Reader, why: string): void {
    reader.alive = false
    this.readers.delete(reader)
    if (this.leaderReader === reader) this.leaderReader = null
    try { reader.link.send({ ch: 'sf', op: 'refuse', why }) } catch { /* closing anyway */ }
    reader.link.close(why)
  }

  private tellRowsCap(role: ReaderRole, over: RowsOverCap | null): void {
    try { this.o.onRowsCap?.(role, over) } catch (err) { this.o.onLog?.('warn', 'session channel: telling rows over the cap failed', { error: err instanceof Error ? err.message : String(err) }) }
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
      let rest = recs
      while (rest.length > 0) {
        // The event loop between slices of frames, and the link's written what it holds: a large
        // read-back never holds this service for its whole length, nor sits whole in the socket's queue.
        if (!(await this.drained(reader))) return
        while (rest.length > 0 && this.roomNow(reader)) {
          const left = this.sendFactsFrame(reader, rest, true)
          reader.trace.replayed(rest.length - left.length)
          reader.sentUpTo = rest[rest.length - left.length - 1]!.seq
          rest = left
        }
        await nextTurn()
      }
    }
    // Same tick as the head check: any batch made durable from here on reaches live().
    if (reader.alive && reader.sentUpTo >= log.head) {
      reader.caughtUp = true
      reader.trace.caughtUp({ leader: reader.leader, sentUpTo: reader.sentUpTo })
    }
  }

  private live(recs: FactRecord[]): void {
    // A session's deltas said before these facts go before them.
    for (const sid of new Set(recs.map((x) => x.sid))) this.flows.flush(sid)
    for (const r of this.readers) {
      if (!r.alive || !r.caughtUp) continue
      const fresh = recs.filter((x) => x.seq > r.sentUpTo)
      if (fresh.length === 0) continue
      r.sentUpTo = fresh[fresh.length - 1].seq
      // From the outbox, in a turn of its own, a slice of frames at a time: one durable batch of the
      // emitter's start (each own row whole) was 25 to 55 frames sent in one turn of 98 to 378 ms
      // (2026-12-15), and its first frame sent here, in the log's write, came to 9.8 ms of a turn of
      // 27.4 beside the emitter's appends (2026-12-16, rows-parts-loop.test.ts, c81-live.log).
      r.outbox.push(fresh)
      void this.drainOutbox(r)
    }
  }

  /** One facts frame from the head of `recs` (factsFrameOf), leaned for a reader that reads lean records; the records left. */
  private sendFactsFrame(r: Reader, recs: FactRecord[], replay = false): FactRecord[] {
    const { text, n } = factsFrameOf(recs, { replay, sentAt: this.now(), lean: r.lean })
    sendTextOn(r.link, text)
    return recs.slice(n)
  }

  /** The reader's outbox, a slice of frames a turn (roomNow), each turn's after the link wrote what it holds. */
  private async drainOutbox(r: Reader): Promise<void> {
    if (r.draining) return
    r.draining = true
    try {
      while (r.alive && r.outbox.length > 0) {
        await nextTurn()
        if (!(await this.drained(r))) return
        while (r.outbox.length > 0 && this.roomNow(r)) {
          const head = r.outbox[0]!
          if (!Array.isArray(head)) { r.outbox.shift(); r.link.send(head); continue }
          const rest = this.sendFactsFrame(r, head)
          if (rest.length > 0) r.outbox[0] = rest
          else r.outbox.shift()
        }
      }
    } catch (err) {
      this.fail(r, err)
    } finally {
      r.draining = false
      if (!r.alive) r.outbox = []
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

const UNDER_VITEST = !!(process.env.VITEST || process.env.VITEST_WORKER_ID)
/**
 * Under tests, each record's JSON kept at its append is checked against the record's JSON now, and a
 * frame of a record changed since (a listener that wrote to it after the append) throws: the frame
 * sends the kept JSON, the durable line's, never the changed object. Never on a server: the check
 * makes the JSON again, the cost the kept JSON saves (record-text.ts).
 */
let checkKeptText = UNDER_VITEST
/** Off for a test that measures the server's own work (rows-parts-loop.test.ts), or counts it. */
export function _checkKeptRecordTextForTesting(on: boolean): void { checkKeptText = on }

/**
 * A facts frame's JSON from the head of `recs`: at most `maxRecs` records and about `maxBytes` of
 * UTF-8, one record at least, each record's JSON made once; `n`: the records it holds. With `lean`
 * (a reader that reads lean records, lean-records.ts), the records it holds go through the reader's
 * shaper, in order, once each, and the frame is numbered: a record the shaper leaves as it is keeps
 * its JSON, a leaned one is made again (smaller: the fields it leaves out are null). The frame is cut
 * by the whole records' bytes, so a leaned frame is never larger.
 */
export function factsFrameOf(recs: readonly FactRecord[], o: { replay?: boolean; sentAt: number; maxRecs?: number; maxBytes?: number; lean?: LeanRecordShaper | null }): { text: string; n: number } {
  const maxRecs = o.maxRecs ?? REPLAY_BATCH
  const maxBytes = o.maxBytes ?? REPLAY_FRAME_BYTES
  const texts: string[] = []
  let bytes = 0
  let n = 0
  for (; n < recs.length && n < maxRecs; n++) {
    // The JSON the log made at the append when it has it (record-text.ts), else made now.
    const kept = recordText(recs[n])
    if (kept !== undefined && checkKeptText && JSON.stringify(recs[n]) !== kept) {
      throw new Error(`facts frame: a ${recs[n].name} record (seq ${recs[n].seq}) was changed after its append, so its JSON kept then is not the record now`)
    }
    const text = kept ?? JSON.stringify(recs[n])
    const size = Buffer.byteLength(text)
    if (n > 0 && bytes + size > maxBytes) break
    texts.push(text)
    bytes += size
  }
  let leanNo = ''
  if (o.lean) {
    const { recs: shaped, lean } = o.lean.frame(recs.slice(0, n))
    for (let i = 0; i < n; i++) if (shaped[i] !== recs[i]) texts[i] = JSON.stringify(shaped[i])
    leanNo = `,"lean":${lean}`
  }
  return { text: `{"ch":"sf","op":"facts","recs":[${texts.join(',')}]${o.replay ? ',"replay":true' : ''},"sentAt":${o.sentAt}${leanNo}}`, n }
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
  /**
   * Apply records in order and keep `next` as the new position, atomically with their effects.
   * `open`: still this link's apply (false once it closed or a newer link replaced it): an apply
   * in several batches starts no batch after that.
   */
  apply(hostId: string, recs: AppliedFact[], next: ChannelCursor, open?: () => boolean): Promise<void>
  /**
   * The host's own rows as of record `at`, standing for every record up to `next.seq`: apply them
   * and keep `next`. `gone`: the rows the host says it removed (rows-snapshot.ts).
   */
  applyRows(hostId: string, rows: SessionRecord[], next: ChannelCursor, frame: { at: number; gone: string[] }): Promise<void>
  /**
   * One rows part (rows-part): its rows applied whole, as a rows frame's, as of record `at` of log
   * `logId`; skipped when stale (rows-snapshot.ts); the position is NOT kept, and no row it does not
   * name is touched. Given with applyRowsEnd, this leader's resume names READS_ROWS_PARTS.
   */
  applyRowsPart?(hostId: string, rows: SessionRecord[], frame: { logId: string; at: number }, open?: () => boolean): Promise<void>
  /** A send's end (rows-end): the rows its parts did not name, as a rows frame's unnamed rows, then `next` kept. */
  applyRowsEnd?(hostId: string, named: ReadonlySet<string>, next: ChannelCursor, frame: { at: number; gone: string[] }, open?: () => boolean): Promise<void>
  /**
   * The apply chain of this host's link before this one: nothing of this link applies before it
   * ended, so an older link's batches never run between this one's (review M1).
   */
  after?: Promise<void>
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

/** Is `v` a rows-part frame of the shape the leader takes (its rows a list, its numbers whole)? */
function partShaped(f: Extract<ChannelFrame, { op: 'rows-part' }>): boolean {
  return typeof f.rid === 'string' && f.rid !== '' && Number.isSafeInteger(f.k) && typeof f.logId === 'string' && Number.isSafeInteger(f.rowsAt) && Array.isArray(f.rows)
}

function endShaped(f: Extract<ChannelFrame, { op: 'rows-end' }>): boolean {
  return typeof f.rid === 'string' && f.rid !== '' && Number.isSafeInteger(f.parts) && Number.isSafeInteger(f.count) && Number.isSafeInteger(f.upTo) && Number.isSafeInteger(f.rowsAt) && typeof f.logId === 'string'
}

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
  let chain: Promise<void> = o.after ? o.after.catch(() => {}) : Promise.resolve()
  /** What the host left out of this link's records (lean-records.ts), put back as each frame arrives; null: the resume asked for whole records. */
  let lean: LeanRecordRebuild | null = null
  const stillOpen = (): boolean => open
  let ackTimer: ReturnType<typeof setTimeout> | null = null
  let open = true
  /** The host log's head its hello named, until the position reaches it (then null: said once). */
  let helloHead: number | null = null
  /** A record of the host's this link does not apply, said once per session and reason (dropped-records.ts). */
  const dropped = (reason: string, sids: readonly string[], level: 'info' | 'warn', extra?: Record<string, unknown>): void =>
    noteDroppedRecords({ where: 'leader-channel', reason, hostId, sids, level, ...(extra ? { extra } : {}), ...(o.onLog ? { say: o.onLog } : {}) })
  /** What the log says of this link: its hello, resume, first frame after it, and its catch-up (channel-trace.ts). */
  const trace = leaderLinkTrace(o.onLog, o.hostId)
  const noteCaughtUp = (): void => {
    if (helloHead === null || !cursor || cursor.seq < helloHead) return
    helloHead = null
    trace.caughtUp(hostId, cursor.seq)
    try { o.onCaughtUp?.(hostId) } catch (err) { o.onLog?.('warn', 'session channel: the caught-up handler failed', { hostId, error: err instanceof Error ? err.message : String(err) }) }
  }
  /**
   * The facts frames queued behind the apply that runs now, not started yet: a facts frame that
   * arrives while they wait joins them, so they apply in one call (one transaction on the leader),
   * in order, the position the last one's. Any other frame queued after them closes the batch.
   */
  let waiting: Array<Extract<ChannelFrame, { op: 'facts' }>> | null = null
  /** This leader applies rows in parts (and says so on its resume). */
  const readsParts = !!o.applyRowsPart && !!o.applyRowsEnd
  const reads = LEADER_READS.filter((m) => m !== READS_ROWS_PARTS || readsParts)
  /** The rows send open now (its first part came, its end not yet): the next part's k, the rows so far, the ids they named, when its first part came. */
  let parts: { rid: string; next: number; count: number; logId: string; rowsAt: number; named: Set<string>; at: number } | null = null
  /** One line per rows send applied (a rows frame, or parts and their end): how many rows, in how many parts, from its first frame to applied. */
  const rowsApplied = (op: 'rows' | 'rows-end', rows: number, partsSent: number, gone: number, since: number): void => {
    o.onLog?.('info', 'session channel: a host\'s rows were applied', { hostId: hostId || o.hostId, op, rows, parts: partsSent, gone, ms: now() - since })
  }
  /** A fault on the ordered link (channel header): nothing more of it is applied, and the next link starts from the stored position. */
  const broken = (why: string, data?: Record<string, unknown>): void => {
    o.onLog?.('warn', 'session channel: the host broke the rows send; the link is closed and resumes from the last applied record', { hostId, why, ...data })
    open = false
    parts = null
    link.close(why)
  }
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
      trace.frame(hostId, frame.op)
      if (frame.op === 'hello') {
        if (frame.walnutId !== o.walnutId || (o.hostId && frame.hostId !== o.hostId)) { dropped('hello_mismatch', [], 'warn', { said: frame.hostId }); open = false; link.close('mismatch'); return }
        hostId = frame.hostId
        noteHostClock(frame.now)
        const logId = frame.logId
        serial(async () => {
          const c = await o.loadCursor(hostId)
          // Closed while the position was read: no resume on a link that is gone.
          if (!open) return
          const known = !!c && c.logId === logId
          cursor = known ? c! : { logId, seq: 0 }
          // A host this leader knew under another log (set up again, its log lost): -1, so it sends
          // its rows first (channel header). A host it never heard of replays its log from the start.
          const p = o.permit()
          const after = known || !c ? cursor.seq : -1
          const leanEnd = leaderLean(hostId, o.leanRules, now())
          lean = leanEnd.rebuild
          link.send({ ch: 'sf', op: 'resume', walnutId: o.walnutId, hostId, permitNumber: p.permitNumber, epoch: p.epoch, logId, after, reads: [...reads, ...leanEnd.reads] })
          helloHead = Number.isFinite(frame.head) ? frame.head : 0
          trace.resumed(hostId, { after, head: helloHead, floor: frame.floor })
          // A rows frame comes first when the leader asked for them (-1), whatever the position.
          if (after >= 0) noteCaughtUp()
        })
      } else if (frame.op === 'resynced') {
        // A resync taken (READS_RESYNC_ACK): its frame is what the silence watch hears (leader-side.ts); nothing applies.
      } else if (parts && frame.op !== 'rows-part' && frame.op !== 'rows-end' && frame.op !== 'refuse') {
        // Nothing comes between a send's parts and its end: a fact here would apply before the end
        // and move the position past rows the end never settled.
        broken('rows_send_open', { op: frame.op })
      } else if (frame.op === 'rows-part') {
        // A part to a leader whose resume did not name READS_ROWS_PARTS: its rows would go unapplied
        // and the facts after it apply over them, so the link closes as on any other broken send.
        if (!readsParts) return broken('rows_part_unasked')
        if (!partShaped(frame)) return broken('rows_part_shape')
        if (!cursor || frame.logId !== cursor.logId) return broken('rows_part_log')
        if (!parts) {
          if (frame.k !== 0) return broken('rows_part_gap', { k: frame.k, next: 0 })
          parts = { rid: frame.rid, next: 0, count: 0, logId: frame.logId, rowsAt: frame.rowsAt, named: new Set(), at: now() }
        }
        const p = parts
        if (frame.rid !== p.rid) return broken('rows_part_rid')
        if (frame.k !== p.next) return broken('rows_part_gap', { k: frame.k, next: p.next })
        if (frame.logId !== p.logId || frame.rowsAt !== p.rowsAt) return broken('rows_part_position')
        p.next++
        p.count += frame.rows.length
        for (const r of frame.rows) if (r && typeof r.claudeSessionId === 'string') p.named.add(r.claudeSessionId)
        const rows = frame.rows
        serial(async () => {
          // A turn of its own: parts that waited behind a held write lock never apply back to back in one turn.
          await nextTurn()
          // Closed while it waited for its turn: the next link resumes from the stored position.
          if (!open) return
          await o.applyRowsPart!(hostId, rows, { logId: p.logId, at: p.rowsAt }, stillOpen)
        })
      } else if (frame.op === 'rows-end') {
        if (!readsParts) return broken('rows_end_unasked')
        if (!endShaped(frame)) return broken('rows_end_shape')
        if (!cursor || frame.logId !== cursor.logId) return broken('rows_end_log')
        const p = parts
        // An end with no part: a host with no rows of its own (parts 0, count 0).
        if (!p ? frame.parts !== 0 || frame.count !== 0 : frame.rid !== p.rid || frame.parts !== p.next || frame.count !== p.count || frame.rowsAt !== p.rowsAt) {
          return broken('rows_end_mismatch', { parts: frame.parts, count: frame.count, ...(p ? { got: p.next, rows: p.count } : {}) })
        }
        parts = null
        const since = p?.at ?? now()
        const named: ReadonlySet<string> = p?.named ?? new Set()
        const gone = Array.isArray(frame.gone) ? frame.gone.filter((x): x is string => typeof x === 'string' && x !== '') : []
        serial(async () => {
          await nextTurn()
          if (!open) return
          const next = { logId: frame.logId, seq: frame.upTo }
          await o.applyRowsEnd!(hostId, named, next, { at: frame.rowsAt, gone }, stillOpen)
          // Stopped part way (the link went): the position stays where the store has it.
          if (!open) return
          cursor = next
          rowsApplied('rows-end', p?.count ?? 0, p?.next ?? 0, gone.length, since)
          rowsAt = Math.max(rowsAt, frame.rowsAt)
          scheduleAck()
          noteCaughtUp()
        })
      } else if (frame.op === 'rows') {
        const since = now()
        serial(async () => {
          if (!cursor || frame.logId !== cursor.logId) return dropped(cursor ? 'rows_of_another_log' : 'rows_before_position', Array.isArray(frame.rows) ? frame.rows.map((r) => r?.claudeSessionId ?? '') : [], 'warn', { logId: frame.logId })
          const next = { logId: cursor.logId, seq: frame.upTo }
          const gone = Array.isArray(frame.gone) ? frame.gone.filter((x): x is string => typeof x === 'string' && x !== '') : []
          await o.applyRows(hostId, frame.rows, next, { at: Number(frame.rowsAt) || frame.upTo, gone })
          if (!open) return
          cursor = next
          rowsApplied('rows', Array.isArray(frame.rows) ? frame.rows.length : 0, 0, gone.length, since)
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
          // A turn of its own: never in the turn of the end's last slice or of the facts before it.
          await nextTurn()
          if (waiting === batch) waiting = null
          // Closed while it waited for its turn: applied after the next link loaded the position, its
          // records would apply twice (that link replays them).
          if (!open) return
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
          trace.applied(fresh.length)
          await o.apply(hostId, recs, next, stillOpen)
          if (!open) return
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
