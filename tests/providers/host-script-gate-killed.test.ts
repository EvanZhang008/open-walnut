/**
 * A detached run whose process manager is killed before it told the run to go never runs, and the
 * next process manager says so (src/providers/detached-run.ts GATE, host-script-detached.ts record
 * and release, host-exec-core.ts tellToGo).
 *
 * The cases of tests/providers/host-script-gate.test.ts that need a process manager to die: it is
 * a real process here (tests/helpers/host-exec-core-proc.ts) that kills itself at a named moment
 * of a start (HOST_EXEC_PROC_DIE_AT), or is killed by the test while one of its writes never comes
 * back (HOST_EXEC_PROC_FAULT). What is held:
 *   - a wrapper whose process manager died before the word ends by itself (it reads the end of its
 *     pipe), having run nothing: a script before its folder is in its place, a script in its
 *     place, a host_exec run before and after its pid is in the audit;
 *   - the pipe's other end is the process manager's alone: a run it started after does not keep
 *     the waiting wrapper alive once the process manager is gone;
 *   - what the next one says of each: a script with nothing in its place is started, once; one in
 *     its place that was never told reads as never started (255), kept; a host_exec run reads as
 *     ended with no exit code and no output;
 *   - two process managers asked for one script id at once run it once and answer the same;
 *   - the worst a cleanup of the temp names can do, wrong about whether their writer is alive: the
 *     start it took the folder from fails and says the script was not started.
 *
 * No moment is a sleep: a process manager dies at its point, and "the wrapper ended" is read from
 * the wrapper (its pid and its command line, never the pid alone).
 *
 * MACHINE SAFETY: every path is a temp dir; the commands are sh builtins and sleep; the signals
 * are a helper process's SIGKILL of itself, this file's of the helpers it started (by their
 * handles), and of a process group only while it is still this file's own
 * (tests/helpers/own-process-group.ts).
 */
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { ChildProcess } from 'node:child_process'
import { guardedPath } from '../setup/exec-guard.js'
import { ownGroups } from '../helpers/own-process-group.js'
import { startCoreProc, wrapperRuns, wrappersIn } from '../helpers/host-exec-core-proc-client.js'
import { gateShells, probeKilledStarter } from '../helpers/detached-gate-probe.js'
import { createHostExec } from '../../src/providers/host-exec-core.js'
import { GATE_REFUSED } from '../../src/providers/detached-run.js'

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-host-script-gate-killed-')))
const home = path.join(root, 'home')
const taskDirRoot = path.join(root, 'tasks')
const PATH = guardedPath([], '/usr/bin:/bin')
const TASK = 'gate-killed-task-1'
fs.mkdirSync(home, { recursive: true })
const procs: ChildProcess[] = []
const cores: Array<ReturnType<typeof createHostExec>> = []
const own = ownGroups(root)

afterEach(() => { vi.restoreAllMocks() })
afterAll(() => {
  for (const p of procs) { try { p.kill('SIGKILL') } catch { /* gone */ } }
  for (const c of cores) c.close()
  own.killAll()
  if (root.includes('walnut-host-script-gate-killed-')) fs.rmSync(root, { recursive: true, force: true })
})

type Result = { code: number | null; stdout: string; stderr: string; timedOut: boolean; truncated: boolean }
type View = Record<string, unknown> & { running: boolean }
type Wrapper = { pid: number; exitFile: string }
let started = 0

