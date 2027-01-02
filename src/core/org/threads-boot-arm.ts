/**
 * A server's start arms the Threads store's boot read (threads-sync.ts): the first read of every
 * node then has its rows read on a worker thread, not on the loop. A process that is no server (a
 * CLI command, a hook) never arms it and loads each node in place: it has no loop anyone waits on.
 *
 * Armed once the start holds the instance lock (server.ts startServer), never before: a server
 * that boots beside a running one has no business reading its store yet. Neither the lock nor the
 * start's check for another holder says the server before this one has stopped writing: a stopping
 * server lets go of the lock before its last Threads writes, and that check looks at the task
 * database, only where it runs. What keeps a node read here from standing in for rows another
 * process wrote later is the store's own check, at every kind of start (threads-sync.ts, the data
 * version), and nothing in this module.
 *
 * The hold is a saving, not that guard. A start may give one: while it says so (the process a
 * handover took over from still answers) the read is not started, and each node used meanwhile
 * loads in place, as it always did. By the handover's own steps that process ended its stop, its
 * last Threads writes with it, before the new server took the lock; only a stop step that ran past
 * its time can still write while the process lives. So the hold mostly waits for a process with
 * nothing left to write, and spares a read that one late commit of it would throw away. A plain
 * restart has no such process and no hold.
 *
 * Known limit: the hold asks whether a process answers at the old server's pid, and a process that
 * ended but was not yet reaped by its parent answers too, as does another process of this user
 * that took the pid since. Such a hold lasts its whole bound: this start's read is given up, and
 * each node loads in place on the loop, as it did before there was a boot read. A slower start,
 * never other data. The store's line at the give-up says how long the hold lasted, whether the pid
 * still answered and how many nodes had loaded in place by then, so those starts can be counted.
 *
 * Its own module with nothing imported, so server.ts arms without loading the Threads store ahead of
 * the first request that needs it.
 */
let armed = false
let hold: (() => boolean) | null = null
let heldBy: (() => Record<string, unknown>) | null = null
let heldSince = 0
let givenUp: { heldMs: number; by: Record<string, unknown> } | null = null

/** A hold that lasts longer gives the start's boot read up: every node then loads in place, as before it. */
export const THREADS_BOOT_HOLD_MAX_MS = 30_000
let holdMaxMs = THREADS_BOOT_HOLD_MAX_MS
/** For tests: the hold's bound (undefined: THREADS_BOOT_HOLD_MAX_MS), for a test that ends its hold itself whatever the clock says. */
export function _setThreadsBootHoldMaxForTesting(ms?: number): void {
  holdMaxMs = ms ?? THREADS_BOOT_HOLD_MAX_MS
}

/**
 * A server's start, once it holds the instance lock (server.ts startServer). `holdWhile`: asked at
 * each use of a node until it says false once; while true, the read is not started. `heldBy`: what
 * the start says of who the hold waits for, asked once, when the hold is given up (the store's line).
 */
export function armThreadsBootRead(opts: { holdWhile?: () => boolean; heldBy?: () => Record<string, unknown> } = {}): void {
  armed = true
  hold = opts.holdWhile ?? null
  heldBy = opts.heldBy ?? null
  heldSince = Date.now()
  givenUp = null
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
    heldBy = null
    return 'start'
  }
  if (now - heldSince < holdMaxMs) return 'held'
  let by: Record<string, unknown> = {}
  try { by = heldBy?.() ?? {} } catch { /* the line goes out without it */ }
  givenUp = { heldMs: now - heldSince, by }
  armed = false
  hold = null
  heldBy = null
  return 'given-up'
}

const HOLD_LOOK_MS = 250
/** A pass over every node waits here while the start's hold lasts: its reads would load each node in place, on the loop, which the hold's short life spares. It asks the hold and changes nothing of it. */
export async function threadsBootHoldOver(): Promise<void> {
  while (armed && hold?.() && Date.now() - heldSince < holdMaxMs) await new Promise<void>((go) => { setTimeout(go, HOLD_LOOK_MS).unref?.() })
}

/** Once the gate said 'given-up', until the next arm or disarm: how long the hold lasted, and the start's word on who held it. */
export function threadsBootHoldGivenUp(): { heldMs: number; by: Record<string, unknown> } | null {
  return givenUp
}

/** The store starts the boot read (or a test forgets the arm): armed no more. */
export function disarmThreadsBootRead(): void {
  armed = false
  hold = null
  heldBy = null
  givenUp = null
}

let oldReads = 0, starts = 0
/**
 * Beside the boot read's arm, and for as long as this process holds the lock: older cards may still lack the marks of what he had read
 * (thread-old-reads.ts, which makes that change once per home). The number of the start; 0 for none.
 */
export function armOldReads(): void { oldReads = ++starts }
export function disarmOldReads(): void { oldReads = 0 }
export const oldReadsStart = (): number => oldReads
