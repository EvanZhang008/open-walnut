/**
 * A leader switch started, cancelled or resumed from Settings > Remote Hosts (routes/leader-hosts-switch.ts), with the
 * switch command's own job (switch-command.ts): no second job. The window starts the source job as the old leader's
 * server starts a forwarded begin's (startSourceJobFor), with a switch id of its own; the job's preflight then asks
 * this server's /api/leader/switch/begin, which answers `startedBy` window for that id (windowBeganBy) and runs every
 * check as for the command. Cancel and resume are the command's `--cancel` and `--resume` (restartSwitchJobs).
 *
 * The window offers the start only where the readiness check of the same host, finished within START_CHECK_FRESH_MS,
 * found the way back (its verdict `ready`): a pre-commit resume is the same one-way move, so it takes the same one-way
 * gate (resumeRefusal: the last check found the way back).
 * A cancel is always offered while the job reads the switch as cancellable (it keeps the main Walnut here). The job's
 * own refusals (its lock held by a command's start, its preflight) are shown as the job wrote them, never retried.
 *
 * The job's environment is the server's through side.ts cleanStartEnv: no session identity of this server reaches it.
 * This server answers only while it runs: from the switch stop on (stop-source), the standby page serves the rest.
 */
import fs from 'node:fs'
import type { ReadinessCheckState } from './readiness.js'
import type { SourceStep, StartedBy, SwitchState } from './flow.js'
import { factsOf, readSwitchRecord, START_CHECK_FRESH_MS, type WindowSwitchFacts } from './switch-facts.js'

// The facts of a switch's record, read only, live in switch-facts.ts (the old home's standby reads them too).
export { hostOfMachine, START_CHECK_FRESH_MS, type WindowSwitchFacts } from './switch-facts.js'

const FINAL = new Set<SourceStep>(['done', 'rolled-back'])

/**
 * The switches begun here from the window, by switch id: who, to where. In memory only, a label: a server restarted
 * between the window's start and the job's begin has the switch recorded as the command's (`cli`), which is all it
 * changes (no check reads it).
 */
const began = new Map<string, Began>()

interface Began {
  to: string
  by: StartedBy
  at: number
  pid: number | null
  /** The job's log and where its lines for this switch start. */
  log: string | null
  from: number
  /** How it exited, once it did, and the refusal it wrote last before (read once, at its exit). */
  exited: { code: number | null; signal: string | null; error?: string } | null
  refusal: string | null
}

/**
 * How long a window's start counts as under way before its job holds the lock (it takes it within a second): past that
 * only the lock counts, so a job that never started or never reported its exit blocks no later start.
 */
export const STARTING_MS = 30_000

/** A window start whose job runs: it has not exited, and it holds the lock or was started moments ago. */
function startLive(b: Began, holder: number | null, now: number): boolean {
  return b.exited === null && ((b.pid !== null && holder === b.pid) || now - b.at < STARTING_MS)
}

/** `startedBy` for the begin of `switchId` to `to` when this server's window started it, else null. */
export function windowBeganBy(switchId: string, to: string): StartedBy | null {
  const b = began.get(switchId)
  return b && b.to === to ? b.by : null
}

/** Why the window offers no start to `machine` (the host row `host`), or null: its gate, before any job runs. */
export function startRefusal(o: { host: string; machine: string; check: ReadinessCheckState | null; mayAct: boolean; open: SwitchState | null; lockHeld: boolean; now?: number }): { code: string; why: string } | null {
  if (!o.mayAct) return { code: 'not_the_leader', why: 'this Walnut does not hold the write permission now, so it moves nothing' }
  if (o.lockHeld || (o.open && !FINAL.has(o.open.step))) {
    return { code: 'switch_under_way', why: o.open ? `switch ${o.open.id} to ${o.open.to} is under way (step ${o.open.step})` : 'another switch job runs on this Walnut\'s data home' }
  }
  const c = o.check
  const now = o.now ?? Date.now()
  if (!c || c.host !== o.host || c.machine !== o.machine || !c.finishedAt || now - c.finishedAt > START_CHECK_FRESH_MS) {
    return { code: 'check_first', why: `check readiness of ${o.host} first: a start goes only on a check finished in the last ${START_CHECK_FRESH_MS / 60_000} minutes` }
  }
  if (c.verdict !== 'ready') {
    return { code: 'not_ready', why: c.verdict === 'one-way' ? 'your main Walnut could not move back here after this switch' : 'the readiness check refused' }
  }
  return null
}

