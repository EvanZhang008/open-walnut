/**
 * host_exec's places: the runs in flight, by job, that the caps count (host-exec.ts takeSlot).
 *
 * A run its caller marked `resumable` (it only waits or reads: a poll for a result elsewhere) takes
 * one of its caller's places for waits (MAX_WAITING_PER_TASK) and one of its host's
 * (MAX_WAITING_PER_HOST), never one for work: it uses next to nothing there while it waits. If waits
 * took places for work, long runs and runs that only wait for a result could fill a host together,
 * and every other call would be refused busy (and go over ssh instead, so the cap would shed no
 * load at all).
 */

/**
 * The places one caller may hold at once, on all hosts together. The caller is its task's sessions,
 * or one trigger's check acting for that task (placeOwner). The two are counted apart: a trigger
 * check can carry a whole queue of work to a host, and if it shared these 4 with its task's own
 * session, the session's long runs and the queue's own would refuse the queue's short polls
 * (host.busy{cap=task}).
 *
 * On a pod they are counted on that pod alone (callerScope), and so are its waits: a pod is one task's or
 * one test run's machine, with a size of its own, so runs on it take nothing from the next one. 2026-12-31:
 * one trigger carried every land check of a dev host to test pods, and with 4 on all pods together the
 * fifth check found a free pod it could not use. A loop still ends at 4 on each pod.
 */
export const MAX_RUNNING_PER_TASK = 4
/**
 * One caller's waits at once, on all hosts together (on a pod: on that pod), apart from its 4 for work: a wait never holds
 * nor waits for a place of a run that works. If both shared the 4, a caller's short polls would be
 * refused behind its own four long runs, and a task following four test runs would be refused a
 * fifth follower. 8 leaves room for normal use and still bounds a loop that starts them.
 */
export const MAX_WAITING_PER_TASK = 8
export const MAX_RUNNING_PER_HOST = 8
/**
 * The same on a cloud machine that stays on, or a pod: nobody sits at it, and most runs there only follow
 * a long job that has a queue of its own. 2026-12-31: with 8, such runs held a dev host for half an hour
 * while 34 calls waited. This one only stops a runaway; what one caller may run at once stays MAX_RUNNING_PER_TASK.
 */
export const MAX_RUNNING_PER_CLOUD_HOST = 64
/** The hosts read as such a machine (host-exec.ts takeSlot reads it as each call comes). */
const cloudHosts = new Set<string>()
export function noteCloudHost(host: string, is: boolean): void { if (is) cloudHosts.add(host); else cloudHosts.delete(host) }
/** The hosts read as pods, noted beside (and as each run Walnut finds again is counted). */
const podHosts = new Set<string>()
export function notePodHost(host: string, is: boolean): void { if (is) podHosts.add(host); else podHosts.delete(host) }
/** Where a caller's own places are counted together: a pod's name, or '' for every other host. */
export const callerScope = (host: string): string => (podHosts.has(host) ? host : '')
export const maxRunningOn = (host: string): number => (cloudHosts.has(host) ? MAX_RUNNING_PER_CLOUD_HOST : MAX_RUNNING_PER_HOST)
/** Runs that only wait, on one host at once: wide, but a server brake all the same (the flag is the caller's word). */
export const MAX_WAITING_PER_HOST = 32