/** A process manager in its own process, its detached wrappers written down as it starts them. */
async function processManager(stateDir: string, env: Record<string, string> = {}) {
  const spawnLog = path.join(root, `spawned-${++started}.log`)
  const d = await startCoreProc({ stateDir, taskDirRoot, home, env: { ...process.env, PATH, HOST_EXEC_PROC_SPAWN_LOG: spawnLog, ...env } })
  procs.push(d.proc)
  const wrappers = (): Wrapper[] => wrappersIn(spawnLog)
  /** The wrapper of a run, once this process manager started it. */
  const wrapperOf = (id: string): Promise<Wrapper> => vi.waitFor(() => {
    const w = wrappers().find((x) => x.exitFile.includes(id))
    expect(w, `the wrapper of ${id}`).toBeDefined()
    own.leader(w!.pid)
    return w!
  }, { timeout: 30_000, interval: 20 })
  return Object.assign(d, { wrappers, wrapperOf })
}
/** A wrapper ended: no process has its pid with its run's exit file on its command line. */
const gone = (w: Wrapper): Promise<void> => vi.waitFor(() => expect(wrapperRuns(w), `the wrapper ${w.pid} of ${w.exitFile} still runs`).toBe(false), { timeout: 30_000, interval: 20 })
const scriptsOf = (stateDir: string) => path.join(stateDir, 'host-script')
const tempsOf = (stateDir: string): string[] => { try { return fs.readdirSync(scriptsOf(stateDir)).filter((n) => n.endsWith('.t')) } catch { return [] } }
/** A script that says it ran (one line per run in `counter`), prints `lines` lines and exits 5. */
const scriptReq = (scriptId: string, counter: string, lines = 2) => ({
  scriptId, detach: true, args: [], timeoutMs: 30_000,
  script: `echo run >> '${counter}'; i=1; while [ $i -le ${lines} ]; do echo out-$i; i=$((i+1)); sleep 0.1; done; exit 5`,
})
/** A detached host_exec run that says it ran, prints one line and exits 4. */
const runReq = (jobId: string, counter: string) => ({ jobId, taskId: TASK, command: `echo run >> '${counter}'; echo out; exit 4`, detach: true, endGroup: true, background: true })
/** A detached run that goes on (30 s at most), for as long as its test needs one beside another. */
const siblingReq = (jobId: string) => ({ jobId, taskId: TASK, command: 'echo started; sleep 30', detach: true, endGroup: true, background: true })
/** What the next process manager answers for a script in its place whose wrapper was never told to go: it never started. */
const NEVER_STARTED: Result = { code: 255, stdout: '', stderr: 'walnut: the login shell never started the script', timedOut: false, truncated: false }