/** What the window shows of the switch from this home: its record's facts, or a start of this window with none yet. */
export async function windowSwitchFacts(home: string): Promise<WindowSwitchFacts | null> {
  const { st, holder } = await readSwitchRecord(home)
  const now = Date.now()
  // A start from this window whose job has not written its record (yet, or ever: a refusal before it).
  const pending = [...began.entries()].at(-1)
  if (pending && pending[0] !== st?.id && (!st || Date.parse(st.startedAt) < pending[1].at)) {
    const live = startLive(pending[1], holder, now)
    // Another job holds the lock with no record yet (a command's start in its preflight): this window's ended start is
    // not the news, and the start's own gate says a switch is under way.
    if (!live && holder !== null) return null
    return beganFacts(pending[0], pending[1], live)
  }
  return factsOf(home, st, holder)
}

/** A window's start with no record of its job: starting while the job runs, else the refusal it wrote before its exit. */
function beganFacts(id: string, b: Began, live: boolean): WindowSwitchFacts {
  const base = { id, to: b.to, committed: false, handover: null, cancellable: false, cancelAsked: false, startedAt: new Date(b.at).toISOString(), startedBy: b.by, cancelTooLate: null, last: null, stoppedAt: null }
  if (live) return { ...base, step: 'preflight', running: true, rollbackWhy: null, refused: null }
  const why = b.refusal ?? (b.exited ? (b.exited.error ? `the switch job could not run: ${b.exited.error}` : `the switch job ended (code ${b.exited.code ?? b.exited.signal})`)
    : 'the switch job did not take its lock or report how it ended')
  return { ...base, step: 'rolled-back', running: false, rollbackWhy: why, refused: why }
}

/**
 * The refusal a job wrote last in its log since `from`, read once at its exit. The log is shared by every source job on
 * the home: read at the exit, the last refusal line is the job's own (it writes it as it ends); a command's job refused
 * by the lock writes its line before that and is not taken, unless it writes in the moment between.
 */
async function refusalOf(log: string, from: number): Promise<string | null> {
  const { REFUSAL_LINE, refusalWords } = await import('./switch-command.js')
  try {
    const fh = await fs.promises.open(log, 'r')
    try {
      const size = (await fh.stat()).size
      const start = Math.max(from, size - 64 * 1024)
      const buf = Buffer.alloc(Math.max(0, size - start))
      await fh.read(buf, 0, buf.length, start)
      const line = buf.toString('utf8').split('\n').filter((l) => REFUSAL_LINE.test(l)).at(-1)
      return line !== undefined ? refusalWords(line) : null
    } finally { await fh.close() }
  } catch { return null }
}

/**
 * Why the window offers no resume of the switch before its commit, or null. A readiness check cannot run while a
 * switch is mid-way (readiness-deps.ts switchUnderWayAt), and the permission was handed over at its handover, so the
 * gate is the start's one-way state: the last readiness check of the host row it goes to found the way back (verdict
 * ready). The job's resume runs its own checks again and goes on only if it is safe. This server keeps that check in
 * memory only: after a restart it reads as unchecked, and the window gives the command instead. A committed switch
 * only goes forward: never refused here.
 */
export function resumeRefusal(o: { facts: WindowSwitchFacts | null; host: string; check: ReadinessCheckState | null }): { code: string; why: string } | null {
  if (!o.facts || o.facts.committed || FINAL.has(o.facts.step)) return null
  const c = o.check
  if (!c || c.host !== o.host || c.machine !== o.facts.to || !c.finishedAt) return { code: 'unchecked', why: `this Walnut holds no readiness check of ${o.host} that found the way back` }
  if (c.verdict !== 'ready') return { code: 'not_ready', why: c.verdict === 'one-way' ? 'your main Walnut could not move back here after this switch' : 'the last readiness check refused' }
  return null
}

export class WindowSwitchRefused extends Error {
  constructor(readonly code: string, message: string, readonly status = 409) { super(message) }
}

