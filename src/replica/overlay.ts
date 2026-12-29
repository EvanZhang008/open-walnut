/**
 * The overlay of a host replica (docs/plan/walnut-replica-servers-impl.md,
 * sections 4 "Hold after ack" and 5; WP10): the writes this host's journal
 * holds for the Mac, shown over the copies. The replica never writes a copy
 * itself (one local writer per home: the daemon's journal); a reader sees the
 * copy's row with every pending write folded over it, and a mark on it.
 *
 *   source   `follower.pending {sinceSeq: 0}` on the follower link (cap
 *            journal-v2, owner scoped): every record pending for this Walnut,
 *            a session's gateway writes included, folded by op id (the highest
 *            rev of a coalesced save wins)
 *   pending  the record is in the journal: the row is held (the copy keeps it
 *            from a manifest round, kind-follower.ts HeldSource), its overlay and
 *            its mark `pending` stay
 *   awaiting the record left the journal (the Mac acked it): its overlay and
 *            its mark `awaiting` stay until a manifest whose asOf is later than
 *            the ack stored the key (kind-follower.ts setCopyWatcher), or the
 *            copy already shows every value the record wrote, or 10 minutes
 *            pass. The asOf and the ack are compared on ONE clock: asOf is the
 *            Mac's Date.now(), so the ack's time here is moved by `leaderOffsetMs`
 *            (the Mac's clock minus this host's, as the daemon measured it at the
 *            Mac's last ack; an old Mac sends no clock and this host's time
 *            stands). This side hears of the ack only at its next ask, maybe after
 *            the copy round that brought the write: the time of the ack itself, on
 *            the Mac's clock (`leaderAckAt`), counts where the daemon says it. The Mac's copy round follows its drain only after its 3 s
 *            debounce, and the Mac may sleep again in between (R4b).
 *
 * Kinds and keys: task-fields, task-create, task-move and the v1 gateway `op`
 * records key the task (`tasks`); board records key the Board's task
 * (`boards`); device-revoke keys the device (`devices`); a request's `row` and
 * `settle` records key the request (`requests`); a thread op held whole for the Mac keys the task
 * it is for (`thread-writes`): no copy's row is held for it, and it waits for the first whole round
 * of the `threads` copy after its ack, however long the leader sleeps before it sends one: its age never
 * ends it (threadWrites; threads-overlay.ts shows it). Awaiting entries are
 * kept in `cache/replica-overlay.json` (0600), so a restart keeps the marks.
 */

import fs from 'node:fs'
import path from 'node:path'
import { withValues } from './write-port.js'
import type { HeldThreadWrite } from './threads-overlay.js'
import { foldAwayStart, foldTaskRecord, type AwayStart } from '../core/offline-merge/task-row-fold.js'

/** How long an acked write keeps its overlay and mark when no copy round stored it. */
export const AWAIT_COPY_MS = 10 * 60_000
/** While only pending writes wait and the Mac does not answer (it sleeps, maybe for hours): how often the watch asks. */
export const SLOW_WATCH_MS = 20_000

/**
 * How stale the overlay may be on a watch tick (away-wiring.ts): null with nothing to
 * watch; 0 (ask now) while an acked write waits for its copy or the Mac answers (a drain
 * may be acking right now); else SLOW_WATCH_MS, so a long sleep of the Mac does not cost
 * the daemon a read of every pending record each second.
 *
 * A request's records (`requests`: row, settle) are read only while the Mac is away
 * (away-wiring.ts installAwayRequests), and an acked one leaves only by its copy round or its
 * time, never by a read: so they are watched only while pending and the Mac is away, slowly.
 * A thread write the Mac took waits for its copy with no time limit: alone, it is watched slowly
 * (a read settles it at once whenever it comes).
 */
