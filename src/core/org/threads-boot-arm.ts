/**
 * A server's start arms the Threads store's boot read (threads-sync.ts): the first read of every
 * node then has its rows read on a worker thread, not on the loop. A process that is no server (a
 * CLI command, a hook) never arms it and loads each node in place: it has no loop anyone waits on.
 *
 * Armed once the start holds the instance lock (server.ts startServer), never before: a server
 * that boots beside a running one has no business reading its store yet. The lock alone does not
 * say the server before this one is gone (a stopping server lets go of the lock before its last
 * writes), so the start may also give a hold: while it says so (the server a handover took over
 * from still runs) the read is not started, and each node used meanwhile loads in place, as it
 * always did. What keeps a node read here from standing in for rows another process wrote later is
 * the store's own check (threads-sync.ts, the data version).
 *
 * Its own module with nothing imported, so server.ts arms without loading the Threads store ahead of
 * the first request that needs it.
 */
let armed = false
let hold: (() => boolean) | null = null
let heldSince = 0

/** A hold that lasts longer gives the start's boot read up: every node then loads in place, as before it. */
export const THREADS_BOOT_HOLD_MAX_MS = 30_000

/**
 * A server's start, once it holds the instance lock (server.ts startServer). `holdWhile`: asked at
 * each use of a node until it says false once; while true, the read is not started.
 */
export function armThreadsBootRead(opts: { holdWhile?: () => boolean } = {}): void {
  armed = true
  hold = opts.holdWhile ?? null
  heldSince = Date.now()
}

/** Whether a start armed the boot read and the store has not started it yet. */
export function threadsBootReadArmed(): boolean {
  return armed
}

/**
 * What the store does at a node's use: 'start' the read now; 'held' (armed, and the start's hold
 * still says so: this use loads its node in place, a later one asks again); 'given-up', said once,
 * when the hold outlasted THREADS_BOOT_HOLD_MAX_MS (armed no more); 'off' when nothing is armed.
 */
export function threadsBootReadGate(now = Date.now()): 'start' | 'held' | 'given-up' | 'off' {
  if (!armed) return 'off'
  if (!hold || !hold()) {
    hold = null
    return 'start'
  }
  if (now - heldSince < THREADS_BOOT_HOLD_MAX_MS) return 'held'
  armed = false
  hold = null
  return 'given-up'
}

/** The store starts the boot read (or a test forgets the arm): armed no more. */
export function disarmThreadsBootRead(): void {
  armed = false
  hold = null
}