/** Start the switch to `machine` (the host row `host`): the gate, then the command's source job with a new id. */
export async function startFromWindow(o: { home: string; host: string; machine: string; me: string; check: ReadinessCheckState | null; mayAct: boolean }): Promise<{ switchId: string; pid: number | null }> {
  const [{ readSwitchState }, { lockHolder, switchLockFile }, { newSwitchId }, { startSourceJobFor }, { cleanStartEnv }] = await Promise.all([
    import('./flow.js'), import('./records.js'), import('./ticket.js'), import('./switch-command.js'), import('./side.js'),
  ])
  const now = Date.now()
  // Only the last hour: a begin comes within seconds of its start, and the page shows an ended start up to an hour.
  for (const [id, x] of began) if (now - x.at > 60 * 60_000) began.delete(id)
  // A start of this window whose job has not taken its lock yet is under way too: a second click never races it.
  const holder = lockHolder(switchLockFile(o.home))
  const starting = [...began.values()].some((b) => startLive(b, holder, now))
  const refused = startRefusal({ ...o, open: readSwitchState(o.home), lockHeld: starting || holder !== null })
  if (refused) throw new WindowSwitchRefused(refused.code, refused.why)
  const switchId = newSwitchId()
  // Before the job: its preflight asks this server's begin, which reads the label here.
  const b: Began = { to: o.machine, by: { machine: o.me, via: 'window' }, at: now, pid: null, log: null, from: 0, exited: null, refusal: null }
  began.set(switchId, b)
  let job: ReturnType<typeof startSourceJobFor>
  try {
    job = startSourceJobFor({ home: o.home, switchId, to: o.machine, env: cleanStartEnv(process.env) })
  } catch (err) {
    began.delete(switchId)
    throw new WindowSwitchRefused('job_not_started', `the switch job could not start: ${err instanceof Error ? err.message : String(err)}`, 500)
  }
  b.pid = job.pid
  b.log = job.log
  b.from = job.from
  // The refusal is read before the exit is told, so a read never sees an exit without its words.
  void job.exit.then(async (e) => { b.refusal = await refusalOf(job.log, job.from); b.exited = e })
  return { switchId, pid: job.pid }
}

/** `--cancel` (cancel) or `--resume`, as the command does it; a pre-commit resume only past the start's gate. */
export async function restartFromWindow(o: { home: string; cancel: boolean; resumeAllowed: () => string | null }): Promise<{ restarted: boolean }> {
  const [{ restartSwitchJobs }, { cleanStartEnv }, { SwitchRefused }] = await Promise.all([import('./switch-command.js'), import('./side.js'), import('./flow.js')])
  // One at a time from the windows of this server (two tabs): the job's lock keeps a second job safe, but its refusal
  // would be the news the page reads next.
  if (restarting) throw new WindowSwitchRefused('busy', 'a cancel or resume from this window is being handed to the switch job')
  const facts = await windowSwitchFacts(o.home)
  if (o.cancel && facts && !facts.cancellable) {
    throw new WindowSwitchRefused('not_cancellable', cancelRefusal(facts))
  }
  if (!o.cancel && facts && !facts.committed) {
    const why = o.resumeAllowed()
    if (why) throw new WindowSwitchRefused('not_ready', why)
  }
  restarting = true
  try {
    const r = await restartSwitchJobs({ home: o.home, cancel: o.cancel, env: cleanStartEnv(process.env) })
    return { restarted: r.sourceExit !== null }
  } catch (err) {
    if (err instanceof SwitchRefused) throw new WindowSwitchRefused('no_switch', err.message)
    throw err
  } finally { restarting = false }
}

let restarting = false

/** Why a cancel is not taken for a switch the window reads as not cancellable. */
function cancelRefusal(f: WindowSwitchFacts): string {
  if (FINAL.has(f.step)) return `switch ${f.id} has ended (${f.step})`
  if (f.committed) return `switch ${f.id} was committed: it only goes forward now`
  if (f.last === null) return `switch ${f.id} is starting: a cancel is taken once its job has handed over`
  return `switch ${f.id} is at ${f.step}: from the switch stop on, ${f.to} may take over whatever this side does, so a cancel is not taken here`
}

/** Tests: forget the window's starts. */
export function resetWindowSwitchForTests(): void {
  began.clear()
  restarting = false
}
