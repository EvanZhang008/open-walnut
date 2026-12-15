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
 */
import { cronReplayBudgetMs, readCronMetadataStream, type CronMetadataProcess, type createCronMetadataTracker } from './daemon-cron-metadata.js'
import { setAwakeTimeout } from '../lib/awake-deadline.js'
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
}

export interface CronReplayDeps<S extends CronReplaySession> {
  sessions: Map<string, S>
  cronMetadata: Pick<ReturnType<typeof createCronMetadataTracker>, 'observe' | 'replay' | 'state' | 'pendingIds'>
  cronProcess: (session: S) => CronMetadataProcess & { fresh?: boolean }
  streamEpochOf: (session: S) => string | null
  logMsg: DaemonLog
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

  const queue: Job<S>[] = []
  let pumping = false

  function enqueue(job: Job<S>): void {
    queue.push(job)
    if (pumping) return
    pumping = true
    queueMicrotask(() => { void pump() })
  }

  async function pump(): Promise<void> {
    pumping = true
    try {
      while (queue.length) {
        const job = queue.shift()!
        try { await replayTurn(job) } catch (error) {
          try { failReplay(job, error) } catch (again) { logMsg('error', 'cron metadata replay failure handling threw', { sid: job.sid, error: String(again) }) }
        }
      }
    } finally { pumping = false }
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
        const reading = read(session.jsonlPath, from, end, ctl.signal, (line, offset) => {
          if (current && sessions.get(sid) === session) cronMetadata.observe(sid, process, line, true, offset)
        }, {
          processBoundary: from === process.startOffset,
          expectedEpoch: job.epoch,
          onGap: () => { if (current && sessions.get(sid) === session) cronMetadata.replay(sid, process, true, true) },
          pendingIds: () => cronMetadata.pendingIds(sid),
          cursor,
          ...(last ? {} : { stopAfterBytes: turnBytes }),
        })
        const settled = reading.then(() => 'read' as const)
        settled.catch(() => {}) // a read left behind after its turn may still fail: nobody waits for it
        if (await Promise.race([settled, stuck]) === 'stuck') throw ctl.signal.reason
      } catch (error) {
        const reached = cursor.offset
        current = false
        if (sessions.get(sid) !== session) return
        if (!isBudgetCut(error, ctl.signal)) throw error
        return cutTurn(job, reached, end, budgetMs)
      } finally { current = false; clear(); clearSettle() }
      if (sessions.get(sid) !== session) return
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
    job.from = reached
    job.stalls = advanced ? 0 : job.stalls + 1
    if (advanced) queue.push(job)
    else later(() => enqueue(job), stallWaitMs(job.stalls))
  }

  /** The replay read up to the tailer: what it saw is published once, and live lines take over. */
  function finishReplay(job: Job<S>): void {
    if (sessions.get(job.sid) !== job.session) return
    cronMetadata.replay(job.sid, cronProcess(job.session), false)
    job.session.cronMetadataLoading = false
  }

  function failReplay(job: Job<S>, error: unknown): void {
    logMsg('warn', 'cron metadata replay failed', { sid: job.sid, error: String(error) })
    if (sessions.get(job.sid) !== job.session) return
    cronMetadata.replay(job.sid, cronProcess(job.session), false, true)
    job.session.cronMetadataLoading = false
  }

  return {
    /** Replay `session`'s cron metadata (the caller set it loading and the tracker replaying). */
    start(sid: string, session: S, process: CronMetadataProcess & { fresh?: boolean }): void {
      // What the fold knows, published at once with the replaying state (a replay() push; the
      // tracker holds every other push until the replay ends).
      cronMetadata.state(sid, process, Object.keys(session.foldState.cronIds).length > 0, process.fresh)
      cronMetadata.replay(sid, process, true)
      enqueue({
        sid, session, process, epoch: streamEpochOf(session) ?? undefined,
        from: process.attributeByTime ? 0 : process.startOffset ?? 0, turns: 0, stalls: 0,
      })
    },
  }
}
