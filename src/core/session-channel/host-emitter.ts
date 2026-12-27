/**
 * The host's side of what its sessions did (docs/plan/one-service-every-host.md, phase 2): one bus
 * subscriber and one row listener turn the sessions this host owns (session-row-owner.ts
 * rowOwnedHere) into channel records.
 *
 *   bus `fact` event   -> FactLog.append(sid, name, data, {line}) (event-classes.ts)
 *   bus `flow` event   -> HostChannel.flow (only to a caught-up reader, never kept)
 *   `leader`/`command` -> nothing (the leader makes those from its own data)
 *   own row written    -> `row` {born:true, hand?, patch: whole row} the first time (`hand`: the
 *                         leader's hand of the start in flight for its task, host-port.ts handFor), then {patch} with
 *                         the fields that changed since the last row kept (null: cleared); a
 *                         leader field never rides a patch (the host does not write them)
 *   start, resync ask  -> `row` {resync:true, patch: whole row} for own rows (at start, each one the
 *                         leader does not have as it is, said-rows.ts; the ones the leader names on
 *                         its `resync` frame): applied whole, never a start
 *   rename / drop      -> `rename` {from, to} (the new id continues the old id's sseq), `drop` {sid}
 *   any event or row   -> `live` {state}: the mirrored state (host-live.ts), at most every
 *                         `liveMs` per session, and only when it changed; `{gone: true}` once the
 *                         session holds no live object here any more (it ended, it left the runner)
 *   each leader link   -> `live` again for every own session (relive): a leader keeps it only in
 *                         memory, so one that restarted, or a host that restarted, gets it whole
 *   a rename           -> the port says it before the store writes it (expectRename), so the new
 *                         id's first row write is a patch after the `rename` record, never a
 *                         `born` row a leader would read as a new start
 *
 * An event of a session whose row is not known here yet (the CLI's first lines can beat the
 * record) waits up to `pendingMs` for its row, or, during the start, until the start's rows went:
 * once the row is this host's own the events go after its record, in order; else they are dropped (a
 * session that is not this host's never reaches the log). Events re-emitted by the channel itself (`source: 'host-channel'`) are skipped.
 *
 * A runner that attaches again (a restart of the service or of its daemon, a rehydrate) reads its
 * CLI's output on from the told line (fact-log.ts toldLine), which can sit well before lines whose
 * facts the leader already heard: a result withheld while background work runs holds the told line
 * at its start, and every tool call after it went again (2026-11-25: 119 tool calls of one lead's
 * session reached the leader twice after a daemon update, and the chat drew each one twice). The
 * runner marks the lines of that read the log says were already read (fact-log.ts saidLine,
 * host-judged-lines.ts readingLine): a transcript-detail fact (TURN_DETAIL_FACTS, its snapshots aside)
 * said while one is handled is not kept again. Turn ends, deliveries and every other fact go as before (the runner
 * judges those again from the lines), and so does anything said later, after the line's handling.
 */
import type { FactLog } from './fact-log.js'
import type { HostChannel } from './channel.js'
import type { LiveState } from './host-api.js'
import { channelClassOf, sessionIdOf, SNAPSHOT_FACTS, TURN_DETAIL_FACTS } from './event-classes.js'
import { setOwnLiveListener, setOwnRowListener } from './row-hook.js'
import { rowOwnedHere, sessionFieldOwner } from '../sessions/session-row-owner.js'
import { noteDroppedRecords } from './dropped-records.js'
import type { SessionRecord } from '../types.js'
import type { BusEvent, SubscribeOptions, SubscriberHandler } from '../event-bus.js'
import { startLoopBudget } from './start-budget.js'
import { shareToldTexts } from '../told-texts.js'
import type { SaidRows } from './said-rows.js'

/** A row as it is now, kept to diff the next write against: its long told texts are the shared ones. */
function copyOf(row: SessionRecord): SessionRecord {
  const copy = JSON.parse(JSON.stringify(row)) as SessionRecord
  shareToldTexts(copy as unknown as Record<string, unknown>)
  return copy
}

export const HOST_EMITTER_SUBSCRIBER = 'host-session-channel'
const CHANNEL_SOURCE = 'host-channel'
/** Fields that change with every output line: they ride a `live` record, they do not make one. */
const RESTLESS: ReadonlySet<string> = new Set(['consumedOffset', 'timestamps'])
const RESTLESS_EVERY_MS = 1_000
const PENDING_MAX = 500
/** How often what the leader has of each row is written down (said-rows.ts), beside a clean stop. */
const SAID_SAVE_MS = 60_000

