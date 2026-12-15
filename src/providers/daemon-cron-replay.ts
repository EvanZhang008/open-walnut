/**
 * The cron metadata replay of a session this runtime did not see start (an adopt, a resume): it
 * reads the stream from the process's first byte (0 for a by-time adopt) to the watcher's offset,
 * and chases the watcher until it stands still, so the tracker (daemon-cron-metadata.ts) knows the
 * jobs the live CLI holds. The tailer (daemon-session-tailer.ts) starts one per session.
 *
 * Every session's replay shares one queue, taken in turns: a turn reads at most REPLAY_TURN_BYTES
 * and goes to the back, so one huge stream never holds the others' replays for minutes.
 *
 * A turn gets a budget that fits its bytes (cronReplayBudgetMs, counted awake). A turn past it is
 * cut, which loses nothing: the tracker keeps every line it observed, the entry stays `replaying`
 * (nothing published, no half state), live lines stay off the tracker so every line reaches it in
 * file order, and a later turn reads on from the cut. A turn that made no progress (its first line
 * outlasts the budget) waits before the next and gets twice the budget each time, so it does get
 * past that line. Only a real failure (a changed or torn stream) clears the jobs. When the replay
 * reaches the watcher it publishes once.
 *
 * 2026-12: a fixed 10 s budget for the whole replay cut 21 sessions of 20 to 574 MB on a loaded
 * host, 133 times; each cut cleared the jobs, so the CRON badge went while the cron kept firing.
 */
import { cronReplayBudgetMs, readCronMetadataStream, type CronMetadataProcess, type createCronMetadataTracker } from './daemon-cron-metadata.js'
import { setAwakeTimeout } from '../lib/awake-deadline.js'
import type { DaemonLog } from './daemon-module-deps.js'

/** The most bytes one turn of the shared replay reads before the next session's turn. */
export const REPLAY_TURN_BYTES = 64 * 1024 * 1024
/** The most a turn's budget doubles after turns that made no progress (about 7.6 days at 10 s). */
const MAX_STALL_DOUBLINGS = 16

/** The wait before a turn after one that made no progress: 5 s, doubling, at most 5 minutes. */
export function cronReplayStallWaitMs(stalls: number): number {
  return Math.min(5 * 60_000, 5_000 * 2 ** Math.min(Math.max(0, stalls - 1), 6))
}

/** The session fields a replay reads (SessionData has them all). */
export interface CronReplaySession {
  jsonlPath: string
  offset: number
  watcher: { offset: number } | null
  cronMetadataLoading?: boolean
  foldState: { cronIds: Record<string, number> }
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

type Job<S> = { sid: string; session: S; process: CronMetadataProcess & { fresh?: boolean }; from: number; first: boolean; stalls: number }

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
    if (!pumping) void pump()
  }

  async function pump(): Promise<void> {
    pumping = true
    try {
      while (queue.length) {
        const job = queue.shift()!
        try { await replayTurn(job) } catch (error) { failReplay(job, error) }
      }
    } finally { pumping = false }
  }

  /** One turn: at most `turnBytes` from where the replay stands, then back in the queue, done, or failed. */
  async function replayTurn(job: Job<S>): Promise<void> {
    const { sid, session, process } = job
    if (sessions.get(sid) !== session) return
    if (job.first) {
      job.first = false
      cronMetadata.state(sid, process, Object.keys(session.foldState.cronIds).length > 0, process.fresh)
    }
    const end = session.watcher?.offset ?? session.offset
    // The watcher starts before this process's first byte (a rotated file's carry line, a dead
    // CLI's cut last line): nothing of it was read yet, and the watcher observes its lines live
    // once loading ends.
    if (end < job.from) return finishReplay(job)
    const from = job.from
    const cursor = { offset: from }
    const budgetMs = cronReplayBudgetMs(Math.min(end - from, turnBytes), !!process.attributeByTime) * 2 ** Math.min(job.stalls, MAX_STALL_DOUBLINGS)
    const ctl = new AbortController()
    const clear = armBudget(budgetMs, () => ctl.abort(new DOMException(`cron replay turn passed its ${budgetMs} ms`, 'TimeoutError')))
    try {
      await read(session.jsonlPath, from, end, ctl.signal, (line, offset) => {
        if (sessions.get(sid) === session) cronMetadata.observe(sid, process, line, true, offset)
      }, {
        processBoundary: from === process.startOffset,
        expectedEpoch: streamEpochOf(session) ?? undefined,
        onGap: () => { if (sessions.get(sid) === session) cronMetadata.replay(sid, process, true, true) },
        pendingIds: () => cronMetadata.pendingIds(sid),
        cursor,
        stopAfterBytes: turnBytes,
      })
    } catch (error) {
      if (sessions.get(sid) !== session) return
      if (!isBudgetCut(error, ctl.signal)) throw error
      return cutTurn(job, cursor.offset, end, budgetMs)
    } finally { clear() }
    if (sessions.get(sid) !== session) return
    job.from = cursor.offset
    job.stalls = 0
    if (job.from === (session.watcher?.offset ?? session.offset)) return finishReplay(job)
    queue.push(job)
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

  /** The replay read up to the watcher: what it saw is published once, and live lines take over. */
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
      enqueue({ sid, session, process, from: process.attributeByTime ? 0 : process.startOffset ?? 0, first: true, stalls: 0 })
    },
  }
}
