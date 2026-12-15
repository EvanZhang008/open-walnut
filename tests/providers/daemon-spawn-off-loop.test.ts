/**
 * The daemon runtime's trigger checks and host_exec runs start their children off the server's
 * event loop (daemon-child-spawn.ts "Off the event loop", spawn-pool.ts).
 *
 * Why: a child start holds the thread that makes it until the child has exec'd. 2026-12-15, one
 * Linux host's server (Bun 1.4.4, kernel 5.10, open-file limit 65535): its loop thread made 59,068
 * starts in 19 h and was held 4,339 s by them (trigger checks about 2,770 s, the host_exec wrapper
 * 1,528 s), 35 to 1,107 ms a start, because the child looks at every possible descriptor before it
 * exec's. Held here, with the runtime's own wiring (a real pool, umask 077, createDaemonChildSpawn):
 *   - the loop thread starts none of these children (blocking-calls.ts counts every start made on
 *     it), and is held no longer than LOOP_BUDGET_MS while they start;
 *   - what the caller sees stays node's: output, exit code, stdin, env, cwd, a start that fails
 *     (ENOENT, EACCES: 'error' then 'close' with the negative errno, never 'exit', and nothing
 *     before spawn() returns), a timeout from the call that ends the whole group, a kill before
 *     the start (nothing runs);
 *   - a pool that cannot be used (tripped, or its thread cannot start) starts on this thread, as
 *     before, and that is told;
 *   - a pool that closes with starts in flight leaves none of them running;
 *   - a host_exec run is never seen without its pid, its audit keeps start, spawned, end, and an
 *     update that ends the runs while one starts ends that one too.
 *
 * MACHINE SAFETY: temp dirs only; the children are /bin/sh builtins, sleep and cat.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as cp from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createDaemonChildSpawn, type OffLoopChild } from '../../src/providers/daemon-child-spawn.js'
import { createSpawnPool, POOL_DEATHS_TO_TRIP, type SpawnPool } from '../../src/providers/spawn-pool.js'
import { runCheckProcess } from '../../src/providers/trigger-check-core.js'
import { createHostExec, type HostExecDeps } from '../../src/providers/host-exec-core.js'
import { _resetBlockingCallsForTesting, installBlockingCallTiming, takeChildStarts } from '../../src/core/blocking-calls.js'
import { guardedPath } from '../setup/exec-guard.js'
import { longestLoopHold } from '../helpers/loop-sqlite-verdict.js'
import { eventually, processRuns } from '../helpers/wall-clock-cures.js'

const isBun = !!process.versions.bun
/**
 * The longest the loop may be held while the children start. Far above an idle loop's gaps on a
 * loaded host (50 to 70 ms there, the CPU quota's), far below one start on it (p50 about 95 ms,
 * up to 400).
 */
const LOOP_BUDGET_MS = 250

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-spawn-off-loop-')))
const home = path.join(root, 'home')
fs.mkdirSync(home, { recursive: true })
const ENV = { PATH: guardedPath([], '/usr/bin:/bin'), HOME: home, OFF_LOOP_MARK: 'runtime' }

afterAll(() => { if (root.includes('walnut-spawn-off-loop-')) fs.rmSync(root, { recursive: true, force: true }) })

const pools: SpawnPool[] = []
const reports: Array<{ code?: unknown; message: string }> = []
afterEach(() => { for (const p of pools.splice(0)) p.close(); reports.length = 0; vi.restoreAllMocks() })

