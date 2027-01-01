/**
 * Random work on a process manager that is killed at a random moment, read back by the next one.
 *
 * Each seed makes one plan (tests/helpers/host-exec-kill-plan.ts, the same plan every time): a few
 * host_exec runs that end in different ways (by themselves, at their deadline, by host_exec_stop;
 * with pipes or detached) and detached plugin scripts, started on a real process manager process
 * (tests/helpers/host-exec-core-proc.ts) that is then killed (SIGKILL). The moment is the plan's
 * too: a point inside the process manager's own writes (HOST_EXEC_PROC_DIE_AT), or between two of
 * the plan's steps, whatever is in flight then. Six of every eight seeds die in one of the windows
 * this test once found open: a detached script before its folder is in its place (inside the
 * write of its pid; before the folder's rename) or in its place and not told to go; a detached
 * host_exec run before its pid is in the audit, or on record and about to be told to go; a stop
 * before its reason is on disk. A seed of a window must die in it (unless its own plan can take
 * the point away, host-exec-kill-plan.ts pointMayNotCome): one whose point never came is red, so
 * a change of the write a point stands for cannot leave its seeds passing untested. At one point (end-line-answered) a run's end line is held back and the
 * run is read once more before the kill: what the first one answers of a run whose end line is
 * not in the audit.
 * What else happens to a seed, by its place in a round of five: one write the first process
 * manager does not die of breaks (the write of one script's pid fails or never comes back;
 * neither record of one detached run's pid is made); the wall clock is stepped while a run starts
 * (ps names every process's start later from then on, and the second process manager starts
 * after the step); a second process manager, alive beside the first on the same state dir, is
 * asked for one of the scripts at the same moment.
 * No moment is a sleep. A second process manager on the same state dir is then asked for all of it.
 *
 * What every seed holds:
 *   1. A run the first one answered as ended reads the same from the second, field for field.
 *   2. A run it never answered as ended reads as its end line says when that line is on disk, and
 *      never `daemonEnded` then. With no end line: a run with pipes reads `daemonEnded` (only the
 *      process manager that died knew how it ended); a detached one that ran is read to its real
 *      end, whether its start was answered or not and whatever ps names for its start now.
 *   3. A detached script asked again of the second one is the same run: its code, its whole
 *      stdout, run once, never EEXIST; asked once more, the same answer. A script with nothing in
 *      its place at the kill ran nowhere: the second starts it, once. A script in its place whose
 *      wrapper was never told to go never ran, and the second answers exactly that it was not
 *      started (its wrapper said so as it ended), the same when asked again, and starts nothing.
 *   4. At the moment of the kill, every run folder in its place names its run and its wrapper's
 *      pid in a whole meta.json, and so is every result.json whole.
 *   5. Nothing the killed one left gets in the next one's way: every ask above is answered, and
 *      the temp folders beside the runs are gone once the second one looked.
 *   6. A host_exec_stop the first one answered `killed` is in the audit at the kill (its
 *      `stopping` line), and the second reads the run `killed`.
 *   7. Nothing runs that was not told to go, and nothing is told before it is on record: a script
 *      that ran has its folder in its place, and a detached run that ran has its `spawned` line
 *      in the audit or its registry entry on disk at the kill; a wrapper never told is gone once
 *      its process manager is (or, its process manager alive, once its ask was answered as not
 *      started), having run nothing; a detached run that was started and never told is no job on
 *      the second, which says it never started and may be run again, why being a field of its
 *      answer too, and the server's own read of it for the task (the real readHostJob, its link
 *      handing each command to that process manager) answers that fact as it was given, that
 *      nothing ran and that it may be run again; at the end of the seed every wrapper any process
 *      manager started is gone.
 *   8. A script two process managers were asked for at once ran once, and every answer of it is
 *      that run's.
 *   9. A detached run that never started, read by its task and its call sent again at once (the
 *      server's real readHostJob and execOnHost, in the order the seed sets: the read answered
 *      while the send is on its way, after the send was answered, or as the machine has it): the
 *      call runs the command, once; a read answered "never started" takes nothing of the run that
 *      call started (its place in the caps, the run among its task's, its id on disk); the same
 *      id once more is that run; and its place is free once a read of its task saw it ended.
 *
 * A failure names its seed and plan. HOST_EXEC_FUZZ_SEEDS=7,31 runs those seeds again;
 * HOST_EXEC_FUZZ_COUNT=200 runs seeds 1 to 200 (the default is the first DEFAULT_COUNT). A seed is
 * always the same plan and the same point; of two writes in flight at once, which comes to the
 * point first is the machine's. HOST_EXEC_FUZZ_LOG=<file> gets one line per seed: how the first
 * process manager went, and which of the windows the seed landed in.
 *
 * MACHINE SAFETY: every path is a temp dir; the commands are sh builtins and sleep, each ending by
 * itself within 3 s; the only signals are a helper process's SIGKILL of itself and this file's of
 * the helper processes it started (by their handles). The server's read and host_exec are the real
 * functions in this process: their link, their caller's session, their grant and their config are
 * stand-ins, and they open no socket.
 */
import { afterAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { ChildProcess } from 'node:child_process'
import { createMockConstants } from '../helpers/mock-constants.js'
import { guardedPath } from '../setup/exec-guard.js'
import { execFrame, startCoreProc, wrapperRuns, wrappersIn, type CoreProc } from '../helpers/host-exec-core-proc-client.js'
import { FAULTS, KINDS, OTHER_POINTS, WINDOW_POINTS, planCounts, planOf, pointMayNotCome, told, windowOf, type Op, type Plan } from '../helpers/host-exec-kill-plan.js'

/** The server's side of a seed: the hosts its config names, and the process manager behind each one's link. */
const serverSide = vi.hoisted(() => ({
  TASK: 'kill-fuzz-task-1',
  hosts: { devbox: {} } as Record<string, object>,
  managers: new Map<string, unknown>(),
  /** Answers a host's link holds back on their way from its process manager (holdAnswer). */
  holds: [] as Array<{ host: string; cmd: string; jobId: string; tellCame: () => void; released: Promise<void> }>,
}))
vi.mock('../../src/constants.js', () => createMockConstants('walnut-host-exec-kill-fuzz'))
vi.mock('../../src/core/hosts/link.js', () => ({
  link: async (host: string) => ({
    hasCapability: () => true,
    send: async (cmd: string, params: Record<string, unknown> = {}) => {
      const i = serverSide.holds.findIndex((h) => h.host === host && h.cmd === cmd && h.jobId === params.jobId)
      const hold = i === -1 ? null : serverSide.holds.splice(i, 1)[0]!
      const answer = await execFrame(serverSide.managers.get(host) as CoreProc, cmd, params)
      if (hold) { hold.tellCame(); await hold.released }
      return answer
    },
    recheckQuiet: () => Promise.resolve('heard'),
  }),
}))
vi.mock('../../src/core/hosts/host-display-name.js', () => ({ hostDisplayNameFor: (h: string) => h }))
vi.mock('../../src/core/sessions/session-send-core.js', () => ({ resolveCaller: async () => ({ kind: 'session', record: { taskId: serverSide.TASK, claudeSessionId: 'kill-fuzz-session', host: 'devbox' } }) }))
vi.mock('../../src/core/task-manager.js', () => ({ getTask: async () => ({ title: 'Kill fuzz' }) }))
vi.mock('../../src/core/config-manager.js', () => ({ getConfig: async () => ({ hosts: serverSide.hosts }) }))
vi.mock('../../src/core/hosts/joined-twins.js', () => ({ joinedAliasOf: () => () => null, foundTwinAliasOf: () => () => null }))
vi.mock('../../src/core/hosts/host-exec-prompts.js', () => ({ promptRefusal: async () => null }))
vi.mock('../../src/core/hosts/host-exec-grant.js', async () => ({
  ...(await vi.importActual<object>('../../src/core/hosts/host-exec-grant.js')),
  grantFor: async () => 'xg-kill-fuzz', assertStillGranted: async () => 'xg-kill-fuzz', isOwnHost: async () => false,
  assertMayRead: async () => {}, readStopWatch: async () => ({ stopped: new Promise<never>(() => {}), off: () => {} }),
}))

import { execOnHost, HostExecError } from '../../src/core/hosts/host-exec.js'
import { readHostJob, startedRun } from '../../src/core/hosts/host-exec-jobs.js'
import { sentIdOf } from '../../src/core/hosts/host-exec-sent-ids.js'
import { running } from '../../src/core/hosts/host-exec-slots.js'

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-host-exec-kill-fuzz-')))
const home = path.join(root, 'home')
const taskDirRoot = path.join(root, 'tasks')
const PATH = guardedPath([], '/usr/bin:/bin')
const TASK = serverSide.TASK
fs.mkdirSync(home, { recursive: true })
const procs: ChildProcess[] = []

afterAll(() => {
  for (const p of procs) { try { p.kill('SIGKILL') } catch { /* gone */ } }
  if (root.includes('walnut-host-exec-kill-fuzz-')) fs.rmSync(root, { recursive: true, force: true })
})

// Forty seeds: each of the six windows five times, and each with a broken write, a stepped clock and a second process manager once.
const DEFAULT_COUNT = 40
const SEEDS: number[] = process.env.HOST_EXEC_FUZZ_SEEDS
  ? process.env.HOST_EXEC_FUZZ_SEEDS.split(',').map(Number).filter((n) => Number.isInteger(n) && n >= 0)
  : Array.from({ length: Math.max(1, Number(process.env.HOST_EXEC_FUZZ_COUNT) || DEFAULT_COUNT) }, (_, i) => i + 1)

const printed = (o: Op) => Array.from({ length: o.lines }, (_, i) => `l-${i}`)
const loop = (o: Op) => `i=0; while [ $i -lt ${o.lines} ]; do echo l-$i; i=$((i+1)); sleep 0.1; done; exit ${o.code}`
/** The request a run of the plan is started with. */
function runReq(o: Op, counter: string): Record<string, unknown> {
  const base = { jobId: o.id, taskId: TASK, background: true }
  if (o.kind === 'exits') return { ...base, command: `echo out; exit ${o.code}` }
  if (o.kind === 'deadline') return { ...base, command: 'echo started; sleep 3', timeoutMs: 300 }
  if (o.kind === 'stopped') return { ...base, command: 'echo started; sleep 3' }
  // A detached run says it ran (one line per run in `counter`): whether it did is read from that, not from what is said of it.
  if (o.kind === 'detached') return { ...base, command: `echo run >> '${counter}'; ${loop(o)}`, detach: true, endGroup: true }
  return { ...base, command: `echo run >> '${counter}'; echo started; sleep 3`, detach: true, endGroup: true }
}
const scriptReq = (o: Op, counter: string) => ({ scriptId: o.id, detach: true, args: [], timeoutMs: 30_000, script: `echo run >> '${counter}'; ${loop(o)}` })

/** What a script's ask is answered when its wrapper was never told to go (host-script-detached.ts release). */
const NOT_STARTED = /^walnut: the script was not started: /
/** What the next process manager answers for a script in its place whose wrapper said it was never told to go: it was not started. */
const NEVER_STARTED = { code: null, stdout: '', stderr: 'walnut: the script was not started: the process manager that started it ended before it told its wrapper to go', timedOut: false, truncated: false }
/** And for one whose wrapper's word is not there to read (a second process manager's wrapper, refused for the same id, wrote its own over it): as a login shell that never got to the script. */
const NO_WORD_LEFT = { code: 255, stdout: '', stderr: 'walnut: the login shell never started the script', timedOut: false, truncated: false }
/** What a read of a detached run that never started is refused with. */
const RUN_NEVER_STARTED = /^no job \S+ on this host: it never started \(.+\), so nothing ran and it may be run again$/
/** And what the server answers the task that reads such a run: the reason as the process manager gave it, that nothing ran, and that it may be run again. */
const serverSaysNeverStarted = (id: string, host: string, why: string) => `Job ${id} never started on ${host}: ${why}. Nothing ran, so there is nothing to read: stop asking for it. `
  + `It may be run again: send its host_exec call once more (with "job_id":"${id}" or without job_id) once what stopped it is gone.`
/** What a detached run's start is refused with when neither record of its pid was made in time. */
const NOT_ON_RECORD = /^could not start the shell: its pid was not on record within \d+ ms$/

type View = Record<string, unknown> & { running: boolean }
type Result = { code: number | null; stdout: string; stderr: string; timedOut: boolean; truncated: boolean }
type Line = Record<string, unknown>
const GONE = /the process manager process is gone/
/** An ask of a process manager that may be killed meanwhile: undefined when it was. */
async function asked<T>(ask: Promise<T>): Promise<T | undefined> {
  try { return await ask } catch (err) { if (GONE.test((err as Error).message)) return undefined; throw err }
}

async function processManager(stateDir: string, spawnLog: string, o: { dieAt?: string; fault?: Plan['fault']; clockStep?: Plan['clock']; clockOffset?: number } = {}): Promise<CoreProc> {
  const d = await startCoreProc({ stateDir, taskDirRoot, home, env: {
    ...process.env, PATH, HOST_EXEC_PROC_SPAWN_LOG: spawnLog,
    HOST_EXEC_PROC_DIE_AT: o.dieAt ?? '', HOST_EXEC_PROC_FAULT: o.fault ? `${o.fault.kind}:${o.fault.id}` : '',
    HOST_EXEC_PROC_CLOCK_STEP: o.clockStep ? `${o.clockStep.ms}:${o.clockStep.at}` : '', HOST_EXEC_PROC_CLOCK_OFFSET: o.clockOffset ? String(o.clockOffset) : '',
  } })
  procs.push(d.proc)
  return d
}

/**
 * What the server answers the task's read of `jobId` on the host whose process manager is `d`: the
 * real read (src/core/hosts/host-exec-jobs.ts readHostJob), its link to that host handing each
 * exec.* command to `d` and framing the answer as its daemon does (execFrame).
 */
async function serverRead(host: string, d: CoreProc, jobId: string): Promise<unknown> {
  serverSide.hosts[host] = {}
  serverSide.managers.set(host, d)
  return readHostJob({ host, job_id: jobId }, 'kill-fuzz-session').catch((err: unknown) => err)
}

/** The orders a read of a run that never started and its call sent again at once are answered in: a seed's is its own, by its number. */
const BOTH_ORDERS = ['the read answered while the send is on its way', 'the read answered after the send', 'answered in the machine\'s order'] as const

/**
 * The next `cmd` about `jobId` that goes to `host` is answered by its process manager as ever, and
 * the answer waits at the link: `came` settles once it was given, `release()` lets it through, and
 * `drop()` takes the hold away when no such command went.
 */
function holdAnswer(host: string, cmd: string, jobId: string): { came: Promise<void>; release: () => void; drop: () => void } {
  let tellCame = () => {}
  const came = new Promise<void>((r) => { tellCame = r })
  let release = () => {}
  const released = new Promise<void>((r) => { release = r })
  const hold = { host, cmd, jobId, tellCame, released }
  serverSide.holds.push(hold)
  return { came, release, drop: () => { const i = serverSide.holds.indexOf(hold); if (i !== -1) serverSide.holds.splice(i, 1) } }
}

/**
 * 9. The task reads `jobId`, a run that never started on the host whose process manager is `d`, and
 * sends its call again at once: the server's real read and host_exec, in `order`. The call's
 * command says it ran (one line per run in `counter`) and ends at once.
 */
async function readAndSentAgainAtOnce(why: string, host: string, d: CoreProc, jobId: string, counter: string, order: (typeof BOTH_ORDERS)[number]): Promise<void> {
  serverSide.hosts[host] = {}
  serverSide.managers.set(host, d)
  const send = (): Promise<unknown> => execOnHost({ host, command: `echo run >> '${counter}'; echo again`, job_id: jobId, background: true } as never, 'kill-fuzz-session').catch((err: unknown) => err)
  const kept = async () => ({ place: running.get(jobId)?.taskId, run: startedRun(jobId)?.taskId, id: (await sentIdOf(jobId))?.taskId })
  const said = (v: unknown): string => (v instanceof Error ? `${v.constructor.name}: ${v.message}` : JSON.stringify(v))

  const readAnswer = order === BOTH_ORDERS[2] ? null : holdAnswer(host, 'exec.read', jobId)
  const reading = readHostJob({ host, job_id: jobId }, 'kill-fuzz-session').catch((err: unknown) => err)
  // The host answered the read (never started, as the id is), and that answer is on its way back.
  if (readAnswer) await readAnswer.came
  const runAnswer = order === BOTH_ORDERS[0] ? holdAnswer(host, 'exec.run', jobId) : null
  const sending = send()
  // The run is on the host before the read's answer gets back: started there, its own answer on its way; or answered.
  let onItsWay = false
  if (runAnswer) onItsWay = await Promise.race([runAnswer.came.then(() => true), sending.then(() => false)])
  else if (readAnswer) await sending
  readAnswer?.release()
  const read = await reading
  const never = read instanceof HostExecError && read.code === 'unknown_job' && typeof read.data.neverStarted === 'string'
  if (readAnswer) expect(never, `${why}\n${jobId}, read and sent again at once (${order}): the read, asked first, answered ${said(read)}`).toBe(true)
  if (onItsWay) {
    // The read's answer got back while the send's own was on its way: what the send wrote down before it went is still there.
    expect({ ...(await kept()), run: undefined }, `${why}\n${jobId}, read and sent again at once (${order}): what Walnut holds of the run that call started, once the read was answered never started`).toEqual({ place: TASK, run: undefined, id: TASK })
  }
  runAnswer?.release()
  runAnswer?.drop()
  const sentAgain = await sending
  expect(sentAgain instanceof Error ? said(sentAgain) : sentAgain, `${why}\n${jobId}, read and sent again at once (${order}): the call`).toMatchObject({ jobId })
  if (never) {
    // A read answered that it never started took nothing of the run that goes.
    expect(await kept(), `${why}\n${jobId}, read and sent again at once (${order}): what Walnut holds of the run that call started, after a read answered never started`).toEqual({ place: TASK, run: TASK, id: TASK })
  } else {
    // Only where the machine set the order: the read was answered with the run the call started.
    expect(read instanceof Error ? said(read) : read, `${why}\n${jobId}, read and sent again at once (${order}): the read`).toMatchObject({ jobId })
    expect((await kept()).id, `${why}\n${jobId}, read and sent again at once (${order}): its id on disk`).toBe(TASK)
  }
  // It ran, once; and the same id once more is that run.
  await vi.waitFor(() => expect(fs.existsSync(counter) ? fs.readFileSync(counter, 'utf8') : '', `${why}\n${jobId}, sent again: its runs`).toBe('run\n'), { timeout: 20_000, interval: 20 })
  const once = await send()
  expect(once instanceof Error ? said(once) : once, `${why}\n${jobId}, sent once more`).toMatchObject({ jobId, sameJob: true })
  // Ended and read by its task: its place is free again.
  await vi.waitFor(async () => {
    const v = await readHostJob({ host, job_id: jobId, wait_ms: 2_000 }, 'kill-fuzz-session')
    expect(v.running, `${why}\n${jobId}, sent again, still reads running: ${JSON.stringify(v)}`).toBe(false)
  }, { timeout: 40_000, interval: 100 })
  expect(fs.readFileSync(counter, 'utf8'), `${why}\n${jobId}, sent again and once more: its runs`).toBe('run\n')
  expect(running.has(jobId), `${why}\n${jobId} ended and was read: its place`).toBe(false)
}

/** What a seed's line in HOST_EXEC_FUZZ_LOG says beside its plan: how the first process manager went, and the windows it landed in. */
interface Told { went: string; landed: string[] }

async function oneSeed(seed: number, out: Told): Promise<void> {
  const plan = planOf(seed)
  const why = told(plan)
  const stateDir = path.join(root, `s${seed}`)
  const scripts = path.join(stateDir, 'host-script')
  const counter = (o: Op) => path.join(root, `s${seed}-${o.id}.runs`)
  const started = new Map<Op, { acknowledged: boolean; stopAsked?: boolean; stopAnswered?: boolean; stopAcknowledged?: boolean; ended?: View; result?: Result; answer?: Promise<Result | undefined>; twin?: Promise<Result | undefined>; refused?: Error; unstarted?: { wrapperRan: boolean; scriptRan: boolean } }>()
  // The wrappers each process manager starts, written down by it as it starts them.
  const spawnedByA = path.join(root, `s${seed}.a.spawned`)
  const spawnedByB = path.join(root, `s${seed}.b.spawned`)
  const spawnedByT = path.join(root, `s${seed}.t.spawned`)
  /** The wrapper the first process manager started for a script (its folder's exit file) or a detached run (its log's). */
  const wrapperOf = (id: string) => wrappersIn(spawnedByA).find((w) => w.exitFile.endsWith(`${path.sep}${id}${path.sep}exit`) || path.basename(w.exitFile).startsWith(`${id}.`))

  // The first process manager: the plan's steps, until it is killed. With a twin, a second one is alive beside it from the start.
  const a = await processManager(stateDir, spawnedByA, { dieAt: 'point' in plan.kill ? `${plan.kill.point}:${plan.kill.nth}` : undefined, fault: plan.fault, clockStep: plan.clock })
  const t = plan.twin ? await processManager(stateDir, spawnedByT) : undefined
  const gone = () => a.proc.exitCode !== null || a.proc.signalCode !== null
  const endedOnA = async (o: Op): Promise<void> => {
    const v = await asked(a.ask<View>('read', { jobId: o.id, taskId: TASK, wait: 20_000 }))
    if (v && !v.running) started.get(o)!.ended = v
  }
  // end-line-answered: the run whose end line is held back is read once more, with no wait, and the
  // first one is killed on that answer. An end it answered there is one the second must read the same.
  let heldRead: Promise<void> = Promise.resolve()
  void a.held.then((jobId) => {
    heldRead = (async () => {
      const o = plan.ops.find((x) => x.id === jobId)
      const v = await asked(a.ask<View>('read', { jobId, taskId: TASK }))
      if (o && v && !v.running) started.get(o)!.ended = v
      if (!gone()) { out.went = 'was killed at its point, once it had answered a read of the run whose end line it held'; await a.kill() }
    })()
  })
  for (const [step, o] of plan.ops.entries()) {
    if (gone()) break
    const s: NonNullable<ReturnType<typeof started.get>> = { acknowledged: false }
    started.set(o, s)
    if (o.kind === 'script') {
      s.answer = asked(a.ask<Result>('script', scriptReq(o, counter(o)))).then((r) => {
        if (r) { s.acknowledged = true; s.result = r }
        // Answered as not started, its process manager alive: what its wrapper and its script are doing at that moment.
        const w = wrapperOf(o.id)
        if (r && NOT_STARTED.test(r.stderr)) s.unstarted = { wrapperRan: w ? wrapperRuns(w) : false, scriptRan: fs.existsSync(counter(o)) }
        return r
      }, (err: Error) => { s.refused = err; return undefined })
      // 8. The same script, asked of the second process manager alive beside the first, at the same moment.
      if (t && plan.twin === o.id) s.twin = asked(t.ask<Result>('script', scriptReq(o, counter(o)))).catch((err: Error) => { s.refused = err; return undefined })
      if (o.settle) await s.answer
    } else {
      s.acknowledged = (await asked(a.ask('run', runReq(o, counter(o)))).catch((err: Error) => { s.refused = err; return undefined })) !== undefined
      // The stop's own answer says whether it took (`killed`): a run that had ended by then is not stopped.
      if (s.acknowledged && (o.kind === 'stopped' || o.kind === 'detached-stopped')) {
        s.stopAsked = true
        const stopped = await asked(a.ask<View>('kill', { jobId: o.id, taskId: TASK }))
        s.stopAnswered = stopped !== undefined
        s.stopAcknowledged = stopped?.killed === true
      }
      if (s.acknowledged && o.settle) await endedOnA(o)
    }
    if ('afterStep' in plan.kill && plan.kill.afterStep === step && !gone()) { out.went = `was killed after step ${step}`; await a.kill() }
  }
  // A point not reached yet has its chance while what is in flight comes to its end; then, still there, it is killed idle.
  if (!gone()) {
    await Promise.race([a.exited, Promise.all([...started].flatMap(([o, s]) => (o.kind === 'script' ? [s.answer, s.twin] : [s.acknowledged && !s.ended ? endedOnA(o) : undefined])))])
    if (!gone()) { out.went = 'was killed idle (its point never came)'; await a.kill() }
  }
  await a.exited
  await heldRead
  // A seed of a window dies in it: killed with its work over, its window was not tested.
  const window = windowOf(plan)
  const mayNot = pointMayNotCome(plan)
  if (window && !mayNot) expect(out.went, `${why}\na seed of the ${window} window must die there, and its process manager ${out.went}: the write that point stands for is no longer made, or the helper process no longer sees it`).toBe('died at its point')
  if (window && mayNot && out.went !== 'died at its point') out.went += ` (its plan allows it: ${mayNot})`
  // What the first one left in the audit: the second one appends to it from here on.
  const atKill: Line[] = (() => {
    try { return fs.readFileSync(path.join(stateDir, 'host-exec-audit.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as Line) } catch { return [] }
  })()
  // A run's end line; never the line of a start that failed (only its error: no run is read from it).
  const endLineOf = (id: string): Line | undefined => atKill.find((l) => l.jobId === id && l.event === 'end' && 'ms' in l)
  const stopLineOf = (id: string): Line | undefined => atKill.find((l) => l.jobId === id && l.event === 'stopping' && l.why === 'asked')

  // 4. At the moment of the kill: every run folder in its place names its run and its wrapper's pid in a whole meta.json, and has a whole result.json when it has one.
  const untold = new Set<string>()
  const folders = fs.existsSync(scripts) ? fs.readdirSync(scripts).filter((n) => /^hs-[A-Za-z0-9_-]+$/.test(n)) : []
  for (const id of folders) {
    const read = (name: string): unknown => JSON.parse(fs.readFileSync(path.join(scripts, id, name), 'utf8'))
    expect(() => read('meta.json'), `${why}\nthe meta.json of ${id} is not whole`).not.toThrow()
    const meta = read('meta.json') as Record<string, unknown>
    expect(meta, `${why}\nthe meta.json of ${id}, a folder in its place`).toMatchObject({ scriptId: id, pid: expect.any(Number), startedAt: expect.any(Number), timeoutMs: expect.any(Number) })
    expect([a.pid, t?.pid], `${why}\nthe meta.json of ${id} names a process manager of this seed`).toContain(meta.daemonPid)
    const ended = fs.existsSync(path.join(scripts, id, 'result.json'))
    if (ended) expect(() => read('result.json'), `${why}\nthe result.json of ${id} is not whole`).not.toThrow()
    // In its place with no result, and it has not run: it was not told to go when its process manager was killed.
    else if (!fs.existsSync(path.join(root, `s${seed}-${id}.runs`))) untold.add(id)
  }
  const spawnedAtKill = new Set(atKill.filter((l) => l.event === 'spawned').map((l) => String(l.jobId)))
  // The registry entries at the kill: a run is told to go on its entry too (whichever record is written first).
  const listedAtKill = new Set((() => { try { return fs.readdirSync(path.join(stateDir, 'detached')) } catch { return [] } })().flatMap((n) => /^host-exec-(.+)\.run$/.exec(n)?.[1] ?? []))

  // 7. A script with nothing in its place at the kill was not told to go: its wrapper, if it was
  // started at all, ends by itself, and nothing of the script ran. (The twin's script may be the
  // other process manager's to put in place meanwhile.)
  for (const [o] of started) {
    if (o.kind !== 'script' || folders.includes(o.id) || plan.twin === o.id) continue
    out.landed.push(`${o.id}: killed before its folder was in its place`)
    const w = wrapperOf(o.id)
    if (w) await vi.waitFor(() => expect(wrapperRuns(w), `${why}\nthe wrapper of ${o.id} (pid ${w.pid}) still runs: it was not told to go, and its process manager is gone`).toBe(false), { timeout: 20_000, interval: 20 })
    expect(fs.existsSync(counter(o)), `${why}\n${o.id} ran, though nothing of it was in its place when its process manager was killed`).toBe(false)
  }
  // 7. A script answered as not started while its process manager lived: its wrapper was gone by then, and nothing of it ran.
  for (const [o, s] of started) {
    if (plan.fault?.id === o.id && s.result) expect(s.result, `${why}\n${o.id}: the write of its pid ${plan.fault.kind === 'pid-write-fails' ? 'failed' : 'never came back'}, and it was answered as if it ran`).toMatchObject({ code: null, stdout: '', stderr: expect.stringMatching(NOT_STARTED) })
    if (s.unstarted) expect(s.unstarted, `${why}\n${o.id} was answered as not started`).toEqual({ wrapperRan: false, scriptRan: false })
    // A detached run's start is refused only when neither record of its pid was made: nothing ran.
    if (o.kind !== 'script' && s.refused) {
      expect(plan.fault?.kind === 'record-hangs' && plan.fault.id === o.id, `${why}\n${o.id} was refused by the first process manager: ${s.refused.message}`).toBe(true)
      expect(s.refused.message, `${why}\n${o.id}, neither record of its pid made`).toMatch(NOT_ON_RECORD)
    }
  }

  // The second process manager, on what the first left.
  const b = await processManager(stateDir, spawnedByB, { clockOffset: plan.clock?.ms })
  const endedOnB = (id: string): Promise<View> => vi.waitFor(async () => {
    const v = await b.ask<View>('read', { jobId: id, taskId: TASK, wait: 2_000 })
    expect(v.running, `${why}\n${id} still reads running on the second process manager: ${JSON.stringify(v)}`).toBe(false)
    return v
  }, { timeout: 40_000, interval: 100 })

  for (const [o, s] of started) {
    if (o.kind === 'script') {
      expect(s.refused, `${why}\n${o.id} was refused by the first process manager`).toBeUndefined()
      // 3. The same run, whole and run once; never EEXIST.
      const again = await b.ask<Result>('script', scriptReq(o, counter(o))).catch((err: Error) => err)
      expect(again, `${why}\n${o.id} asked again of the second process manager`).not.toBeInstanceOf(Error)
      const result = again as Result
      const ran = fs.existsSync(counter(o)) ? fs.readFileSync(counter(o), 'utf8') : ''
      if (ran === '') {
        // It ran nowhere: only a script in its place whose wrapper the first one was killed before telling to go
        // (the twin's script may have been put in place and left so after the look at the kill).
        expect(untold.has(o.id) || plan.twin === o.id, `${why}\n${o.id} never ran, and the second process manager answered ${JSON.stringify(result)}`).toBe(true)
        if (plan.twin === o.id) expect([NEVER_STARTED, NO_WORD_LEFT], `${why}\n${o.id}, in its place and never told to go: the answer is that it never started`).toContainEqual(result)
        else expect(result, `${why}\n${o.id}, in its place and never told to go: the answer is that it was not started`).toEqual(NEVER_STARTED)
        out.landed.push(`${o.id}: killed once its folder was in its place and before it was told to go`)
      } else {
        expect({ code: result.code, stdout: result.stdout.trim().split('\n'), timedOut: result.timedOut }, `${why}\n${o.id} asked again: ${JSON.stringify(result)}`).toEqual({ code: o.code, stdout: printed(o), timedOut: false })
        expect(ran, `${why}\n${o.id} ran`).toBe('run\n')
        // 7. Told to go only once on record: its folder is in its place, naming its wrapper's pid.
        expect(JSON.parse(fs.readFileSync(path.join(scripts, o.id, 'meta.json'), 'utf8')), `${why}\n${o.id} ran: its folder in its place`).toMatchObject({ scriptId: o.id, pid: expect.any(Number) })
      }
      // 8. What the process manager beside the first answered of it is the same run.
      const beside = await s.twin
      if (beside && !NOT_STARTED.test(beside.stderr)) expect(result, `${why}\n${o.id}: the answer of the process manager beside the first`).toEqual(beside)
      // What the first one answered of it, unless that was that it had not started it.
      if (s.result && !NOT_STARTED.test(s.result.stderr)) expect(result, `${why}\n${o.id}: the first process manager's answer`).toEqual(s.result)
      expect(await b.ask('script', scriptReq(o, counter(o))), `${why}\n${o.id} asked once more`).toEqual(result)
      continue
    }
    const detached = o.kind === 'detached' || o.kind === 'detached-stopped'
    // 7. Whether a detached run ran is read from the run: once its command wrote its line, or its wrapper is gone without one.
    const w = detached ? wrapperOf(o.id) : undefined
    if (w) await vi.waitFor(() => expect(fs.existsSync(counter(o)) || !wrapperRuns(w), `${why}\nthe wrapper of ${o.id} (pid ${w.pid}) runs and its command has not started`).toBe(true), { timeout: 20_000, interval: 20 })
    const ran = detached && fs.existsSync(counter(o))
    if (ran) expect(spawnedAtKill.has(o.id) || listedAtKill.has(o.id), `${why}\n${o.id} ran, and neither its \`spawned\` line nor its registry entry (its pid) was on disk when its process manager was killed`).toBe(true)
    if (s.stopAsked && !s.stopAnswered) out.landed.push(`${o.id}: a host_exec_stop asked and not answered at the kill`)
    // 6. A stop the first one answered `killed` of a detached run was on disk before that answer.
    if (detached && s.stopAcknowledged) expect(stopLineOf(o.id), `${why}\n${o.id}: its host_exec_stop was answered killed, and no \`stopping\` line of it is in the audit at the kill`).toBeDefined()
    if (s.ended) {
      if (s.stopAcknowledged) expect(s.ended, `${why}\n${o.id}: its host_exec_stop was answered killed`).toMatchObject({ killed: true })
      // 1. Answered as ended by the first: the same from the second, field for field.
      expect(await b.ask('read', { jobId: o.id, taskId: TASK }), `${why}\n${o.id}: the second process manager's answer against the first's`).toEqual(s.ended)
      continue
    }
    const line = endLineOf(o.id)
    if (!s.acknowledged && !line && detached && !ran) {
      // 7. Its start was never answered and it never ran (it was not told to go): its wrapper, if one
      // was started, is gone, having said so, and the second answers that the run never started
      // and may be run again. With no wrapper (killed before its spawn) it reads ended with its
      // process manager, or is not known.
      if (w) await vi.waitFor(() => expect(wrapperRuns(w), `${why}\nthe wrapper of ${o.id} (pid ${w.pid}) still runs: it was not told to go`).toBe(false), { timeout: 20_000, interval: 20 })
      const read = await b.ask<View>('read', { jobId: o.id, taskId: TASK, wait: 5_000 }).then((v) => ({ v }), (err: Error & { data?: { neverStarted?: unknown } }) => ({ err }))
      if ('v' in read) {
        // Only a wrapper that could not say it ended at its gate reads so: one its own process
        // manager refused and ended there (neither record of its pid made), killed before that
        // refusal's end line was written.
        if (w) expect(plan.fault?.kind === 'record-hangs' && plan.fault.id === o.id, `${why}\n${o.id} was started and never told to go, and the second reads ${JSON.stringify(read.v)}, not that it never started`).toBe(true)
        expect(read.v, `${why}\n${o.id}, never told to go`).toMatchObject({ running: false, exitCode: null })
        expect(read.v.daemonEnded === true || read.v.signal === 'SIGKILL', `${why}\n${o.id}, never told to go, reads ${JSON.stringify(read.v)}`).toBe(true)
      } else if (w) {
        expect(read.err.message, `${why}\n${o.id}, started and never told to go`).toMatch(RUN_NEVER_STARTED)
        // Why is a field of the answer too: the server reads the fact there, never in the words.
        const reason = read.err.data?.neverStarted
        expect(typeof reason === 'string' && reason !== '' && read.err.message.includes(`(${reason})`), `${why}\n${o.id}, started and never told to go: the reason as a field of the answer, ${JSON.stringify(read.err.data)}, against its words, ${read.err.message}`).toBe(true)
        // And the server's read of it for the task says that fact as it was given, that nothing ran, and that it may be run again.
        const host = `fuzz-s${seed}`
        const said = await serverRead(host, b, o.id)
        expect(said, `${why}\n${o.id}: the server's read of a run that never started answered ${JSON.stringify(said)}`).toBeInstanceOf(HostExecError)
        const refusal = said as HostExecError
        expect({ status: refusal.status, code: refusal.code, data: refusal.data, message: refusal.message }, `${why}\n${o.id}: the server's read of a run that never started`)
          .toEqual({ status: 404, code: 'unknown_job', data: { neverStarted: reason, jobId: o.id, final: true }, message: serverSaysNeverStarted(o.id, host, reason as string) })
      }
      expect(fs.existsSync(counter(o)), `${why}\n${o.id} ran, though it was never told to go`).toBe(false)
      if (w) out.landed.push(`${o.id}: a detached run killed before it was told to go`)
      // 9. Answered as never started: its task reads it and sends its call again at once.
      if (w && 'err' in read) {
        const order = BOTH_ORDERS[seed % BOTH_ORDERS.length]!
        await readAndSentAgainAtOnce(why, `fuzz-s${seed}`, b, o.id, counter(o), order)
        out.landed.push(`${o.id}: read and sent again at once (${order})`)
      }
      continue
    }
    if (!s.acknowledged && !line && !detached) {
      // Its start was never answered: it may not be on record, or never have been started. Whatever is said of it, it is not an end nobody saw.
      const v = await b.ask<View>('read', { jobId: o.id, taskId: TASK }).catch(() => null)
      if (v && !v.running) expect(v, `${why}\n${o.id}, never answered as started`).toMatchObject({ daemonEnded: true })
      continue
    }
    // 2. Never answered as ended by the first.
    if (line) {
      const v = await endedOnB(o.id)
      expect(v.daemonEnded, `${why}\n${o.id} has its end line and reads as ended with its process manager: ${JSON.stringify(v)}`).toBeUndefined()
      expect({ exitCode: v.exitCode, timedOut: v.timedOut, killed: v.killed }, `${why}\n${o.id} against its end line ${JSON.stringify(line)}`).toEqual({ exitCode: line.exitCode ?? null, timedOut: line.timedOut ?? false, killed: line.killed ?? false })
      if (s.stopAcknowledged) expect(v, `${why}\n${o.id}: its host_exec_stop was answered killed`).toMatchObject({ killed: true })
    } else if (!detached) {
      expect(await b.ask('read', { jobId: o.id, taskId: TASK }), `${why}\n${o.id}, with pipes and no end line`).toMatchObject({ running: false, daemonEnded: true })
    } else {
      // Detached, and nothing of its end in the audit: it went on without the first, and the second reads its real end.
      const v = await endedOnB(o.id)
      expect(v.daemonEnded, `${why}\n${o.id} ran detached and reads as ended with its process manager: ${JSON.stringify(v)}`).toBeUndefined()
      if (o.kind === 'detached') expect(v, `${why}\n${o.id}`).toMatchObject({ exitCode: o.code, timedOut: false, killed: false })
      // 6. A stop the first one answered: the next one knows why the run was signalled by its `stopping` line.
      else if (s.stopAcknowledged) expect(v, `${why}\n${o.id}, stopped by host_exec_stop before the kill`).toMatchObject({ killed: true })
    }
  }

  // 5. The temp folders the killed one left beside the runs are gone once the second one looked.
  await vi.waitFor(() => {
    const left = fs.existsSync(scripts) ? fs.readdirSync(scripts).filter((n) => n.endsWith('.t')) : []
    expect(left, `${why}\ntemp folders left in ${scripts}`).toEqual([])
  }, { timeout: 20_000, interval: 50 })
  // 7. Every wrapper either process manager started is gone: every run came to its end, and none waits to be told.
  await vi.waitFor(() => {
    const left = [...wrappersIn(spawnedByA), ...wrappersIn(spawnedByB), ...wrappersIn(spawnedByT)].filter(wrapperRuns)
    expect(left, `${why}\nwrappers still running at the end of the seed`).toEqual([])
  }, { timeout: 40_000, interval: 100 })
  await b.kill()
  await t?.kill()
}

describe('random runs and scripts on a process manager killed at a random moment, read back by the next one', { retry: 0 }, () => {
  for (const seed of SEEDS) {
    // Each seed has its own state dir and processes: a few run at once (vitest's maxConcurrency).
    it.concurrent(`seed ${seed}: ${told(planOf(seed)).replace(/^seed \d+ \([^)]*\): /, '')}`, async () => {
      const said = told(planOf(seed))
      const out: Told = { went: 'died at its point', landed: [] }
      let red = false
      // Whatever fails names its seed and plan.
      try { await oneSeed(seed, out) } catch (err) {
        red = true
        if (err instanceof Error && !err.message.includes(said)) err.message = `${said}\n${err.message}`
        throw err
      } finally {
        if (process.env.HOST_EXEC_FUZZ_LOG) fs.appendFileSync(process.env.HOST_EXEC_FUZZ_LOG, `${red ? 'RED' : 'green'} ${said}: the first process manager ${out.went}${out.landed.length ? `; landed: ${out.landed.join('; ')}` : ''}\n`)
      }
    }, 180_000)
  }

  it('the default seeds hold every window five times, and each with a broken write, a stepped clock and a second process manager', () => {
    const counts = planCounts(DEFAULT_COUNT)
    console.log(`[host-exec-kill-fuzz] seeds 1 to ${DEFAULT_COUNT}: ${JSON.stringify(counts)}`)
    for (const point of WINDOW_POINTS) expect(counts.moments[point], `seeds killed at ${point}`).toBe(DEFAULT_COUNT / 8)
    expect(counts.moments['between steps']).toBe(DEFAULT_COUNT / 8)
    expect(Object.values(counts.faults).reduce((a, b) => a + b, 0)).toBe(DEFAULT_COUNT / 5)
    expect({ clock: counts.clock, twin: counts.twin }).toEqual({ clock: DEFAULT_COUNT / 5, twin: DEFAULT_COUNT / 5 })
    // Over a few hundred, so a change of the generator that loses one is seen: every kind of run, every point, every fault.
    const plans = Array.from({ length: 400 }, (_, i) => planOf(i + 1))
    expect([...new Set(plans.flatMap((p) => p.ops.map((o) => o.kind)))].sort()).toEqual([...KINDS].sort())
    expect([...new Set(plans.map((p) => ('point' in p.kill ? p.kill.point : 'between steps')))].sort()).toEqual([...WINDOW_POINTS, ...OTHER_POINTS, 'between steps'].sort())
    expect([...new Set(plans.flatMap((p) => (p.fault ? [p.fault.kind] : [])))].sort()).toEqual([...FAULTS].sort())
  })
})
