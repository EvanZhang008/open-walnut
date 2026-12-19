/**
 * The cron metadata replay of a session this runtime did not see start (an adopt, a resume): it
 * reads the stream from the process's first byte (0 for a by-time adopt) up to the session's
 * tailer, so the tracker (daemon-cron-metadata.ts) knows the jobs the live CLI holds. The tailer
 * (daemon-session-tailer.ts) starts one per session.
 *
 * Every session's replay shares one queue, taken in turns: a turn reads at most REPLAY_TURN_BYTES
 * and goes to the back, so one huge stream never holds the others' replays for minutes. Once the
 * tailer is less than REPLAY_LAST_GAP_BYTES ahead, the last turn holds the tailer's next read
 * (cronReplayHold; the read in flight finishes), reads to where it stands still, publishes and lets
 * it go: a CLI that keeps writing cannot keep the replay chasing it.
 *
 * A turn gets a budget that fits its bytes (cronReplayBudgetMs, counted awake), and the turn ends
 * when the budget does even if a file call is stuck (that read is then ignored). A turn past it is
 * cut, which loses nothing: the tracker keeps every line it observed, the entry stays `replaying`
 * (nothing published, no half state), live lines stay off the tracker so every line reaches it in
 * file order, and a later turn reads on from the cut. A turn that made no progress waits before the
 * next and gets twice the budget each time, so it does get past its first line. Only a real
 * failure (a changed or torn stream) clears the jobs. When the replay reaches the tailer it
 * publishes once.
 *
 * 2026-12: a fixed 10 s budget for the whole replay cut 21 sessions of 20 to 574 MB on a loaded
 * host, 133 times; each cut cleared the jobs, so the CRON badge went while the cron kept firing.
 *
 * A restart does not read a process's output again. Where the tracker stands on each stream is
 * kept in the session's registry entry (CronMetadataCursor; saveCursors: at a stop, by the
 * runtime's checkpoint sweep, and once replays that read ended), and a replay starts at the kept
 * cursor with the tracker's state as it was there, so it reads only what was written since. A
 * replay with more to read than a start has room for (REPLAY_START_BYTES in all) waits until
 * REPLAY_START_HOLD_MS after the start's first replay, and every read hands the loop back once
 * the turn's shared budget (loop-budget.ts) is spent. 2026-12-15, one host's start (its reader
 * took 64 KB a read then): these replays read every live process's output again, 814 MB from
 * storage in the start's first 19 s and 6.2 s of the loop thread.
 */
import { cronReplayBudgetMs, readCronMetadataStream, type CronMetadataProcess, type CronMetadataSnapshot, type createCronMetadataTracker } from './daemon-cron-metadata.js'
import { setAwakeTimeout } from '../lib/awake-deadline.js'
import { sharedLoopBudget, type LoopBudget } from './loop-budget.js'
import type { DaemonLog } from './daemon-module-deps.js'
import type { FoldState } from './daemon-fold.js'

/** The most bytes one turn of the shared replay reads before the next session's turn. */
export const REPLAY_TURN_BYTES = 64 * 1024 * 1024
/** A gap to the tailer smaller than this is read in one last turn with the tailer held. */
export const REPLAY_LAST_GAP_BYTES = 1024 * 1024
/** The most a turn's budget doubles after turns that made no progress. */
export const MAX_STALL_DOUBLINGS = 16
/**
 * How long a turn whose budget ran out waits for its read to settle: a read that ends by itself
 * (its abort, or a real error such as a changed stream) is judged by how it ended; one stuck in a
 * file call that ignores the signal is cut, and the queue goes on.
 */
export const CUT_SETTLE_MS = 1_000
/** The longest a timer may wait (a longer one fires at once). */
const MAX_TIMER_MS = 2_147_483_647
/**
 * A runtime's start, for the replays: the minute after its first replay is asked for (its adopt;
 * not its creation, which a slow start can leave a minute behind). A process manager's start, and
 * the start of the server it may run inside, read their own stores from the same disk in that
 * time, so a replay with more to read than is left of REPLAY_START_BYTES waits for it to pass (its
 * session says `unknown` meanwhile, as it does while any replay reads). A process manager that
 * restarts within the minute, again and again, never reads those; one whose first replay comes
 * hours after its start still holds a big one for that minute.
 */
