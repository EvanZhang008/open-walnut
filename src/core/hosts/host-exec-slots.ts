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

/**
 * The places one caller may hold at once, on all hosts together. The caller is its task's sessions,
 * or one trigger's check acting for that task (placeOwner): 2026-12-12, the land link relay (a
 * trigger check of task mvovtlra-95b9 that carries the Mac's whole land queue to clouddev) and that
 * task's own session shared these 4, so its session's long scans and the queue's lands refused the
 * queue's short polls about 1,100 times in 13 hours (host.busy{cap=task,host=clouddev}).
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
export interface Slot {
  /** `owner`: whose per-caller places it takes (placeOwner): its task's id, or `trigger:<id>` for a trigger's check. */
  taskId: string; owner: string; host: string; until: number; at: number; pending?: boolean; waitOnly: boolean
  /** When the run started (the host's word once a refresh saw it), for the refusal that names it. */
  startedAt?: number
  /** Its output's size as the last refresh saw it, and since when it has not grown (refreshes only see so much). */
  bytes?: number
  quietSince?: number
}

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

/** The sid a trigger's check calls with (trigger-caller.ts writes it): `trigger:<trigger id>`. */
export const TRIGGER_CALLER_SID = 'trigger:'
/** The id of a test of a check (trigger-caller.ts noteTestRun): a session's own try, never an armed trigger. */
export const TEST_RUN_PREFIX = 'tt-'
/** A trigger's check, armed or a test: it acts for its task, but is no session. */
export const isTriggerCaller = (sid: string | undefined): boolean => typeof sid === 'string' && sid.startsWith(TRIGGER_CALLER_SID)

/**
 * Whose per-caller places a run takes: an armed trigger's check (its caller's sid is
 * `trigger:<id>`, trigger-caller.ts) has its own, apart from its task's sessions, so a busy session
 * never starves the task's automation of places and a busy check never starves the session. A test
 * of a check is the session's own try and shares the task's (each test has a new id, so places of
 * its own would let one session start tests without end). Each still has a cap, and every run still
 * counts toward its host's (MAX_RUNNING_PER_HOST).
 */
export function placeOwner(caller: { sid: string; taskId: string }): string {
  return isTriggerCaller(caller.sid) && !caller.sid.startsWith(TRIGGER_CALLER_SID + TEST_RUN_PREFIX) ? caller.sid : caller.taskId
}
/** Who a per-caller cap's refusal names: "This task", or the trigger's check that is full. */
export function ownerSaid(caller: { sid: string; taskId: string }): string {
  const owner = placeOwner(caller)
  return owner === caller.taskId ? 'This task' : `This trigger's check (${owner}, acting for task ${caller.taskId})`
}

/** One caller's places, on every host: a wait counts, so one caller cannot start waits without end. */
export const ofOwner = (owner: string) => (r: Slot) => r.owner === owner
/** The places that count toward a host's cap for work (waitOnly false) or for waits (true). */
export const onHost = (host: string, waitOnly = false) => (r: Slot) => r.host === host && r.waitOnly === waitOnly

export type Cap = 'task' | 'host' | 'host-waits'

/** Which cap a new run would pass over now: its caller's (placeOwner), its host's for its kind (work or waits), or none. */
export function capReached(owner: string, host: string, waitOnly: boolean): Cap | null {
  if (countRunning(ofOwner(owner)) >= MAX_RUNNING_PER_TASK) return 'task'
  if (countRunning(onHost(host, waitOnly)) >= (waitOnly ? MAX_WAITING_PER_HOST : MAX_RUNNING_PER_HOST)) return waitOnly ? 'host-waits' : 'host'
  return null
}

/** The places a refresh at that cap asks the hosts about. */
export function capPlaces(cap: Cap, owner: string, host: string): (r: Slot) => boolean {
  return cap === 'task' ? ofOwner(owner) : onHost(host, cap === 'host-waits')
}

/**
 * One look at a host's runs at a time, shared by every call waiting at a cap there, and a look
 * that ended well within `freshMs` is used again (2026-12-09: each call waiting at clouddev's full
 * cap asked the host for its list every 2 s, and its gateway sent the call again every 5 s, for
 * 15 minutes). `freshMs` is shorter than a waiter's own 2 s between looks, so every waiter still
 * gets a look that is new to it. A look that failed is never reused; one in flight longer than
 * `maxMs` no longer holds the others back. A caller waits for a shared look at most `within` ms.
 */
interface Look { done: Promise<void>; startedAt: number; endedAt: number | null; ok: boolean }
const looks = new Map<string, Look>()
let generation = 0
export function refreshHostOnce(host: string, within: number, freshMs: number, maxMs: number, run: () => Promise<void>): Promise<void> {
  const now = Date.now()
  const last = looks.get(host)
  if (last && last.endedAt === null && now - last.startedAt < maxMs) return atMost(last.done, within)
  if (last && last.ok && last.endedAt !== null && now - last.endedAt < freshMs) return Promise.resolve()
  const look: Look = { done: Promise.resolve(), startedAt: now, endedAt: null, ok: false }
  look.done = run().then(() => { look.ok = true }, () => {}).finally(() => { look.endedAt = Date.now() })
  looks.set(host, look)
  return atMost(look.done, within)
}

/** A look's answer is applied only if no test reset came between its ask and its answer. */
export function lookGeneration(): number {
  return generation
}