describe('a detached script whose process manager is killed before it told the script to go', { retry: 0 }, () => {
  for (const [point, what] of [
    ['meta-write', 'inside the write of its pid'],
    ['start', 'its folder whole under its temp name, before it is put in its place'],
  ] as const) {
    it(`killed ${what}: its wrapper ends by itself, nothing ran, nothing of the run is in its place, and the next one starts it, once`, async () => {
      const stateDir = path.join(root, `script-${point}`)
      const id = `hs-gk-${point}-01`
      const counter = path.join(root, `script-${point}.runs`)
      const a = await processManager(stateDir, { HOST_EXEC_PROC_DIE_AT: point })
      void a.ask('script', scriptReq(id, counter)).catch(() => {})
      await a.exited
      // Its wrapper was started (before the pid could be written) and waited for the word.
      const w = await a.wrapperOf(id)
      await gone(w)
      expect(fs.existsSync(counter)).toBe(false)
      expect(fs.existsSync(path.join(scriptsOf(stateDir), id))).toBe(false)
      expect(tempsOf(stateDir).filter((n) => n.startsWith(`${id}.`))).toHaveLength(1)

      const b = await processManager(stateDir)
      const result = await b.ask<Result>('script', scriptReq(id, counter))
      expect(result).toMatchObject({ code: 5, stdout: 'out-1\nout-2\n', timedOut: false })
      expect(fs.readFileSync(counter, 'utf8')).toBe('run\n')
      expect(await b.ask('script', scriptReq(id, counter))).toEqual(result)
      // What the killed one left under a temp name is removed by the next one (its process is gone).
      await vi.waitFor(() => expect(tempsOf(stateDir)).toEqual([]), { timeout: 20_000, interval: 50 })
      await b.kill()
    }, 90_000)
  }

  it('killed once its folder is in its place and before the word: its wrapper ends by itself, nothing ran, and the next one answers that it never started, the same when asked again, and starts nothing', async () => {
    const stateDir = path.join(root, 'script-pid-written')
    const id = 'hs-gk-placed-01'
    const counter = path.join(root, 'script-pid-written.runs')
    const a = await processManager(stateDir, { HOST_EXEC_PROC_DIE_AT: 'pid-written' })
    void a.ask('script', scriptReq(id, counter)).catch(() => {})
    await a.exited
    const w = await a.wrapperOf(id)
    await gone(w)
    expect(fs.existsSync(counter)).toBe(false)
    // In its place, naming the wrapper that waited.
    expect(JSON.parse(fs.readFileSync(path.join(scriptsOf(stateDir), id, 'meta.json'), 'utf8'))).toMatchObject({ scriptId: id, pid: w.pid, daemonPid: a.pid })

    const b = await processManager(stateDir)
    expect(await b.ask('script', scriptReq(id, counter))).toEqual(NEVER_STARTED)
    expect(await b.ask('script', scriptReq(id, counter))).toEqual(NEVER_STARTED)
    expect(fs.existsSync(counter)).toBe(false)
    expect(b.wrappers()).toEqual([])
    await b.kill()
  }, 90_000)

  it('the write of its pid never comes back and the process manager is killed: the waiting wrapper ends, though a run started after it goes on', async () => {
    const stateDir = path.join(root, 'script-hangs')
    const id = 'hs-gk-hangs-01'
    const counter = path.join(root, 'script-hangs.runs')
    // The start waits for its record far longer than this test takes: the wrapper is still at its gate when the process manager is killed.
    const a = await processManager(stateDir, { HOST_EXEC_PROC_FAULT: `pid-write-hangs:${id}`, HOST_EXEC_PROC_WRITE_WAIT_MS: '600000' })
    void a.ask('script', scriptReq(id, counter)).catch(() => {})
    const w = await a.wrapperOf(id)
    // A run started after the wrapper: were the pipe's writing end handed down to it, the wrapper would never read the pipe's end.
    await a.ask('run', siblingReq('hx-gk-beside-script-01'))
    const beside = await a.wrapperOf('hx-gk-beside-script-01')
    expect(wrapperRuns(w)).toBe(true)
    await a.kill()
    await gone(w)
    expect(fs.existsSync(counter)).toBe(false)
    expect(wrapperRuns(beside)).toBe(true)
    expect(own.signal(beside.pid, 'SIGKILL')).toBe(true)
    await gone(beside)
  }, 90_000)

  it('two process managers asked for one script id at once: it runs once, and both answer that run', async () => {
    const stateDir = path.join(root, 'script-two')
    const id = 'hs-gk-two-01'
    const counter = path.join(root, 'script-two.runs')
    const [a, b] = [await processManager(stateDir), await processManager(stateDir)]
    const req = scriptReq(id, counter, 3)
    const [fromA, fromB] = await Promise.all([a.ask<Result>('script', req), b.ask<Result>('script', req)])
    expect(fromA).toMatchObject({ code: 5, stdout: 'out-1\nout-2\nout-3\n', timedOut: false })
    expect(fromB).toEqual(fromA)
    expect(fs.readFileSync(counter, 'utf8')).toBe('run\n')
    // Each started a wrapper at most, and the one that lost the id never ran anything.
    for (const w of [...a.wrappers(), ...b.wrappers()]) await gone(w)
    expect(a.wrappers().length + b.wrappers().length).toBeLessThanOrEqual(2)
    await vi.waitFor(() => expect(tempsOf(stateDir)).toEqual([]), { timeout: 20_000, interval: 50 })
    await a.kill()
    await b.kill()
  }, 90_000)

  it('the worst a cleanup can do: another process manager, wrong that this one is gone, removes the folder of a start under way; that start fails and says the script was not started, nothing ran, and asked again it runs once', async () => {
    const stateDir = path.join(root, 'script-swept')
    const id = 'hs-gk-swept-01'
    const counter = path.join(root, 'script-swept.runs')
    // This process's start is held as it puts its folder in its place.
    const rename = fs.promises.rename.bind(fs.promises) as (...a: unknown[]) => Promise<void>
    let open: () => void = () => {}
    const held = new Promise<void>((r) => { open = r })
    let tellAsked: () => void = () => {}
    const asked = new Promise<void>((r) => { tellAsked = r })
    vi.spyOn(fs.promises, 'rename').mockImplementation((async (...a: unknown[]) => {
      if (a[1] === path.join(scriptsOf(stateDir), id)) { tellAsked(); await held }
      return rename(...a)
    }) as never)
    const wrappers: ChildProcess[] = []
    const signals: Array<[number, NodeJS.Signals]> = []
    const c = createHostExec({
      spawn: (cmd, args, opts) => { const child = own.spawn(cmd, args, opts); if (args[2] === 'walnut-detached') wrappers.push(child); return child },
      // Written down and not sent: the wrapper has only its pipe's end to go by.
      killGroup: (pid, signal) => { if (signal === 0) own.killGroup(pid, 0); else signals.push([pid, signal]) },
      shell: '/bin/sh', home, taskDirRoot, stateDir, env: { PATH, HOME: home }, promptProbe: null,
    })
    cores.push(c)
    const result = c.script(scriptReq(id, counter))
    await asked
    expect(tempsOf(stateDir).filter((n) => n.startsWith(`${id}.`))).toHaveLength(1)

    // A process manager that takes every other process for gone (as one in another pid namespace
    // on the same folder would): it removes what is under a temp name.
    const other = await processManager(stateDir, { HOST_EXEC_PROC_OTHERS_GONE: '1' })
    await vi.waitFor(() => expect(tempsOf(stateDir)).toEqual([]), { timeout: 30_000, interval: 20 })
    await other.kill()

    open()
    const answer = await result
    expect(answer).toMatchObject({ code: null, stdout: '', timedOut: false, truncated: false })
    expect(answer.stderr).toMatch(/^walnut: the script was not started: its folder could not be put in its place \(ENOENT/)
    expect({ exitCode: wrappers[0]!.exitCode, signalCode: wrappers[0]!.signalCode }).toEqual({ exitCode: GATE_REFUSED, signalCode: null })
    expect(fs.existsSync(counter)).toBe(false)
    expect(fs.existsSync(path.join(scriptsOf(stateDir), id))).toBe(false)

    expect(await c.script(scriptReq(id, counter))).toMatchObject({ code: 5, stdout: 'out-1\nout-2\n' })
    expect(fs.readFileSync(counter, 'utf8')).toBe('run\n')
    expect(wrappers).toHaveLength(2)
  }, 90_000)
})

describe('a detached host_exec run whose process manager is killed before it told the run to go', { retry: 0 }, () => {
  for (const [point, what, read] of [
    // Its registry entry may be on disk by then or not: the next one reads it from one or from its start line alone.
    ['spawned-before', 'before its pid is in the audit', (v: View) => v.daemonEnded === true || v.signal === 'SIGKILL'],
    ['spawned-after', 'once its pid is in the audit', (v: View) => v.signal === 'SIGKILL'],
  ] as const) {
    it(`killed ${what}: its wrapper ends by itself, nothing ran, and the next one reads it ended with no exit code and no output`, async () => {
      const stateDir = path.join(root, `run-${point}`)
      const id = `hx-gk-${point}-01`
      const counter = path.join(root, `run-${point}.runs`)
      const a = await processManager(stateDir, { HOST_EXEC_PROC_DIE_AT: point })
      void a.ask('run', runReq(id, counter)).catch(() => {})
      await a.exited
      const w = await a.wrapperOf(id)
      await gone(w)
      expect(fs.existsSync(counter)).toBe(false)

      const b = await processManager(stateDir)
      const v = await b.ask<View>('read', { jobId: id, taskId: TASK, wait: 20_000 })
      expect(v).toMatchObject({ running: false, exitCode: null, output: '', killed: false, timedOut: false })
      expect(read(v), `how it ended: ${JSON.stringify(v)}`).toBe(true)
      expect(fs.existsSync(counter)).toBe(false)
      expect(b.wrappers()).toEqual([])
      await b.kill()
    }, 90_000)
  }

  it('neither record of its pid comes back and the process manager is killed: the waiting wrapper ends, though a run started after it goes on', async () => {
    const stateDir = path.join(root, 'run-hangs')
    const id = 'hx-gk-hangs-01'
    const counter = path.join(root, 'run-hangs.runs')
    const a = await processManager(stateDir, { HOST_EXEC_PROC_FAULT: `record-hangs:${id}`, HOST_EXEC_PROC_WRITE_WAIT_MS: '600000' })
    void a.ask('run', runReq(id, counter)).catch(() => {})
    const w = await a.wrapperOf(id)
    // A run started after it: the pipe the wrapper waits on has one writer, the process manager.
    await a.ask('run', siblingReq('hx-gk-beside-run-01'))
    const beside = await a.wrapperOf('hx-gk-beside-run-01')
    expect(wrapperRuns(w)).toBe(true)
    await a.kill()
    await gone(w)
    expect(fs.existsSync(counter)).toBe(false)
    expect(wrapperRuns(beside)).toBe(true)
    expect(own.signal(beside.pid, 'SIGKILL')).toBe(true)
    await gone(beside)
  }, 90_000)
})

describe('the process that started a wrapper is killed while the wrapper waits (each sh of this machine)', { retry: 0 }, () => {
  for (const [wrapperShell, loginShell] of gateShells()) {
    it(`${wrapperShell} runs the wrapper, ${loginShell} -l the command: the wrapper ends, and nothing ran, the login profile included`, async () => {
      const dir = path.join(root, `starter-${wrapperShell.replace(/\W/g, '')}-${loginShell.replace(/\W/g, '')}`)
      expect(await probeKilledStarter({ wrapperShell, loginShell, dir, groups: own })).toEqual({ wrapperGone: true, ran: false })
    }, 60_000)
  }
})