export interface EmitterBus {
  subscribe(name: string, handler: SubscriberHandler, opts?: SubscribeOptions): void
  unsubscribe(name: string): void
}

export interface HostEmitterOptions {
  log: FactLog
  channel: HostChannel | null
  /** This host's key (WALNUT_HOST_KEY): its own rows name it. */
  hostKey: string
  /**
   * This host's own rows as they are now, read once at start (their next writes are patches).
   * `only`: a resync's sessions, the only rows it needs (host-boot.ts ownSessionRows reads just
   * those); rows beyond them may come back and are left out.
   */
  ownRows(only?: ReadonlySet<string>): Promise<SessionRecord[]>
  /** The mirrored state of a running session (host-live.ts liveStateOf), null when none runs here. */
  liveOf?(sid: string): LiveState | null
  /** How far the session's runner has read its CLI output (the fact's `line.v`), when known. */
  offsetOf?(sid: string): number | undefined
  /**
   * The CLI output line the session's runner is handling right now (host-judged-lines.ts
   * lineBeingRead): its end offset, never held back as offsetOf is, and whether an earlier read
   * already said its facts.
   */
  lineOf?(sid: string): { v: number; said: boolean } | undefined
  bus?: EmitterBus
  /** Install the row listener (row-hook.ts); tests pass their own. */
  rowListener?(fn: ((row: SessionRecord) => void) | null): void
  /** Install the live listener (row-hook.ts noteSessionLiveChanged); tests pass their own. */
  liveListener?(fn: ((sid: string) => void) | null): void
  /**
   * What a fact keeps of its event's data: the data, or a copy with what only this host knows at the
   * event added (a turn end's `hostTakenBy`, turn-run-host.ts). Called in the event's own tick, after
   * the subscribers that subscribed before this one (the resend family) took it.
   */
  stamp?(name: string, data: unknown): unknown
  /**
   * Does the leader this host stood down for judge a turn that ends now (old-leader-watch.ts
   * oldLeaderJudgesNow)? A fact of such a moment is kept with `judgedBy: 'leader'` (fact-log.ts): read
   * in the event's own tick, so a fact held for a row that is not here yet keeps the answer of its time.
   * Only bus facts take the mark; rows, renames, drops and `live` records never do (leader-apply.ts).
   */
  judgedByLeaderNow?(): boolean
  /** An own row was written (the host has `sid` again: gone-rows.ts forgets it). */
  onOwnRow?(sid: string): void
  /** The leader's hand of the start in flight for this row's task (host-port.ts StartBundles.handFor). */
  handOf?(row: SessionRecord): string | undefined
  /** What the leader already has of each own row (said-rows.ts): the start leaves those out. Absent: every row goes. */
  said?: SaidRows
  liveMs?: number
  pendingMs?: number
  now?: () => number
  onLog?: (level: 'info' | 'warn', msg: string, data?: Record<string, unknown>) => void
}

export interface HostEmitter {
  start(): Promise<void>
  stop(): void
  /** The tracker replaced `from` by `to` (resume, fork): the port calls this once the rename is stored. */
  noteRename(from: string, to: string): void
  /**
   * The tracker is about to replace `from` by `to`: the port calls this before it writes, so the
   * new id's row write (which the store announces before the rename call returns) continues the
   * old row instead of reading as a session born here. `cancelRename` when the store did not.
   */
  expectRename(from: string, to: string): void
  cancelRename(from: string, to: string): void
  /** A leader linked: every own session's live state goes again (the leader keeps it in memory only). */
  relive(): void
  /** The tracker removed these rows: the port calls this. */
  /**
   * Own rows this host deleted: one `drop` record each. `answer`: the leader asked for these
   * (leader-drops.ts), so a session that is not (or no longer) this host's gets its `drop` record
   * too: it is the leader's proof that nothing of it is left here.
   */
  noteDrop(sids: Iterable<string>, opts?: { answer?: boolean }): void
  /** Is `sid` one of this host's own sessions? */
  owns(sid: string): boolean
  /**
   * A fact said again, its data as given (already stamped: stand-down-held.ts, the turn ends owed
   * after a stand-down), kept as the event's first record was (its destinations, its time, its
   * judgedBy). Only for an own session; false when `sid` is not one.
   */
  sayAgain(name: string, data: unknown, as?: { to?: string[]; at?: number; judgedBy?: 'leader' }): boolean
  /** These rows are the leader's again (stranded-own-rows.ts): no longer own, and no record for them (the leader has its row). */
  disown(sids: Iterable<string>): void
  /** This host's own session of `taskId` (the newest row seen), or null. */
  ownSessionOfTask(taskId: string): string | null
  /** Write down what the leader has of each own row (a stop, once the emitter is stopped: said-rows.ts). */
  saveSaid(): Promise<void>
  /** Write every pending `live` record now (tests, a stop). */
  flushLive(): void
  /** The leader asked for these rows whole (channel `resync`): each own one gets a `resync` record. */
  resync(sids: Iterable<string>): Promise<void>
}