export function watchMaxAgeMs(entries: ReadonlyArray<Pick<OverlayEntry, 'state'> & { record?: Record<string, unknown> }>, macAnswers: boolean): number | null {
  const watched = entries.filter((e) => !e.record || keyOfRecord(e.record)?.kind !== 'requests' || (!macAnswers && e.state === 'pending'))
  if (!watched.length) return null
  const fast = watched.some((e) => e.state === 'awaiting' && (!e.record || !['requests', 'thread-writes'].includes(keyOfRecord(e.record)?.kind ?? '')))
  const soon = watched.some((e) => e.state === 'pending' || !e.record || keyOfRecord(e.record)?.kind !== 'thread-writes')
  return (macAnswers && soon) || fast ? 0 : SLOW_WATCH_MS
}

export type SyncMark = 'pending' | 'awaiting'
export type OverlayKind = 'tasks' | 'boards' | 'devices' | 'sessions' | 'requests' | 'thread-writes'

export interface OverlayEntry {
  opId: string
  seq: number
  rev: number
  kind: string
  at: number
  record: Record<string, unknown>
  state: SyncMark
  /** When this replica saw the record leave the journal (its ack), on this host's clock. */
  ackAt?: number
  /** The same moment on the Mac's clock (ackAt plus the measured offset), when the daemon knew it. */
  ackLeaderAt?: number
  /** The record is the daemon's own (follower.pending), not the port's note of one write. */
  fromJournal?: boolean
}

export interface PendingReply { records?: unknown; liveSeqs?: unknown; nextSeq?: unknown; leaderOffsetMs?: unknown; leaderAckAt?: unknown }

export interface OverlayDeps {
  /** `follower.pending {sinceSeq: 0}`; rejects when the daemon cannot be asked. */
  fetchPending(): Promise<PendingReply>
  now?(): number
  /** Where awaiting entries are kept across a restart; absent: memory only (tests). */
  file?: string
  /** The keys whose overlay or mark changed (browsers are told). */
  changed?(keys: Array<{ kind: OverlayKind; id: string }>): void
  log?(level: 'info' | 'warn', msg: string, data?: Record<string, unknown>): void
  /**
   * The sessions this host started alone for a task that the sessions copy does not hold yet
   * (ask-launch.ts rows: session-tracker.ts awaySessionsOfTask). Absent: none (tests).
   */
  awayStarts?(taskId: string): AwayStart[]
  /**
   * The leader's clock at this host's last whole round of its threads copy (threads-follower.ts
   * threadsCopyClock); null: it holds none; undefined: not known yet (a start). Absent: none (tests).
   */
  threadsAsOf?(): number | null | undefined
}

/** The kind and key a record overlays, or null (a record no reader shows: settle, delivery, ...). */
export function keyOfRecord(r: Record<string, unknown>): { kind: OverlayKind; id: string } | null {
  const kind = String(r.kind ?? '')
  if (kind === 'task-fields' || kind === 'task-create' || kind === 'task-move') {
    return typeof r.taskId === 'string' && r.taskId ? { kind: 'tasks', id: r.taskId } : null
  }
  if (kind === 'board') {
    const task = (r.args as Record<string, unknown> | undefined)?.task
    return typeof task === 'string' && task ? { kind: 'boards', id: task } : null
  }
  if (kind === 'device-revoke') return typeof r.deviceId === 'string' && r.deviceId ? { kind: 'devices', id: r.deviceId } : null
  // A new ask started on this host while the Mac is away (WP12, replica/ask-launch.ts).
  if (kind === 'session') return typeof r.sid === 'string' && r.sid ? { kind: 'sessions', id: r.sid } : null
  // A reply request this host opened or settled while the Mac is away (away-requests.ts shows them).
  if (kind === 'row') {
    const id = (r.row as Record<string, unknown> | undefined)?.id
    return typeof id === 'string' && id ? { kind: 'requests', id } : null
  }
  if (kind === 'settle') return typeof r.requestId === 'string' && r.requestId ? { kind: 'requests', id: r.requestId } : null
  if (kind === 'op') {
    // A v1 gateway write (a session's task_update / task_complete while the Mac was away). A close held
    // whole for the leader (offline-host-core.ts holdOwnClose) changed no row: the task reads open here.
    const op = String(r.op ?? '')
    const id = (r.args as Record<string, unknown> | undefined)?.id
    if ((op === 'task_update' || op === 'task_complete') && r.held !== true && typeof id === 'string' && id) return { kind: 'tasks', id }
    // A Board write held whole for the leader (offline-host-core.ts holdWrite) changed no copy here.
    if (op.startsWith('thread_') && r.held === true) return { kind: 'thread-writes', id: typeof r.forTask === 'string' ? r.forTask : '' }
    if (op.startsWith('board_') && r.held !== true) {
      const task = (r.args as Record<string, unknown> | undefined)?.task
      return typeof task === 'string' && task ? { kind: 'boards', id: task } : null
    }
  }
  return null
}

