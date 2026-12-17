/**
 * A detached plugin script runs only once its wrapper's pid is on disk
 * (src/providers/host-script-detached.ts release, src/providers/detached-run.ts GATE).
 *
 * 2026-12-17: the run's folder was in place before the wrapper was spawned, and the wrapper's pid
 * reached meta.json after, with nothing waiting for it. A process manager killed in between left
 * a script that ran with no pid on record: the next process manager took it for gone, answered it
 * as ended or as never started while it still ran, and kept that answer. Found by
 * tests/providers/host-exec-kill-fuzz.test.ts.
 *
 * Now the wrapper waits on a pipe for one word, which the process manager says once the pid is in
 * meta.json. What is held here:
 *   - the script does not start before its pid is on disk, and a process manager killed before
 *     that leaves a wrapper that ends by itself and a folder the next one starts anew;
 *   - a folder with no mark (`gated`), made by a process manager older than the gate, is never
 *     removed and never started again;
 *   - a folder is removed only when the process manager that made it is gone for certain (its pid
 *     and its start time); anything less waits;
 *   - every failure before the word is said closes the pipe, so no wrapper is left waiting;
 *   - told to go, the login profile, the login shell's line and the script see the stdin they
 *     always saw (/dev/null), under each sh of this machine.
 *
 * No moment here is a sleep: a write is held by the test and let go, and "it did not start
 * meanwhile" is read once a whole other script ran to its end.
 *
 * MACHINE SAFETY: every path is a temp dir; the scripts are sh builtins and sleep; signals go only
 * to process groups and helper processes this file started (by pid, pid > 1).
 */
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn, type ChildProcess } from 'node:child_process'
import { guardedPath } from '../setup/exec-guard.js'
import { startCoreProc, wrapperRuns, wrappersIn } from '../helpers/host-exec-core-proc-client.js'
import { gateShells, probeGate, MARK } from '../helpers/detached-gate-probe.js'
import { createHostExec, type HostExecDeps } from '../../src/providers/host-exec-core.js'
import { processStart } from '../../src/providers/detached-registry.js'
import { wrapperArgv } from '../../src/providers/detached-run.js'

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-host-script-gate-')))
const home = path.join(root, 'home')
const taskDirRoot = path.join(root, 'tasks')
const PATH = guardedPath([], '/usr/bin:/bin')
fs.mkdirSync(home, { recursive: true })
const cores: Array<ReturnType<typeof createHostExec>> = []
const procs: ChildProcess[] = []
const groups = new Set<number>()

afterEach(() => { vi.restoreAllMocks() })
afterAll(() => {
  for (const p of procs) { try { p.kill('SIGKILL') } catch { /* gone */ } }
  for (const c of cores) c.close()
  for (const g of groups) { if (g > 1) { try { process.kill(-g, 'SIGKILL') } catch { /* gone */ } } }
  if (root.includes('walnut-host-script-gate-')) fs.rmSync(root, { recursive: true, force: true })
})

type Result = { code: number | null; stdout: string; stderr: string; timedOut: boolean; truncated: boolean }
type Meta = Record<string, unknown>
const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true } catch (err) { return (err as NodeJS.ErrnoException).code === 'EPERM' } }
const dirOf = (stateDir: string, id: string) => path.join(stateDir, 'host-script', id)
const metaOf = (stateDir: string, id: string): Meta => JSON.parse(fs.readFileSync(path.join(dirOf(stateDir, id), 'meta.json'), 'utf8')) as Meta
/** A script that says it ran (one line per run in `counter`), prints `lines` lines, and exits 5. */
const scriptReq = (scriptId: string, counter: string, lines = 2) => ({
  scriptId, detach: true, args: [], timeoutMs: 30_000,
  script: `echo run >> '${counter}'; i=1; while [ $i -le ${lines} ]; do echo out-$i; i=$((i+1)); done; exit 5`,
})
const NOT_STARTED = /^walnut: the script was not started: /

/**
 * A core whose detached wrappers are known (as they are spawned) and whose signals are written
 * down. `deliver: false`: a signal it sends is written down and not sent, so a wrapper that ends
 * there ended by itself.
 */