function atMost(p: Promise<void>, ms: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined
  return Promise.race([p, new Promise<void>((r) => { timer = setTimeout(r, Math.max(1, ms)) })]).finally(() => clearTimeout(timer))
}

/**
 * What a host's list said of a run we count: how long it has run (the host's own `ms`, so no clock
 * between the two machines counts) and whether its output grew since the last look. A detached
 * run's size is known only when it ends, so it is never called silent.
 */
export function noteSeen(slot: Slot, seen: { ms?: unknown; outputBytes?: unknown; detached?: unknown }, now = Date.now()): void {
  if (typeof seen.ms === 'number') slot.startedAt = now - seen.ms
  if (seen.detached === true || typeof seen.outputBytes !== 'number') return
  if (slot.bytes !== seen.outputBytes || slot.quietSince === undefined) slot.quietSince = now
  slot.bytes = seen.outputBytes
}

/** Another task's run this server counts under `jobId`, or null: a task reads and stops only its own. */
export function otherTasksRun(jobId: string, taskId: string): string | null {
  const r = running.get(jobId)
  return r && r.taskId !== taskId ? r.taskId : null
}

/** A place a refusal names: whose run it is and how long it has run (and been silent, when seen). */
export interface Holder { jobId: string; host: string; taskId: string; owner: string; waitOnly: boolean; ranMs?: number; quietMs?: number }

/** The places `pred` picks that hold a sent run, the longest silent and then the oldest first. */
export function holdersOf(pred: (r: Slot) => boolean, except: string, now = Date.now()): Holder[] {
  const out: Holder[] = []
  for (const [jobId, r] of running) {
    if (jobId === except || r.pending || !pred(r)) continue
    out.push({
      jobId, host: r.host, taskId: r.taskId, owner: r.owner, waitOnly: r.waitOnly,
      ...(r.startedAt !== undefined ? { ranMs: Math.max(0, now - r.startedAt) } : {}),
      ...(r.quietSince !== undefined ? { quietMs: Math.max(0, now - r.quietSince) } : {}),
    })
  }
  return out.sort((a, b) => (b.quietMs ?? 0) - (a.quietMs ?? 0) || (b.ranMs ?? 0) - (a.ranMs ?? 0))
}

const QUIET_SAID_MS = 5 * 60_000
/** A duration as a refusal says it: seconds under a minute, else whole minutes. */
export const durationSaid = (ms: number) => ms < 60_000 ? `${Math.max(1, Math.round(ms / 1000))} s` : `${Math.round(ms / 60_000)} min`

/**
 * The holders as the refusal says them, at most `max` (the rest counted), and the way out: this
 * task's runs it stops itself (host_exec_stop), another task's is that task's to stop. A run whose
 * output has not grown for minutes is said so: it may be stuck (2026-12-09: three test runs held
 * clouddev's places for two hours each, silent after their first ten minutes, until their deadline).
 * Empty when no sent run is known (every place is still being started).
 */
export function holdersSaid(holders: Holder[], taskId: string, max = 8, owner = taskId): string {
  if (!holders.length) return ''
  // A run of the same task under another owner (its session, or one of its triggers' checks) is
  // named as that, so the caller never stops a run that is not its own (placeOwner).
  const whoseOf = (h: Holder) => h.taskId !== taskId ? `task ${h.taskId}`
    : h.owner === owner ? (owner === taskId ? 'this task' : 'this check')
      : h.owner === taskId ? 'this task\'s session' : `this task's check ${h.owner}`
  const one = (h: Holder) => {
    const whose = whoseOf(h)
    const bits = [whose, ...(h.ranMs !== undefined ? [`running ${durationSaid(h.ranMs)}`] : []),
      ...(h.quietMs !== undefined && h.quietMs >= QUIET_SAID_MS ? [`no output for ${durationSaid(h.quietMs)}`] : []), ...(h.waitOnly ? ['only waits'] : [])]
    return `${h.jobId} on ${h.host} (${bits.join(', ')})`
  }
  const shown = holders.slice(0, max).map(one).join('; ')
  const more = holders.length > max ? `; and ${holders.length - max} more` : ''
  const mine = holders.some((h) => h.taskId === taskId && h.owner === owner)
  const kin = holders.some((h) => h.taskId === taskId && h.owner !== owner)
  const others = [...new Set(holders.filter((h) => h.taskId !== taskId).map((h) => h.taskId))]
  const ways = [
    ...(mine ? [`stop one of ${owner === taskId ? 'this task' : 'this check'}'s with host_exec_stop (or wait for it with host_exec_read)`] : []),
    ...(kin ? ['a run of this task\'s session or of one of its checks is that one\'s own: leave it running'] : []),
    ...(others.length ? [`another task's run is that task's to stop: task_send ${others.length === 1 ? 'it' : 'its task'} if it looks stuck`] : []),
  ]
  return ` Held by: ${shown}${more}. To free one: ${ways.join('; ')}.`
}

/** The sentence a full cap's refusal ends with: who holds it and how to free one, else to come back later. */
export function capRefusalTail(holders: Holder[], taskId: string, owner = taskId): string {
  const said = holdersSaid(holders, taskId, 8, owner)
  return said ? `${said} Or try again in a few minutes.` : ' Try again in a few minutes.'
}

/** Tests: forget the shared looks, and drop the answer of any look still on its way. */
export function resetRefreshesForTest(): void {
  looks.clear()
  generation++
}