/** An op id for a record that has none (a v1 record): its seq, unique within one journal. */
function opIdOf(r: Record<string, unknown>): string {
  return typeof r.opId === 'string' && r.opId ? r.opId : `seq-${String(r.seq)}`
}

/** Where an acked entry waits when its op id was journaled again (its own seq keeps it apart). */
function asideKey(e: Pick<OverlayEntry, 'opId' | 'seq'>): string {
  return `${e.opId}@${e.seq}`
}

function same(a: unknown, b: unknown): boolean {
  if (a === b) return true
  try { return JSON.stringify(a) === JSON.stringify(b) } catch { return false }
}

export interface Overlay {
  /** Ask the daemon again (at most once per `maxAgeMs`; a failed ask keeps what is known). */
  refresh(maxAgeMs?: number): Promise<void>
  /** Ask the daemon now, never by an ask that began before this one: what a session wrote a moment ago is in the answer. */
  refreshNow(): Promise<void>
  /** A write the daemon just took (write-port.ts): held and shown at once. */
  noteWritten(e: { opId: string; seq: number; rev: number; kind: string; at: number; record: Record<string, unknown>; actor?: unknown }): void
  /** Entries of every state, in seq order (tests, the report). */
  entries(): OverlayEntry[]
  /** The mark of a key now, or null. */
  markOf(kind: OverlayKind, id: string): SyncMark | null
  /** Keys a copy round must not replace now: the pending ones. */
  heldKeys(kind: OverlayKind): Set<string>
  /** The copy watcher (kind-follower.ts setCopyWatcher). */
  watching(kind: string): string[]
  stored(kind: string, keys: string[], asOf: number): void
  /**
   * A task row with every entry folded over it (null row: a task made here, or null). The row a
   * write reads for its bases (write-port.ts): the journal's values only.
   */
  task(id: string, copyRow: Record<string, unknown> | null): Record<string, unknown> | null
  /**
   * The row a reader shows: `task`, plus the session this host started alone for a task whose
   * create is still in its journal (task-row-fold.ts foldAwayStart). Never a write's base.
   */
  taskForReaders(id: string, copyRow: Record<string, unknown> | null): Record<string, unknown> | null
  /** The tasks made here that the copy does not hold yet. */
  createdTaskIds(): string[]
  /** Whether a create of this task is still in this host's journal (pending: the Mac has not taken it). */
  createPending(id: string): boolean
  /** The moves to apply to a list, in seq order. */
  moves(): Array<{ taskId: string; anchor: { after?: string; before?: string } | null; tier?: string }>
  /** Board records of a task, in seq order (applied by the caller with the board kit). */
  boardRecords(taskId: string): Array<Record<string, unknown> & { seq: number; at: number }>
  /** The thread ops held for the Mac, or taken by it and not yet in this host's copy, in seq order. */
  threadWrites(): HeldThreadWrite[]
  /** Device ids revoked here and not yet gone from the copy. */
  revokedDevices(): string[]
  /** Stop the timers; drop the state (tests). */
  close(): void
}