function gateCore(stateDir: string, o: { deliver?: boolean; onWrapper?: (child: ChildProcess) => void; spawnThrows?: () => Error | null; extra?: Partial<HostExecDeps> } = {}) {
  const wrappers: ChildProcess[] = []
  const signals: Array<[number, NodeJS.Signals]> = []
  const c = createHostExec({
    spawn: (cmd, args, opts) => {
      const wrapper = args[2] === 'walnut-detached'
      const refused = wrapper ? o.spawnThrows?.() : null
      if (refused) throw refused
      const child = spawn(cmd, args, opts)
      if (child.pid) groups.add(child.pid)
      if (wrapper) { wrappers.push(child); o.onWrapper?.(child) }
      return child
    },
    killGroup: (pid, signal) => {
      if (signal !== 0) signals.push([pid, signal])
      if (pid > 1 && (signal === 0 || o.deliver !== false)) process.kill(-pid, signal)
    },
    shell: '/bin/sh', home, taskDirRoot, stateDir, env: { PATH, HOME: home }, promptProbe: null, ...o.extra,
  })
  cores.push(c)
  return { core: c, wrappers, signals }
}

/** A process manager in a process of its own (tests/helpers/host-exec-core-proc.ts); its wrappers are written to `spawnLog`. */
async function processManager(stateDir: string, env: Record<string, string> = {}) {
  const d = await startCoreProc({ stateDir, taskDirRoot, home, env: { ...process.env, PATH, HOST_EXEC_PROC_DIE_AT: '', HOST_EXEC_PROC_FAULT: '', ...env } })
  procs.push(d.proc)
  return d
}
/** The wrapper a helper process started for a run, by the end of the run's exit file (HOST_EXEC_PROC_SPAWN_LOG). */
function wrapperIn(spawnLog: string, exitFileEnd: string): { pid: number; exitFile: string } {
  const found = wrappersIn(spawnLog).filter((w) => w.exitFile.endsWith(exitFileEnd))
  expect(found, `one wrapper for ${exitFileEnd} in ${spawnLog}`).toHaveLength(1)
  return found[0]!
}

/**
 * Takes every write of one script's meta.json that carries its wrapper's pid: `asked` resolves
 * once the first is in the write's hands (not in place), and `then` says what the write does:
 * wait for `open()`, or fail. `off()` lets every later one through.
 */
function pidWrites(stateDir: string, id: string, then: 'held' | 'fails') {
  const target = path.join(dirOf(stateDir, id), 'meta.json')
  const rename = fs.promises.rename.bind(fs.promises) as (...a: unknown[]) => Promise<void>
  let open: () => void = () => {}
  const gate = new Promise<void>((r) => { open = r })
  let tell: () => void = () => {}
  const asked = new Promise<void>((r) => { tell = r })
  let on = true
  vi.spyOn(fs.promises, 'rename').mockImplementation((async (...a: unknown[]) => {
    if (on && a[1] === target) {
      let pid: unknown
      try { pid = (JSON.parse(fs.readFileSync(String(a[0]), 'utf8')) as Meta).pid } catch { /* not a meta.json */ }
      if (typeof pid === 'number') {
        tell()
        if (then === 'fails') throw Object.assign(new Error('ENOSPC: no space left on device, rename'), { code: 'ENOSPC' })
        await gate
      }
    }
    return rename(...a)
  }) as typeof fs.promises.rename)
  return { asked, open: () => open(), off: () => { on = false } }
}

/** A run's folder as a process manager left it, made by hand: its script and a meta.json with no pid. */
function leftFolder(stateDir: string, id: string, meta: Meta): string {
  const dir = dirOf(stateDir, id)
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'script'), 'echo left-behind; exit 9\n')
  fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify({ scriptId: id, startedAt: Date.now(), timeoutMs: 30_000, maxOutputBytes: 1024 * 1024, mark: 'walnut-left-mark', ...meta }))
  return dir
}
/** A pid no process has here, and the start a process manager that had it wrote down. */
const OWNER = 2147483646
const OWNER_START = 'Thu Dec 17 10:00:00 2026'
/** A whole other script, start to end, on the same core: what did not happen by then did not happen meanwhile. */
async function otherScriptRan(c: ReturnType<typeof createHostExec>, name: string): Promise<void> {
  expect(await c.script(scriptReq(`hs-gate-other-${name}`, path.join(root, `other-${name}.runs`), 1))).toMatchObject({ code: 5, stdout: 'out-1\n' })
}