export const REPLAY_START_HOLD_MS = 60_000
/**
 * What the replays may read in all before the start hold ends: the lines live sessions wrote while
 * no process manager ran (a restart's few seconds, still in the OS cache), not a cold stream. A
 * replay of less than REPLAY_LAST_GAP_BYTES never waits.
 */
export const REPLAY_START_BYTES = 32 * 1024 * 1024
/** A kept cursor is replaced once the tracker stands this far past it (at a stop: any distance). */
export const CRON_CURSOR_KEEP_BYTES = 8 * 1024 * 1024
/**
 * A tracker's state larger than this as JSON, in UTF-8 bytes (some 30 jobs with prompts of the
 * longest kind in one-byte letters), is not written into the registry: the session keeps the
 * cursor it had, and the next start reads on from that one, or from the process's first byte.
 */
export const CRON_CURSOR_MAX_BYTES = 64 * 1024

/**
 * The format of a saved cursor. It also names the tracker's logic that made the state: a change to
 * what observe() keeps of a line, or to what a snapshot holds, bumps it, and every older cursor
 * stops loading (the stream is read again from the process's first byte, once).
 */
export const CRON_CURSOR_FORMAT = 1

/**
 * Where a tracker stood on one session's stream, kept in the session's registry entry
 * (`cronMetadataCursor`, registry-writer-core.ts) so the next process manager reads on from there
 * instead of reading the process's whole output again.
 *
 * It holds for one process on one stream file, read under one rule and one cron config:
 * `identity` is the process's (boot, pid, start time, stream epoch), `basis` how its lines were
 * told from an older process's (cronAttribution), `config` the CLI's cron config the expiries in
 * `state` were computed with. `state` is what the tracker that read those lines held: what it
 * saw of a line as it was written (a live line's own clock for one without a stamp) stays in it.
 * The stream is append-only, so a cursor that is old is still right: the next reader only has
 * more to read. A reader that finds another identity, basis, config or format, an offset outside
 * what the tailer has passed, or a state it cannot take, reads from the process's first byte as
 * before.
 *
 * Across builds: one that knows no cursor ignores the field and leaves it out of the registry it
 * writes next, so the build after it finds none and reads each process's output whole, once; an
 * entry written before cursors has none, which reads the same way.
 */
export interface CronMetadataCursor {
  v: number
  identity: string
  basis: string
  config: string
  /** Every line before it is in `state`, none after. A line's end, or inside an oversized line the tailer dropped. */
  offset: number
  state: CronMetadataSnapshot
}

/** How a replayed line is told to be the live process's own: by its offset, by its stamp, or not at all. */
export function cronAttribution(process: CronMetadataProcess): string {
  if (process.attributeByTime) return `time:${process.startedAt}`
  return process.startOffset !== undefined ? `offset:${process.startOffset}` : 'none'
}

/** Where a process's own output begins on its stream: its recorded first byte, or 0 for a by-time adopt. */
export function cronReplayFirstByte(process: CronMetadataProcess): number {
  return process.attributeByTime ? 0 : process.startOffset ?? 0
}

/** The wait before a turn after one that made no progress: 5 s, doubling, at most 5 minutes. */
export function cronReplayStallWaitMs(stalls: number): number {
  return Math.min(5 * 60_000, 5_000 * 2 ** Math.min(Math.max(0, stalls - 1), 6))
}

/** A turn's budget: its bytes' own, doubled per turn without progress, within a timer's range. */
export function cronReplayTurnBudgetMs(bytes: number, stalls: number, byTimeFirstTurn: boolean): number {
  return Math.min(MAX_TIMER_MS, cronReplayBudgetMs(bytes, byTimeFirstTurn) * 2 ** Math.min(stalls, MAX_STALL_DOUBLINGS))
}

