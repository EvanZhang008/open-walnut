/**
 * The daemon runtime's trigger checks and detached host_exec runs start their children off the
 * server's event loop (daemon-child-spawn.ts "Off the event loop", spawn-pool.ts).
 *
 * Why: a child start holds the thread that makes it until the child has exec'd. 2026-12-15, one
 * Linux host's server (Bun 1.4.4, kernel 5.10, open-file limit 65535): its loop thread made 59,068
 * starts in 19 h and was held 4,339 s by them (trigger checks about 2,770 s, the host_exec wrapper
 * 1,528 s), 35 to 1,107 ms a start, because the child looks at every possible descriptor before it
 * exec's. Held here, with the runtime's own wiring (a real pool, umask 077, createDaemonChildSpawn):
 *   - the loop thread starts none of these children (blocking-calls.ts counts every start made on
 *     it); a host_exec run with pipes stays on it, and outlives a close of the pool;
 *   - what the caller sees stays node's: output, exit code, stdin, env, cwd, a start that fails
 *     (ENOENT, EACCES: 'error' then 'close' with the negative errno, never 'exit', and nothing
 *     before spawn() returns), a timeout from the child's start that ends the whole group, a kill
 *     before the start (nothing runs), a kill just after it (the group is signalled);
 *   - a burst of due checks waits for its starts a few at a time, none of them counted as a check
 *     error for its wait, and a host_exec start waits behind only a few of them;
 *   - a pool that cannot be used (tripped, or its thread cannot start) starts on this thread, as
 *     before, says so once, and is trusted again after POOL_TRIPPED_MS;
 *   - a pool that closes, or whose thread ends, leaves none of its streamed children running, also
 *     one its thread started and this side never heard of; a child let go (unref'd) runs on;
 *   - a host_exec run is never seen without its pid, its audit keeps start, spawned, end, its log's
 *     descriptor is closed once it started, and a rollback that ends the runs while one starts ends
 *     that one too, before a drain stops waiting.
 *
 * MACHINE SAFETY: temp dirs only; the children are /bin/sh builtins, sleep, touch and cat. A child
 * this file signals by pid is one it started itself (its pid read from a file it wrote).
 */
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as cp from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createDaemonChildSpawn, offLoopStart, type OffLoopChild } from '../../src/providers/daemon-child-spawn.js'
import { createSpawnPool, POOL_DEATHS_TO_TRIP, POOL_KILL_ACK_MS, POOL_KILL_GRACE_MS, POOL_OVERDUE_TO_TRIP, POOL_START_STALL_MS, POOL_TRIPPED_MS, type SpawnPool, type SpawnPoolOptions } from '../../src/providers/spawn-pool.js'
import * as triggerCheck from '../../src/providers/trigger-check-core.js'
import * as triggerEnvelope from '../../src/providers/trigger-envelope-core.js'
import * as triggerClock from '../../src/providers/trigger-clock-core.js'
import * as clockSchedule from '../../src/providers/clock-schedule-core.js'
import { createWalnutScope } from '../../src/providers/walnut-scope-core.js'
import { createDaemonTriggerStore, type TriggerSocket } from '../../src/providers/daemon-trigger-store.js'
import { createDaemonTriggerRuns, TRIGGER_CHECK_OVERDUE_TO_REPORT, TRIGGER_CHECK_STARTS_WAITING_MAX } from '../../src/providers/daemon-trigger-runs.js'
import type { HostTriggerJudge } from '../../src/providers/daemon-module-deps.js'
import { createHostExec, type HostExecDeps } from '../../src/providers/host-exec-core.js'
import { _resetBlockingCallsForTesting, installBlockingCallTiming, takeChildStarts } from '../../src/core/blocking-calls.js'
import { guardedPath } from '../setup/exec-guard.js'
import { longestLoopHold } from '../helpers/loop-sqlite-verdict.js'
import { eventually, processRuns, watchTimers } from '../helpers/wall-clock-cures.js'

const { runCheckProcess } = triggerCheck
const isBun = !!process.versions.bun

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-spawn-off-loop-')))
const home = path.join(root, 'home')
fs.mkdirSync(home, { recursive: true })
const ENV = { PATH: guardedPath([], '/usr/bin:/bin'), HOME: home, OFF_LOOP_MARK: 'runtime' }

afterAll(() => { if (root.includes('walnut-spawn-off-loop-')) fs.rmSync(root, { recursive: true, force: true }) })

const pools: SpawnPool[] = []
const reports: Array<{ code?: unknown; message: string }> = []
/**
 * A process's start, which tells it from a later one under the same pid: /proc's starttime (Linux),
 * else ps's lstart (macOS, to the second). Null for one that ended (a zombie too) or cannot be read.
 */