describe('a detached script starts only once its wrapper\'s pid is on disk', () => {
  it('while the write of its pid is on its way the script does not run (a whole other script does, meanwhile) and its folder says so; then it runs, once', async () => {
    const stateDir = path.join(root, 'held')
    const id = 'hs-gate-held-01'
    const counter = path.join(root, 'held.runs')
    const writes = pidWrites(stateDir, id, 'held')
    const { core: c, wrappers } = gateCore(stateDir)
    let answered = false
    const result = c.script(scriptReq(id, counter)).then((r) => { answered = true; return r })
    await writes.asked
    // In place: a folder that names the process manager that made it and no pid, marked as waiting to be told.
    const before = metaOf(stateDir, id)
    const mine = await processStart(process.pid)
    expect(mine).toMatch(/\d{4}/)
    expect(before).toMatchObject({ scriptId: id, gated: true, daemonPid: process.pid, daemonStart: mine })
    expect(before.pid).toBeUndefined()
    await otherScriptRan(c, 'held')
    expect(fs.existsSync(counter)).toBe(false)
    expect(answered).toBe(false)
    // Its wrapper is there, waiting.
    expect({ exitCode: wrappers[0]!.exitCode, signalCode: wrappers[0]!.signalCode }).toEqual({ exitCode: null, signalCode: null })

    writes.open()
    expect(await result).toMatchObject({ code: 5, stdout: 'out-1\nout-2\n', timedOut: false })
    expect(fs.readFileSync(counter, 'utf8')).toBe('run\n')
    expect(metaOf(stateDir, id)).toMatchObject({ pid: wrappers[0]!.pid, gated: true })
  }, 60_000)

  it('its process manager is killed before the pid is on disk: the wrapper ends by itself, nothing ran, and the next one removes what was left and starts the same script, once', async () => {
    const stateDir = path.join(root, 'killed-before')
    const id = 'hs-gate-killed-01'
    const counter = path.join(root, 'killed-before.runs')
    const spawnLog = path.join(root, 'killed-before.spawned')
    const req = scriptReq(id, counter, 3)
    // The second write of a meta.json there is the one with the wrapper's pid: it dies before that is in place.
    const a = await processManager(stateDir, { HOST_EXEC_PROC_DIE_AT: 'meta-write:2', HOST_EXEC_PROC_SPAWN_LOG: spawnLog })
    void a.ask('script', req).catch(() => {})
    await a.exited
    const wrapper = wrapperIn(spawnLog, `${id}/exit`)
    await vi.waitFor(() => expect(wrapperRuns(wrapper)).toBe(false), { timeout: 20_000, interval: 20 })
    expect(fs.existsSync(counter)).toBe(false)
    const left = metaOf(stateDir, id)
    expect(left).toMatchObject({ scriptId: id, gated: true, daemonPid: a.pid })
    expect(left.pid).toBeUndefined()

    const b = await processManager(stateDir)
    // Asked of nobody: the folder of a run that never ran goes when the next one starts.
    await vi.waitFor(() => expect(fs.existsSync(dirOf(stateDir, id))).toBe(false), { timeout: 20_000, interval: 20 })
    const result = await b.ask<Result>('script', req)
    expect(result).toMatchObject({ code: 5, stdout: 'out-1\nout-2\nout-3\n' })
    expect(await b.ask('script', req)).toEqual(result)
    expect(fs.readFileSync(counter, 'utf8')).toBe('run\n')
    expect(fs.existsSync(path.join(stateDir, 'host-script')) ? fs.readdirSync(path.join(stateDir, 'host-script')).filter((n) => n.endsWith('.t')) : []).toEqual([])
    await b.kill()
  }, 60_000)

  it('its process manager is killed once the pid is on disk and before the wrapper is told: the wrapper ends by itself, nothing ran, and the next one answers that it never started, the same when asked again', async () => {
    const stateDir = path.join(root, 'killed-between')
    const id = 'hs-gate-between-01'
    const counter = path.join(root, 'killed-between.runs')
    const spawnLog = path.join(root, 'killed-between.spawned')
    const req = scriptReq(id, counter)
    const a = await processManager(stateDir, { HOST_EXEC_PROC_DIE_AT: 'pid-written', HOST_EXEC_PROC_SPAWN_LOG: spawnLog })
    void a.ask('script', req).catch(() => {})
    await a.exited
    const wrapper = wrapperIn(spawnLog, `${id}/exit`)
    await vi.waitFor(() => expect(wrapperRuns(wrapper)).toBe(false), { timeout: 20_000, interval: 20 })
    expect(metaOf(stateDir, id)).toMatchObject({ scriptId: id, gated: true, pid: wrapper.pid, daemonPid: a.pid })

    const b = await processManager(stateDir)
    const result = await b.ask<Result>('script', req)
    expect(result).toMatchObject({ code: 255, stdout: '', timedOut: false })
    expect(result.stderr).toMatch(/walnut: the login shell never started the script$/)
    expect(await b.ask('script', req)).toEqual(result)
    expect(fs.existsSync(counter)).toBe(false)
    await b.kill()
  }, 60_000)

  it('its process manager is killed while another run it started still runs: the waiting wrapper ends all the same (the pipe is held by nobody else)', async () => {
    const stateDir = path.join(root, 'killed-beside')
    const id = 'hs-gate-beside-01'
    const counter = path.join(root, 'killed-beside.runs')
    const spawnLog = path.join(root, 'killed-beside.spawned')
    // The write of this script's pid never comes back there, and its start waits ten minutes for it: its wrapper waits while the process manager lives.
    const a = await processManager(stateDir, { HOST_EXEC_PROC_FAULT: `pid-write-hangs:${id}`, HOST_EXEC_PROC_WRITE_WAIT_MS: '600000', HOST_EXEC_PROC_SPAWN_LOG: spawnLog })
    void a.ask('script', scriptReq(id, counter)).catch(() => {})
    await vi.waitFor(() => expect(wrappersIn(spawnLog).some((w) => w.exitFile.endsWith(`${id}/exit`))).toBe(true), { timeout: 20_000, interval: 20 })
    const waiting = wrapperIn(spawnLog, `${id}/exit`)
    // A detached run started after it, which outlives the process manager by a minute.
    await a.ask('run', { jobId: 'hx-gate-beside-01', taskId: 'gate-task-1', command: 'echo started; sleep 60', detach: true, endGroup: true, background: true })
    const beside = wrapperIn(spawnLog, 'hx-gate-beside-01.exit')
    expect(wrapperRuns(waiting)).toBe(true)
    await a.kill()
    await vi.waitFor(() => expect(wrapperRuns(waiting)).toBe(false), { timeout: 20_000, interval: 20 })
    expect(wrapperRuns(beside)).toBe(true)
    expect(fs.existsSync(counter)).toBe(false)
    // This file's own: the run it had that helper start (its wrapper's pid, still that wrapper).
    if (wrapperRuns(beside)) process.kill(-beside.pid, 'SIGKILL')
  }, 60_000)
})