export function createOverlay(deps: OverlayDeps): Overlay {
  const now = deps.now ?? Date.now
  const log = deps.log ?? (() => {})
  const byOp = new Map<string, OverlayEntry>()
  let fetchedAt = 0
  /** When the last ask failed (0: the last one answered). */
  let failedAt = 0
  let inflight: Promise<void> | null = null
  let saveTimer: ReturnType<typeof setTimeout> | null = null

  function load(): void {
    if (!deps.file) return
    try {
      const raw = JSON.parse(fs.readFileSync(deps.file, 'utf8')) as { entries?: OverlayEntry[] }
      for (const e of raw.entries ?? []) {
        if (!e || typeof e.opId !== 'string' || e.state !== 'awaiting' || typeof e.ackAt !== 'number') continue
        if (now() - e.ackAt > AWAIT_COPY_MS && !awaitsThreadsCopy(e)) continue
        byOp.set(byOp.has(e.opId) ? asideKey(e) : e.opId, e)
      }
    } catch { /* none yet, or unreadable: nothing awaits */ }
  }

  function save(): void {
    if (!deps.file || saveTimer) return
    saveTimer = setTimeout(() => {
      saveTimer = null
      const file = deps.file!
      const awaiting = [...byOp.values()].filter((e) => e.state === 'awaiting')
      try {
        fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
        const tmp = `${file}.${process.pid}.tmp`
        fs.writeFileSync(tmp, JSON.stringify({ v: 1, entries: awaiting }), { mode: 0o600 })
        fs.renameSync(tmp, file)
      } catch (err) {
        log('warn', 'replica overlay: could not keep the awaiting writes', { error: (err as Error).message })
      }
    }, 200)
    saveTimer.unref?.()
  }

  function tell(keys: Array<{ kind: OverlayKind; id: string }>): void {
    if (!keys.length || !deps.changed) return
    const seen = new Set<string>()
    const out = keys.filter((k) => { const s = `${k.kind}:${k.id}`; if (seen.has(s)) return false; seen.add(s); return true })
    try { deps.changed(out) } catch { /* a listener's failure is its own */ }
  }

  function keyed(e: OverlayEntry): { kind: OverlayKind; id: string } | null {
    return keyOfRecord({ ...e.record, kind: e.kind })
  }

  /** One only settleThreadWrites ends: gone by its age, a read would show the thread as it was before a write the Mac has. */
  function awaitsThreadsCopy(e: OverlayEntry): boolean {
    return keyed(e)?.kind === 'thread-writes'
  }

  /** Expired awaiting entries go; returns the keys they held. */
  function expire(): Array<{ kind: OverlayKind; id: string }> {
    const gone: Array<{ kind: OverlayKind; id: string }> = []
    for (const [op, e] of byOp) {
      if (e.state === 'awaiting' && e.ackAt !== undefined && now() - e.ackAt > AWAIT_COPY_MS && !awaitsThreadsCopy(e)) {
        byOp.delete(op)
        const k = keyed(e)
        if (k) gone.push(k)
        log('info', 'replica overlay: an acked write stopped waiting for its copy', { opId: op, seq: e.seq, kind: e.kind, key: k?.id })
      }
    }
    return gone
  }

  /** Thread writes the Mac took and the threads copy holds now go; a host that holds no such copy waits for none, one that does not know yet decides nothing. */
  function settleThreadWrites(): void {
    const asOf = deps.threadsAsOf ? deps.threadsAsOf() : null
    if (asOf === undefined) return
    for (const [op, e] of [...byOp]) {
      if (e.state !== 'awaiting' || !awaitsThreadsCopy(e)) continue
      if (asOf === null || asOf > (e.ackLeaderAt ?? e.ackAt ?? 0)) release(op, asOf === null ? 'no copy' : 'copy')
    }
  }

  function release(op: string, why: string): { kind: OverlayKind; id: string } | null {
    const e = byOp.get(op)
    if (!e) return null
    byOp.delete(op)
    save()
    const k = keyed(e)
    log('info', 'replica overlay: a write is back from the Mac', { opId: op, seq: e.seq, kind: e.kind, key: k?.id, why })
    return k
  }

  /** The daemon's pending records now: new ones held, folded ones replaced, gone ones awaiting their copy. */
  function take(reply: PendingReply): void {
    const records = Array.isArray(reply.records) ? reply.records as Array<Record<string, unknown>> : []
    const live = new Map<string, Record<string, unknown>>()
    for (const r of records) {
      if (!r || typeof r !== 'object' || typeof r.seq !== 'number' || !keyOfRecord(r)) continue
      const op = opIdOf(r)
      const prev = live.get(op)
      const rev = typeof r.rev === 'number' ? r.rev : 1
      if (!prev || rev > (typeof prev.rev === 'number' ? prev.rev : 1) || (rev === (prev.rev ?? 1) && (r.seq as number) > (prev.seq as number))) live.set(op, r)
    }
    const changed: Array<{ kind: OverlayKind; id: string }> = []
    const t = now()
    const offset = typeof reply.leaderOffsetMs === 'number' && Number.isFinite(reply.leaderOffsetMs) ? reply.leaderOffsetMs : undefined
    const ackedAt = typeof reply.leaderAckAt === 'number' && Number.isFinite(reply.leaderAckAt) ? reply.leaderAckAt : undefined
    for (const [op, r] of live) {
      let e = byOp.get(op)
      const rev = typeof r.rev === 'number' ? r.rev : 1
      // An acked write whose op id was journaled again (a client's retry after the ack, W11):
      // a NEW record (its own seq, a task id of its own); the first keeps waiting for its copy.
      if (e && e.state === 'awaiting' && e.seq !== r.seq) { byOp.delete(op); byOp.set(asideKey(e), e); e = undefined }
      // The daemon's record is the truth: a write noted by the port holds only its own
      // fields, while a coalesced save folds an earlier edit of the same task into it.
      // A journal line never changes in place (a fold is a new line), so the daemon's
      // record at the same seq and rev is the one already held: nothing to compare.
      if (e && e.state === 'pending' && e.rev === rev && e.seq === r.seq && e.fromJournal) continue
      byOp.set(op, { opId: op, seq: r.seq as number, rev, kind: String(r.kind), at: typeof r.at === 'number' ? r.at : t, record: r, state: 'pending', fromJournal: true })
      const k = keyOfRecord(r)
      if (k) changed.push(k)
    }
    for (const [op, e] of byOp) {
      if (e.state !== 'pending' || live.has(op)) continue
      // A record written after this ask began is not in its answer: it waits for the next one.
      if (e.seq >= nextSeqAsked) continue
      e.state = 'awaiting'
      e.ackAt = t
      if (offset !== undefined) {
        e.ackLeaderAt = t + offset
        // The last ack is this write's or a later one, unless it is from before the write (its record left with no ack).
        if (ackedAt !== undefined && ackedAt > e.at + offset) e.ackLeaderAt = Math.min(e.ackLeaderAt, ackedAt)
      }
      const k = keyed(e)
      if (k) changed.push(k)
      log('info', 'replica overlay: a write was taken by the Mac, waiting for its copy', { opId: op, seq: e.seq, kind: e.kind, key: k?.id })
    }
    changed.push(...expire())
    if (changed.length) { save(); tell(changed) }
    settleThreadWrites()
  }

  /** The journal's next seq when the last ask was answered (its liveSeqs cover every seq below it). */
  let nextSeqAsked = 0

  async function refresh(maxAgeMs = 0): Promise<void> {
    if (inflight) return inflight
    // A failed ask counts as an ask: a daemon that does not answer is asked once per `maxAgeMs`,
    // never once per read (a forced refresh, maxAgeMs 0, always asks).
    if (maxAgeMs > 0 && now() - Math.max(fetchedAt, failedAt) < maxAgeMs) return
    inflight = (async () => {
      try {
        const reply = await deps.fetchPending() as PendingReply & { nextSeq?: unknown }
        nextSeqAsked = typeof reply.nextSeq === 'number' ? reply.nextSeq : Number.MAX_SAFE_INTEGER
        take(reply)
        fetchedAt = now()
        failedAt = 0
      } catch (err) {
        failedAt = now()
        log('warn', 'replica overlay: follower.pending failed, keeping what is known', { error: (err as Error).message })
        const gone = expire()
        if (gone.length) { save(); tell(gone) }
      } finally {
        inflight = null
      }
    })()
    return inflight
  }

  function markOf(kind: OverlayKind, id: string): SyncMark | null {
    let mark: SyncMark | null = null
    for (const e of byOp.values()) {
      const k = keyed(e)
      if (!k || k.kind !== kind || k.id !== id) continue
      if (e.state === 'pending') return 'pending'
      mark = 'awaiting'
    }
    return mark
  }

  function createPendingOf(id: string): boolean {
    for (const e of byOp.values()) if (e.kind === 'task-create' && e.state === 'pending' && e.record.taskId === id) return true
    return false
  }

  /** A task row with every entry folded over it, and the given starts at their place in time. */
  function foldTask(id: string, copyRow: Record<string, unknown> | null, starts: AwayStart[]): Record<string, unknown> | null {
    const list = [...byOp].filter(([, e]) => { const k = keyed(e); return k?.kind === 'tasks' && k.id === id }).sort((a, b) => a[1].seq - b[1].seq)
    if (!list.length && !starts.length) return copyRow
    let row: Record<string, unknown> | null = copyRow ? { ...copyRow } : null
    // A start folds where it happened among the records (a completion after it clears its slots,
    // as the Mac's drain applies them in order), never before the row exists (its create).
    let next = 0
    const startsUntil = (t: number) => {
      while (row && next < starts.length && starts[next]!.at <= t) row = foldAwayStart(row, starts[next++]!)
    }
    const released: Array<{ kind: OverlayKind; id: string }> = []
    for (const [mapKey, e] of list) {
      startsUntil(e.at - 1)
      if (e.state === 'awaiting' && copyRow && shows(copyRow, e)) {
        const r = release(mapKey, 'values')
        if (r) released.push(r)
        continue
      }
      // The journal fold (offline-merge/task-row-fold.ts).
      row = foldTaskRecord(row, id, { ...e.record, kind: e.kind }, e.at, withValues)
    }
    startsUntil(Number.MAX_SAFE_INTEGER)
    if (released.length) tell(released)
    if (!row) return null
    const mark = markOf('tasks', id)
    return mark ? { ...row, replica_sync: mark } : row
  }

  load()

  return {
    refresh,
    async refreshNow() { if (inflight) await inflight; await refresh(0) },
    noteWritten(e) {
      let prev = byOp.get(e.opId)
      if (prev && prev.state === 'pending' && prev.rev >= e.rev) return
      if (prev && prev.state === 'awaiting' && prev.seq !== e.seq) { byOp.delete(e.opId); byOp.set(asideKey(prev), prev); prev = undefined }
      // The actor rides on the record as it does on the journal's (a post reads as its writer's).
      const actor = e.actor ?? e.record.actor
      // A coalesced save (the same op id, a higher rev) is the earlier fields plus these:
      // the daemon folded both into one record (offline-journal-core.ts coalesceInto).
      const fields = prev && prev.state === 'pending' && e.kind === 'task-fields' && prev.kind === 'task-fields'
        ? { fields: { ...(prev.record.fields as Record<string, unknown> ?? {}), ...(e.record.fields as Record<string, unknown> ?? {}) } }
        : {}
      byOp.set(e.opId, { opId: e.opId, seq: e.seq, rev: e.rev, kind: e.kind, at: e.at, record: { ...e.record, ...fields, ...(actor ? { actor } : {}), seq: e.seq, opId: e.opId, at: e.at }, state: 'pending' })
      const k = keyOfRecord({ ...e.record, kind: e.kind })
      if (k) tell([k])
    },
    entries: () => [...byOp.values()].sort((a, b) => a.seq - b.seq),
    markOf,
    heldKeys(kind) {
      const out = new Set<string>()
      for (const e of byOp.values()) {
        const k = keyed(e)
        if (k && k.kind === kind && e.state === 'pending') out.add(k.id)
      }
      return out
    },
    watching(kind) {
      const out: string[] = []
      for (const e of byOp.values()) {
        const k = keyed(e)
        if (k && k.kind === kind && e.state === 'awaiting') out.push(k.id)
      }
      return out
    },
    stored(kind, keys, asOf) {
      const set = new Set(keys)
      const changed: Array<{ kind: OverlayKind; id: string }> = []
      for (const [op, e] of [...byOp]) {
        const k = keyed(e)
        if (!k || k.kind !== kind || !set.has(k.id) || e.state !== 'awaiting' || e.ackAt === undefined) continue
        // asOf is on the Mac's clock: compare it with the ack on that clock when it is known.
        if (!(asOf > (e.ackLeaderAt ?? e.ackAt))) continue
        const r = release(op, 'copy')
        if (r) changed.push(r)
      }
      tell(changed)
    },
    task: (id, copyRow) => foldTask(id, copyRow, []),
    taskForReaders(id, copyRow) {
      // Only a task this host's journal still makes (the only kind a start alone is allowed for:
      // away-starts.ts madeHere): once the Mac took its create, its row is the Mac's word.
      if (!createPendingOf(id)) return foldTask(id, copyRow, [])
      let starts: AwayStart[] = []
      try { starts = (deps.awayStarts?.(id) ?? []).slice().sort((a, b) => a.at - b.at) } catch { /* none known */ }
      return foldTask(id, copyRow, starts)
    },
    createPending: (id) => createPendingOf(id),
    createdTaskIds() {
      const out: string[] = []
      for (const e of [...byOp.values()].sort((a, b) => a.seq - b.seq)) {
        if (e.kind === 'task-create' && typeof e.record.taskId === 'string') out.push(e.record.taskId)
      }
      return out
    },
    moves() {
      return [...byOp.values()].filter((e) => e.kind === 'task-move' && typeof e.record.taskId === 'string').sort((a, b) => a.seq - b.seq)
        .map((e) => ({
          taskId: e.record.taskId as string,
          anchor: (e.record.anchor ?? null) as { after?: string; before?: string } | null,
          ...(typeof e.record.tier === 'string' ? { tier: e.record.tier } : {}),
        }))
    },
    boardRecords(taskId) {
      return [...byOp.values()].filter((e) => { const k = keyed(e); return k?.kind === 'boards' && k.id === taskId }).sort((a, b) => a.seq - b.seq)
        .map((e) => ({ ...e.record, kind: e.kind, seq: e.seq, at: e.at }))
    },
    threadWrites() {
      settleThreadWrites()
      return [...byOp.values()].filter((e) => keyed(e)?.kind === 'thread-writes').sort((a, b) => a.seq - b.seq).map((e) => {
        const r = e.record as { op?: unknown; args?: unknown; forTask?: unknown; newThread?: unknown; callerSid?: unknown }
        return {
          opId: e.opId, seq: e.seq, at: e.at, op: String(r.op), args: (r.args ?? {}) as Record<string, unknown>, state: e.state,
          ...(typeof r.forTask === 'string' ? { forTask: r.forTask } : {}), ...(typeof r.newThread === 'string' ? { newThread: r.newThread } : {}),
          ...(typeof r.callerSid === 'string' ? { callerSid: r.callerSid } : {}),
        }
      })
    },
    revokedDevices() {
      return [...byOp.values()].filter((e) => e.kind === 'device-revoke' && typeof e.record.deviceId === 'string').map((e) => e.record.deviceId as string)
    },
    close() {
      if (saveTimer) clearTimeout(saveTimer)
      saveTimer = null
      byOp.clear()
    },
  }
}

/** Whether a copy row already shows every value an acked record wrote (its write is back). */
function shows(row: Record<string, unknown>, e: OverlayEntry): boolean {
  const r = e.record
  if (e.kind === 'task-create') return true
  if (e.kind === 'task-fields') {
    const fields = Object.entries((r.fields ?? {}) as Record<string, { value?: unknown }>)
    return fields.length > 0 && fields.every(([k, w]) => same(row[k] ?? null, w?.value ?? null))
  }
  if (e.kind === 'op') {
    if (r.op === 'task_complete') return row.phase === 'COMPLETE'
    const args = Object.entries((r.args ?? {}) as Record<string, unknown>).filter(([k]) => k !== 'id')
    return args.length > 0 && args.every(([k, v]) => same(row[k] ?? null, v ?? null))
  }
  // A move's order cannot be read off one row: its copy round or the clock releases it.
  return false
}
