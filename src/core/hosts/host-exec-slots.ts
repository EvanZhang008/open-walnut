/**
 * host_exec's places: the runs in flight, by job, that the caps count (host-exec.ts takeSlot).
 *
 * A run its caller marked `resumable` (it only waits or reads: a poll for a result elsewhere) takes
 * a place in its task's cap, and on its host one of the waits' own places (MAX_WAITING_PER_HOST),
 * never one of the 8 for work: it uses next to nothing there while it waits. 2026-12-09:
 * clouddev's 8 places were held for an hour by lands and test runs from the Mac, two of them only
 * waiting for a land's result each, and 47 other calls were refused busy (they went over ssh
 * instead, so the cap shed no load at all) until the log-spike alarm rang.
 */

export const MAX_RUNNING_PER_TASK = 4
export const MAX_RUNNING_PER_HOST = 8
/** Runs that only wait, on one host at once: wide, but a server brake all the same (the flag is the caller's word). */
export const MAX_WAITING_PER_HOST = 32

/**
 * One run's place: who runs it and until when it may run (a background job that is never read
 * again ends by itself). `pending`: a place taken for a run not sent to the host yet. `at`: when it
 * was sent, 0 once the host confirmed it. `waitOnly`: the run only waits (resumable), so it counts
 * toward its host's waits, not its work. Required, so every place taken says which it is.
 */
export interface Slot { taskId: string; host: string; until: number; at: number; pending?: boolean; waitOnly: boolean }

export const running = new Map<string, Slot>()
/** Calls waiting at a cap, woken when a place frees. */
const slotWaiters = new Set<() => void>()

/** A run's place is free again: the calls waiting at a cap look once more. */
export function release(jobId: string): void {
  if (running.delete(jobId)) wakeWaiters()
}

export function wakeWaiters(): void {
  for (const wake of [...slotWaiters]) wake()
}

/** Resolves when a place frees, or after `ms`. */
export function slotFreed(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const done = () => { clearTimeout(timer); slotWaiters.delete(done); resolve() }
    const timer = setTimeout(done, Math.max(1, ms))
    slotWaiters.add(done)
  })
}

/** How many live places `pred` picks; a place past its deadline is freed on the way. */
export function countRunning(pred: (r: Slot) => boolean): number {
  const t = Date.now()
  let n = 0
  for (const [id, r] of running) {
    if (r.until < t) { release(id); continue }
    if (pred(r)) n++
  }
  return n
}

/** This task's places, on every host: a wait counts, so one task cannot start waits without end. */
export const ofTask = (taskId: string) => (r: Slot) => r.taskId === taskId
/** The places that count toward a host's cap for work (waitOnly false) or for waits (true). */
export const onHost = (host: string, waitOnly = false) => (r: Slot) => r.host === host && r.waitOnly === waitOnly

export type Cap = 'task' | 'host' | 'host-waits'

/** Which cap a new run would pass over now: its task's, its host's for its kind (work or waits), or none. */
export function capReached(taskId: string, host: string, waitOnly: boolean): Cap | null {
  if (countRunning(ofTask(taskId)) >= MAX_RUNNING_PER_TASK) return 'task'
  if (countRunning(onHost(host, waitOnly)) >= (waitOnly ? MAX_WAITING_PER_HOST : MAX_RUNNING_PER_HOST)) return waitOnly ? 'host-waits' : 'host'
  return null
}

/** The places a refresh at that cap asks the hosts about. */
export function capPlaces(cap: Cap, taskId: string, host: string): (r: Slot) => boolean {
  return cap === 'task' ? ofTask(taskId) : onHost(host, cap === 'host-waits')
}