describe('a folder with no mark, made by a process manager older than the gate', () => {
  it('is never removed and never started again, whoever made it being gone: it is read as it always was', async () => {
    const stateDir = path.join(root, 'unmarked')
    const id = 'hs-gate-unmarked-01'
    const counter = path.join(root, 'unmarked.runs')
    const dir = leftFolder(stateDir, id, { daemonPid: OWNER })
    const { core: c, wrappers } = gateCore(stateDir)
    // As before the gate: with no pid on record it is taken for ended, and that answer is kept.
    await vi.waitFor(() => expect(fs.existsSync(path.join(dir, 'result.json'))).toBe(true), { timeout: 20_000, interval: 20 })
    const result = await c.script(scriptReq(id, counter))
    expect(result).toMatchObject({ code: 255, stdout: '' })
    expect(result.stderr).toMatch(/walnut: the login shell never started the script$/)
    expect(fs.existsSync(dir)).toBe(true)
    expect(metaOf(stateDir, id)).toMatchObject({ scriptId: id, daemonPid: OWNER })
    expect(fs.existsSync(counter)).toBe(false)
    expect(wrappers).toEqual([])
  }, 60_000)
})

describe('a marked folder with no pid is removed only when the process manager that made it is gone for certain', () => {
  /** A core that takes OWNER for alive or gone as the test says, and ps to say `psSays()` of it. */
  function ownerCore(stateDir: string, owner: { alive: boolean; psSays: () => string | null }) {
    return gateCore(stateDir, {
      extra: {
        pidAlive: (pid) => (pid === OWNER ? owner.alive : alive(pid)),
        processStart: async (pid) => (pid === OWNER ? owner.psSays() : processStart(pid)),
      },
    })
  }

  it('no process has its pid: the folder goes when the next process manager starts, with no ask', async () => {
    const stateDir = path.join(root, 'owner-dead-boot')
    const dir = leftFolder(stateDir, 'hs-gate-dead-01', { daemonPid: OWNER, daemonStart: OWNER_START, gated: true })
    const { core: c } = ownerCore(stateDir, { alive: false, psSays: () => null })
    await vi.waitFor(() => expect(fs.existsSync(dir)).toBe(false), { timeout: 20_000, interval: 20 })
    expect(c.detachedScripts()).toBe(0)
  }, 60_000)

  it('no process has its pid: the same script asked is started, once', async () => {
    const stateDir = path.join(root, 'owner-dead-ask')
    const id = 'hs-gate-dead-02'
    const counter = path.join(root, 'owner-dead-ask.runs')
    const { core: c, wrappers } = ownerCore(stateDir, { alive: false, psSays: () => null })
    // Left after this core looked at its folders: the ask finds it.
    await otherScriptRan(c, 'dead-ask')
    leftFolder(stateDir, id, { daemonPid: OWNER, daemonStart: OWNER_START, gated: true })
    expect(await c.script(scriptReq(id, counter))).toMatchObject({ code: 5, stdout: 'out-1\nout-2\n' })
    expect(fs.readFileSync(counter, 'utf8')).toBe('run\n')
    expect(metaOf(stateDir, id)).toMatchObject({ daemonPid: process.pid, pid: wrappers[1]!.pid })
  }, 60_000)

  it('a process has its pid that started at another time (the pid went to another program): gone, and the script is started', async () => {
    const stateDir = path.join(root, 'owner-reused')
    const id = 'hs-gate-reused-01'
    const counter = path.join(root, 'owner-reused.runs')
    leftFolder(stateDir, id, { daemonPid: OWNER, daemonStart: OWNER_START, gated: true })
    const { core: c } = ownerCore(stateDir, { alive: true, psSays: () => 'Thu Dec 17 11:30:00 2026' })
    expect(await c.script(scriptReq(id, counter))).toMatchObject({ code: 5 })
    expect(fs.readFileSync(counter, 'utf8')).toBe('run\n')
  }, 60_000)

  for (const [name, meta, psSays] of [
    ['a process has its pid and started when the folder says', { daemonStart: OWNER_START }, () => OWNER_START],
    ['a process has its pid and the folder names no start time', {}, () => OWNER_START],
    ['a process has its pid and ps does not answer', { daemonStart: OWNER_START }, () => null],
  ] as Array<[string, Meta, () => string | null]>) {
    it(`${name}: it may still be starting the run, so the folder is left alone and the ask waits; once it is gone the script is started`, async () => {
      const key = name.replace(/[^a-z]+/g, '-').slice(0, 40)
      const stateDir = path.join(root, `owner-${key}`)
      const id = 'hs-gate-waits-01'
      const counter = path.join(root, `owner-${key}.runs`)
      const owner = { alive: true, psSays }
      // There before the core starts: it looks at its folders, and leaves this one.
      leftFolder(stateDir, id, { daemonPid: OWNER, gated: true, ...meta })
      const left = metaOf(stateDir, id)
      const { core: c, wrappers } = ownerCore(stateDir, owner)
      let answered = false
      const result = c.script(scriptReq(id, counter)).then((r) => { answered = true; return r })
      await otherScriptRan(c, key)
      expect(answered).toBe(false)
      expect(metaOf(stateDir, id)).toEqual(left)
      expect(fs.existsSync(counter)).toBe(false)
      // Only the other script's wrapper was started.
      expect(wrappers).toHaveLength(1)

      owner.alive = false
      expect(await result).toMatchObject({ code: 5, stdout: 'out-1\nout-2\n' })
      expect(fs.readFileSync(counter, 'utf8')).toBe('run\n')
    }, 60_000)
  }

  it('two process managers at once: the second, asked for a script the first is still starting, waits for it and answers that one run', async () => {
    const stateDir = path.join(root, 'two-at-once')
    const id = 'hs-gate-two-01'
    const counter = path.join(root, 'two-at-once.runs')
    const writes = pidWrites(stateDir, id, 'held')
    const first = gateCore(stateDir)
    const fromFirst = first.core.script(scriptReq(id, counter))
    await writes.asked
    // The second starts while the first's folder has no pid yet, and is asked for the same id.
    const second = gateCore(stateDir)
    let answered = false
    const fromSecond = second.core.script(scriptReq(id, counter)).then((r) => { answered = true; return r })
    await otherScriptRan(second.core, 'two')
    expect(answered).toBe(false)
    expect(metaOf(stateDir, id)).toMatchObject({ gated: true, daemonPid: process.pid })
    expect(second.wrappers).toHaveLength(1)

    writes.open()
    const result = await fromFirst
    expect(result).toMatchObject({ code: 5, stdout: 'out-1\nout-2\n' })
    expect(await fromSecond).toEqual(result)
    expect(fs.readFileSync(counter, 'utf8')).toBe('run\n')
    expect(second.wrappers).toHaveLength(1)
  }, 60_000)

  it('the run\'s whole time went by and its maker is still not known to be gone: the ask is answered that nothing was run here, and nothing is written', async () => {
    const stateDir = path.join(root, 'owner-overdue')
    const id = 'hs-gate-overdue-01'
    const counter = path.join(root, 'owner-overdue.runs')
    const dir = leftFolder(stateDir, id, { daemonPid: OWNER, daemonStart: OWNER_START, gated: true, startedAt: Date.now() - 30_000 - 61_000 })
    const left = metaOf(stateDir, id)
    const { core: c, wrappers } = ownerCore(stateDir, { alive: true, psSays: () => OWNER_START })
    const result = await c.script(scriptReq(id, counter))
    expect(result).toMatchObject({ code: null, stdout: '', timedOut: false })
    expect(result.stderr).toMatch(/another process manager on this host was starting this script and never recorded it/)
    expect(fs.readdirSync(dir).sort()).toEqual(['meta.json', 'script'])
    expect(metaOf(stateDir, id)).toEqual(left)
    expect(fs.existsSync(counter)).toBe(false)
    expect(wrappers).toEqual([])
  }, 60_000)
})