/** The session fields a replay reads and sets (SessionData has them all). */
export interface CronReplaySession {
  jsonlPath: string
  offset: number
  watcher: { offset: number; tailer?: { tick(): Promise<void> } } | null
  cronMetadataLoading?: boolean
  cronReplayHold?: boolean
  foldState: FoldState
  /**
   * What a cursor is kept for: a running session whose tracker reads its lines (cronMetadataLoaded)
   * and missed none (cronMetadataFailed: a replay failed or began inside a line; cronLinesInHand:
   * the tailer's hand-over of a slice did not reach its end).
   */
  state?: string
  cronMetadataLoaded?: boolean
  cronMetadataFailed?: boolean
  cronLinesInHand?: boolean
  cronMetadataOrigin?: { derived?: boolean }
  cronMetadataCursor?: CronMetadataCursor
}

export interface CronReplayDeps<S extends CronReplaySession> {
  sessions: Map<string, S>
  cronMetadata: Pick<ReturnType<typeof createCronMetadataTracker>, 'observe' | 'replay' | 'state' | 'pendingIds' | 'snapshot' | 'restore'>
  cronProcess: (session: S) => CronMetadataProcess & { fresh?: boolean }
  streamEpochOf: (session: S) => string | null
  logMsg: DaemonLog
  /** The CLI's cron config the tracker computes expiries with (null: not read). Absent or null: no cursor is kept or taken. */
  cronConfig?: () => unknown
  /** Cursors moved once replays that read ended, or one was dropped: the registry has something to write. */
  cursorsKept?: () => void
  /** A cursor was dropped: the registry must say so before a crash could hand it on (default cursorsKept). */
  cursorDropped?: () => void
  /**
   * The runtime began its exit cleanup, where its registry is written for the last time. A process
   * ends there. A runtime inside a server's process does not: its replays would read on beside the
   * next runtime's start and then ask the registry for a write, the stopped runtime's inventory
   * over the file its successor has taken. So past it a replay reads no further turn (the one in
   * flight ends) and asks the registry for nothing; its cursor is where the cleanup kept it.
   */
  stopped?: () => boolean
  /**
   * The start hold: how long after the first replay is asked for one too big for the start waits
   * (absent or 0: no hold; the tailer gives the runtime's REPLAY_START_HOLD_MS), and the timer it ends on.
   */
  startHoldMs?: number
  startTimer?: (fn: () => void, ms: number) => void
  /** The loop budget the reads hand the loop back under (absent: the process's shared one). */
  budget?: LoopBudget
  /** Tests give their own: the stream reader, a turn's budget (calls `cut` after `ms`; returns its clear), the waits, a turn's size. */
  read?: typeof readCronMetadataStream
  armBudget?: (ms: number, cut: () => void) => () => void
  stallWaitMs?: (stalls: number) => number
  later?: (fn: () => void, ms: number) => void
  turnBytes?: number
}

type Job<S> = {
  sid: string; session: S; process: CronMetadataProcess & { fresh?: boolean }
  /** The stream the replay began on: a turn on another file fails (a rotation moved the offsets). */
  epoch: string | undefined
  from: number; turns: number; stalls: number
  /** Where it began, and whether that was a kept cursor (the tracker's state taken back from it). */
  began: number; kept: boolean
  /** The line cursor of the read in flight: every line before it is in the tracker, none after. */
  reading: { offset: number } | null
}

/** A cut is the budget's own abort: its reason thrown as it is, or wrapped as an AbortError. */
function isBudgetCut(error: unknown, signal: AbortSignal): boolean {
  if (!signal.aborted) return false
  if (error === signal.reason) return true
  const e = error as { name?: unknown; cause?: unknown } | null
  return !!e && (e.cause === signal.reason || e.name === 'AbortError')
}