/**
 * Places beside a full cap, only for short runs (a deadline of BESIDE_MAX_MS or less, foreground or
 * background, never a wait), while some run that fills the cap is one no call waits on (placeFor):
 * this many per caller and per host, each counted on its own. A run keeps its place until it ends
 * (BESIDE_MAX_MS at most), so a caller holds at most MAX_RUNNING_PER_TASK +
 * MAX_CALLS_BESIDE_PER_TASK runs, and a host MAX_RUNNING_PER_HOST + MAX_CALLS_BESIDE_PER_HOST for
 * work (maxRunningOn for its size). 2026-12-14: a task's four long test runs held all of its places, and its 30-second polls of
 * their logs (`grep ALL_DONE ...`, under a second each) were refused 81 times in four hours
 * (host.busy{cap=task,host=clouddev}); 627 on 12-12. Later that day clouddev's 8 were held by test
 * runs of 10 to 37 minutes, and the land queue's one-second commands (a background run each, sent
 * by the link relay, most with a deadline of 60 s) were refused 37 times in an hour
 * (host.busy{cap=host,host=clouddev}): the deadline, not foreground, is what bounds a place beside.
 *
 * A quick run (`quick`: it usually ends in seconds, though its deadline is longer, because a loaded
 * host can make it slow) goes beside too, and keeps that place for BESIDE_MAX_MS at most: past it,
 * the run counts in the cap it was beside (besideUntil), so the place beside is free again and the
 * cap is over full until runs in it end. Quick runs go beside only while the cap holds fewer than
 * its size plus its places beside, so runs that were called quick and went on never fill a host
 * without end. 2026-12-15: the land queue's polls (trunk-state, mac-take, sync, a second each and
 * up to two minutes on a clouddev at load 138) were sent under a deadline of 2 hours, and clouddev's
 * 8, held by test runs, refused them 30 times in an hour (host.busy{cap=host,host=clouddev}): a
 * deadline of 2 minutes would have stopped the slow ones, so the caller says what it is instead.
 */
export const MAX_CALLS_BESIDE_PER_TASK = 2
export const MAX_CALLS_BESIDE_PER_HOST = 4

/**
 * One run's place: who runs it and until when it may run (a background job that is never read
 * again ends by itself). `pending`: a place taken for a run not sent to the host yet. `at`: when it
 * was sent, 0 once the host confirmed it. `waitOnly`: the run only waits (resumable), so it counts
 * toward its host's waits, not its work. Required, so every place taken says which it is.
 */
export interface Slot {
  /** `owner`: whose per-caller places it takes (placeOwner): its task's id, or `trigger:<id>` for a trigger's check. */
  taskId: string; owner: string; host: string; until: number; at: number; pending?: boolean; waitOnly: boolean
  /**
   * A foreground run whose call still waits for its end. Cleared when the call answers while the run
   * goes on (it then counts like a background run).
   */
  inCall?: boolean
  /** It took a place beside its caller's full cap, or beside its host's (placeFor), and keeps it until it ends. */
  besideTask?: boolean
  besideHost?: boolean
  /** A quick run's place beside lasts until then; past it, the run counts in the cap it was beside (placeFor). */
  besideUntil?: number
  /** When the run started (the host's word once a refresh saw it), for the refusal that names it. */
  startedAt?: number
  /** Its output's size as the last refresh saw it, and since when it has not grown (refreshes only see so much). */
  bytes?: number
  quietSince?: number
  /** How long its run may hold the place once sent (its deadline and the reply margin): when a place still being started frees (host-exec-line.ts). */
  runMs?: number
}

export const running = new Map<string, Slot>()
/** What a freed place wakes: the line (host-exec-line.ts), which wakes only the call whose turn it is at each cap. */
const freedListeners = new Set<() => void>()

/** A run's place is free again: the calls waiting at a cap look once more. */
export function release(jobId: string): void {
  const r = running.get(jobId)
  if (!r) return
  running.delete(jobId)
  if (!r.pending && r.at > 0) noteHeldMs(Date.now() - r.at)
  wakeWaiters()
}

/**
 * The calls that are sending a job id to its host now, by id (host-exec.ts: from before the call
 * takes its place until the call is over). What Walnut holds under such an id is that send's: an
 * answer about an earlier run of the id takes none of it away (host-exec-jobs.ts forgetNeverStarted).
 */
const sending = new Map<string, Set<symbol>>()

/** A call starts sending `jobId`; what it returns says the call is over (a second time says nothing). */
export function sendBegins(jobId: string): () => void {
  const calls = sending.get(jobId) ?? new Set<symbol>()
  sending.set(jobId, calls)
  const call = Symbol(jobId)
  calls.add(call)
  return () => {
    calls.delete(call)
    if (!calls.size && sending.get(jobId) === calls) sending.delete(jobId)
  }
}