describe('whatever fails before the wrapper is told to go closes its pipe: no wrapper is left waiting, nothing ran, and the same script asked again starts', () => {
  /** The wrapper ended by itself, with status 0 (it read the end of its pipe), and not by a signal. */
  const endedByItself = (w: ChildProcess) => expect({ exitCode: w.exitCode, signalCode: w.signalCode }).toEqual({ exitCode: 0, signalCode: null })

  it('the write of its pid fails (a full disk)', async () => {
    const stateDir = path.join(root, 'write-fails')
    const id = 'hs-gate-enospc-01'
    const counter = path.join(root, 'write-fails.runs')
    const writes = pidWrites(stateDir, id, 'fails')
    // Signals are written down and not sent: the wrapper has only the pipe's end to go by.
    const { core: c, wrappers, signals } = gateCore(stateDir, { deliver: false })
    const result = await c.script(scriptReq(id, counter))
    expect(result).toMatchObject({ code: null, stdout: '', timedOut: false, truncated: false })
    expect(result.stderr).toMatch(NOT_STARTED)
    expect(result.stderr).toMatch(/its pid could not be written \(ENOSPC/)
    endedByItself(wrappers[0]!)
    expect(signals).toEqual([[wrappers[0]!.pid, 'SIGKILL']])
    expect(fs.existsSync(counter)).toBe(false)
    // Answered once nothing of the run is left: the same id starts at once.
    expect(fs.existsSync(dirOf(stateDir, id))).toBe(false)

    writes.off()
    expect(await c.script(scriptReq(id, counter))).toMatchObject({ code: 5, stdout: 'out-1\nout-2\n' })
    expect(fs.readFileSync(counter, 'utf8')).toBe('run\n')
    expect(wrappers).toHaveLength(2)
  }, 60_000)

  it('the write of its pid does not come back in time: the ask is answered once the start waited its time, the same id answers that until the write is over, and the late write lands in no later run', async () => {
    const stateDir = path.join(root, 'write-hangs')
    const id = 'hs-gate-hangs-01'
    const counter = path.join(root, 'write-hangs.runs')
    const writes = pidWrites(stateDir, id, 'held')
    const { core: c, wrappers, signals } = gateCore(stateDir, { deliver: false, extra: { endLineWaitMs: 100 } })
    const result = await c.script(scriptReq(id, counter))
    expect(result).toMatchObject({ code: null, stdout: '', timedOut: false })
    expect(result.stderr).toBe('walnut: the script was not started: its pid was not on disk within 100 ms')
    endedByItself(wrappers[0]!)
    expect(signals).toEqual([[wrappers[0]!.pid, 'SIGKILL']])
    expect(fs.existsSync(counter)).toBe(false)
    // The write is still out: the folder stays, with no pid, and the id is not started a second time.
    expect(metaOf(stateDir, id).pid).toBeUndefined()
    expect(await c.script(scriptReq(id, counter))).toEqual(result)
    expect(wrappers).toHaveLength(1)

    // The write comes back, late: it lands in the folder it was for, which then goes.
    writes.open()
    await vi.waitFor(() => expect(fs.existsSync(dirOf(stateDir, id))).toBe(false), { timeout: 20_000, interval: 20 })
    writes.off()
    // From then on the id starts anew. Asked of another process manager here, which gives a
    // start's own write its full time (this one gives it 100 ms, which a busy machine may miss).
    const next = gateCore(stateDir)
    expect(await next.core.script(scriptReq(id, counter))).toMatchObject({ code: 5, stdout: 'out-1\nout-2\n' })
    expect(fs.readFileSync(counter, 'utf8')).toBe('run\n')
    expect(next.wrappers).toHaveLength(1)
    expect(metaOf(stateDir, id)).toMatchObject({ pid: next.wrappers[0]!.pid })
    expect(wrappers).toHaveLength(1)
  }, 60_000)

  it('telling it to go throws (after the spawn, its pid on disk)', async () => {
    const stateDir = path.join(root, 'tell-throws')
    const id = 'hs-gate-throws-01'
    const counter = path.join(root, 'tell-throws.runs')
    let broken = true
    const { core: c, wrappers, signals } = gateCore(stateDir, {
      deliver: false,
      onWrapper: (child) => { if (broken) child.stdin!.end = (() => { throw new Error('the pipe is broken in this test') }) as never },
    })
    const result = await c.script(scriptReq(id, counter))
    expect(result).toMatchObject({ code: null, stdout: '', timedOut: false })
    expect(result.stderr).toBe('walnut: the script was not started: the pipe is broken in this test')
    endedByItself(wrappers[0]!)
    expect(signals).toEqual([[wrappers[0]!.pid, 'SIGKILL']])
    expect(fs.existsSync(counter)).toBe(false)
    expect(fs.existsSync(dirOf(stateDir, id))).toBe(false)

    broken = false
    expect(await c.script(scriptReq(id, counter))).toMatchObject({ code: 5 })
    expect(fs.readFileSync(counter, 'utf8')).toBe('run\n')
  }, 60_000)

  it('the spawn itself throws', async () => {
    const stateDir = path.join(root, 'spawn-throws')
    const id = 'hs-gate-spawn-01'
    const counter = path.join(root, 'spawn-throws.runs')
    let refuse = true
    const { core: c, wrappers } = gateCore(stateDir, { spawnThrows: () => (refuse ? new Error('spawn EAGAIN') : null) })
    expect(await c.script(scriptReq(id, counter))).toEqual({ code: null, stdout: '', stderr: 'spawn EAGAIN', timedOut: false, truncated: false })
    expect(fs.existsSync(dirOf(stateDir, id))).toBe(false)
    expect(wrappers).toEqual([])

    refuse = false
    expect(await c.script(scriptReq(id, counter))).toMatchObject({ code: 5 })
    expect(fs.readFileSync(counter, 'utf8')).toBe('run\n')
  }, 60_000)

  it('a file of the run cannot be opened (before the spawn)', async () => {
    const stateDir = path.join(root, 'open-fails')
    const id = 'hs-gate-open-01'
    const counter = path.join(root, 'open-fails.runs')
    const out = path.join(dirOf(stateDir, id), 'out')
    const open = fs.promises.open.bind(fs.promises) as (...a: unknown[]) => Promise<unknown>
    let refuse = true
    vi.spyOn(fs.promises, 'open').mockImplementation((async (...a: unknown[]) => {
      if (refuse && a[0] === out) throw Object.assign(new Error('EMFILE: too many open files, open'), { code: 'EMFILE' })
      return open(...a)
    }) as typeof fs.promises.open)
    const { core: c, wrappers } = gateCore(stateDir)
    await expect(c.script(scriptReq(id, counter))).rejects.toThrow(/EMFILE/)
    expect(fs.existsSync(dirOf(stateDir, id))).toBe(false)
    expect(wrappers).toEqual([])

    refuse = false
    expect(await c.script(scriptReq(id, counter))).toMatchObject({ code: 5 })
    expect(fs.readFileSync(counter, 'utf8')).toBe('run\n')
  }, 60_000)
})

describe('told to go, the command sees the stdin it always saw; not told, nothing runs (each sh of this machine)', () => {
  const pairs = gateShells()
  /** /dev/null: a character device, no terminal, and a read of it ends at once. */
  const DEV_NULL = /^chardev=yes tty=no read=eof fd0=(\/dev\/null|-)$/

  it('this machine has /bin/sh, and on Linux both dash and bash', () => {
    expect(pairs.map(([sh]) => sh)).toContain('/bin/sh')
    if (process.platform === 'linux') expect(pairs.map(([sh]) => sh)).toEqual(expect.arrayContaining(['/bin/dash', '/bin/bash']))
  })

  for (const [wrapperShell, loginShell] of pairs) {
    it(`${wrapperShell} runs the wrapper, ${loginShell} -l the command`, async () => {
      const dir = path.join(root, `probe-${wrapperShell.replace(/\W/g, '')}-${loginShell.replace(/\W/g, '')}`)
      const p = await probeGate({ wrapperShell, loginShell, dir })
      // With no gate, as every detached run had it: /dev/null for the profile and the line, the script's own text for the script.
      expect(p.plain).toMatchObject({ code: 0, signal: null, status: '7', stdout: `${MARK}\nout-1`, script: 'chardev=no tty=no file=yes' })
      expect(p.plain.profile).toMatch(DEV_NULL)
      expect(p.plain.line).toMatch(DEV_NULL)
      if (process.platform === 'linux') expect(p.plain.profile).toBe('chardev=yes tty=no read=eof fd0=/dev/null')
      // Told to go: the same, to the letter.
      expect(p.told).toEqual(p.plain)
      // Its pipe closed without the word, or with another word: the wrapper ends, and nothing ran.
      const nothing = { code: 0, signal: null, status: null, profile: null, line: null, script: null, stdout: '' }
      expect(p.closed).toEqual(nothing)
      expect(p.other).toEqual(nothing)
      // Its starter killed while it waited: the same.
      expect(p.killed).toEqual({ wrapperGone: true, ran: false })
    }, 60_000)
  }
})

describe('ratchet: a detached script\'s wrapper is told to go in one place, once its pid was written', () => {
  const src = fs.readFileSync(path.resolve(__dirname, '../../src/providers/host-script-detached.ts'), 'utf8')
  /** The text of a function declared in `src` from its head to the line that closes it at the head's indent. */
  const bodyOf = (head: string): string => {
    const from = src.indexOf(head)
    expect(from, head).toBeGreaterThanOrEqual(0)
    const indent = /[ ]*$/.exec(src.slice(0, from))![0]
    const to = src.indexOf(`\n${indent}}\n`, from)
    expect(to, `the end of ${head}`).toBeGreaterThan(from)
    return src.slice(from, to)
  }

  it('the gate is in front of the wrapper\'s own text: one line read, anything but the word ends it, /dev/null after', () => {
    const plain = wrapperArgv('/bin/true', ['a'], '/tmp/x.exit')
    const gated = wrapperArgv('/bin/true', ['a'], '/tmp/x.exit', { gate: true })
    const gate = 'IFS= read -r go || exit 0\n[ "$go" = go ] || exit 0\nexec </dev/null\n'
    expect(gated.args[1]).toBe(`${gate}${plain.args[1]}`)
    expect(gated).toEqual({ cmd: '/bin/sh', args: ['-c', gated.args[1], 'walnut-detached', '/tmp/x.exit', '/bin/true', 'a'] })
  })

  it('a script\'s wrapper is started in one place, behind the gate, on a pipe', () => {
    expect(src.match(/deps\.spawn\(/g) ?? []).toHaveLength(1)
    expect(src).toContain('const w = wrapperArgv(s.command, s.argv, f.exit, { gate: true })')
    expect(src).toMatch(/child = deps\.spawn\(w\.cmd, w\.args, \{ cwd: s\.cwd, detached: true, stdio: \['pipe', /)
  })

  it('it is told in one place, release, after the write of its pid was awaited; any other way out of release closes the pipe', () => {
    expect(src.match(/'go\\n'/g) ?? []).toHaveLength(1)
    const body = bodyOf('async function release(')
    const pid = body.indexOf('run.meta.pid = run.pid')
    const awaited = body.indexOf('const failed = await recorded(run.recording)')
    const told = body.indexOf("gate.end('go\\n')")
    expect(pid).toBeGreaterThan(0)
    expect(awaited).toBeGreaterThan(pid)
    expect(told).toBeGreaterThan(awaited)
    // A failed or late write throws before the word; whatever is caught marks the run not started and closes the pipe.
    expect(body.slice(awaited, told)).toContain('if (failed) throw new Error(')
    const caught = body.slice(body.indexOf('} catch (err) {'))
    for (const then of ['run.notStarted = why', 'gate?.destroy()', "deps.killGroup(run.pid, 'SIGKILL')"]) expect(caught, then).toContain(then)
    // release is called once, right after the spawn's run is followed.
    expect(src.match(/\brelease\(run, child\)/g) ?? []).toHaveLength(1)
  })

  it('a folder is taken for a run that never ran only when it is marked and has no pid, and removed in one place', () => {
    expect(bodyOf('async function unstarted(')).toContain('if (meta.gated !== true || meta.pid !== undefined) return null')
    // removeNeverRan: its declaration, the ask of the same id (earlier), the look at a start (adoptAll).
    expect(src.match(/\bremoveNeverRan\(/g) ?? []).toHaveLength(3)
    expect(bodyOf('async function removeNeverRan(')).toContain('same = there.gated === true && there.pid === undefined && there.daemonPid === meta.daemonPid && there.startedAt === meta.startedAt')
    // Gone for certain: no process, or one that started at another time; no start on record or no answer from ps is not gone.
    const gone = bodyOf('async function ownerGone(')
    expect(gone).toContain('if (!deps.pidAlive(meta.daemonPid)) return true')
    expect(gone).toContain('if (!meta.daemonStart) return false')
    expect(gone).toContain('return startNow !== null && startNow !== meta.daemonStart')
  })
})
