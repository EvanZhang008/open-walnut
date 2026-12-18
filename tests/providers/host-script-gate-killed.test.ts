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
 *   - a wrapper that ends at its gate says so beside its exit file, and the next one reads that:
 *     a script with nothing in its place is started, once; one in its place that was never told
 *     is answered as not started (never as a login shell that failed), kept; a host_exec run is
 *     no job (it never started, nothing ran), and the same id sent again runs, once;
 *   - a run told on its registry entry alone, its process manager killed before its `spawned`
 *     line, is found by that entry and read to its real end;
 *   - (Linux) the pipe a wrapper waits on is held by its process manager and by the wrapper's
 *     stdin, and by nothing else: no run started after it has it open;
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
import { gateShells, probeKilledStarter, runMachineProbe, shellsHere } from '../helpers/detached-gate-probe.js'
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
const NEVER_TOLD = 'the process manager that started it ended before it told its wrapper to go'
/** What the next process manager answers for a script in its place whose wrapper said it was never told to go: it was not started. */
const NEVER_STARTED: Result = { code: null, stdout: '', stderr: `walnut: the script was not started: ${NEVER_TOLD}`, timedOut: false, truncated: false }
/** And for a detached host_exec run: no job, said so, with why and what may be done; why is a field of the answer too (the server reads it there). */
const neverStarted = (id: string) => ({ code: 'unknown_job', message: `no job ${id} on this host: it never started (${NEVER_TOLD}), so nothing ran and it may be run again`, neverStarted: NEVER_TOLD })
const linesOf = (stateDir: string, id: string): Array<Record<string, unknown>> => {
  try { return fs.readFileSync(path.join(stateDir, 'host-exec-audit.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>).filter((l) => l.jobId === id) } catch { return [] }
}
/** What a wrapper that ended at its gate left beside its exit file: its own pid. */
const saidBy = (w: Wrapper): string | null => { try { return fs.readFileSync(`${w.exitFile}.refused`, 'utf8').trim() } catch { return null } }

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

  it('killed once its folder is in its place and before the word: its wrapper ends by itself and says so, nothing ran, and the next one answers that it was not started, the same when asked again, and starts nothing', async () => {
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
    expect(saidBy(w)).toBe(String(w.pid))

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
  for (const [point, what, env] of [
    ['spawned-before', 'before either record of its pid is on disk', { HOST_EXEC_PROC_RECORDS: 'line-first' }],
    ['spawned-after', 'on record, as it is about to be told to go', {}],
  ] as Array<[string, string, Record<string, string>]>) {
    it(`killed ${what}: its wrapper ends by itself and says so, nothing ran, the next one answers that it never started, and the same id sent again runs, once`, async () => {
      const stateDir = path.join(root, `run-${point}`)
      const id = `hx-gk-${point}-01`
      const counter = path.join(root, `run-${point}.runs`)
      const a = await processManager(stateDir, { HOST_EXEC_PROC_DIE_AT: point, ...env })
      void a.ask('run', runReq(id, counter)).catch(() => {})
      await a.exited
      const w = await a.wrapperOf(id)
      await gone(w)
      expect(fs.existsSync(counter)).toBe(false)
      expect(saidBy(w)).toBe(String(w.pid))
      const onRecord = linesOf(stateDir, id).some((l) => l.event === 'spawned') || fs.existsSync(path.join(stateDir, 'detached', `host-exec-${id}.run`))
      expect(onRecord).toBe(point === 'spawned-after')

      const b = await processManager(stateDir)
      // Not "ended with its process manager", not "killed": it never started, and may be run again.
      // Asked twice with nothing in between: once it is answered so, no later answer says it runs.
      const answer = (wait?: number) => b.ask<View>('read', { jobId: id, taskId: TASK, ...(wait ? { wait } : {}) }).then((v) => ({ running: v.running, signal: v.signal }), (err: Error & { code?: string; data?: { neverStarted?: unknown } }) => ({ code: err.code, message: err.message, neverStarted: err.data?.neverStarted }))
      const answers = [await answer(20_000), await answer()]
      expect(answers, `the audit's lines of it: ${linesOf(stateDir, id).map((l) => l.event).join(' ')}`).toEqual([neverStarted(id), neverStarted(id)])
      expect(fs.existsSync(counter)).toBe(false)
      expect(b.wrappers()).toEqual([])
      // One that was on record has that in the audit, as a start that failed does: an end line with only why.
      if (onRecord) {
        const end = linesOf(stateDir, id).filter((l) => l.event === 'end')
        expect(end).toHaveLength(1)
        expect(end[0]).toMatchObject({ error: NEVER_TOLD })
        expect('ms' in end[0]!).toBe(false)
        expect(fs.existsSync(path.join(stateDir, 'detached', `host-exec-${id}.run`))).toBe(false)
        // Adopted once: no look took it a second time after its end.
        expect(linesOf(stateDir, id).filter((l) => l.event === 'adopted')).toHaveLength(1)
      }

      // Safe to run again, and it does: the same id, sent again as a caller whose answer was lost sends it.
      await b.ask('run', runReq(id, counter))
      expect(await b.ask<View>('read', { jobId: id, taskId: TASK, wait: 20_000 })).toMatchObject({ running: false, exitCode: 4, output: 'out\n' })
      expect(fs.readFileSync(counter, 'utf8')).toBe('run\n')
      await b.kill()
    }, 90_000)
  }

  it('told on its registry entry alone, its process manager killed before its `spawned` line: it runs on, and the next one finds it by its entry and reads it to its real end', async () => {
    const stateDir = path.join(root, 'run-entry-first')
    const id = 'hx-gk-entry-first-01'
    const counter = path.join(root, 'run-entry-first.runs')
    const flag = path.join(root, 'run-entry-first.go')
    const a = await processManager(stateDir, { HOST_EXEC_PROC_DIE_AT: 'spawned-before', HOST_EXEC_PROC_RECORDS: 'entry-first' })
    void a.ask('run', { jobId: id, taskId: TASK, command: `echo run >> '${counter}'; while [ ! -e '${flag}' ]; do sleep 0.05; done; echo out; exit 4`, detach: true, endGroup: true, background: true }).catch(() => {})
    await a.exited
    const w = await a.wrapperOf(id)
    // It was told: its command runs, with its start line in the audit and nothing of its pid there.
    await vi.waitFor(() => expect(fs.existsSync(counter)).toBe(true), { timeout: 30_000, interval: 20 })
    expect(linesOf(stateDir, id).map((l) => l.event)).toEqual(['start'])
    expect(fs.readFileSync(path.join(stateDir, 'detached', `host-exec-${id}.run`), 'utf8').split('\n')).toContain(`pid=${w.pid}`)
    expect(wrapperRuns(w)).toBe(true)

    const b = await processManager(stateDir)
    const seen = await b.ask<View>('read', { jobId: id, taskId: TASK })
    expect(seen).toMatchObject({ running: true, detached: true })
    expect(seen.daemonEnded).toBeUndefined()
    fs.writeFileSync(flag, '')
    const ended = await b.ask<View>('read', { jobId: id, taskId: TASK, wait: 20_000 })
    expect(ended).toMatchObject({ running: false, exitCode: 4, output: 'out\n' })
    expect(ended.daemonEnded).toBeUndefined()
    expect(fs.readFileSync(counter, 'utf8')).toBe('run\n')
    expect(saidBy(w)).toBeNull()
    await gone(w)
    await b.kill()
  }, 90_000)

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

describe('the pipe a wrapper waits on is its process manager\'s and its own, and nobody else\'s', { retry: 0 }, () => {
  /** What a process's descriptors are open on, by number (Linux). */
  const fdsOf = (pid: number): Record<string, string> => {
    const out: Record<string, string> = {}
    for (const fd of fs.readdirSync(`/proc/${pid}/fd`)) { try { out[fd] = fs.readlinkSync(`/proc/${pid}/fd/${fd}`) } catch { /* closed meanwhile */ } }
    return out
  }
  /** The processes of a group, by its leader's pid (Linux: the fifth field of /proc/<pid>/stat, after the name). */
  const groupOf = (pgid: number): number[] => fs.readdirSync('/proc').filter((n) => /^\d+$/.test(n)).map(Number).filter((pid) => {
    try { const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8'); return Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[2]) === pgid } catch { return false }
  })
  const holders = (pids: number[], pipe: string): string[] => pids.flatMap((pid) => Object.entries(fdsOf(pid)).filter(([, on]) => on === pipe).map(([fd]) => `${pid}:${fd}`))

  // Were the writing end handed down to a run started after (a descriptor not close-on-exec), a
  // wrapper whose process manager died would never read its pipe's end. Read from /proc, where
  // every descriptor of a process is listed.
  it.skipIf(process.platform !== 'linux')('a detached run and a detached script wait at their gates while a run started after them goes on: each pipe is open in the process manager and as its wrapper\'s stdin, and in no process of the later run', async () => {
    const stateDir = path.join(root, 'pipe-holders')
    const [runId, scriptId, besideId] = ['hx-gk-holders-01', 'hs-gk-holders-01', 'hx-gk-holders-beside-01']
    // Neither of the two is ever on record here: both wait for as long as the test takes.
    const a = await processManager(stateDir, { HOST_EXEC_PROC_FAULT: `record-hangs:${runId}`, HOST_EXEC_PROC_WRITE_WAIT_MS: '600000' })
    void a.ask('run', runReq(runId, path.join(root, 'pipe-holders.run.runs'))).catch(() => {})
    const waitingRun = await a.wrapperOf(runId)
    const b = await processManager(stateDir, { HOST_EXEC_PROC_FAULT: `pid-write-hangs:${scriptId}`, HOST_EXEC_PROC_WRITE_WAIT_MS: '600000' })
    void b.ask('script', scriptReq(scriptId, path.join(root, 'pipe-holders.script.runs'))).catch(() => {})
    const waitingScript = await b.wrapperOf(scriptId)
    // Started after both, one by each process manager: through the pool's thread or node's spawn, as the product starts it.
    await a.ask('run', siblingReq(besideId))
    await b.ask('run', siblingReq(`${besideId}-b`))
    const beside = [await a.wrapperOf(besideId), await b.wrapperOf(`${besideId}-b`)]
    await vi.waitFor(() => expect(beside.every((w) => groupOf(w.pid).length >= 2), 'each later run has its command running under its wrapper').toBe(true), { timeout: 30_000, interval: 20 })
    const GATE_FILE = /\/gate\.\d+\.\d+\.t( \(deleted\))?$/
    const later = beside.flatMap((x) => groupOf(x.pid))
    expect(later.length).toBeGreaterThanOrEqual(4)
    for (const [w, pm, kind] of [[waitingRun, a, GATE_FILE], [waitingScript, b, /^(pipe|socket):\[\d+\]$/]] as Array<[Wrapper, { pid: number }, RegExp]>) {
      const pipe = fdsOf(w.pid)['0']!
      expect(pipe, `the stdin of the waiting wrapper ${w.pid}`).toMatch(kind)
      // The wrapper: its stdin, and no other descriptor on it.
      expect(holders([w.pid], pipe)).toEqual([`${w.pid}:0`])
      // Its process manager: one descriptor, the end it says the word on (both ends of a named
      // pipe or of a pipe read the same here; the two ends of a socket pair do not).
      if (!pipe.startsWith('socket:')) await vi.waitFor(() => expect(holders([pm.pid], pipe)).toHaveLength(1), { timeout: 30_000, interval: 20 })
      // No process of a run started after it, by either process manager.
      expect(holders(later, pipe)).toEqual([])
    }
    // Nor any other gate's pipe (one a process manager made ahead for its next start).
    expect(later.flatMap((pid) => Object.entries(fdsOf(pid)).filter(([, on]) => GATE_FILE.test(on)).map(([fd, on]) => `${pid}:${fd} ${on}`))).toEqual([])
    console.log(`[detached gate] descriptors read from /proc: the waiting run's pipe ${fdsOf(waitingRun.pid)['0']}, the waiting script's ${fdsOf(waitingScript.pid)['0']}; held by their process managers (${a.pid}, ${b.pid}) and their wrappers alone`)
    await a.kill()
    await b.kill()
    await gone(waitingRun)
    await gone(waitingScript)
    for (const w of beside) { expect(own.signal(w.pid, 'SIGKILL')).toBe(true); await gone(w) }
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

describe('the probe written for a machine no test runs on (tests/helpers/detached-gate-mac-probe.sh) passes on this one', { retry: 0 }, () => {
  it('every check passes, the only ones left out name a shell this machine does not have, it prints nothing else and leaves nothing behind', async () => {
    const probe = await runMachineProbe({ tmp: path.join(root, 'machine-probe'), home, path: PATH, ...(process.versions.bun ? { bun: process.execPath } : {}) })
    const of = (kind: string) => probe.lines.filter((l) => l.startsWith(`${kind} `))
    expect(of('FAIL')).toEqual([])
    // A shell this machine does not have is said, never passed over: bash, zsh and dash, each with one line (zsh with one more, for the login shell).
    const missing = shellsHere().missing.map((name) => name.split(' ')[0]!).filter((name) => ['bash', 'zsh', 'dash'].includes(name))
    expect(of('SKIP').map((l) => /^SKIP \d+ (\w+) is not on this machine: /.exec(l)?.[1] ?? l).sort()).toEqual([...missing, ...(missing.includes('zsh') ? ['zsh'] : [])].sort())
    // Two for the pipe, six for each sh, two for zsh as the login shell, four for ps, eight for bun.
    const shells = 4 - missing.length
    const passes = 2 + 6 * shells + (missing.includes('zsh') ? 0 : 2) + 4 + 8
    expect(of('PASS')).toHaveLength(passes)
    // Every line is a check with its number, in order, then the result.
    const checks = probe.lines.slice(0, -1)
    expect(checks.map((l) => /^(?:PASS|SKIP|FAIL) (\d+) \S/.exec(l)?.[1])).toEqual(checks.map((_, i) => String(i + 1)))
    expect(probe.lines.at(-1)).toMatch(new RegExp(`^RESULT pass=${passes} fail=0 skip=${of('SKIP').length} \\(`))
    expect(probe.printed).toBe('')
    expect({ code: probe.code, signal: probe.signal }).toEqual({ code: 0, signal: null })
    expect(probe.left).toEqual([])
  }, 240_000)
})