/** The runtime's own wiring (daemon-standalone.ts): a pool with umask 077, and the child functions over it. */
function runtime(pool: SpawnPool | null = makePool()) {
  return createDaemonChildSpawn({
    spawn: cp.spawn, execFile: cp.execFile, execFileSync: cp.execFileSync, execSync: cp.execSync,
    umask: (mask?: number) => (mask === undefined ? process.umask() : process.umask(mask)),
    ...(pool ? { pool } : {}),
  }, { env: ENV, cwd: () => undefined, umask: 0o077 })
}
function makePool(): SpawnPool {
  const p = createSpawnPool({ umask: 0o077, onError: (err) => reports.push(err as { code?: unknown; message: string }) })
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

describe.skipIf(!isBun)('daemon runtime: trigger checks and host_exec runs start off the event loop', () => {
  it('the loop thread starts none of them, and is held under the budget meanwhile', async () => {
    const rt = runtime()
    const stateDir = path.join(root, 'state-loop')
    const c = hostExec(rt, stateDir)
    try {
      const { result, starts, commands, holdMs } = await startsOnThisThread(async () => {
        const checks = await Promise.all(Array.from({ length: 8 }, (_, i) =>
          runCheckProcess(check(`cat; echo " $OFF_LOOP_MARK $(umask) ${i}"`), `in${i}`, { childProcess: { spawn: rt.spawn, env: ENV } })))
        const plain = await c.run({ jobId: 'hx-offloop-plain', command: 'echo plain; exit 4', cwd: home })
        const detached = await c.run({ jobId: 'hx-offloop-detached', command: 'echo detached; exit 5', cwd: home, detach: true, endGroup: true })
        return { checks, plain, detached }
      })
      expect(starts, `children started on the loop thread: ${commands.join(', ')}`).toBe(0)
      expect(holdMs, `the loop was held ${Math.round(holdMs)} ms`).toBeLessThan(LOOP_BUDGET_MS)
      // What the callers get is what node's start gave them: output, stdin, env, the umask, exit codes.
      result.checks.forEach((r, i) => expect(r).toMatchObject({ exitCode: 0, signal: null, timedOut: false, stdout: `in${i} runtime 0077 ${i}\n` }))
      expect(result.plain).toMatchObject({ exitCode: 4, output: 'plain\n' })
      await eventually('the detached run ended', async () => !(await c.read({ jobId: 'hx-offloop-detached' })).running)
      expect(await c.read({ jobId: 'hx-offloop-detached' })).toMatchObject({ exitCode: 5 })
      expect(fs.readFileSync(result.detached.logFile, 'utf8')).toBe('detached\n')
      expect(auditOf(stateDir, 'hx-offloop-plain')).toEqual(['start', 'end'])
      // 'listed' (its start time, once ps named it: host-exec-adopt.ts) comes when the run was still there to name.
      const events = auditOf(stateDir, 'hx-offloop-detached')
      expect(events.filter((e) => e !== 'listed')).toEqual(['start', 'spawned', 'end'])
      if (events.includes('listed')) expect(events.indexOf('listed')).toBeGreaterThan(events.indexOf('spawned'))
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

  it('a check past its timeout ends with its whole group, the time counted from the call', async () => {
    const rt = runtime()
    const pids = path.join(root, 'timeout-pids')
    const t0 = performance.now()
    const r = await runCheckProcess(check(`sleep 60 & echo $! > ${pids}; echo $$ >> ${pids}; wait`, { timeoutSeconds: 1 }), '', { childProcess: { spawn: rt.spawn, env: ENV } })
    expect(r.timedOut).toBe(true)
    expect(r.signal).toBe('SIGKILL')
    expect(performance.now() - t0).toBeGreaterThanOrEqual(1000)
    const group = fs.readFileSync(pids, 'utf8').trim().split('\n').map(Number)
    expect(group).toHaveLength(2)
    await eventually('every process of the check\'s group ended', () => group.every((pid) => !processRuns(pid)), () => group.filter(processRuns))
  })

  it('a check aborted before its start runs never starts it; aborted later, its group ends', async () => {
    const rt = runtime()
    const marks = fs.mkdtempSync(path.join(root, 'abort-'))
    // A line of starts ahead of it: the last one still waits its turn on the pool's thread.
    const ahead = Array.from({ length: 12 }, (_, i) => runCheckProcess(check(`touch ${marks}/ahead-${i}`), '', { childProcess: { spawn: rt.spawn, env: ENV } }))
    const ac = new AbortController()
    const last = runCheckProcess(check(`touch ${marks}/last; sleep 60`), '', { childProcess: { spawn: rt.spawn, env: ENV }, signal: ac.signal })
    ac.abort()
    expect(await last).toMatchObject({ exitCode: null, signal: 'SIGKILL' })
    await Promise.all(ahead)
    expect(fs.existsSync(path.join(marks, 'last'))).toBe(false)
    // Started, then aborted: its group is signalled (the child set it joined is left at its close).
    const children = new Set<number>()
    const ac2 = new AbortController()
    const running = runCheckProcess(check(`echo $$ > ${marks}/pid; sleep 60`), '', { childProcess: { spawn: rt.spawn, env: ENV }, signal: ac2.signal, children })
    await eventually('the check runs', () => fs.existsSync(path.join(marks, 'pid')) && fs.readFileSync(path.join(marks, 'pid'), 'utf8').trim() !== '')
    const pid = Number(fs.readFileSync(path.join(marks, 'pid'), 'utf8'))
    expect([...children]).toEqual([pid])
    ac2.abort()
    expect(await running).toMatchObject({ signal: 'SIGKILL' })
    expect(children.size).toBe(0)
    await eventually('the aborted check ended', () => !processRuns(pid))
  })

  it('a pool that cannot be used starts on this thread, as before, and says why', async () => {
    // Tripped: its thread ended POOL_DEATHS_TO_TRIP times within the window.
    const pool = makePool()
    for (let i = 0; i < POOL_DEATHS_TO_TRIP; i++) {
      const child = pool.spawn('sleep', ['30'], { stdio: 'ignore' })
      child.on('error', () => { /* POOL_WORKER_DIED, expected */ })
      pool.__terminateWorkerForTest()
      await eventually(`death ${i + 1} told`, () => reports.filter((r) => r.code === 'POOL_WORKER_DIED').length > i)
    }
    expect(pool.available).toBe(false)
    expect(reports.map((r) => r.code)).toContain('POOL_TRIPPED')
    const rt = runtime(pool)
    const { result, starts } = await startsOnThisThread(() => runCheckProcess(check('echo here'), '', { childProcess: { spawn: rt.spawn, env: ENV } }))
    expect(result).toMatchObject({ exitCode: 0, stdout: 'here\n' })
    expect(starts).toBe(1)
    // A thread that cannot start: told (POOL_START_FAILED), and the start is made here.
    const broken = makePool()
    vi.stubGlobal('Worker', class { constructor() { throw new Error('no threads here') } })
    try {
      const rt2 = runtime(broken)
      const started = await startsOnThisThread(() => runCheckProcess(check('echo still'), '', { childProcess: { spawn: rt2.spawn, env: ENV } }))
      expect(started.result).toMatchObject({ exitCode: 0, stdout: 'still\n' })
      expect(started.starts).toBe(1)
      expect(reports.find((r) => r.code === 'POOL_START_FAILED')?.message).toMatch(/no threads here/)
    } finally { vi.unstubAllGlobals() }
  })

  it('a pool that closes with starts in flight leaves none of them running', async () => {
    const pool = makePool()
    const rt = runtime(pool)
    const mark = `walnut-off-loop-close-${process.pid}-${Date.now()}`
    const runs = Array.from({ length: 8 }, () => runCheckProcess(check(`sleep 60 # ${mark}`), '', { childProcess: { spawn: rt.spawn, env: ENV } }))
    // One heard of as started, the rest anywhere between queued and started.
    await new Promise((r) => setImmediate(r))
    pool.close()
    const results = await Promise.all(runs)
    for (const r of results) expect(r.exitCode).toBeNull()
    const marked = () => cp.execFileSync('ps', ['-eo', 'args'], { encoding: 'utf8' }).split('\n').filter((l) => l.includes(mark))
    await eventually('no check of the closed pool runs', () => marked().length === 0, marked)
  })

  it('a detached run outlives the pool that started it', async () => {
    const pool = makePool()
    const rt = runtime(pool)
    const flag = path.join(root, 'outlive-flag')
    const child = rt.spawn('/bin/sh', ['-c', `while [ ! -e ${flag} ]; do sleep 0.05; done; exit 7`], { detached: true, stdio: ['ignore', 'ignore', 'ignore'], env: ENV, offLoop: true } as cp.SpawnOptions) as OffLoopChild
    await new Promise<void>((resolve) => child.once('spawn', () => resolve()))
    const pid = child.pid!
    pool.close()
    expect(processRuns(pid)).toBe(true)
    fs.writeFileSync(flag, '')
    await eventually('the run ended by itself', () => !processRuns(pid))
    // The closed pool follows it no more: a later runtime adopts such a run by its pid and files.
  })

  describe('host_exec', () => {
    let rt: ReturnType<typeof runtime>
    beforeEach(() => { rt = runtime() })

    it('a run is never seen without its pid: a read while it starts waits for it', async () => {
      const stateDir = path.join(root, 'state-read')
      const c = hostExec(rt, stateDir)
      try {
        for (const detach of [false, true]) {
          const jobId = `hx-offloop-read-${detach ? 'detached' : 'plain'}`
          const started = c.run({ jobId, command: 'sleep 1; echo done', cwd: home, background: true, ...(detach ? { detach: true, endGroup: true } : {}) })
          const read = await c.read({ jobId })
          // `unsignalled`: running with no pid a stop could reach.
          expect(read).toMatchObject({ running: true })
          expect(read.unsignalled).toBeUndefined()
          expect((await started).running).toBe(true)
          if (detach) expect(linesOf(stateDir, jobId).find((l) => l.event === 'spawned')?.pid).toEqual(expect.any(Number))
          await eventually(`${jobId} ended`, async () => !(await c.read({ jobId })).running)
        }
      } finally { c.close() }
    })

    it('an update that ends the runs while one starts ends that one too, as a running run', async () => {
      const stateDir = path.join(root, 'state-update')
      let c: ReturnType<typeof hostExec> | null = null
      let ended = -1
      c = hostExec(rt, stateDir, {
        // The end comes after the start was handed to the pool, before its pid came back.
        spawn: (cmd, args, opts) => { const child = rt.spawn(cmd, args, opts); queueMicrotask(() => { ended = c!.endForUpdate('updating') }); return child },
      })
      try {
        const r = await c.run({ jobId: 'hx-offloop-update', command: 'sleep 60', cwd: home })
        expect(ended).toBe(1)
        expect(r).toMatchObject({ running: false, exitCode: null, signal: 'SIGTERM' })
        expect(auditOf(stateDir, 'hx-offloop-update')).toEqual(['start', 'ended-by-update', 'end'])
        expect(fs.readFileSync(r.logFile, 'utf8')).toContain('[walnut] updating')
      } finally { c.close() }
    })

    it('a start that fails ends the run with node\'s error, its end line written', async () => {
      const stateDir = path.join(root, 'state-fail')
      const c = hostExec(rt, stateDir, { shell: path.join(root, 'no-such-shell') })
      try {
        const r = await c.run({ jobId: 'hx-offloop-fail', command: 'echo never', cwd: home })
        expect(r).toMatchObject({ running: false, exitCode: null })
        expect(auditOf(stateDir, 'hx-offloop-fail')).toEqual(['start', 'end'])
        expect(linesOf(stateDir, 'hx-offloop-fail').at(-1)?.error).toMatch(/ENOENT/)
      } finally { c.close() }
    })
  })
})