function startOf(pid: number): string | null {
  try {
    const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8')
    const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ')
    return fields[0] === 'Z' || fields[0] === 'X' ? null : `proc ${fields[19]}`
  } catch {
    if (fs.existsSync('/proc/self/stat')) return null
  }
  try {
    const out = cp.execFileSync('ps', ['-o', 'lstart=', '-p', String(pid)], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
    return out ? `ps ${out}` : null
  } catch { return null }
}
/**
 * This file's own children (their pid read from a file they wrote, or from the audit), each with its
 * start: one still running at the test's end is ended, only while that start still matches (its pid
 * may be another process's by then); `group`: its whole group, which it still leads.
 */
const ours = new Map<number, { start: string; group: boolean }>()
function own(pid: number, group = false): void {
  if (!(pid > 1)) return
  const start = startOf(pid)
  if (start !== null) ours.set(pid, { start, group })
}
afterEach(() => {
  for (const p of pools.splice(0)) p.close()
  reports.length = 0
  vi.restoreAllMocks()
  for (const [pid, o] of ours) {
    if (startOf(pid) !== o.start) continue
    try { process.kill(o.group ? -pid : pid, 'SIGKILL') } catch { /* gone */ }
  }
  ours.clear()
})

/** The runtime's own wiring (daemon-standalone.ts): a pool with umask 077, and the child functions over it. */
function runtime(pool: SpawnPool | null = makePool()) {
  return createDaemonChildSpawn({
    spawn: cp.spawn, execFile: cp.execFile, execFileSync: cp.execFileSync, execSync: cp.execSync,
    umask: (mask?: number) => (mask === undefined ? process.umask() : process.umask(mask)),
    ...(pool ? { pool } : {}),
  }, { env: ENV, cwd: () => undefined, umask: 0o077 })
}
function makePool(extra: Partial<SpawnPoolOptions> = {}): SpawnPool {
  const p = createSpawnPool({ umask: 0o077, onError: (err) => reports.push(err as { code?: unknown; message: string }), ...extra })
  pools.push(p)
  return p
}

/** Starts this thread made meanwhile, by command (blocking-calls.ts' tally of ChildProcess.prototype.spawn). */
async function startsOnThisThread<T>(fn: () => Promise<T>): Promise<{ result: T; starts: number; commands: string[]; holdMs: number }> {
  installBlockingCallTiming()
  takeChildStarts()
  try {
    const { result, holdMs } = await longestLoopHold(fn)
    const tally = takeChildStarts()
    return { result, starts: tally.reduce((a, r) => a + r.n, 0), commands: tally.map((r) => `${r.command} x${r.n}`), holdMs }
  } finally { _resetBlockingCallsForTesting() }
}

/**
 * Holds this thread, without one turn of its loop, until `file` exists: what the pool's thread
 * posts meanwhile (its 'spawn') is not read before the caller's next step.
 */
const written = (file: string) => fs.existsSync(file) && fs.readFileSync(file, 'utf8').trim() !== ''
function holdUntil(file: string): void {
  const cell = new Int32Array(new SharedArrayBuffer(4))
  const until = Date.now() + 20_000
  while (!written(file) && Date.now() < until) Atomics.wait(cell, 0, 0, 10)
  expect(written(file), `${file} was not written`).toBe(true)
}
/** The pid a child of this file wrote to `file` (it is ended at the test's end if it still runs). */
function pidIn(file: string): number {
  const pid = Number(fs.readFileSync(file, 'utf8').trim().split('\n')[0])
  expect(pid).toBeGreaterThan(1)
  own(pid)
  return pid
}

const check = (run: string, extra: Record<string, unknown> = {}) => ({ run, timeoutSeconds: 30, ...extra })

/** As daemon-standalone.ts makes it: the runtime's spawn, and its child functions for the helpers (ps). */
function hostExec(rt: ReturnType<typeof runtime>, stateDir: string, extra: Partial<HostExecDeps> = {}) {
  return createHostExec({
    spawn: (cmd, args, opts) => rt.spawn(cmd, args, opts),
    killGroup: (pid, signal) => { if (pid > 1) process.kill(-pid, signal) },
    shell: '/bin/sh', home, taskDirRoot: path.join(root, 'tasks'), stateDir, env: ENV, promptProbe: null,
    childProcess: { ...rt, env: ENV }, ...extra,
  })
}
type AuditLine = { jobId?: string; event?: string; pid?: number; error?: string }
const linesOf = (stateDir: string, jobId: string): AuditLine[] => {
  try {
    return fs.readFileSync(path.join(stateDir, 'host-exec-audit.jsonl'), 'utf8').split('\n').filter(Boolean)
      .map((l) => JSON.parse(l) as AuditLine).filter((l) => l.jobId === jobId)
  } catch { return [] }
}
const auditOf = (stateDir: string, jobId: string): string[] => linesOf(stateDir, jobId).map((l) => String(l.event))
/** This process's descriptors open on `file` (Linux: /proc/self/fd). */
const descriptorsOn = (file: string): string[] => {
  try {
    return fs.readdirSync('/proc/self/fd').filter((fd) => { try { return fs.readlinkSync(`/proc/self/fd/${fd}`) === file } catch { return false } })
  } catch { return [] }
}

/** The trigger clock's own modules (daemon-trigger-store.ts, daemon-trigger-runs.ts) over the runtime's spawn, its tick by hand. */
function triggerRig(childUse: { spawn: typeof cp.spawn; env: NodeJS.ProcessEnv }, logs: Array<[string, string, Record<string, unknown>?]> = [], lineRefused?: unknown) {
  const judge = { ...triggerCheck, ...triggerEnvelope, ...triggerClock, ...clockSchedule } as unknown as HostTriggerJudge
  const HOME = '/fixture/walnut-home'
  const dir = fs.mkdtempSync(path.join(root, 'triggers-'))
  const ws: TriggerSocket = { data: { triggerScope: HOME } }
  const store = createDaemonTriggerStore<TriggerSocket>({
    judge,
    daemonEnv: { WALNUT_TRIGGER_STATE_DIR: path.join(dir, 'state') } as never,
    DAEMON_DIR: dir, HOME_DIR: dir, SERVICE_MODE: false, DAEMON_STATE_DIR: undefined, IS_PROD_DAEMON_DIR: false,
    walnutScope: createWalnutScope({ path, keyOf: (h) => Buffer.from(h).toString('hex').slice(0, 16) }),
    gatewayClientHomes: new WeakMap(), wsClients: new Set([ws]), isServerClient: () => true,
    sendEvent: () => {}, logMsg: () => {},
  })
  let tick: (() => void) | null = null
  const runs = createDaemonTriggerRuns({
    judge, daemonEnv: {} as never, lineRefused: lineRefused as never, triggerStore: store, demoQuiesce: { fenced: false },
    childUse: childUse as never, checkCallers: triggerCheck.createCheckCallers(), GATEWAY_SOCK_PATH: '/fixture/sock', GATEWAY_SHIM_DIR: '/fixture/shim',
    followerTriggers: { deliver: async () => ({ ok: false, reason: 'no session' }) } as never,
    clockHostStart: { start: async () => ({ ok: false }) } as never,
    setInterval: ((fn: () => void) => { tick = fn; return 1 }) as never,
    clearInterval: (() => {}) as never,
    machineRecord: () => ({ sleeps: [] }), noteMachineClocks: () => {}, hostLoad: () => undefined,
    logMsg: (level: string, msg: string, fields?: Record<string, unknown>) => { logs.push([level, msg, fields]) },
  })
  runs.startTriggers()
  /** An armed check trigger, due now (`overdueMs` ago). */
  const due = (id: string, run: string, timeoutSeconds: number, overdueMs: number) => {
    const now = Date.now()
    const def = { id, name: `Burst ${id}`, everyMs: 3_600_000, check: { run, timeoutSeconds } } as triggerCheck.TriggerDef
    const entry = runs.newArmedTrigger(HOME, def, judge.emptyHostState(now), now, 0, { keepSlot: false })
    entry.nextRunAtMs = now - overdueMs
    store.armedTriggers.set(store.triggerKey(HOME, id), entry)
    return entry
  }
  return { store, runs, due, tick: () => tick!(), stop: () => runs.stopTriggers() }
}

/**
 * Awake deadlines (trigger-check-core.ts startAwakeDeadline) armed while `armedFast()` holds, until
 * the returned stop, tick every few ms, each tick AWAKE_TICK_MS of awake time (Date.now runs ahead
 * by as much), so a wait of CHECK_START_WAIT_MIN_MS runs out at once; one armed otherwise ticks as
 * ever. `awakeMs()`: how far the clock ran ahead.
 */
function fastAwakeTime(armedFast: () => boolean = () => true): (() => void) & { awakeMs: () => number } {
  let ahead = 0
  const realNow = Date.now.bind(Date)
  vi.spyOn(Date, 'now').mockImplementation(() => realNow() + ahead)
  const realSetInterval = globalThis.setInterval
  globalThis.setInterval = ((fn: (...a: unknown[]) => void, ms?: number, ...a: unknown[]) => {
    if (ms !== triggerCheck.AWAKE_TICK_MS || !armedFast()) return realSetInterval(fn, ms, ...a)
    return realSetInterval((...b: unknown[]) => { ahead += triggerCheck.AWAKE_TICK_MS; fn(...b) }, 10, ...a)
  }) as typeof setInterval
  return Object.assign(() => { globalThis.setInterval = realSetInterval }, { awakeMs: () => ahead })
}

describe.skipIf(!isBun)('daemon runtime: trigger checks and host_exec runs start off the event loop', () => {
  it('the loop thread starts none of the checks and detached runs; a run with pipes is still its own', async () => {
    const rt = runtime()
    const stateDir = path.join(root, 'state-loop')
    const c = hostExec(rt, stateDir)
    try {
      const { result, starts, commands, holdMs } = await startsOnThisThread(async () => {
        const checks = await Promise.all(Array.from({ length: 8 }, (_, i) =>
          runCheckProcess(check(`cat; echo " $OFF_LOOP_MARK $(umask) ${i}"`), `in${i}`, { childProcess: { spawn: rt.spawn, env: ENV } })))
        const detached = await c.run({ jobId: 'hx-offloop-detached', command: 'echo detached; exit 5', cwd: home, detach: true, endGroup: true })
        return { checks, detached }
      })
      // The loop's longest hold is told, never bounded: on a loaded machine its wall time is not this code's.
      expect(starts, `children started on the loop thread: ${commands.join(', ')} (its longest hold meanwhile ${holdMs} ms)`).toBe(0)
      // What the callers get is what node's start gave them: output, stdin, env, the umask, exit codes.
      result.checks.forEach((r, i) => expect(r).toMatchObject({ exitCode: 0, signal: null, timedOut: false, stdout: `in${i} runtime 0077 ${i}\n` }))
      await eventually('the detached run ended', async () => !(await c.read({ jobId: 'hx-offloop-detached' })).running)
      expect(await c.read({ jobId: 'hx-offloop-detached' })).toMatchObject({ exitCode: 5 })
      expect(fs.readFileSync(result.detached.logFile, 'utf8')).toBe('detached\n')
      // Its log's descriptor was this process's only until the wrapper had it.
      await eventually('this process holds no descriptor on the detached run\'s log', () => descriptorsOn(result.detached.logFile).length === 0, () => descriptorsOn(result.detached.logFile))
      // 'listed' (its start time, once ps named it: host-exec-adopt.ts) comes when the run was still there to name.
      const events = auditOf(stateDir, 'hx-offloop-detached')
      expect(events.filter((e) => e !== 'listed')).toEqual(['start', 'spawned', 'end'])
      if (events.includes('listed')) expect(events.indexOf('listed')).toBeGreaterThan(events.indexOf('spawned'))
      // A run with pipes is started here, by node, as before.
      const plain = await startsOnThisThread(() => c.run({ jobId: 'hx-offloop-plain', command: 'echo plain; exit 4', cwd: home }))
      expect(plain.starts, plain.commands.join(', ')).toBe(1)
      expect(plain.result).toMatchObject({ exitCode: 4, output: 'plain\n' })
      expect(auditOf(stateDir, 'hx-offloop-plain')).toEqual(['start', 'end'])
    } finally { c.close() }
  })

  it('a check\'s cwd is its own, and one that is not there says so', async () => {
    const rt = runtime()
    const dir = fs.mkdtempSync(path.join(root, 'cwd-'))
    const ok = await runCheckProcess(check('pwd -P'), '', { childProcess: { spawn: rt.spawn, env: ENV } })
    expect(ok.stdout.trim()).toBe(fs.realpathSync(process.cwd()))
    const inDir = await runCheckProcess(check('pwd -P', { cwd: dir }), '', { childProcess: { spawn: rt.spawn, env: ENV } })
    expect(inDir.stdout.trim()).toBe(fs.realpathSync(dir))
    const missing = await runCheckProcess(check('true', { cwd: path.join(root, 'no-such-dir') }), '', { childProcess: { spawn: rt.spawn, env: ENV } })
    expect(missing.spawnError).toBe(`cwd does not exist: ${path.join(root, 'no-such-dir')}`)
  })

  it('a start that fails tells what node\'s does: error (code, errno, syscall, path), then close with the errno, never exit', async () => {
    const rt = runtime()
    const noexec = path.join(root, 'noexec')
    fs.writeFileSync(noexec, '#!/bin/sh\necho ran\n', { mode: 0o644 })
    const events = async (start: () => cp.ChildProcess) => {
      const seen: unknown[] = []
      const child = start()
      seen.push(['returned', child.pid === undefined ? 'no pid' : 'pid'])
      child.on('spawn', () => seen.push(['spawn']))
      child.on('exit', () => seen.push(['exit']))
      child.on('error', (e: NodeJS.ErrnoException) => seen.push(['error', e.code, e.errno, e.syscall, e.path]))
      await new Promise<void>((resolve) => child.on('close', (code) => { seen.push(['close', code]); resolve() }))
      return seen
    }
    for (const file of [path.join(root, 'no-such-program'), noexec]) {
      const opts = { detached: true, stdio: ['pipe', 'pipe', 'pipe'] as cp.StdioOptions, env: ENV }
      const viaNode = await events(() => cp.spawn(file, [], opts))
      const offLoop = await events(() => rt.spawn(file, [], { ...opts, offLoop: true } as cp.SpawnOptions))
      expect(offLoop).toEqual(viaNode)
      // A detached run's start (no pipes) fails the same way.
      const quiet = { detached: true, stdio: ['ignore', 'ignore', 'ignore'] as cp.StdioOptions, env: ENV }
      expect(await events(() => rt.spawn(file, [], { ...quiet, offLoop: true } as cp.SpawnOptions))).toEqual(await events(() => cp.spawn(file, [], quiet)))
    }
  })

  it('a check past its timeout ends with its whole group, the time counted from its start', async () => {
    const rt = runtime()
    const pids = path.join(root, 'timeout-pids')
    const r = await runCheckProcess(check(`sleep 60 & echo $! > ${pids}; echo $$ >> ${pids}; wait`, { timeoutSeconds: 2 }), '', { childProcess: { spawn: rt.spawn, env: ENV } })
    expect(r.timedOut).toBe(true)
    expect(r.signal).toBe('SIGKILL')
    expect(r.notRun).toBeUndefined()
    // durationMs runs from the child's start (its 'spawn'): the deadline was armed there.
    expect(r.durationMs).toBeGreaterThanOrEqual(2000)
    const group = fs.readFileSync(pids, 'utf8').trim().split('\n').map(Number)
    expect(group).toHaveLength(2)
    for (const pid of group) own(pid)
    await eventually('every process of the check\'s group ended', () => group.every((pid) => !processRuns(pid)), () => group.filter(processRuns))
  })

  it('a check aborted before its start runs never starts it, and is no check error; aborted later, its group ends', async () => {
    const rt = runtime()
    const marks = fs.mkdtempSync(path.join(root, 'abort-'))
    // A line of starts ahead of it: the last one still waits its turn on the pool's thread.
    const ahead = Array.from({ length: 12 }, (_, i) => runCheckProcess(check(`touch ${marks}/ahead-${i}`), '', { childProcess: { spawn: rt.spawn, env: ENV } }))
    const ac = new AbortController()
    const last = runCheckProcess(check(`touch ${marks}/last; sleep 60`), '', { childProcess: { spawn: rt.spawn, env: ENV }, signal: ac.signal })
    ac.abort()
    expect(await last).toMatchObject({ exitCode: null, signal: 'SIGKILL', notRun: true })
    await Promise.all(ahead)
    expect(fs.existsSync(path.join(marks, 'last'))).toBe(false)
    // Started, then aborted: its group is signalled (the child set it joined is left at its close).
    const children = new Set<number>()
    const ac2 = new AbortController()
    const running = runCheckProcess(check(`echo $$ > ${marks}/pid; sleep 60`), '', { childProcess: { spawn: rt.spawn, env: ENV }, signal: ac2.signal, children })
    await eventually('the check runs', () => written(path.join(marks, 'pid')))
    const pid = pidIn(path.join(marks, 'pid'))
    expect([...children]).toEqual([pid])
    ac2.abort()
    const ended = await running
    expect(ended).toMatchObject({ signal: 'SIGKILL' })
    expect(ended.notRun).toBeUndefined()
    expect(children.size).toBe(0)
    await eventually('the aborted check ended', () => !processRuns(pid))
  })

  it('a burst of due checks waits for its starts a few at a time: none is a check error, and a host_exec start waits behind a few', async () => {
    const rt = runtime()
    const marks = fs.mkdtempSync(path.join(root, 'burst-'))
    // What this thread hears, in order: each check's start, and the host_exec run's call and start.
    const heard: string[] = []
    let waiting = 0
    let mostWaiting = 0
    const spawn = ((cmd: string, args: string[], opts: cp.SpawnOptions) => {
      const child = rt.spawn(cmd, args, opts)
      waiting++
      mostWaiting = Math.max(mostWaiting, waiting)
      let over = false
      const done = () => { if (!over) { over = true; waiting-- } }
      child.once('spawn', () => { done(); heard.push('check') })
      child.once('error', done)
      child.once('close', done)
      return child
    }) as typeof cp.spawn
    const rig = triggerRig({ spawn, env: ENV })
    const stateDir = path.join(root, 'state-burst')
    const c = hostExec(rt, stateDir, {
      spawn: (cmd, args, opts) => {
        const child = rt.spawn(cmd, args, opts)
        if (cmd === '/bin/sh' && (opts as { offLoop?: boolean }).offLoop) { heard.push('hx-call'); child.once('spawn', () => heard.push('hx-spawn')) }
        return child
      },
    })
    const N = 150
    try {
      // Due at once, as after a restart or a wake. Deadlines far past the test's: a starved machine
      // cannot make one an error; where a deadline is armed is the next case's.
      const entries = Array.from({ length: N }, (_, i) => rig.due(`burst-${i}`, `touch ${marks}/${i}; echo '{"fire":false}'`, 600, N - i))
      rig.tick()
      expect(waiting).toBeLessThanOrEqual(TRIGGER_CHECK_STARTS_WAITING_MAX)
      const run = c.run({ jobId: 'hx-offloop-burst', command: 'echo burst', cwd: home, detach: true, endGroup: true })
      // The rest go as the starts ahead of them are over, with no tick of the clock.
      await eventually('every check ran', () => entries.every((e) => e.state.lastCheck), () => entries.filter((e) => !e.state.lastCheck).length)
      await run
      expect(mostWaiting, 'checks waiting for their start at once').toBeLessThanOrEqual(TRIGGER_CHECK_STARTS_WAITING_MAX)
      const errors = entries.filter((e) => e.state.lastCheck?.outcome !== 'quiet' || e.state.consecutiveErrors > 0)
      expect(errors.map((e) => `${e.def.id}: ${e.state.lastCheck?.outcome} ${e.state.lastCheck?.error ?? ''}`)).toEqual([])
      expect(fs.readdirSync(marks)).toHaveLength(N)
      // The run's start came while the burst still drained, and only a few checks started meanwhile.
      const from = heard.indexOf('hx-call')
      const to = heard.indexOf('hx-spawn')
      expect(from).toBeGreaterThanOrEqual(0)
      expect(to).toBeGreaterThan(from)
      expect(heard.slice(to).filter((e) => e === 'check').length, 'checks that started after the run').toBeGreaterThan(0)
      expect(heard.slice(from, to).filter((e) => e === 'check').length, 'checks that started while the run waited for its start').toBeLessThanOrEqual(TRIGGER_CHECK_STARTS_WAITING_MAX)
    } finally { rig.stop(); c.close() }
  })

  it('a check\'s deadlines are armed at its start, not while it waits its turn', async () => {
    const pool = makePool()
    const rt = runtime(pool)
    // In order: each awake deadline armed (its AWAKE_TICK_MS interval), and the check's start.
    const seen: string[] = []
    const realSetInterval = globalThis.setInterval
    globalThis.setInterval = ((fn: (...a: unknown[]) => void, ms?: number, ...a: unknown[]) => {
      if (ms === triggerCheck.AWAKE_TICK_MS) seen.push('deadline')
      return realSetInterval(fn, ms, ...a)
    }) as typeof setInterval
    const release = pool.__stallWorkerForTest()
    let released = false
    try {
      const spawn = ((cmd: string, args: string[], opts: cp.SpawnOptions) => {
        const child = rt.spawn(cmd, args, opts)
        child.once('spawn', () => seen.push('start'))
        return child
      }) as typeof cp.spawn
      const run = runCheckProcess(check('echo ok', { timeoutSeconds: 1 }), '', { childProcess: { spawn, env: ENV } })
      // While it waits (the thread is held): only the wait for its start is armed, never its deadline.
      expect(seen).toEqual(['deadline'])
      release()
      released = true
      expect(await run).toMatchObject({ exitCode: 0, timedOut: false, stdout: 'ok\n' })
      // At its start: the check's deadline and its settle grace.
      expect(seen).toEqual(['deadline', 'start', 'deadline', 'deadline'])
    } finally { if (!released) release(); globalThis.setInterval = realSetInterval }
  })

  it('with no pool, or guards that stop every check, a burst of due checks still runs within one tick', async () => {
    // A start on this thread that costs it nothing, so the tick's budget for them never runs out here.
    const spawn = () => {
      const child = Object.assign(new EventEmitter(), { pid: undefined, stdout: new PassThrough(), stderr: new PassThrough(), stdin: new PassThrough(), kill: () => true })
      child.stdout.end('{"fire":false}\n')
      child.stdout.once('end', () => child.emit('close', 0, null))
      return child
    }
    for (const refused of [false, true]) {
      const rig = triggerRig({ spawn, env: ENV } as never, [], refused ? async () => ({ why: 'no', silent: true }) : undefined)
      try {
        const entries = Array.from({ length: 3 * TRIGGER_CHECK_STARTS_WAITING_MAX }, (_, i) => rig.due(`one-tick-${refused}-${i}`, `echo '{"fire":false}'`, 600, 1))
        rig.tick()
        // No other tick comes: a check left for one never runs.
        await eventually('every check ran', () => entries.every((e) => e.state.lastCheck), () => entries.filter((e) => !e.state.lastCheck).length)
        expect(entries.map((e) => e.state.lastCheck!.outcome)).toEqual(entries.map(() => (refused ? 'error' : 'quiet')))
      } finally { rig.stop() }
    }
  })

  it('an armed check whose start is called off before it ran is no strike: its state is untouched and it stays due', async () => {
    const rt = runtime()
    const marks = fs.mkdtempSync(path.join(root, 'abort-armed-'))
    const rig = triggerRig({ spawn: rt.spawn, env: ENV })
    try {
      // A line of starts ahead of it on the checks' line: its own still waits its turn when the stop comes.
      const ahead = Array.from({ length: 12 }, (_, i) => runCheckProcess(check(`touch ${marks}/ahead-${i}`), '', { childProcess: { spawn: rt.spawn, env: ENV } }))
      const entry = rig.due('abort-armed', `touch ${marks}/armed; echo '{"fire":false}'`, 30, 1)
      const dueAt = entry.nextRunAtMs
      rig.tick()
      expect(entry.running).toBe(true)
      // The daemon's own stop of its checks (demo.quiesce, cleanup): an abort of their signal.
      rig.runs.demoTriggerChecks.abort()
      await eventually('the run is over', () => !entry.running)
      await Promise.all(ahead)
      expect(fs.existsSync(path.join(marks, 'armed'))).toBe(false)
      expect(entry.state.consecutiveErrors).toBe(0)
      expect(entry.state.lastCheck).toBeUndefined()
      expect(entry.nextRunAtMs).toBe(dueAt)
    } finally { rig.stop() }
  })

  it('a pool that cannot be used starts on this thread, as before, says so once, and is trusted again later', async () => {
    let now = 1_000_000
    // Tripped: its thread ended POOL_DEATHS_TO_TRIP times within the window.
    const pool = makePool({ now: () => now })
    const marks = fs.mkdtempSync(path.join(root, 'trip-'))
    for (let i = 0; i < POOL_DEATHS_TO_TRIP; i++) {
      const child = pool.spawn('/bin/sh', ['-c', `echo $$ > ${marks}/${i}; exec sleep 30`], { stdio: 'ignore' })
      child.on('error', () => { /* POOL_WORKER_DIED, expected */ })
      await eventually(`child ${i} runs`, () => written(path.join(marks, String(i))))
      pidIn(path.join(marks, String(i)))
      pool.__terminateWorkerForTest()
      await eventually(`death ${i + 1} told`, () => reports.filter((r) => r.code === 'POOL_WORKER_DIED').length > i)
    }
    expect(pool.available).toBe(false)
    expect(reports.map((r) => r.code)).toContain('POOL_TRIPPED')
    const rt = runtime(pool)
    const { result, starts } = await startsOnThisThread(() => runCheckProcess(check('echo here'), '', { childProcess: { spawn: rt.spawn, env: ENV } }))
    expect(result).toMatchObject({ exitCode: 0, stdout: 'here\n' })
    expect(starts).toBe(1)
    now += POOL_TRIPPED_MS - 1
    expect(pool.available).toBe(false)
    now += 1
    expect(pool.available).toBe(true)
    // A thread that cannot start: told once (POOL_START_FAILED), the starts made here, and not tried again until later.
    const broken = makePool({ now: () => now })
    vi.stubGlobal('Worker', class { constructor() { throw new Error('no threads here') } })
    try {
      const rt2 = runtime(broken)
      for (const word of ['still', 'again']) {
        const started = await startsOnThisThread(() => runCheckProcess(check(`echo ${word}`), '', { childProcess: { spawn: rt2.spawn, env: ENV } }))
        expect(started.result).toMatchObject({ exitCode: 0, stdout: `${word}\n` })
        expect(started.starts).toBe(1)
      }
      expect(broken.available).toBe(false)
      expect(reports.filter((r) => r.code === 'POOL_START_FAILED').map((r) => r.message)).toEqual([expect.stringMatching(/no threads here/)])
      now += POOL_TRIPPED_MS
      expect(broken.available).toBe(true)
    } finally { vi.unstubAllGlobals() }
  })

  it('a pool that closes with checks in flight ends them as not run, and leaves none of them running', async () => {
    const pool = makePool()
    const rt = runtime(pool)
    const pids = path.join(root, 'close-pids')
    // Deadlines far past the test's: only the close can end them.
    const runs = Array.from({ length: 8 }, () => runCheckProcess(check(`echo $$ >> ${pids}; sleep 600`, { timeoutSeconds: 600 }), '', { childProcess: { spawn: rt.spawn, env: ENV } }))
    // One heard of as started, the rest anywhere between queued and started.
    await new Promise((r) => setImmediate(r))
    pool.close()
    const results = await Promise.all(runs)
    for (const r of results) expect(r).toMatchObject({ exitCode: null, notRun: true, spawnError: expect.stringMatching(/spawn pool closed/) })
    const started = fs.existsSync(pids) ? fs.readFileSync(pids, 'utf8').trim().split('\n').filter(Boolean).map(Number) : []
    for (const pid of started) own(pid)
    await eventually('no check of the closed pool runs', () => started.every((pid) => !processRuns(pid)), () => started.filter(processRuns))
  })

  it('a child the pool\'s thread started, its start not heard here yet, ends with a close of the pool', async () => {
    const rt = runtime()
    const mark = path.join(root, 'unheard-close')
    const child = rt.spawn('/bin/sh', ['-c', `echo $$ > ${mark}; exec sleep 600`], { stdio: ['pipe', 'pipe', 'pipe'], env: ENV, offLoop: true } as cp.SpawnOptions)
    const errors: Array<string | undefined> = []
    child.on('error', (e: NodeJS.ErrnoException) => errors.push(e.code))
    holdUntil(mark)
    pools[0]!.close()
    const pid = pidIn(mark)
    await eventually('the child its thread started ended', () => !processRuns(pid))
    await eventually('the caller was told', () => errors.length > 0)
    expect(errors).toEqual(['POOL_CLOSED'])
  })

  it('a child the pool\'s thread started, its start not heard here yet, is known and ended when the thread dies, TERM or not', async () => {
    const rt = runtime()
    const mark = path.join(root, 'unheard-death')
    // It ignores TERM: the SIGKILL POOL_KILL_GRACE_MS later, from this side (the thread is gone), ends it.
    const child = rt.spawn('/bin/sh', ['-c', `trap '' TERM; echo $$ > ${mark}; while :; do sleep 0.1; done`], { stdio: ['pipe', 'pipe', 'pipe'], env: ENV, offLoop: true } as cp.SpawnOptions)
    const heard: unknown[] = []
    child.on('spawn', () => heard.push(['spawn', child.pid]))
    child.on('error', (e: NodeJS.ErrnoException) => heard.push(['error', e.code]))
    // The thread starts the next one only once it is done with this start (one start a turn): once
    // the next child runs, this one's pid is in the pool's table.
    const next = path.join(root, 'unheard-death-next')
    rt.spawn('/bin/sh', ['-c', `echo $$ > ${next}; exec sleep 600`], { stdio: ['pipe', 'pipe', 'pipe'], env: ENV, offLoop: true } as cp.SpawnOptions).on('error', () => { /* POOL_WORKER_DIED, expected */ })
    holdUntil(next)
    pools[0]!.__terminateWorkerForTest()
    pidIn(next)
    const pid = pidIn(mark)
    await eventually('the thread\'s death was told', () => heard.length >= 2, () => heard)
    expect(heard).toEqual([['spawn', pid], ['error', 'POOL_WORKER_DIED']])
    await eventually('the child ended with the thread', () => !processRuns(pid))
  })

  it('a child let go (unref\'d) runs on past a close of the pool; one that traps TERM still ends', async () => {
    const rt = runtime()
    const kept = path.join(root, 'kept-pid')
    const trapped = path.join(root, 'trapped-pid')
    const start = (file: string, script: string) => {
      const c = rt.spawn('/bin/sh', ['-c', `echo $$ > ${file}; ${script}`], { stdio: ['pipe', 'pipe', 'pipe'], env: ENV, offLoop: true } as cp.SpawnOptions)
      c.on('error', () => { /* POOL_CLOSED, expected */ })
      return c
    }
    start(kept, 'exec sleep 600').unref()
    start(trapped, "trap '' TERM; while :; do sleep 0.1; done")
    await eventually('both run', () => written(kept) && written(trapped))
    const keptPid = pidIn(kept)
    const trappedPid = pidIn(trapped)
    pools[0]!.close()
    // The TERM it ignores is followed by a KILL (POOL_KILL_GRACE_MS): by then the thread's close went
    // past every child it ends.
    await eventually('the child that traps TERM ended', () => !processRuns(trappedPid))
    expect(processRuns(keptPid), 'the unref\'d child runs on').toBe(true)
  })

  it('a close of the pool leaves the late SIGKILL to its retiring thread (which reaps the child); a thread death arms it here', async () => {
    const streamed = (mark: string, rt: ReturnType<typeof runtime>) => {
      const child = rt.spawn('/bin/sh', ['-c', `echo $$ > ${mark}; exec sleep 600`], { stdio: ['pipe', 'pipe', 'pipe'], env: ENV, offLoop: true } as cp.SpawnOptions)
      const errors: Array<string | undefined> = []
      child.on('error', (e: NodeJS.ErrnoException) => errors.push(e.code))
      return { child, errors }
    }
    for (const how of ['close', 'death'] as const) {
      const pool = makePool()
      const rt = runtime(pool)
      const mark = path.join(root, `kill-timer-${how}`)
      const { child, errors } = streamed(mark, rt)
      await new Promise<void>((resolve) => child.once('spawn', () => resolve()))
      await eventually('the child runs', () => written(mark))
      const pid = pidIn(mark)
      const timers = watchTimers(POOL_KILL_GRACE_MS)
      try {
        if (how === 'close') pool.close()
        else pool.__terminateWorkerForTest()
        await eventually(`${how} told`, () => errors.length > 0)
        // After a close this side signals the child no more once its SIGTERM went out: its pid may be reaped and reused.
        expect(timers.armed(), how).toBe(how === 'close' ? 0 : 1)
      } finally { timers.stop() }
      await eventually(`the child ended (${how})`, () => !processRuns(pid))
    }
  })

  it('a thread that throws right after it started a child names it from the pid table, and the child ends; no SIGKILL is armed here while the thread lives', async () => {
    const rt = runtime()
    pools[0]!.__faultNextStartForTest()
    // The thread lives on and reaps the child after its SIGTERM: a SIGKILL from this side later could hit a reused pid.
    const timers = watchTimers(POOL_KILL_GRACE_MS)
    try {
      const child = rt.spawn('/bin/sh', ['-c', 'exec sleep 600'], { stdio: ['pipe', 'pipe', 'pipe'], env: ENV, offLoop: true } as cp.SpawnOptions)
      const heard: unknown[] = []
      child.on('spawn', () => heard.push(['spawn', child.pid]))
      child.on('error', (e: Error) => heard.push(['error', e.message]))
      await eventually('the throw was told', () => heard.length >= 2, () => heard)
      // Its pid from the table (its SIGTERM may come before the child could write anything).
      const pid = child.pid!
      own(pid)
      expect(pid).toBeGreaterThan(1)
      expect(heard).toEqual([['spawn', pid], ['error', expect.stringMatching(/a throw after the start/)]])
      expect(timers.armed(), 'SIGKILL timers armed on this side').toBe(0)
      await eventually('the child ended', () => !processRuns(pid))
    } finally { timers.stop() }
  })

  it('a pool thread that stalls: checks whose start never comes trip it, are told once as a machine fault, and run on this thread', async () => {
    const pool = makePool()
    const rt = runtime(pool)
    const logs: Array<[string, string, Record<string, unknown>?]> = []
    const rig = triggerRig({ spawn: rt.spawn, env: ENV }, logs)
    const release = pool.__stallWorkerForTest()
    // A start is waited for CHECK_START_WAIT_MIN_MS of awake time at least: those waits (armed while
    // the pool is trusted) run on a fast clock; a check on this thread after the trip runs on the real one.
    const slow = fastAwakeTime(() => pool.available)
    try {
      // Its start is given up on after its timeout plus CHECK_SETTLE_GRACE_MS.
      const entries = Array.from({ length: 6 }, (_, i) => rig.due(`stall-${i}`, `echo '{"fire":false}'`, 30, 6 - i))
      rig.tick()
      await eventually('every check ran', () => { rig.tick(); return entries.every((e) => e.state.lastCheck) }, () => entries.filter((e) => !e.state.lastCheck).length)
      expect(pool.available).toBe(false)
      expect(reports.filter((r) => r.code === 'POOL_STALLED').map((r) => r.message)).toEqual([expect.stringMatching(new RegExp(`did not start ${POOL_OVERDUE_TO_TRIP} call`))])
      const errors = entries.filter((e) => e.state.lastCheck?.outcome !== 'quiet' || e.state.consecutiveErrors > 0)
      expect(errors.map((e) => e.def.id)).toEqual([])
      const told = logs.filter(([level, msg]) => level === 'warn' && /spawn pool's thread does not answer/.test(msg))
      expect(told).toHaveLength(1)
      expect(told[0]![2]).toMatchObject({ checks: TRIGGER_CHECK_OVERDUE_TO_REPORT, forMs: expect.any(Number), startWaitMs: expect.any(Number) })
    } finally { slow(); release(); rig.stop() }
  })

  it('after its trip as stalled the pool takes one call to try, and trips again at once when that one is given up on with no progress', async () => {
    let now = 1_000_000
    const pool = makePool({ now: () => now })
    const rt = runtime(pool)
    const release = pool.__stallWorkerForTest()
    let released = false
    const stalled = () => reports.filter((r) => r.code === 'POOL_STALLED').length
    try {
      for (let i = 0; i < POOL_OVERDUE_TO_TRIP; i++) pool.startOverdue(pool.progress())
      expect(pool.available).toBe(false)
      expect(stalled()).toBe(1)
      now += POOL_TRIPPED_MS
      expect(pool.available).toBe(true)
      // The one call it takes to try: until it is over, the next start is made on this thread.
      const tried = rt.spawn('/bin/sh', ['-c', 'exit 0'], { detached: true, stdio: ['ignore', 'ignore', 'ignore'], env: ENV, offLoop: true } as cp.SpawnOptions) as OffLoopChild
      expect(offLoopStart(tried)).not.toBeNull()
      expect(pool.available).toBe(false)
      // Given up on, the thread still stalled: tripped again by this one alone.
      tried.startOverdue!()
      expect(stalled()).toBe(2)
      now += POOL_TRIPPED_MS - 1
      expect(pool.available).toBe(false)
      // Let go, the thread makes the start it was given: a start heard, the pool takes calls as before.
      release()
      released = true
      expect(await new Promise((resolve) => tried.once('exit', (code) => resolve(code)))).toBe(0)
      now += 1
      expect(pool.available).toBe(true)
      const next = rt.spawn('/bin/sh', ['-c', 'exit 0'], { detached: true, stdio: ['ignore', 'ignore', 'ignore'], env: ENV, offLoop: true } as cp.SpawnOptions)
      expect(pool.available).toBe(true)
      expect(await new Promise((resolve) => next.once('exit', (code) => resolve(code)))).toBe(0)
    } finally { if (!released) release() }
  })

  it('the trial after a stall trip ends at any answer of the thread, an execFile that could not start too', async () => {
    let now = 1_000_000
    const pool = makePool({ now: () => now })
    const release = pool.__stallWorkerForTest()
    const stalled = () => reports.filter((r) => r.code === 'POOL_STALLED').length
    for (let i = 0; i < POOL_OVERDUE_TO_TRIP; i++) pool.startOverdue(pool.progress())
    expect(stalled()).toBe(1)
    now += POOL_TRIPPED_MS
    release()
    // The call it tries: answered 'done' (ENOENT), with no 'spawn'.
    const error = await new Promise<NodeJS.ErrnoException | null>((resolve) => pool.execFile(path.join(root, 'not-there'), [], {}, (e) => resolve(e as NodeJS.ErrnoException | null)))
    expect(error?.code).toBe('ENOENT')
    expect(pool.available).toBe(true)
    // The trial is over: one start given up on with no progress is one of POOL_OVERDUE_TO_TRIP again.
    pool.startOverdue(pool.progress())
    expect(stalled()).toBe(1)
    expect(pool.available).toBe(true)
  })

  it('a check of a short timeout waits CHECK_START_WAIT_MIN_MS for its start, not its timeout plus the grace', async () => {
    const pool = makePool()
    const rt = runtime(pool)
    const release = pool.__stallWorkerForTest()
    const slow = fastAwakeTime()
    try {
      const run = runCheckProcess(check('echo ok', { timeoutSeconds: 1 }), '', { childProcess: { spawn: rt.spawn, env: ENV } })
      const result = await run
      expect(result).toMatchObject({ notRun: true, startOverdue: true })
      // Its timeout plus the grace would be 6 s; the floor holds it about CHECK_START_WAIT_MIN_MS.
      expect(slow.awakeMs(), 'awake time its start was waited for').toBeGreaterThan(1_000 + triggerCheck.CHECK_SETTLE_GRACE_MS)
    } finally { slow(); release() }
  })

  describe('a detached start', () => {
    it('signalled while it waits its turn never runs; kill(0) only asks', async () => {
      const rt = runtime()
      const marks = fs.mkdtempSync(path.join(root, 'queued-'))
      const quiet = { detached: true, stdio: ['ignore', 'ignore', 'ignore'], env: ENV, offLoop: true } as cp.SpawnOptions
      const closed = (child: cp.ChildProcess) => new Promise<[number | null, NodeJS.Signals | null]>((resolve) => child.once('close', (code, signal) => resolve([code, signal])))
      const ahead = Array.from({ length: 12 }, (_, i) => closed(rt.spawn('/bin/sh', ['-c', `touch ${marks}/ahead-${i}`], quiet)))
      const asked = rt.spawn('/bin/sh', ['-c', `touch ${marks}/asked`], quiet)
      const last = rt.spawn('/bin/sh', ['-c', `touch ${marks}/last`], quiet)
      expect(asked.kill(0)).toBe(true)
      expect(last.kill('SIGTERM')).toBe(true)
      expect(await closed(last)).toEqual([null, 'SIGTERM'])
      expect(await closed(asked)).toEqual([0, null])
      await Promise.all(ahead)
      expect(fs.existsSync(path.join(marks, 'asked'))).toBe(true)
      expect(fs.existsSync(path.join(marks, 'last'))).toBe(false)
    })

    it('signalled after its start began, before this side heard of it, the signal still reaches its group', async () => {
      const rt = runtime()
      const marks = fs.mkdtempSync(path.join(root, 'late-'))
      const child = rt.spawn('/bin/sh', ['-c', `sleep 600 & echo $! > ${marks}/grandchild; echo $$ > ${marks}/leader; wait`], { detached: true, stdio: ['ignore', 'ignore', 'ignore'], env: ENV, offLoop: true } as cp.SpawnOptions) as OffLoopChild
      const exited = new Promise<NodeJS.Signals | null>((resolve) => child.once('exit', (_code, signal) => resolve(signal)))
      holdUntil(path.join(marks, 'leader'))
      expect(child.pid).toBeUndefined()
      expect(child.killGroup!('SIGTERM')).toBe(true)
      const grandchild = pidIn(path.join(marks, 'grandchild'))
      pidIn(path.join(marks, 'leader'))
      expect(await exited).toBe('SIGTERM')
      await eventually('the whole group ended', () => !processRuns(grandchild))
    })

    it('signalled after it ended, its end not read here yet, nothing is sent to its pid from this side; after a thread death it is', async () => {
      const marks = fs.mkdtempSync(path.join(root, 'ended-unread-'))
      const quiet = { detached: true, stdio: ['ignore', 'ignore', 'ignore'], env: ENV, offLoop: true } as cp.SpawnOptions
      // Gone from the process table: ended and reaped (by the pool's thread, which this thread does not wait for).
      const reaped = (pid: number) => (fs.existsSync('/proc/self/stat')
        ? !fs.existsSync(`/proc/${pid}`)
        : cp.spawnSync('ps', ['-o', 'stat=', '-p', String(pid)], { encoding: 'utf8' }).stdout.trim() === '')
      const recorded = (fn: () => void): unknown[][] => {
        const calls: unknown[][] = []
        const spy = vi.spyOn(process, 'kill').mockImplementation(((...a: unknown[]) => { calls.push(a); return true }) as typeof process.kill)
        try { fn() } finally { spy.mockRestore() }
        return calls
      }
      // While the thread lives: the child ends and is reaped there before this thread reads its 'exit'.
      const rt = runtime()
      const flag = path.join(marks, 'go')
      const child = rt.spawn('/bin/sh', ['-c', `while [ ! -e ${flag} ]; do sleep 0.05; done; exit 0`], quiet) as OffLoopChild
      await new Promise<void>((resolve) => child.once('spawn', () => resolve()))
      const pid = child.pid!
      own(pid, true)
      const exited = new Promise<number | null>((resolve) => child.once('exit', (code) => resolve(code)))
      fs.writeFileSync(flag, '')
      const cell = new Int32Array(new SharedArrayBuffer(4))
      const until = Date.now() + 20_000
      while (!reaped(pid) && Date.now() < until) Atomics.wait(cell, 0, 0, 10)
      expect(reaped(pid), 'the child ended and was reaped').toBe(true)
      expect(child.exitCode, 'its exit is not read here yet').toBeNull()
      const sent = recorded(() => { child.kill('SIGTERM'); child.killGroup!('SIGTERM') })
      expect(sent.filter(([p]) => p === pid || p === -pid)).toEqual([])
      expect(await exited).toBe(0)

      // After the thread died: the child is unreaped and its pid still its own, so its group is signalled from here.
      const pool = makePool()
      const rt2 = runtime(pool)
      const lost = rt2.spawn('/bin/sh', ['-c', 'while :; do sleep 0.05; done'], quiet) as OffLoopChild
      await new Promise<void>((resolve) => lost.once('spawn', () => resolve()))
      const lostPid = lost.pid!
      own(lostPid, true)
      const lostExit = new Promise<void>((resolve) => lost.once('exit', () => resolve()))
      pool.__terminateWorkerForTest()
      await eventually('the thread death was told', () => reports.some((r) => r.code === 'POOL_WORKER_DIED'))
      const calls: unknown[][] = []
      const kill = process.kill.bind(process)
      const spy = vi.spyOn(process, 'kill').mockImplementation(((p: number, sig?: string | number) => { calls.push([p, sig]); return kill(p, sig) }) as typeof process.kill)
      try { expect(lost.killGroup!('SIGTERM')).toBe(true) } finally { spy.mockRestore() }
      expect(calls).toContainEqual([-lostPid, 'SIGTERM'])
      await lostExit
    })

    it('a signal its stalled thread never answers ends that thread as a death: the children it holds end, signalled by pid from here', async () => {
      const pool = makePool()
      const rt = runtime(pool)
      const streamed = rt.spawn('/bin/sh', ['-c', 'exec sleep 600'], { stdio: ['pipe', 'pipe', 'pipe'], env: ENV, offLoop: true } as cp.SpawnOptions) as OffLoopChild
      const detached = rt.spawn('/bin/sh', ['-c', 'while :; do sleep 0.05; done'], { detached: true, stdio: ['ignore', 'ignore', 'ignore'], env: ENV, offLoop: true } as cp.SpawnOptions) as OffLoopChild
      await Promise.all([streamed, detached].map((c) => new Promise<void>((resolve) => c.once('spawn', () => resolve()))))
      const [s, d] = [streamed.pid!, detached.pid!]
      own(s)
      own(d, true)
      const ack = watchTimers(POOL_KILL_ACK_MS)
      const calls: unknown[][] = []
      const kill = process.kill.bind(process)
      vi.spyOn(process, 'kill').mockImplementation(((p: number, sig?: string | number) => { calls.push([p, sig]); return kill(p, sig) }) as typeof process.kill)
      // The thread holds before it reads either signal (a start that never returns, as a stall).
      const release = pool.__stallWorkerForTest()
      try {
        expect(streamed.killGroup!('SIGKILL')).toBe(true)
        expect(detached.killGroup!('SIGTERM')).toBe(true)
        await eventually('both children ended', () => !processRuns(s) && !processRuns(d), () => calls)
        expect(ack.fired(), 'an unanswered signal timed out').toBeGreaterThan(0)
        expect(reports.filter((r) => r.code === 'POOL_WORKER_DIED').map((r) => r.message)).toEqual([expect.stringMatching(/did not answer a signal/)])
        // The streamed one as at a death (died: SIGTERM, its pid); the lost detached one gets the signal asked for, to its group.
        expect(calls).toContainEqual([s, 'SIGTERM'])
        expect(calls).toContainEqual([-d, 'SIGTERM'])
      } finally { ack.stop(); release() }
    })

    it('a signal a working thread answers sends nothing from this side and ends no thread', async () => {
      const pool = makePool()
      const rt = runtime(pool)
      const streamed = rt.spawn('/bin/sh', ['-c', 'exec sleep 600'], { stdio: ['pipe', 'pipe', 'pipe'], env: ENV, offLoop: true } as cp.SpawnOptions) as OffLoopChild
      const detached = rt.spawn('/bin/sh', ['-c', 'while :; do sleep 0.05; done'], { detached: true, stdio: ['ignore', 'ignore', 'ignore'], env: ENV, offLoop: true } as cp.SpawnOptions) as OffLoopChild
      await Promise.all([streamed, detached].map((c) => new Promise<void>((resolve) => c.once('spawn', () => resolve()))))
      const [s, d] = [streamed.pid!, detached.pid!]
      own(s)
      own(d, true)
      const ended = Promise.all([streamed, detached].map((c) => new Promise<void>((resolve) => c.once('exit', () => resolve()))))
      const ack = watchTimers(POOL_KILL_ACK_MS)
      const calls: unknown[][] = []
      const kill = process.kill.bind(process)
      vi.spyOn(process, 'kill').mockImplementation(((p: number, sig?: string | number) => { calls.push([p, sig]); return kill(p, sig) }) as typeof process.kill)
      try {
        expect(streamed.killGroup!('SIGTERM')).toBe(true)
        expect(detached.killGroup!('SIGTERM')).toBe(true)
        await ended
        expect(calls.filter(([p]) => p === s || p === -s || p === d || p === -d)).toEqual([])
        expect(ack.armed(), 'each signal waits for its answer').toBe(2)
        expect(ack.fired(), 'both answered in time').toBe(0)
        expect(reports.map((r) => r.code)).not.toContain('POOL_WORKER_DIED')
      } finally { ack.stop() }
    })

    const quietDetached = { detached: true, stdio: ['ignore', 'ignore', 'ignore'], env: ENV, offLoop: true } as cp.SpawnOptions
    const spawned = (c: OffLoopChild) => new Promise<void>((resolve) => c.once('spawn', () => resolve()))
    const signalOf = (c: OffLoopChild) => new Promise<NodeJS.Signals | null>((resolve) => c.once('exit', (_code, signal) => resolve(signal)))
    // Inside a start begun after `before` (read while the thread may still be finishing the start ahead).
    const insideNewStart = (pool: SpawnPool, before: number) => { const p = pool.progress()!; return p > before && p % 2 === 1 }
    const recordKills = () => {
      const calls: unknown[][] = []
      const kill = process.kill.bind(process)
      vi.spyOn(process, 'kill').mockImplementation(((p: number, sig?: string | number) => { calls.push([p, sig]); return kill(p, sig) }) as typeof process.kill)
      return calls
    }

    it('a signal that waits while its thread is inside one slow start ends no thread: once that start is over the thread answers it', async () => {
      // The pool's clock stands still: the start is never held POOL_START_STALL_MS by it.
      const pool = makePool({ now: () => 1_000_000 })
      const rt = runtime(pool)
      const target = rt.spawn('/bin/sh', ['-c', 'while :; do sleep 0.05; done'], quietDetached) as OffLoopChild
      await spawned(target)
      const d = target.pid!
      own(d, true)
      const ended = signalOf(target)
      const step = pool.__stallWorkerForTest('gate')
      const ack = watchTimers(POOL_KILL_ACK_MS)
      const calls = recordKills()
      let opened = false
      try {
        const before = pool.progress()!
        const held = rt.spawn('/bin/sh', ['-c', 'while :; do sleep 0.05; done'], quietDetached) as OffLoopChild
        const heldSpawned = spawned(held)
        await eventually('the thread is inside the held start', () => insideNewStart(pool, before), () => pool.progress())
        expect(target.killGroup!('SIGTERM')).toBe(true)
        const died = () => reports.some((r) => r.code === 'POOL_WORKER_DIED')
        await eventually('the signal waited past two answer windows', () => ack.fired() >= 2 || died(), () => ack.fired())
        expect(reports.map((r) => r.code), 'a thread inside a start is not stalled at 1.5 s').not.toContain('POOL_WORKER_DIED')
        step()
        opened = true
        expect(await ended).toBe('SIGTERM')
        await heldSpawned
        own(held.pid!, true)
        const heldEnded = signalOf(held)
        expect(held.killGroup!('SIGTERM')).toBe(true)
        expect(await heldEnded).toBe('SIGTERM')
        expect(calls.filter(([p]) => p === d || p === -d || p === held.pid || p === -held.pid!), 'the thread sent both').toEqual([])
        expect(reports.map((r) => r.code)).not.toContain('POOL_WORKER_DIED')
      } finally { ack.stop(); if (!opened) step() }
    })

    it('a thread inside one start past POOL_START_STALL_MS with a signal waiting is ended as a death; that start, its pid in its cell, is followed as lost', async () => {
      let t = 1_000_000
      const pool = makePool({ now: () => t })
      const rt = runtime(pool)
      const target = rt.spawn('/bin/sh', ['-c', 'while :; do sleep 0.05; done'], quietDetached) as OffLoopChild
      await spawned(target)
      const d = target.pid!
      own(d, true)
      const ended = signalOf(target)
      // The thread holds inside the next start, right after it wrote that start's pid.
      const release = pool.__stallWorkerForTest('after-pid')
      const ack = watchTimers(POOL_KILL_ACK_MS)
      const calls = recordKills()
      try {
        const before = pool.progress()!
        const held = rt.spawn('/bin/sh', ['-c', 'while :; do sleep 0.05; done'], quietDetached) as OffLoopChild
        const heldSpawned = spawned(held)
        await eventually('the thread is inside the held start', () => insideNewStart(pool, before), () => pool.progress())
        expect(target.killGroup!('SIGTERM')).toBe(true)
        await eventually('the signal waited one answer window', () => ack.fired() >= 1, () => ack.fired())
        expect(reports.map((r) => r.code)).not.toContain('POOL_WORKER_DIED')
        t += POOL_START_STALL_MS
        await eventually('the thread was ended', () => reports.some((r) => r.code === 'POOL_WORKER_DIED'), () => reports)
        expect(reports.filter((r) => r.code === 'POOL_WORKER_DIED').map((r) => r.message)).toEqual([expect.stringMatching(/inside one start over 10 s/)])
        // Lost (its thread died, so nothing reaps it here): its end is seen by its pid, its signal unknown.
        await ended
        expect(calls).toContainEqual([-d, 'SIGTERM'])
        // The held start: its pid read from its cell, it is started and followed; signalled by its pid from here.
        await heldSpawned
        const h = held.pid!
        expect(h).toBeGreaterThan(1)
        own(h, true)
        const heldEnded = signalOf(held)
        expect(held.killGroup!('SIGTERM')).toBe(true)
        expect(calls).toContainEqual([-h, 'SIGTERM'])
        await heldEnded
      } finally { ack.stop(); release() }
    })

    it('a thread ended inside a start it had not made a child for yet answers that start POOL_WORKER_DIED, with no pid', async () => {
      let t = 1_000_000
      const pool = makePool({ now: () => t })
      const rt = runtime(pool)
      const marks = fs.mkdtempSync(path.join(root, 'in-start-death-'))
      const target = rt.spawn('/bin/sh', ['-c', 'while :; do sleep 0.05; done'], quietDetached) as OffLoopChild
      await spawned(target)
      own(target.pid!, true)
      const ended = signalOf(target)
      // Every detached start waits at a gate right after its claim (its cell -1), before its child is made.
      const step = pool.__stallWorkerForTest('gate')
      const ack = watchTimers(POOL_KILL_ACK_MS)
      try {
        const before = pool.progress()!
        const held = rt.spawn('/bin/sh', ['-c', `echo $$ > ${marks}/ran`], quietDetached) as OffLoopChild
        const outcome = offLoopStart(held)!
        const errors: unknown[] = []
        held.on('error', (err: Error & { code?: unknown }) => errors.push(err.code))
        const closed = new Promise<unknown[]>((resolve) => held.once('close', (...a) => resolve(a)))
        await eventually('the thread is inside the held start', () => insideNewStart(pool, before), () => pool.progress())
        expect(target.killGroup!('SIGTERM')).toBe(true)
        await eventually('the signal waited one answer window', () => ack.fired() >= 1, () => ack.fired())
        t += POOL_START_STALL_MS
        expect(await outcome).toEqual({ error: expect.objectContaining({ code: 'POOL_WORKER_DIED' }) })
        expect(await closed).toEqual([null, null])
        expect(errors).toEqual(['POOL_WORKER_DIED'])
        expect(held.pid).toBeUndefined()
        await ended
        expect(fs.existsSync(path.join(marks, 'ran'))).toBe(false)
      } finally { ack.stop(); step() }
    })

    it('outlives the pool that started it', async () => {
      const pool = makePool()
      const rt = runtime(pool)
      const flag = path.join(root, 'outlive-flag')
      const child = rt.spawn('/bin/sh', ['-c', `while [ ! -e ${flag} ]; do sleep 0.05; done; exit 7`], { detached: true, stdio: ['ignore', 'ignore', 'ignore'], env: ENV, offLoop: true } as cp.SpawnOptions) as OffLoopChild
      try {
        await new Promise<void>((resolve) => child.once('spawn', () => resolve()))
        const pid = child.pid!
        own(pid)
        pool.close()
        expect(processRuns(pid)).toBe(true)
        fs.writeFileSync(flag, '')
        await eventually('the run ended by itself', () => !processRuns(pid))
      } finally { fs.writeFileSync(flag, '') }
      // The closed pool follows it no more: a later runtime adopts such a run by its pid and files.
    })
  })

  describe('host_exec', () => {
    let rt: ReturnType<typeof runtime>
    beforeEach(() => { rt = runtime() })

    it('a run is never seen without its pid: a read while it starts waits for it', async () => {
      const stateDir = path.join(root, 'state-read')
      const c = hostExec(rt, stateDir)
      const flag = path.join(root, 'read-flag')
      try {
        for (const detach of [false, true]) {
          const jobId = `hx-offloop-read-${detach ? 'detached' : 'plain'}`
          // It runs until the test lets it end: the read below meets a running run however slow the machine.
          const started = c.run({ jobId, command: `while [ ! -e ${flag} ]; do sleep 0.05; done; echo done`, cwd: home, background: true, ...(detach ? { detach: true, endGroup: true } : {}) })
          try {
            const read = await c.read({ jobId })
            // `unsignalled`: running with no pid a stop could reach.
            expect(read).toMatchObject({ running: true })
            expect(read.unsignalled).toBeUndefined()
            expect((await started).running).toBe(true)
            if (detach) expect(linesOf(stateDir, jobId).find((l) => l.event === 'spawned')?.pid).toEqual(expect.any(Number))
          } finally { fs.writeFileSync(flag, '') }
          await eventually(`${jobId} ended`, async () => !(await c.read({ jobId })).running)
          fs.rmSync(flag, { force: true })
        }
      } finally { fs.writeFileSync(flag, ''); c.close() }
    })

    it('a detached run whose start the stalled pool thread never began is withdrawn and started here, once', async () => {
      const pool = makePool()
      const rt2 = runtime(pool)
      const stateDir = path.join(root, 'state-stall-withdraw')
      const runs = path.join(root, 'stall-withdraw-runs')
      const c = hostExec(rt2, stateDir, { offLoopStartMs: 200 })
      const release = pool.__stallWorkerForTest()
      try {
        await c.run({ jobId: 'hx-offloop-withdrawn', command: `echo $$ >> ${runs}`, cwd: home, detach: true, endGroup: true })
        await eventually('the run ended', async () => !(await c.read({ jobId: 'hx-offloop-withdrawn' })).running)
        expect(await c.read({ jobId: 'hx-offloop-withdrawn' })).toMatchObject({ exitCode: 0 })
        expect(auditOf(stateDir, 'hx-offloop-withdrawn').filter((e) => e !== 'listed')).toEqual(['start', 'spawned', 'end'])
      } finally { release(); c.close() }
      // Let go, the thread passes the withdrawn start by: a start behind it on its line runs, and the run ran once.
      const after = rt2.spawn('/bin/sh', ['-c', 'exit 3'], { detached: true, stdio: ['ignore', 'ignore', 'ignore'], env: ENV, offLoop: true } as cp.SpawnOptions)
      expect(await new Promise((resolve) => after.once('close', (code) => resolve(code)))).toBe(3)
      expect(fs.readFileSync(runs, 'utf8').trim().split('\n')).toHaveLength(1)
    })

    it('a detached run whose start the pool thread is making at the deadline waits for it: no trip, no failure, and it runs once', async () => {
      const pool = makePool()
      const rt2 = runtime(pool)
      const stateDir = path.join(root, 'state-stall-starting')
      const runs = path.join(root, 'stall-starting-runs')
      const warns: Array<[string, Record<string, unknown>?]> = []
      const DEADLINE_MS = 237
      const c = hostExec(rt2, stateDir, { offLoopStartMs: DEADLINE_MS, warn: (m, f) => warns.push([m, f]) })
      // The thread holds right after it claimed the next start: it is making it.
      const release = pool.__stallWorkerForTest('next-start')
      const deadline = watchTimers(DEADLINE_MS)
      let released = false
      try {
        const run = c.run({ jobId: 'hx-offloop-starting', command: `echo $$ >> ${runs}`, cwd: home, detach: true, endGroup: true })
        await eventually('its start deadline ran out', () => deadline.fired() > 0)
        expect(reports.map((r) => r.code)).toEqual([])
        expect(pool.available).toBe(true)
        expect(auditOf(stateDir, 'hx-offloop-starting')).toEqual(['start'])
        release()
        released = true
        await run
        await eventually('the run ended', async () => !(await c.read({ jobId: 'hx-offloop-starting' })).running)
        expect(await c.read({ jobId: 'hx-offloop-starting' })).toMatchObject({ exitCode: 0 })
        expect(auditOf(stateDir, 'hx-offloop-starting').filter((e) => e !== 'listed')).toEqual(['start', 'spawned', 'end'])
        expect(fs.readFileSync(runs, 'utf8').trim().split('\n')).toHaveLength(1)
        expect(pool.available).toBe(true)
        expect(reports.map((r) => r.code)).toEqual([])
        expect(warns).toEqual([[expect.stringMatching(/came late/), expect.objectContaining({ jobId: 'hx-offloop-starting', waitedMs: expect.any(Number), pid: expect.any(Number) })]])
      } finally { deadline.stop(); if (!released) release(); c.close() }
    })

    it('a detached run whose pid the pool thread wrote by the deadline, its message not read yet, is recorded as started: no failure, no signal', async () => {
      const pool = makePool()
      const rt2 = runtime(pool)
      const stateDir = path.join(root, 'state-stall-pid')
      const runs = path.join(root, 'stall-pid-runs')
      const DEADLINE_MS = 239
      const c = hostExec(rt2, stateDir, { offLoopStartMs: DEADLINE_MS })
      // The thread holds right after it wrote the next start's pid, before its 'spawn' message.
      const release = pool.__stallWorkerForTest('after-pid')
      const signals: unknown[][] = []
      const kill = process.kill.bind(process)
      vi.spyOn(process, 'kill').mockImplementation(((pid: number, signal?: string | number) => {
        if (signal !== 0 && signal !== undefined) signals.push([pid, signal])
        return kill(pid, signal)
      }) as typeof process.kill)
      let released = false
      try {
        const run = c.run({ jobId: 'hx-offloop-pid', command: `echo $$ >> ${runs}`, cwd: home, detach: true, endGroup: true })
        // Recorded with its pid while the thread still holds its message: read from its cell at the deadline.
        await eventually('its start was recorded', () => linesOf(stateDir, 'hx-offloop-pid').some((l) => l.event === 'spawned' || l.event === 'end'), () => auditOf(stateDir, 'hx-offloop-pid'))
        expect(auditOf(stateDir, 'hx-offloop-pid').filter((e) => e !== 'listed').slice(0, 2)).toEqual(['start', 'spawned'])
        const pid = linesOf(stateDir, 'hx-offloop-pid').find((l) => l.event === 'spawned')!.pid!
        own(pid, true)
        release()
        released = true
        await run
        await eventually('the run ended', async () => !(await c.read({ jobId: 'hx-offloop-pid' })).running)
        expect(await c.read({ jobId: 'hx-offloop-pid' })).toMatchObject({ exitCode: 0 })
        expect(auditOf(stateDir, 'hx-offloop-pid').filter((e) => e !== 'listed')).toEqual(['start', 'spawned', 'end'])
        expect(fs.readFileSync(runs, 'utf8').trim().split('\n')).toHaveLength(1)
        // No signal from this side reached it or its group (a late SIGKILL would go out on its 'spawn').
        expect(signals.filter(([p]) => p === pid || p === -pid)).toEqual([])
        expect(pool.available).toBe(true)
        expect(reports.map((r) => r.code)).toEqual([])
      } finally { if (!released) release(); c.close() }
    })

    it('20 detached runs on a slow thread that makes progress: none trips the pool or fails, and each starts once', async () => {
      const pool = makePool()
      const rt2 = runtime(pool)
      const stateDir = path.join(root, 'state-slow-thread')
      const marks = fs.mkdtempSync(path.join(root, 'slow-thread-'))
      const N = 20
      // Long enough for the thread to make one start after the last call (its progress), short of the test.
      const DEADLINE_MS = 3_001
      let calls = 0
      const c = hostExec(rt2, stateDir, {
        offLoopStartMs: DEADLINE_MS,
        spawn: (cmd, args, opts) => { if ((opts as { offLoop?: boolean }).offLoop) calls++; return rt2.spawn(cmd, args, opts) },
      })
      // Every detached start waits at a gate right after its claim: the thread goes one start per step of the test.
      const step = pool.__stallWorkerForTest('gate')
      const deadline = watchTimers(DEADLINE_MS)
      let opened = false
      try {
        const ids = Array.from({ length: N }, (_, i) => `hx-offloop-slow-${i}`)
        const started = ids.map((jobId, i) => c.run({ jobId, command: `echo $$ >> ${marks}/${i}`, cwd: home, detach: true, endGroup: true }))
        await eventually('every run called its start', () => calls === N, () => calls)
        // One start through after the last call: the thread made progress since each of them.
        step(1)
        await eventually('the deadlines ran out', () => deadline.fired() >= N - 1, () => deadline.fired())
        expect(pool.available).toBe(true)
        expect(reports.map((r) => r.code)).toEqual([])
        step()
        opened = true
        await Promise.all(started)
        for (const jobId of ids) await eventually(`${jobId} ended`, async () => !(await c.read({ jobId })).running)
        for (const [i, jobId] of ids.entries()) {
          expect(await c.read({ jobId }), jobId).toMatchObject({ exitCode: 0 })
          expect(auditOf(stateDir, jobId).filter((e) => e !== 'listed'), jobId).toEqual(['start', 'spawned', 'end'])
          expect(fs.readFileSync(path.join(marks, String(i)), 'utf8').trim().split('\n'), jobId).toHaveLength(1)
        }
        expect(pool.available).toBe(true)
        expect(reports.map((r) => r.code)).toEqual([])
      } finally { deadline.stop(); if (!opened) step(); c.close() }
    })

    it('a run with pipes runs on past a close of the pool, and ends by itself', async () => {
      const pool = makePool()
      const rt2 = runtime(pool)
      const stateDir = path.join(root, 'state-survive')
      const c = hostExec(rt2, stateDir)
      const flag = path.join(root, 'survive-flag')
      const mark = path.join(root, 'survive-pid')
      try {
        await c.run({ jobId: 'hx-offloop-survive', command: `echo $$ > ${mark}; while [ ! -e ${flag} ]; do sleep 0.05; done; echo after`, cwd: home, background: true })
        await eventually('the run is going', () => written(mark))
        pidIn(mark)
        try { pool.close() } finally { fs.writeFileSync(flag, '') }
        await eventually('the run ended', async () => !(await c.read({ jobId: 'hx-offloop-survive' })).running)
        expect(await c.read({ jobId: 'hx-offloop-survive' })).toMatchObject({ exitCode: 0, signal: null })
      } finally { fs.writeFileSync(flag, ''); c.close() }
    })

    it('a rollback that ends the runs while one starts: that one is never told to go, its start says so, and a drain has no run of it to wait for', async () => {
      const stateDir = path.join(root, 'state-rollback')
      const ran = path.join(root, 'rollback-ran')
      let c: ReturnType<typeof hostExec> | null = null
      let ended = -1
      let drained: Promise<void> | null = null
      c = hostExec(rt, stateDir, {
        // The end comes after the start was handed to the pool, before its pid came back; the drain right after it.
        spawn: (cmd, args, opts) => {
          const child = rt.spawn(cmd, args, opts)
          if (ended < 0) { ended = c!.endForRollback(); drained = c!.untilEnded(600_000) }
          return child
        },
      })
      // The disk holds the run's 'spawned' line: what comes after that write in its start waits too.
      let release: () => void = () => {}
      const opened = new Promise<void>((r) => { release = r })
      const held: string[] = []
      const append = fs.promises.appendFile.bind(fs.promises)
      vi.spyOn(fs.promises, 'appendFile').mockImplementation((async (file: fs.PathLike, data: string, opts?: fs.WriteFileOptions) => {
        if (String(file).startsWith(stateDir) && String(data).includes('"event":"spawned"')) { held.push(String(file)); await opened }
        return append(file, data, opts)
      }) as typeof fs.promises.appendFile)
      try {
        // Its wrapper waits at its gate while its pid is put on record (host-exec-core.ts tellToGo):
        // a rollback that comes then finds a run that has not started, and it is never told to go.
        // Were it told, it would say so and ignore TERM (only a SIGKILL would end it).
        const running = c.run({ jobId: 'hx-offloop-rollback', command: `echo ran > ${ran}; trap '' TERM; sleep 600`, cwd: home, background: true, detach: true, endGroup: true })
        running.catch(() => { /* read below */ })
        try {
          await eventually('the run\'s spawned line waits for the disk', () => held.length > 0)
          // The drain's own steps are microtasks: over by the next turn.
          await new Promise((r) => setImmediate(r))
        } finally { release() }
        await expect(running).rejects.toMatchObject({ code: 'daemon_going' })
        // Its wrapper leads its group: ended at the test's end if a regression leaves it.
        const wrapperPid = linesOf(stateDir, 'hx-offloop-rollback').find((l) => l.event === 'spawned')?.pid
        if (wrapperPid) own(wrapperPid, true)
        expect(ended).toBe(1)
        await drained
        // Nothing ran, and nothing of it is a run: its end line carries only why it was not started.
        const events = auditOf(stateDir, 'hx-offloop-rollback').filter((e) => e !== 'listed')
        expect(events).toEqual(['start', 'spawned', 'end'])
        await expect(c.read({ jobId: 'hx-offloop-rollback' })).rejects.toThrow(/no job hx-offloop-rollback/)
        expect(wrapperPid).toEqual(expect.any(Number))
        await eventually('its wrapper is gone', () => { try { process.kill(wrapperPid!, 0); return false } catch { return true } })
        expect(fs.existsSync(ran)).toBe(false)
      } finally { c.close() }
    })

    // The server sends `resumable` with `detach`: to an update such a run is a detached one, left
    // to the next process manager. 2026-12-18: any end asked while it waited at its gate refused
    // it (daemon_going, its wrapper killed), so each update dropped the starts it overtook.
    for (const [name, key, update] of [
      ['a plain update', 'plain', (c: ReturnType<typeof hostExec>) => c.endForUpdate('the Walnut server on this host is being updated', 'resumable')],
      ['a forced update', 'forced', (c: ReturnType<typeof hostExec>) => c.endForUpdate('the Walnut server on this host is being replaced')],
    ] as Array<[string, string, (c: ReturnType<typeof hostExec>) => number]>) {
      it(`${name} that ends the runs while a resumable detached one starts: it is told to go all the same, the next process manager adopts it, and it runs to its end`, async () => {
        const stateDir = path.join(root, `state-update-${key}`)
        const jobId = `hx-offloop-update-${key}`
        const ran = path.join(root, `update-${key}-ran`)
        const flag = path.join(root, `update-${key}-flag`)
        let c: ReturnType<typeof hostExec> | null = null
        let next: ReturnType<typeof hostExec> | null = null
        let asked = false
        c = hostExec(rt, stateDir, {
          // The update comes after the start was handed to the pool, before its pid came back.
          spawn: (cmd, args, opts) => {
            const child = rt.spawn(cmd, args, opts)
            if (!asked) { asked = true; update(c!) }
            return child
          },
        })
        let release: () => void = () => {}
        const opened = new Promise<void>((r) => { release = r })
        const held: string[] = []
        const append = fs.promises.appendFile.bind(fs.promises)
        vi.spyOn(fs.promises, 'appendFile').mockImplementation((async (file: fs.PathLike, data: string, opts?: fs.WriteFileOptions) => {
          if (String(file).startsWith(stateDir) && String(data).includes('"event":"spawned"')) { held.push(String(file)); await opened }
          return append(file, data, opts)
        }) as typeof fs.promises.appendFile)
        try {
          const running = c.run({ jobId, command: `echo ran > ${ran}; while [ ! -e ${flag} ]; do sleep 0.05; done; echo after`, cwd: home, background: true, detach: true, endGroup: true, resumable: true })
          running.catch(() => { /* read below */ })
          try {
            await eventually('the run\'s spawned line waits for the disk', () => held.length > 0)
            expect(asked).toBe(true)
          } finally { release() }
          expect(await running).toMatchObject({ jobId, running: true, detached: true, resumable: true })
          // Its wrapper leads its group: ended at the test's end if it is still there. (Told on its
          // registry entry while its `spawned` line was held, the run may be answered before that line is on disk.)
          const spawnedPid = () => linesOf(stateDir, jobId).find((l) => l.event === 'spawned')?.pid
          await eventually('its spawned line is in the audit', () => spawnedPid() !== undefined)
          const wrapperPid = spawnedPid()
          expect(wrapperPid).toEqual(expect.any(Number))
          own(wrapperPid!, true)
          await eventually('its command runs', () => written(ran))
          expect(auditOf(stateDir, jobId).filter((e) => e === 'end' || e === 'ended-by-update')).toEqual([])
          // The next process manager on this state follows it to its end.
          next = hostExec(rt, stateDir)
          expect(await next.read({ jobId })).toMatchObject({ running: true, detached: true })
          expect(auditOf(stateDir, jobId)).toContain('adopted')
          fs.writeFileSync(flag, '')
          await eventually('the run ended', async () => !(await next!.read({ jobId })).running)
          expect(await next.read({ jobId })).toMatchObject({ running: false, exitCode: 0, signal: null })
        } finally { fs.writeFileSync(flag, ''); next?.close(); c.close() }
      })
    }

    it('a detached start that fails ends the run with node\'s error, its end line written, its log closed', async () => {
      const stateDir = path.join(root, 'state-fail')
      const missing = path.join(root, 'no-such-wrapper')
      // The wrapper's own program is not there: the start itself fails, on the pool's thread.
      const c = hostExec(rt, stateDir, { spawn: (cmd, args, opts) => rt.spawn(cmd === '/bin/sh' && (opts as { offLoop?: boolean }).offLoop ? missing : cmd, args, opts) })
      try {
        const r = await c.run({ jobId: 'hx-offloop-fail', command: 'echo never', cwd: home, detach: true, endGroup: true })
        await eventually('the run ended', async () => !(await c.read({ jobId: 'hx-offloop-fail' })).running)
        expect(await c.read({ jobId: 'hx-offloop-fail' })).toMatchObject({ running: false, exitCode: null })
        expect(auditOf(stateDir, 'hx-offloop-fail')).toEqual(['start', 'end'])
        expect(linesOf(stateDir, 'hx-offloop-fail').at(-1)?.error).toMatch(/ENOENT/)
        if ('logFile' in r) await eventually('this process holds no descriptor on the run\'s log', () => descriptorsOn(r.logFile).length === 0)
      } finally { c.close() }
    })
  })
})