/** Whether a call is sending `jobId` to its host now. */
export function sendUnderWay(jobId: string): boolean {
  return sending.has(jobId)
}

export function wakeWaiters(): void {
  for (const wake of [...freedListeners]) wake()
}

/** Call `fn` each time a place frees. */
export function onPlaceFreed(fn: () => void): void {
  freedListeners.add(fn)
}

/**
 * How long the last runs held their places, from their send to their end, for a refusal's realistic
 * first retry (host-exec-line.ts): its worst case counts every run ahead to its deadline, a run of
 * 2 hours for a test that ends in five minutes.
 */
const HELD_KEPT = 64
const heldMs: number[] = []
function noteHeldMs(ms: number): void {
  heldMs.push(ms)
  if (heldMs.length > HELD_KEPT) heldMs.shift()
}

/** The median of the recent runs' hold times, or null before any ended. */
export function medianHeldMs(): number | null {
  if (!heldMs.length) return null
  const sorted = [...heldMs].sort((a, b) => a - b)
  return sorted[Math.floor(sorted.length / 2)]
}

/** Tests: forget the hold times. */
export function resetHeldMsForTest(): void {
  heldMs.length = 0
}

/**
 * A place taken in the line (host-exec-line.ts waitInLine) now holds a run the host was sent: its
 * deadline from now on. Only the line takes a new place; this only says what the taken one holds.
 */
export function confirmPlace(jobId: string, slot: Slot): void {
  running.set(jobId, slot)
}

/**
 * A run the host still runs that this server does not count (the same job id asked again, or a
 * restart between): it holds a place already, so it is counted without waiting in the line.
 */
export function adoptRun(jobId: string, slot: Slot): void {
  if (!running.has(jobId)) running.set(jobId, slot)
}