export function createCronMetadataReplay<S extends CronReplaySession>(deps: CronReplayDeps<S>) {
  const { sessions, cronMetadata, cronProcess, streamEpochOf, logMsg } = deps
  const read = deps.read ?? readCronMetadataStream
  const armBudget = deps.armBudget ?? ((ms: number, cut: () => void) => {
    const t = setAwakeTimeout(cut, ms).unref()
    return () => t.clear()
  })
  const stallWaitMs = deps.stallWaitMs ?? cronReplayStallWaitMs
  const later = deps.later ?? ((fn: () => void, ms: number) => { setTimeout(fn, ms).unref?.() })
  const turnBytes = deps.turnBytes ?? REPLAY_TURN_BYTES
  const budget = deps.budget ?? sharedLoopBudget
  const stopped = () => deps.stopped?.() === true

  const queue: Job<S>[] = []
  let pumping = false
  /** Each session's replay that has not ended (queued, reading, waiting out a stall or the start). */
  const open = new Map<string, Job<S>>()
  // The start hold: armed by the first replay asked for; the replays too big for the start wait in the order they came.
  let hold: 'unarmed' | 'on' | 'over' = (deps.startHoldMs ?? 0) > 0 ? 'unarmed' : 'over'
  const waiting: Job<S>[] = []
  let startBytesLeft = REPLAY_START_BYTES
  /** Bytes the replays read since cursors were last kept for them. */
  let readSinceKept = 0

  function enqueue(job: Job<S>): void {
    queue.push(job)
    if (pumping) return
    pumping = true
    queueMicrotask(() => { void pump() })
  }

  /** A new replay: at once when it fits what the start may still read (or the start has passed), else when the hold ends. */
  function admit(job: Job<S>): void {
    if (hold === 'unarmed') {
      hold = 'on'
      ;(deps.startTimer ?? ((fn: () => void, ms: number) => { setTimeout(fn, ms).unref?.() }))(() => {
        hold = 'over'
        if (waiting.length) logMsg('info', 'cron metadata replays that waited for the start begin', { sessions: waiting.length })
        for (const held of waiting.splice(0)) enqueue(held)
        // With nothing to read now, what the start's own replays read is kept at once.
        if (!pumping) keepWhatWasRead()
      }, deps.startHoldMs!)
    }
    const bytes = Math.max(0, tailerAt(job.session) - job.from)
    if (hold === 'on' && bytes >= REPLAY_LAST_GAP_BYTES && bytes > startBytesLeft) {
      waiting.push(job)
      logMsg('info', 'cron metadata replay waits for the start to pass', { sid: job.sid, bytes })
      return
    }
    if (hold === 'on') startBytesLeft = Math.max(0, startBytesLeft - bytes)
    enqueue(job)
  }

  async function pump(): Promise<void> {
    pumping = true
    try {
      while (queue.length) {
        // A stopped runtime reads no further turn: the replays stay where its cleanup kept them.
        if (stopped()) { queue.length = 0; break }
        const job = queue.shift()!
        try { await replayTurn(job) } catch (error) {
          try { failReplay(job, error) } catch (again) { logMsg('error', 'cron metadata replay failure handling threw', { sid: job.sid, error: String(again) }) }
        }
        // A session gone or replaced: its replay was dropped where it stood.
        if (open.get(job.sid) === job && sessions.get(job.sid) !== job.session) open.delete(job.sid)
      }
    } finally {
      pumping = false
      keepWhatWasRead()
    }
  }

  /**
   * Nothing is left to read for now: what the replays read since the last time is kept (as the
   * sweep keeps it) and the registry asked to write it, so a process manager that dies before its
   * next sweep does not leave the next one to read it again. Not while the start hold lasts: the
   * start's own minute is spared the write too, and never by a runtime that stopped (deps.stopped).
   */
  function keepWhatWasRead(): void {
    if (stopped() || hold === 'on' || readSinceKept === 0) return
    readSinceKept = 0
    try { if (saveCursors(CRON_CURSOR_KEEP_BYTES)) deps.cursorsKept?.() } catch (error) { logMsg('error', 'cron cursors not kept after the replays', { error: String(error) }) }
  }

  /**
   * A cursor was dropped (found inside a line, or its replay failed): the registry is asked to
   * write that, so a process manager that dies before its next registry write does not leave the
   * cursor for the next one to begin at again. Not by a runtime that stopped (deps.stopped): its
   * registry holds the cursor its cleanup kept, which the next start tries once more.
   */
  function cursorDropped(): void {
    if (stopped()) return
    try { (deps.cursorDropped ?? deps.cursorsKept)?.() } catch (error) { logMsg('error', 'cron cursor dropped but not written', { error: String(error) }) }
  }

  const tailerAt = (session: S) => session.watcher?.offset ?? session.offset

  /** One turn: at most `turnBytes` from where the replay stands, then back in the queue, done, or failed. */
  async function replayTurn(job: Job<S>): Promise<void> {
    const { sid, session, process } = job
    if (sessions.get(sid) !== session) return
    // The last turn: hold the tailer's next read, let the one in flight finish, read to the still offset.
    const last = tailerAt(session) - job.from < REPLAY_LAST_GAP_BYTES
    if (last) {
      session.cronReplayHold = true
      try { await session.watcher?.tailer?.tick() } catch { /* its own error path reports it */ }
      if (sessions.get(sid) !== session) { session.cronReplayHold = false; return }
    }
    try {
      const end = tailerAt(session)
      if (end < job.from) {
        // The tailer starts before this process's first byte (a rotated file's carry line, a dead
        // CLI's cut last line): nothing of it was read yet, and the tailer observes its lines live
        // once loading ends. Later, the stream lost bytes the replay had read: a failure.
        if (job.turns === 0) return finishReplay(job)
        throw new Error('Cron metadata stream was truncated')
      }
      const from = job.from
      const cursor = { offset: from }
      job.reading = cursor
      const bytes = last ? end - from : Math.min(end - from, turnBytes)
      const budgetMs = cronReplayTurnBudgetMs(bytes, job.stalls, !!process.attributeByTime && job.turns === 0)
      job.turns++
      const ctl = new AbortController()
      // Lines a stuck read hands over after its turn ended are not this replay's any more.
      let current = true
      let clearSettle = () => {}
      const stuck = new Promise<'stuck'>((resolve) => {
        ctl.signal.addEventListener('abort', () => {
          const t = setAwakeTimeout(() => resolve('stuck'), CUT_SETTLE_MS).unref()
          clearSettle = () => t.clear()
        }, { once: true })
      })
      const clear = armBudget(budgetMs, () => ctl.abort(new DOMException(`cron replay turn passed its ${budgetMs} ms`, 'TimeoutError')))
      try {
        const reading = read(session.jsonlPath, from, end, ctl.signal, (line, offset, parsed) => {
          // The reader parsed the line to judge it: the tracker takes that parse instead of its own.
          if (current && sessions.get(sid) === session) cronMetadata.observe(sid, process, line, true, offset, parsed === undefined ? undefined : () => parsed)
        }, {
          processBoundary: from === process.startOffset,
          expectedEpoch: job.epoch,
          onGap: () => { if (current && sessions.get(sid) === session) cronMetadata.replay(sid, process, true, true) },
          pendingIds: () => cronMetadata.pendingIds(sid),
          cursor,
          budget,
          // A kept cursor that stands inside a line: one kept while the tailer dropped an oversized
          // line does. The rest of that line is a gap, as the whole line is to a read from the
          // process's first byte; and a cursor found there is trusted no further, so none is kept
          // for this session until a start has read the process's whole output again.
          ...(job.kept && from === job.began ? { onMidLine: () => {
            if (!current || sessions.get(sid) !== session) return
            logMsg('warn', 'cron metadata cursor stood inside a line, the rest of the line is read as a gap', { sid, offset: from })
            session.cronMetadataFailed = true
            session.cronMetadataCursor = undefined
            cronMetadata.replay(sid, process, true, true)
            cursorDropped()
          } } : {}),
          ...(last ? {} : { stopAfterBytes: turnBytes }),
        })
        const settled = reading.then(() => 'read' as const)
        settled.catch(() => {}) // a read left behind after its turn may still fail: nobody waits for it
        if (await Promise.race([settled, stuck]) === 'stuck') throw ctl.signal.reason
      } catch (error) {
        const reached = cursor.offset
        current = false
        job.reading = null
        if (sessions.get(sid) !== session) return
        if (!isBudgetCut(error, ctl.signal)) throw error
        return cutTurn(job, reached, end, budgetMs)
      } finally { current = false; clear(); clearSettle() }
      job.reading = null
      if (sessions.get(sid) !== session) return
      readSinceKept += cursor.offset - job.from
      job.from = cursor.offset
      job.stalls = 0
      if (last || job.from === tailerAt(session)) return finishReplay(job)
      queue.push(job)
    } finally { if (last) session.cronReplayHold = false }
  }

  /** A turn cut by its budget: read on from the cursor, at once after progress, later after none. */
  function cutTurn(job: Job<S>, reached: number, end: number, budgetMs: number): void {
    const advanced = reached > job.from
    logMsg('warn', 'cron metadata replay turn cut, reads on from where it stopped', {
      sid: job.sid, from: job.from, reached, end, budgetMs, stalls: advanced ? 0 : job.stalls + 1,
    })
    readSinceKept += reached - job.from
    job.from = reached
    job.stalls = advanced ? 0 : job.stalls + 1
    if (advanced) queue.push(job)
    else later(() => enqueue(job), stallWaitMs(job.stalls))
  }

  /** The replay read up to the tailer: what it saw is published once, and live lines take over. */
  function finishReplay(job: Job<S>): void {
    if (open.get(job.sid) === job) open.delete(job.sid)
    if (sessions.get(job.sid) !== job.session) return
    // What a start cost, in the log: `from` is the kept cursor when `kept`, else the process's first byte.
    logMsg('info', 'cron metadata replay ended', { sid: job.sid, from: job.began, to: job.from, kept: job.kept })
    cronMetadata.replay(job.sid, cronProcess(job.session), false)
    job.session.cronMetadataLoading = false
  }

  function failReplay(job: Job<S>, error: unknown): void {
    logMsg('warn', 'cron metadata replay failed', { sid: job.sid, error: String(error) })
    job.reading = null
    if (open.get(job.sid) === job) open.delete(job.sid)
    if (sessions.get(job.sid) !== job.session) return
    // The tracker missed lines: no cursor may say it read them, and the one it began at goes too,
    // so the next start reads the process's whole output.
    job.session.cronMetadataFailed = true
    const had = job.session.cronMetadataCursor !== undefined
    job.session.cronMetadataCursor = undefined
    cronMetadata.replay(job.sid, cronProcess(job.session), false, true)
    job.session.cronMetadataLoading = false
    if (had) cursorDropped()
  }

  /** The config a cursor is kept under, as text; null when it is not known. */
  const configKey = (): string | null => {
    const config = deps.cronConfig?.()
    return config === null || config === undefined ? null : JSON.stringify(config)
  }

  /** Whether `cursor` is one kept for this process, read under this rule and this config, in this format. */
  function holds(cursor: unknown, process: CronMetadataProcess, basis: string, config: string): cursor is CronMetadataCursor {
    const c = cursor as Partial<CronMetadataCursor> | null
    return !!c && typeof c === 'object' && c.v === CRON_CURSOR_FORMAT && c.identity === process.identity && c.basis === basis
      && c.config === config && Number.isSafeInteger(c.offset)
  }

  /**
   * The offset of the cursor the process manager before this one kept for this session, when it
   * holds for this process and stands within what its stream has of the process's output; its
   * state is then the tracker's. Else undefined, and the cursor is dropped: but not when this
   * runtime could not read the cron config, for then it cannot tell, keeps none itself, and the
   * cursor as it was found is still right for the next one that can.
   */
  function takeCursor(sid: string, session: S, process: CronMetadataProcess): number | undefined {
    const kept: unknown = session.cronMetadataCursor
    const config = configKey()
    if (config === null) return undefined
    if (holds(kept, process, cronAttribution(process), config)
      && kept.offset >= cronReplayFirstByte(process) && kept.offset <= tailerAt(session)
      && cronMetadata.restore(sid, process, kept.state)) return kept.offset
    session.cronMetadataCursor = undefined
    return undefined
  }

  /**
   * Keeps where the tracker stands on this session's stream (session.cronMetadataCursor), for the
   * registry's next write: the tailer's boundary once the tracker reads live lines, the replay's
   * own place while it still reads. A tracker has such a place only when it read every line of
   * the process before it, under a config it knows: a session whose tracker missed lines (a
   * failed replay, a slice the tailer did not hand over to its end), whose process has no recorded
   * start on this stream, whose start was guessed at an adopt and is guessed anew at the next (a
   * derived origin read by offset), or whose state is too large to write, keeps what it had. True
   * when a cursor was kept: the tracker stands `minBytes` or more (at least one) past the cursor
   * before, or past the process's first byte when there was none.
   */
  function keepCursor(sid: string, session: S, minBytes: number): boolean {
    if (session.state !== 'running' || session.cronMetadataLoaded !== true || session.cronMetadataFailed || session.cronLinesInHand) return false
    const config = configKey()
    if (config === null) return false
    const process = cronProcess(session)
    const basis = cronAttribution(process)
    if (basis === 'none' || (session.cronMetadataOrigin?.derived === true && !process.attributeByTime)) return false
    const job = open.get(sid)
    const offset = !session.cronMetadataLoading ? tailerAt(session)
      : job && job.session === session ? (job.reading ? job.reading.offset : job.from) : null
    if (offset === null) return false
    const was: unknown = session.cronMetadataCursor
    const from = holds(was, process, basis, config) ? was.offset : cronReplayFirstByte(process)
    if (offset - from < Math.max(1, minBytes)) return false
    const state = cronMetadata.snapshot(sid, process.identity)
    if (!state || Buffer.byteLength(JSON.stringify(state)) > CRON_CURSOR_MAX_BYTES) return false
    session.cronMetadataCursor = { v: CRON_CURSOR_FORMAT, identity: process.identity, basis, config, offset, state }
    return true
  }

  /** Every running session's cursor (keepCursor). True when one moved: the registry has something new to write. */
  function saveCursors(minBytes = 0): boolean {
    let moved = false
    for (const [sid, session] of sessions) {
      try { if (keepCursor(sid, session, minBytes)) moved = true } catch (error) { logMsg('error', 'cron cursor not kept', { sid, error: String(error) }) }
    }
    return moved
  }

  return {
    /**
     * Replay `session`'s cron metadata (the caller set it loading and the tracker replaying): from
     * the cursor kept for it when one holds, with the tracker's state from it, else from the
     * process's first byte.
     */
    start(sid: string, session: S, process: CronMetadataProcess & { fresh?: boolean }): void {
      const kept = takeCursor(sid, session, process)
      // What the fold knows, published at once with the replaying state (a replay() push; the
      // tracker holds every other push until the replay ends). A fresh process's "nothing before
      // its first line" is already in a kept state, with what its lines made of it since.
      cronMetadata.state(sid, process, Object.keys(session.foldState.cronIds).length > 0, kept === undefined && process.fresh)
      cronMetadata.replay(sid, process, true)
      session.cronMetadataFailed = false
      session.cronLinesInHand = false
      const began = kept ?? cronReplayFirstByte(process)
      const job: Job<S> = {
        sid, session, process, epoch: streamEpochOf(session) ?? undefined,
        from: began, turns: 0, stalls: 0, began, kept: kept !== undefined, reading: null,
      }
      open.set(sid, job)
      admit(job)
    },
    saveCursors,
  }
}