interface Pending { events: { name: string; data: unknown; at: number; to: string[]; judgedBy?: 'leader'; src?: number }[]; timer: ReturnType<typeof setTimeout>; due?: boolean }

export { sessionIdOf } from './event-classes.js'

/** The fields of `after` that differ from `before`; a field `after` no longer has is null. */
export function rowPatch(before: SessionRecord, after: SessionRecord): Record<string, unknown> {
  const b = before as unknown as Record<string, unknown>
  const a = after as unknown as Record<string, unknown>
  const out: Record<string, unknown> = {}
  for (const k of new Set([...Object.keys(b), ...Object.keys(a)])) {
    if (sessionFieldOwner(k) === 'leader') continue
    const av = a[k]
    if (av === undefined) { if (b[k] !== undefined) out[k] = null; continue }
    if (JSON.stringify(av) !== JSON.stringify(b[k])) out[k] = av
  }
  return out
}

function withoutRestless(s: LiveState): string {
  const o: Record<string, unknown> = { ...s }
  for (const k of RESTLESS) delete o[k]
  return JSON.stringify(o)
}

export function createHostEmitter(o: HostEmitterOptions): HostEmitter {
  const now = o.now ?? Date.now
  const liveMs = o.liveMs ?? 50
  const pendingMs = o.pendingMs ?? 5_000
  const own = new Set<string>()
  const lastRows = new Map<string, SessionRecord>()
  // Each own row's last write the listener took, by a count of writes: a row read before it is older
  // than the copy in lastRows (wholeRows below gives the loop back between rows).
  let rowWrites = 0
  /** The start's whole rows are going (wholeRows): a held event waits for them. */
  let startRowsGoing = false
  /** The start's rows still to go, by session, and the count of changes when they were read. */
  const startRows = new Map<string, SessionRecord>()
  let startReadAt = 0
  const rowWriteOf = new Map<string, number>()
  const pending = new Map<string, Pending>()
  const liveTimers = new Map<string, ReturnType<typeof setTimeout>>()
  const lastLive = new Map<string, { key: string; full: string; at: number }>()
  /** Renames the port announced, new id -> old id, until the store wrote them. */
  const expected = new Map<string, string>()
  const GONE_KEY = '{"gone":true}'
  /** Per session, how many detail facts of already-said lines were not kept (one log line per read). */
  const skipped = new Map<string, number>()
  let started = false
  let saidTimer: ReturnType<typeof setInterval> | null = null
  /** The start's rows left out: the leader has them as they are. */
  let leftOut = 0
  let busRef: EmitterBus | null = null
  let rowListener: ((fn: ((row: SessionRecord) => void) | null) => void) | null = null
  let liveListener: ((fn: ((sid: string) => void) | null) => void) | null = null

  const warn = (msg: string, data?: Record<string, unknown>): void => o.onLog?.('warn', msg, data)

  /** Keep one record; false when the log did not take it (the caller keeps what it would have sent). */
  function append(sid: string, name: string, data: unknown, opts: { at?: number; continueFrom?: string; to?: string[]; judgedBy?: 'leader'; src?: number } = {}): boolean {
    const v = name === 'row' || name === 'live' || name === 'rename' || name === 'drop' ? undefined : o.offsetOf?.(sid)
    const epoch = lastRows.get(sid)?.streamEpoch
    try {
      o.log.append(sid, name, data, {
        ...(typeof v === 'number' ? { line: { ...(epoch ? { epoch } : {}), v }, ...(typeof opts.src === 'number' ? { src: opts.src } : {}) } : {}),
        ...(opts.at !== undefined ? { at: opts.at } : {}),
        ...(opts.continueFrom ? { continueFrom: opts.continueFrom } : {}),
        ...(opts.to ? { to: opts.to } : {}),
        ...(opts.judgedBy ? { judgedBy: opts.judgedBy } : {}),
      })
      return true
    } catch (err) {
      warn('session channel: a record was not kept', { sessionId: sid, name, error: err instanceof Error ? err.message : String(err) })
      return false
    }
  }

  /**
   * Each row of `rows` whole, the loop given back once a turn's budget is spent: 872 own rows held a
   * host replica's loop 116 to 123 ms in one turn at its start (2026-12-14, the host fixture of
   * tests/core/session-channel/host-start-loop.test.ts). `readAt`: the count of changes when the rows
   * were read. A session changed since (a write, a hand-back, a drop, a rename: `changed`) never goes
   * as the copy read: as the listener's newer copy while it is this host's own, else not at all.
   * `held`: the start's rows (startRows), whose sessions' events were held until their record went.
   */
  async function wholeRows(rows: SessionRecord[], readAt: number, take: (row: SessionRecord) => boolean, held = false): Promise<void> {
    if (held) for (const read of rows) if (take(read)) startRows.set(read.claudeSessionId, read)
    for (const read of rows) {
      if (startLoopBudget.over()) await startLoopBudget.yieldTurn()
      if (!started) return
      const sid = read.claudeSessionId
      // The start's row went already (a rename or a drop brought it forward), or was never its.
      if (held && !startRows.delete(sid)) continue
      let row = read
      if ((rowWriteOf.get(sid) ?? 0) > readAt) {
        const newer = own.has(sid) ? lastRows.get(sid) : undefined
        if (!newer) continue
        row = newer
      }
      if (!take(row)) continue
      if (held) startRow(row)
      else appendWhole(row)
      // The start's: the events of this session that came while the rows went, after its record.
      if (held) takeOwn(sid)
    }
  }

  /** A session changed here after a read of the rows: wholeRows never sends that read's copy. */
  function changed(sid: string): void {
    rowWriteOf.set(sid, ++rowWrites)
  }

  /**
   * A row of the start's still to go, sent now: a rename or a drop of it says it after its record,
   * as it would have once the start's rows went.
   */
  function bringForward(sid: string): void {
    const row = startRows.get(sid)
    if (!row || (rowWriteOf.get(sid) ?? 0) > startReadAt) return
    startRows.delete(sid)
    appendWhole(row)
    takeOwn(sid)
  }

  /**
   * The whole row again (a boot, the leader's ask): `resync`, which a leader applies whole and never
   * says as a start; an older leader reads it as a patch of every field (no `born`: no start either).
   */
  function appendWhole(row: SessionRecord, copy = copyOf(row)): void {
    const sid = row.claudeSessionId
    if (append(sid, 'row', { resync: true, patch: copy })) keep(sid, copy, true)
    own.add(sid)
  }

  /** One of the start's rows: whole, or left out when the leader has it as it is (said-rows.ts). */
  function startRow(row: SessionRecord): void {
    const sid = row.claudeSessionId
    if (!o.said) return appendWhole(row)
    const copy = copyOf(row)
    if (!o.said.has(copy, countOf(sid))) return appendWhole(row, copy)
    lastRows.set(sid, copy)
    own.add(sid)
    leftOut++
  }

  /** The session's records so far. */
  function countOf(sid: string): number {
    return o.log.nextSseq(sid) - 1
  }

  /** The row the leader has once the last kept record reaches it. */
  function keep(sid: string, row: SessionRecord, whole = false): void {
    lastRows.set(sid, row)
    o.said?.note(sid, whole)
  }

  function forgetRow(sid: string): void {
    lastRows.delete(sid)
    o.said?.forget(sid)
  }

  async function saveSaid(): Promise<void> {
    try {
      await o.said?.save({ rowOf: (sid) => (own.has(sid) ? lastRows.get(sid) : undefined), countOf, head: () => o.log.keptHead, flush: () => o.log.flush() })
    } catch (err) {
      // The file before it stands: what moved since goes whole at the next start.
      warn('session channel: what the leader has of the own rows was not written down', { error: err instanceof Error ? err.message : String(err) })
    }
  }

  /** The line this fact is read from, or `said`: a detail fact of a line an earlier read said (see the header). */
  function readFor(sid: string, name: string): { said: boolean; src?: number } {
    let at: { v: number; said: boolean } | undefined
    try { at = o.lineOf?.(sid) } catch { at = undefined }
    if (!at || !Number.isSafeInteger(at.v) || at.v < 0) return { said: false }
    // A snapshot (the newest stands for every earlier one) goes as ever: a duplicate of one is harmless.
    if (at.said && TURN_DETAIL_FACTS.has(name) && !SNAPSHOT_FACTS.has(name)) {
      const n = (skipped.get(sid) ?? 0) + 1
      skipped.set(sid, n)
      if (n === 1) o.onLog?.('info', 'session channel: a new read of a session keeps no detail the leader already heard', { sessionId: sid, from: at.v })
      return { said: true }
    }
    if (!at.said) skipped.delete(sid)
    return { said: false, src: at.v }
  }

  function scheduleLive(sid: string): void {
    if (!o.liveOf || liveTimers.has(sid) || !own.has(sid)) return
    const t = setTimeout(() => { liveTimers.delete(sid); writeLive(sid) }, liveMs)
    t.unref?.()
    liveTimers.set(sid, t)
  }

  function writeLive(sid: string): void {
    if (!own.has(sid)) return
    const state = o.liveOf?.(sid)
    if (!state) {
      // The session left the runner: a leader that held its state says it no longer runs.
      const last = lastLive.get(sid)
      if (last && last.full !== GONE_KEY) {
        lastLive.set(sid, { key: GONE_KEY, full: GONE_KEY, at: now() })
        append(sid, 'live', { state: { gone: true } })
      }
      return
    }
    const key = withoutRestless(state)
    const full = JSON.stringify(state)
    const last = lastLive.get(sid)
    const at = now()
    if (last && last.full === full) return
    if (last && last.key === key && at - last.at < RESTLESS_EVERY_MS) return
    lastLive.set(sid, { key, full, at })
    append(sid, 'live', { state })
  }

  function takeOwn(sid: string): void {
    own.add(sid)
    const p = pending.get(sid)
    if (!p) return
    clearTimeout(p.timer)
    pending.delete(sid)
    for (const e of p.events) append(sid, e.name, e.data, { at: e.at, to: e.to, ...(e.judgedBy ? { judgedBy: e.judgedBy } : {}), ...(e.src !== undefined ? { src: e.src } : {}) })
  }

  function rename(from: string, to: string): void {
    expected.delete(to)
    if (from === to) return
    bringForward(from)
    changed(from)
    changed(to)
    if (!own.has(from)) return
    append(to, 'rename', { from, to }, { continueFrom: from })
    own.delete(from)
    own.add(to)
    const row = lastRows.get(from)
    lastRows.delete(from)
    if (row) lastRows.set(to, row)
    o.said?.rename(from, to)
    skipped.delete(from)
    const l = lastLive.get(from)
    lastLive.delete(from)
    if (l) lastLive.set(to, l)
  }

  function onRow(row: SessionRecord): void {
    const sid = row?.claudeSessionId
    if (!sid) return
    // Any write, this host's or not (a row handed back): a read of the rows before it is older.
    changed(sid)
    if (!rowOwnedHere(row, o.hostKey)) return
    try { o.onOwnRow?.(sid) } catch { /* the list logs its own */ }
    // A rename the port announced: the record first, then this write as the old row's patch.
    const from = expected.get(sid)
    if (from !== undefined && !lastRows.has(sid)) rename(from, sid)
    const before = lastRows.get(sid)
    const copy = copyOf(row)
    // The row the leader has is the one the last kept record made: a record the log did not take
    // leaves it, so the next patch (diffed against it) still carries what this one missed.
    if (!before) {
      let hand: string | undefined
      try { hand = o.handOf?.(row) } catch { /* no echo: the leader waits for the start's answer */ }
      if (append(sid, 'row', { born: true, ...(hand ? { hand } : {}), patch: copy })) keep(sid, copy, true)
      takeOwn(sid)
    } else {
      own.add(sid)
      const patch = rowPatch(before, copy)
      if (Object.keys(patch).length === 0 || append(sid, 'row', { patch })) keep(sid, copy)
    }
    scheduleLive(sid)
  }

  /**
   * A held session's wait is over: its events are dropped, unless the start's rows are still going
   * (this session's may be among them), when it is marked due and dropped once they went (start).
   */
  function dropHeld(sid: string): void {
    const gone = pending.get(sid)
    if (!gone) return
    if (startRowsGoing) { gone.due = true; return }
    pending.delete(sid)
    if (gone.events.length) o.onLog?.('info', 'session channel: events of a session that is not this host\'s were not kept', { sessionId: sid, events: gone.events.length })
  }

  function hold(sid: string, name: string, data: unknown, to: string[], judgedBy: 'leader' | undefined, src: number | undefined): void {
    let p = pending.get(sid)
    if (!p) {
      const timer = setTimeout(() => dropHeld(sid), pendingMs)
      timer.unref?.()
      p = { events: [], timer }
      pending.set(sid, p)
    }
    if (p.events.length < PENDING_MAX) p.events.push({ name, data, at: now(), to, ...(judgedBy ? { judgedBy } : {}), ...(src !== undefined ? { src } : {}) })
  }

  const onEvent = (event: BusEvent): void => {
    if (event.source === CHANNEL_SOURCE) return
    const cls = channelClassOf(event.name)
    if (!cls) return
    const sid = sessionIdOf(event.name, event.data)
    if (!sid) return
    if (cls === 'flow') {
      if (own.has(sid)) o.channel?.flow(sid, event.name, event.data, event.destinations)
      return
    }
    if (cls !== 'fact') {
      // A leader event (a status change) still moves what the leader reads of the session now.
      scheduleLive(sid)
      return
    }
    let data = event.data
    if (o.stamp) {
      try { data = o.stamp(event.name, event.data) } catch (err) { warn('session channel: a fact was kept without its stamp', { sessionId: sid, name: event.name, error: err instanceof Error ? err.message : String(err) }) }
    }
    const judgedBy = o.judgedByLeaderNow?.() ? 'leader' as const : undefined
    // The line it is read from is the one being read now (readFor), so it is asked here, held or not.
    const read = readFor(sid, event.name)
    if (read.said) return
    if (own.has(sid)) {
      append(sid, event.name, data, { to: event.destinations, ...(judgedBy ? { judgedBy } : {}), ...(read.src !== undefined ? { src: read.src } : {}) })
      scheduleLive(sid)
    } else {
      hold(sid, event.name, data, event.destinations, judgedBy, read.src)
    }
  }

  return {
    async start() {
      if (started) return
      started = true
      // The listeners first, then the rows as they are: a write between the two is seen by the
      // listener, and each own row the leader does not have as it is (said-rows.ts) goes whole once
      // (a `resync` record, applied idempotently), so a write made before this start (boot, a record
      // lost in the last flush window of a killed process) reaches the leader too. An event of a row
      // not taken yet waits for it (hold), and goes right after its record (takeOwn), as an event
      // that beats a new row's record does.
      rowListener = o.rowListener ?? setOwnRowListener
      rowListener(onRow)
      // A live change no row write or event shows (an ACP attach): its live record goes again.
      liveListener = o.liveListener ?? setOwnLiveListener
      liveListener(scheduleLive)
      if (o.bus !== undefined) busRef = o.bus
      else busRef = (await import('../event-bus.js')).bus
      busRef.subscribe(HOST_EMITTER_SUBSCRIBER, onEvent, { global: true, interest: ['session:', 'transfer:'] })
      const readAt = rowWrites
      startReadAt = readAt
      startRowsGoing = true
      leftOut = 0
      try {
        const rows = await o.ownRows()
        o.said?.begin(new Set(rows.map((r) => r.claudeSessionId)))
        await wholeRows(rows, readAt, (row) => rowOwnedHere(row, o.hostKey) && !lastRows.has(row.claudeSessionId), true)
      } finally {
        startRowsGoing = false
        startRows.clear()
        for (const [sid, p] of [...pending]) if (p.due) dropHeld(sid)
      }
      if (!o.said || !started) return
      o.onLog?.('info', 'session channel: the start sent the own rows the leader does not have', { hostId: o.hostKey, rows: lastRows.size, leftOut })
      saidTimer = setInterval(() => { void saveSaid() }, SAID_SAVE_MS)
      saidTimer.unref?.()
      void saveSaid()
    },
    saveSaid,
    stop() {
      if (!started) return
      started = false
      if (saidTimer) clearInterval(saidTimer)
      saidTimer = null
      busRef?.unsubscribe(HOST_EMITTER_SUBSCRIBER)
      rowListener?.(null)
      liveListener?.(null)
      for (const t of liveTimers.values()) clearTimeout(t)
      liveTimers.clear()
      for (const p of pending.values()) clearTimeout(p.timer)
      pending.clear()
      skipped.clear()
    },
    noteRename(from, to) { rename(from, to) },
    expectRename(from, to) {
      if (from && to && from !== to && (own.has(from) || startRows.has(from))) expected.set(to, from)
    },
    cancelRename(from, to) {
      if (expected.get(to) === from) expected.delete(to)
    },
    relive() {
      for (const sid of own) {
        const last = lastLive.get(sid)
        lastLive.delete(sid)
        const t = liveTimers.get(sid)
        if (t) { clearTimeout(t); liveTimers.delete(sid) }
        if (o.liveOf?.(sid)) { writeLive(sid); continue }
        // Nothing live here: said once to a leader that may still hold it running (its last word
        // here, or a row that reads live: a leader that kept it from before this host restarted).
        const status = String(lastRows.get(sid)?.process_status ?? '')
        if ((last && last.full !== GONE_KEY) || (!last && (status === 'running' || status === 'idle'))) {
          lastLive.set(sid, { key: GONE_KEY, full: GONE_KEY, at: now() })
          append(sid, 'live', { state: { gone: true } })
        } else if (last) lastLive.set(sid, last)
      }
    },
    disown(sids) {
      for (const sid of sids) {
        changed(sid)
        startRows.delete(sid)
        own.delete(sid)
        forgetRow(sid)
        lastLive.delete(sid)
        skipped.delete(sid)
        const t = liveTimers.get(sid)
        if (t) { clearTimeout(t); liveTimers.delete(sid) }
      }
    },
    noteDrop(sids, opts) {
      for (const sid of sids) {
        bringForward(sid)
        changed(sid)
        if (!own.has(sid) && !opts?.answer) continue
        append(sid, 'drop', { sid })
        own.delete(sid)
        forgetRow(sid)
        lastLive.delete(sid)
        skipped.delete(sid)
        const t = liveTimers.get(sid)
        if (t) { clearTimeout(t); liveTimers.delete(sid) }
      }
    },
    owns: (sid) => own.has(sid),
    sayAgain(name, data, as = {}) {
      const sid = sessionIdOf(name, data)
      if (!sid || !own.has(sid) || channelClassOf(name) !== 'fact') return false
      append(sid, name, data, as)
      scheduleLive(sid)
      return true
    },
    ownSessionOfTask(taskId) {
      let found: string | null = null
      for (const [sid, row] of lastRows) if (row.taskId === taskId && own.has(sid)) found = sid
      return found
    },
    flushLive() {
      for (const [sid, t] of [...liveTimers]) { clearTimeout(t); liveTimers.delete(sid); writeLive(sid) }
    },
    async resync(sids) {
      const want = new Set(sids)
      if (want.size === 0) return
      const readAt = rowWrites
      const rows = await o.ownRows(want)
      const missing = new Set(want)
      const notOwn: string[] = []
      for (const row of rows) {
        if (!missing.delete(row.claudeSessionId)) continue
        if (!rowOwnedHere(row, o.hostKey)) notOwn.push(row.claudeSessionId)
      }
      await wholeRows(rows, readAt, (row) => want.has(row.claudeSessionId) && rowOwnedHere(row, o.hostKey))
      // A row the leader asked for that this host does not send: said, so a session the leader waits on names why.
      const say = o.onLog ? { say: o.onLog } : {}
      if (missing.size > 0) noteDroppedRecords({ where: 'host-resync', reason: 'no_own_row', hostId: o.hostKey, sids: [...missing], level: 'warn', ...say })
      if (notOwn.length > 0) noteDroppedRecords({ where: 'host-resync', reason: 'row_not_this_hosts', hostId: o.hostKey, sids: notOwn, level: 'warn', ...say })
    },
  }
}