/** How many live places `pred` picks; a place past its deadline is freed on the way. `pred` gets the count's one now. */
export function countRunning(pred: (r: Slot, now: number) => boolean): number {
  const t = Date.now()
  let n = 0
  for (const [id, r] of running) {
    if (r.until < t) { release(id); continue }
    if (pred(r, t)) n++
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
 * counts toward its host's (maxRunningOn).
 */
export function placeOwner(caller: { sid: string; taskId: string }): string {
  return isTriggerCaller(caller.sid) && !caller.sid.startsWith(TRIGGER_CALLER_SID + TEST_RUN_PREFIX) ? caller.sid : caller.taskId
}
/** Who a per-caller cap's refusal names: "This task", or the trigger's check that is full. */
export function ownerSaid(caller: { sid: string; taskId: string }): string {
  const owner = placeOwner(caller)
  return owner === caller.taskId ? 'This task' : `This trigger's check (${owner}, acting for task ${caller.taskId})`
}

/** One caller's places counted with those on `host` (callerScope): for work (waitOnly false) or for waits (true). */
const ofOwner = (owner: string, host: string, waitOnly = false) => (r: Slot) => r.owner === owner && r.waitOnly === waitOnly && callerScope(r.host) === callerScope(host)
/** The places that count toward a host's cap for work (waitOnly false) or for waits (true). */
export const onHost = (host: string, waitOnly = false) => (r: Slot) => r.host === host && r.waitOnly === waitOnly

export type Cap = 'task' | 'task-waits' | 'host' | 'host-waits'
/** Whether `cap` is a caller's own (callerScope), not a host's. */
export const isCallerCap = (cap: Cap): boolean => cap === 'task' || cap === 'task-waits'
/** Whether `cap` counts waits, not work. */
const isWaitCap = (cap: Cap): boolean => cap === 'task-waits' || cap === 'host-waits'

/** Whether a run is beside its caller's (or its host's) cap now: a quick run's place beside ends at besideUntil. */
const besideNow = (r: Slot, mark: 'besideTask' | 'besideHost', now: number) => r[mark] === true && (r.besideUntil === undefined || r.besideUntil > now)
/** A cap's own places, apart from the places beside it (MAX_CALLS_BESIDE_PER_TASK). */
const inTaskCap = (owner: string, host: string, waitOnly: boolean) => (r: Slot, now: number) => ofOwner(owner, host, waitOnly)(r) && !besideNow(r, 'besideTask', now)
const inHostCap = (host: string, waitOnly: boolean) => (r: Slot, now: number) => onHost(host, waitOnly)(r) && !besideNow(r, 'besideHost', now)

/** The places that fill `cap` (its own places, not the ones beside it): whose ends free a place in it (host-exec-line.ts). */
export function inCapOf(cap: Cap, owner: string, host: string): (r: Slot, now: number) => boolean {
  return isCallerCap(cap) ? inTaskCap(owner, host, isWaitCap(cap)) : inHostCap(host, isWaitCap(cap))
}

/** How many runs `cap` holds before it is full. */
const CAP_SIZE: Record<Exclude<Cap, 'host'>, number> = { task: MAX_RUNNING_PER_TASK, 'task-waits': MAX_WAITING_PER_TASK, 'host-waits': MAX_WAITING_PER_HOST }
export const capSize = (cap: Cap, host: string): number => (cap === 'host' ? maxRunningOn(host) : CAP_SIZE[cap])

/** Which cap a new run would pass over now: its caller's (placeOwner), its host's for its kind (work or waits), or none. */
export function capReached(owner: string, host: string, waitOnly: boolean): Cap | null {
  for (const cap of waitOnly ? ['task-waits', 'host-waits'] as const : ['task', 'host'] as const) {
    if (countRunning(inCapOf(cap, owner, host)) >= capSize(cap, host)) return cap
  }
  return null
}

/**
 * A refusal at `cap` that is the brake's own pace, not a place the run was owed: its caller's own
 * places (`task`) are full of its own live runs, or its host's places for work (`host`) are full of
 * live runs, and the run could never go beside them (a run neither short nor quick: placeFor). It may run once one of them ends; the host.busy alarm counts it apart
 * (`host.busy.paced`, core/hosts/busy-count.ts), never in the alarm. 2026-12-15: the CI
 * task's helpers started 40 to 120 minute test runs, a 10 minute command and a 150 s wait while its
 * four places held test runs of 6 to 19 minutes, 30 calls in an hour, and
 * host.busy{cap=task,host=clouddev} opened a fix task for the brake doing its work; its short
 * commands all ran beside. Later that day the same task's helper asked clouddev for a long
 * foreground command every 40 s, 25 times in 16 minutes, each under a new id, while its 8 places
 * held lands and test runs of 3 to 18 minutes and no place beside was taken: 68 of that hour's
 * calls in host.busy{cap=host,host=clouddev}, long work queued behind long work, the brake at work.
 *
 * A holder silent for STUCK_QUIET_MS or more may be hung (2026-12-09: test runs silent for two
 * hours held their places to their deadline): the refusal then counts in the alarm again, so a task
 * stuck behind its own hung runs is still seen. A short or quick run refused at its own cap counts
 * (it was meant to find a place beside), and so does a wait at its caller's or its host's waits
 * (`task-waits`, `host-waits`: it costs the host nothing, so a refused one says a limit is wrong or
 * a loop starts them; 2026-12-22: waits refused at `task` read as pace, and the alarm stayed OK
 * over 59 of them in a day) and every other cap, host_copy's, host_http's and
 * host_mcp_call's own per-task caps included: they have no places beside to tell the two apart.
 */
export const STUCK_QUIET_MS = 30 * 60_000
export function ownPace(cap: Cap, waitOnly: boolean, short: boolean, quick: boolean, holders: Pick<Holder, 'quietMs'>[]): boolean {
  return !isWaitCap(cap) && !waitOnly && !(short || quick) && holders.every((h) => (h.quietMs ?? 0) < STUCK_QUIET_MS)
}

/** The longest deadline a run beside a cap may have: a foreground run's default, so a place beside frees within it. */
export const BESIDE_MAX_MS = 2 * 60_000

const besideTaskOf = (owner: string, host: string) => (r: Slot, now: number) => ofOwner(owner, host)(r) && besideNow(r, 'besideTask', now)
const besideHostOf = (host: string) => (r: Slot, now: number) => onHost(host)(r) && besideNow(r, 'besideHost', now)

/**
 * Where a run goes at each cap: in it (false), beside it (true). `full`: the cap it is beside, for
 * the look before it goes there. `besideUntil`: a quick run's place beside ends then.
 */
export interface Place { besideTask: boolean; besideHost: boolean; full: Cap | null; besideUntil?: number }

/**
 * Where a new run goes, or the cap that refuses it. At each cap (its caller's, its host's) on its
 * own: in the cap while it has room; else, for a short run (`short`: its deadline is at most
 * BESIDE_MAX_MS, so its place frees within that, foreground or background), beside it while a place
 * there is free and a run in the cap is one no call waits on (a background run, or a foreground one
 * whose call has answered). So long runs never refuse short commands, and a caller's own waited-on
 * calls alone never pass the cap. A caller takes at most MAX_CALLS_BESIDE_PER_TASK of its host's
 * places beside. A wait (`waitOnly`) or a long run is never beside. A quick run (`quick`, with a
 * longer deadline) goes beside as a short one does while the cap holds fewer than its size plus its
 * places beside (the quick runs that went on count in it), and its place beside ends BESIDE_MAX_MS on.
 */
export function placeFor(owner: string, host: string, waitOnly: boolean, short: boolean, quick = false): Place | Cap {
  if (waitOnly) return capReached(owner, host, true) ?? { besideTask: false, besideHost: false, full: null }
  type Pick = (r: Slot, now: number) => boolean
  const at = (inCap: Pick, besideIt: Pick, cap: number, most: number, mine: number): boolean | null => {
    const inIt = countRunning(inCap)
    if (inIt < cap) return false
    if (!(short || quick)) return null
    const besideAll = countRunning(besideIt)
    if (besideAll >= most || mine >= MAX_CALLS_BESIDE_PER_TASK) return null
    // Quick runs that went on count in the cap: with those beside now, never more than cap + most at once.
    if (!short && inIt + besideAll >= cap + most) return null
    return countRunning((r, now) => inCap(r, now) && r.inCall === true) < cap ? true : null
  }
  const besideTask = at(inTaskCap(owner, host, false), besideTaskOf(owner, host), MAX_RUNNING_PER_TASK, MAX_CALLS_BESIDE_PER_TASK, 0)
  if (besideTask === null) return 'task'
  const besideHost = at(inHostCap(host, false), besideHostOf(host), maxRunningOn(host), MAX_CALLS_BESIDE_PER_HOST, countRunning((r, now) => besideHostOf(host)(r, now) && r.owner === owner))
  if (besideHost === null) return 'host'
  const beside = besideTask || besideHost
  return { besideTask, besideHost, full: besideTask ? 'task' : besideHost ? 'host' : null, ...(beside && !short ? { besideUntil: Date.now() + BESIDE_MAX_MS } : {}) }
}

/** A place's marks on its slot: only the caps it is beside, and until when (a quick run's). */
export const besideMarks = (p: Place) => ({
  ...(p.besideTask ? { besideTask: true } : {}), ...(p.besideHost ? { besideHost: true } : {}),
  ...(p.besideUntil !== undefined ? { besideUntil: p.besideUntil } : {}),
})

/** What a refusal of a short run at a full cap adds when the places beside it are taken too. */
export function besideSaid(cap: 'task' | 'host', owner: string, host: string): string {
  const [taken, most] = cap === 'task'
    ? [countRunning(besideTaskOf(owner, host)), MAX_CALLS_BESIDE_PER_TASK]
    : [countRunning(besideHostOf(host)), MAX_CALLS_BESIDE_PER_HOST]
  return taken >= most ? ` and ${most} short ones beside them` : ''
}

/** The places a refresh at that cap asks the hosts about. */
export function capPlaces(cap: Cap, owner: string, host: string): (r: Slot) => boolean {
  return isCallerCap(cap) ? ofOwner(owner, host, isWaitCap(cap)) : onHost(host, isWaitCap(cap))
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

/** Tests: forget the shared looks, and drop the answer of any look still on its way. */
export function resetRefreshesForTest(): void {
  looks.clear()
  generation++
}
