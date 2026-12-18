/**
 * A detached run starts only once it can be found again
 * (src/providers/detached-run.ts GATE, host-script-detached.ts record and release,
 * host-exec-core.ts tellToGo).
 *
 * 2026-12-17: a detached plugin script's folder was in place before its wrapper was spawned, and
 * the wrapper's pid reached meta.json after, with nothing waiting for it; a detached host_exec
 * run's pid reached the audit after its spawn the same way. A process manager killed in between
 * left a command that ran with no pid on record: the next one took it for gone, answered it as
 * ended or as never started while it still ran, and kept that answer. Found by
 * tests/providers/host-exec-kill-fuzz.test.ts.
 *
 * Now every wrapper waits on a pipe for one word. What is held here, each on one process manager
 * in this process (the cases that kill a process manager are in host-script-gate-killed.test.ts):
 *   - a script's folder is made under a temp name; its wrapper's pid and start go into it, the
 *     folder is renamed into its place, and only then the wrapper is told. Nothing of the run is
 *     in its place before it names its pid, and the script does not run before that;
 *   - the rename takes the id: of two process managers that start one id at once, one runs it
 *     and the other answers that run;
 *   - whatever fails or comes before the word (a write, a deadline, a rollback) leaves no wrapper
 *     waiting and is answered as not started, never as timed out;
 *   - a detached host_exec run is told as soon as its pid is in the audit or in its registry
 *     entry, and the next process manager finds it by whichever is there; an update asked
 *     meanwhile does not refuse it, a rollback does, and so does its deadline passing;
 *   - a wrapper is known by its start time or, when the wall clock was stepped since, by its
 *     command line;
 *   - told to go, the login profile, the login shell's line and the script see the stdin they
 *     always saw (/dev/null), and the gate's text does the same under each sh a machine may have.
 *
 * No moment here is a sleep: a write is held by the test and let go, and "it did not start
 * meanwhile" is read once a whole other script (or run) ran to its end.
 *
 * MACHINE SAFETY: every path is a temp dir; the scripts are sh builtins and sleep; a signal goes
 * to a process group only while it is still this file's own (tests/helpers/own-process-group.ts).
 */
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { ChildProcess } from 'node:child_process'
import { guardedPath } from '../setup/exec-guard.js'
import { ownGroups } from '../helpers/own-process-group.js'
import { GATE_REFUSED, gateShells, gateUnder, probeGate, shellsHere, MARK } from '../helpers/detached-gate-probe.js'
import { createHostExec, type HostExecDeps } from '../../src/providers/host-exec-core.js'
import { PS_WAIT_MS, RECORD_WAIT_MS } from '../../src/providers/host-script-detached.js'
import { ROLLBACK_NOTE, processStart } from '../../src/providers/detached-registry.js'
import { isWrapperLine, wrapperArgv } from '../../src/providers/detached-run.js'

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-host-script-gate-')))
const home = path.join(root, 'home')
const taskDirRoot = path.join(root, 'tasks')
const PATH = guardedPath([], '/usr/bin:/bin')
const TASK = 'gate-task-1'
fs.mkdirSync(home, { recursive: true })
const cores: Array<ReturnType<typeof createHostExec>> = []
const own = ownGroups(root)

type Result = { code: number | null; stdout: string; stderr: string; timedOut: boolean; truncated: boolean }
type Meta = Record<string, unknown>
type Line = Record<string, unknown>
const dirOf = (stateDir: string, id: string) => path.join(stateDir, 'host-script', id)
const metaOf = (stateDir: string, id: string): Meta => JSON.parse(fs.readFileSync(path.join(dirOf(stateDir, id), 'meta.json'), 'utf8')) as Meta
/** What is under a temp name beside the runs: of one id, or all of it. */
const tempsOf = (stateDir: string, id = ''): string[] => {
  try { return fs.readdirSync(path.join(stateDir, 'host-script')).filter((n) => n.endsWith('.t') && n.startsWith(id ? `${id}.` : '')) } catch { return [] }
}
const auditOf = (stateDir: string): Line[] => {
  try { return fs.readFileSync(path.join(stateDir, 'host-exec-audit.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as Line) } catch { return [] }
}
/** A script that says it ran (one line per run in `counter`), prints `lines` lines, and exits 5. */
const scriptReq = (scriptId: string, counter: string, lines = 2) => ({
  scriptId, detach: true, args: [], timeoutMs: 30_000,
  script: `echo run >> '${counter}'; i=1; while [ $i -le ${lines} ]; do echo out-$i; i=$((i+1)); done; exit 5`,
})
/** One that says it ran, then waits for `flag` to be there, prints one line and exits 5. */
const waitingScriptReq = (scriptId: string, counter: string, flag: string) => ({
  scriptId, detach: true, args: [], timeoutMs: 30_000,
  script: `echo run >> '${counter}'; while [ ! -e '${flag}' ]; do sleep 0.05; done; echo out-1; exit 5`,
})
/** A detached host_exec run that says it ran, prints one line and exits 4. */
const runReq = (jobId: string, counter: string) => ({ jobId, taskId: TASK, command: `echo run >> '${counter}'; echo out; exit 4`, detach: true, endGroup: true, background: true })
const notStarted = (why: string): Result => ({ code: null, stdout: '', stderr: `walnut: the script was not started: ${why}`, timedOut: false, truncated: false })

// ── Writes the test holds ───────────────────────────────────────────────────

type Then = 'held' | 'fails' | 'hangs'
interface Hook { match: (a: unknown[]) => boolean; then: Then; on: boolean; once: boolean; gate: Promise<void>; tell: () => void }
const hooks: Record<'rename' | 'appendFile' | 'readFile', Hook[]> = { rename: [], appendFile: [], readFile: [] }
const spied = new Set<string>()

afterEach(() => { vi.restoreAllMocks(); hooks.rename.length = 0; hooks.appendFile.length = 0; spied.clear() })
afterAll(() => {
  for (const c of cores) c.close()
  own.killAll()
  if (root.includes('walnut-host-script-gate-')) fs.rmSync(root, { recursive: true, force: true })
})

/**
 * Takes the calls of fs.promises.rename (or appendFile) that `match` picks: `asked` resolves once
 * the first one is in the call's hands (nothing on disk yet), and `then` says what such a call
 * does: wait for `open()`, fail (a full disk), or never come back. `once`: only the first one;
 * `off()` lets every later one through.
 */
function hold(fn: 'rename' | 'appendFile' | 'readFile', match: (a: unknown[]) => boolean, then: Then, o: { once?: boolean } = {}) {
  let open: () => void = () => {}
  const gate = new Promise<void>((r) => { open = r })
  let tell: () => void = () => {}
  const asked = new Promise<void>((r) => { tell = r })
  const hook: Hook = { match, then, on: true, once: o.once === true, gate, tell }
  hooks[fn].push(hook)
  if (!spied.has(fn)) {
    spied.add(fn)
    const real = (fs.promises[fn] as (...a: unknown[]) => Promise<void>).bind(fs.promises)
    vi.spyOn(fs.promises, fn).mockImplementation((async (...a: unknown[]) => {
      for (const h of hooks[fn]) {
        if (!h.on || !h.match(a)) continue
        if (h.once) h.on = false
        h.tell()
        if (h.then === 'fails') throw Object.assign(new Error(`ENOSPC: no space left on device, ${fn}`), { code: 'ENOSPC' })
        if (h.then === 'hangs') return new Promise<void>(() => {})
        await h.gate
      }
      return real(...a)
    }) as never)
  }
  return { asked, open: () => open(), off: () => { hook.on = false } }
}
/**
 * Settled once the first fs.promises.rm of a path `match` picks is over and the code that awaited
 * it went on: that code's next steps are microtasks, and this waits one macrotask past them.
 */
function removalOf(match: (p: string) => boolean): Promise<void> {
  const real = fs.promises.rm.bind(fs.promises) as (...a: unknown[]) => Promise<void>
  let tell: () => void = () => {}
  const done = new Promise<void>((r) => { tell = r })
  vi.spyOn(fs.promises, 'rm').mockImplementation((async (...a: unknown[]) => {
    try { return await real(...a) } finally { if (match(String(a[0]))) tell() }
  }) as never)
  return done.then(() => new Promise<void>((r) => { setImmediate(r) }))
}
/**
 * The first timer the code under test sets for exactly `ms`: it is never started, and the test
 * fires it. A deadline comes when the test says so, not when a busy machine gets to it.
 */
function timerOf(ms: number): { fire: () => void } {
  const real = globalThis.setTimeout
  let fn: (() => void) | undefined
  vi.spyOn(globalThis, 'setTimeout').mockImplementation(((cb: () => void, delay?: number, ...rest: unknown[]) => {
    if (delay === ms && !fn) { fn = cb; return real(() => {}, 0) }
    return real(cb, delay, ...rest)
  }) as never)
  return { fire: () => { if (!fn) throw new Error(`no timer of ${ms} ms was set`); fn() } }
}
const hasPid = (file: unknown): boolean => { try { return typeof (JSON.parse(fs.readFileSync(String(file), 'utf8')) as Meta).pid === 'number' } catch { return false } }
/** The rename that puts a script's folder in its place. */
const placing = (stateDir: string, id: string) => (a: unknown[]) => a[1] === dirOf(stateDir, id)
/** The write of a script's meta.json, with its wrapper's pid, into its folder under its temp name. */
const pidWrite = (stateDir: string, id: string) => (a: unknown[]) =>
  typeof a[1] === 'string' && path.basename(a[1]) === 'meta.json' && path.dirname(path.dirname(a[1])) === path.join(stateDir, 'host-script') && path.basename(path.dirname(a[1])).startsWith(`${id}.`) && hasPid(a[0])
/** A detached host_exec run's two records of its pid: its `spawned` line in the audit, and its registry entry. */
const spawnedLine = (stateDir: string, jobId: string) => (a: unknown[]) => {
  if (a[0] !== path.join(stateDir, 'host-exec-audit.jsonl')) return false
  try { const l = JSON.parse(String(a[1])) as Line; return l.event === 'spawned' && l.jobId === jobId } catch { return false }
}
const entryWrite = (stateDir: string, jobId: string) => (a: unknown[]) => a[1] === path.join(stateDir, 'detached', `host-exec-${jobId}.run`)

/**
 * A core whose detached wrappers are known (as they are spawned) and whose signals and warnings
 * are written down. `deliver: false`: a signal it sends is written down and not sent, so a
 * wrapper that ends there ended by itself.
 */
function gateCore(stateDir: string, o: { deliver?: boolean; onWrapper?: (child: ChildProcess) => void; spawnThrows?: () => Error | null; extra?: Partial<HostExecDeps> } = {}) {
  const wrappers: ChildProcess[] = []
  const signals: Array<[number, NodeJS.Signals]> = []
  const warned: Array<{ message: string; fields?: Record<string, unknown> }> = []
  const c = createHostExec({
    spawn: (cmd, args, opts) => {
      const wrapper = args[2] === 'walnut-detached'
      const refused = wrapper ? o.spawnThrows?.() : null
      if (refused) throw refused
      const child = own.spawn(cmd, args, opts)
      if (wrapper) { wrappers.push(child); o.onWrapper?.(child) }
      return child
    },
    killGroup: (pid, signal) => {
      if (signal !== 0) signals.push([pid, signal])
      if (signal === 0 || o.deliver !== false) own.killGroup(pid, signal)
    },
    warn: (message, fields) => { warned.push({ message, fields }) },
    shell: '/bin/sh', home, taskDirRoot, stateDir, env: { PATH, HOME: home }, promptProbe: null, ...o.extra,
  })
  cores.push(c)
  return { core: c, wrappers, signals, warned }
}
/** How a wrapper this process started ended. */
const endOf = (w: ChildProcess) => ({ exitCode: w.exitCode, signalCode: w.signalCode })
/** Settled once a wrapper this process started is over. */
const ended = (w: ChildProcess): Promise<void> => new Promise((resolve) => { if (w.exitCode !== null || w.signalCode !== null) resolve(); else w.once('exit', () => resolve()) })
/** It ended at its gate, by itself: it read the end of its pipe, and was not signalled. */
const AT_ITS_GATE = { exitCode: GATE_REFUSED, signalCode: null }
/** A whole other script, start to end, on the same core: what did not happen by then did not happen meanwhile. */
async function otherScriptRan(c: ReturnType<typeof createHostExec>, name: string): Promise<void> {
  expect(await c.script(scriptReq(`hs-gate-other-${name}`, path.join(root, `other-${name}.runs`), 1))).toMatchObject({ code: 5, stdout: 'out-1\n' })
}

describe('a detached script starts only once its folder, naming its wrapper\'s pid, is in its place', () => {
  it('while the folder is on its way into place the script does not run (a whole other script does, meanwhile) and nothing of the run is in its place; then it runs, once', async () => {
    const stateDir = path.join(root, 'held')
    const id = 'hs-gate-held-01'
    const counter = path.join(root, 'held.runs')
    const place = hold('rename', placing(stateDir, id), 'held')
    const { core: c, wrappers } = gateCore(stateDir)
    let answered = false
    const result = c.script(scriptReq(id, counter)).then((r) => { answered = true; return r })
    await place.asked
    // Its wrapper is started and waits; the folder, still under its temp name, names it whole.
    expect(fs.existsSync(dirOf(stateDir, id))).toBe(false)
    const temps = tempsOf(stateDir, id)
    expect(temps).toHaveLength(1)
    const made = JSON.parse(fs.readFileSync(path.join(stateDir, 'host-script', temps[0]!, 'meta.json'), 'utf8')) as Meta
    const started = await processStart(wrappers[0]!.pid!)
    expect(started).toMatch(/\d{4}/)
    expect(made).toMatchObject({ scriptId: id, pid: wrappers[0]!.pid, lstart: started, daemonPid: process.pid })
    await otherScriptRan(c, 'held')
    expect(fs.existsSync(counter)).toBe(false)
    expect(answered).toBe(false)
    expect(endOf(wrappers[0]!)).toEqual({ exitCode: null, signalCode: null })

    place.open()
    expect(await result).toMatchObject({ code: 5, stdout: 'out-1\nout-2\n', timedOut: false })
    expect(fs.readFileSync(counter, 'utf8')).toBe('run\n')
    expect(metaOf(stateDir, id)).toEqual(made)
    expect(tempsOf(stateDir)).toEqual([])
  }, 60_000)

  it('two process managers start one id at once: the rename takes the id for one, which runs it; the other tells its wrapper nothing and answers that run', async () => {
    const stateDir = path.join(root, 'two-at-once')
    const id = 'hs-gate-two-01'
    const counter = path.join(root, 'two-at-once.runs')
    // The first one's folder is held on its way into place; the second starts the same id meanwhile.
    const place = hold('rename', placing(stateDir, id), 'held', { once: true })
    const first = gateCore(stateDir, { deliver: false })
    const fromFirst = first.core.script(scriptReq(id, counter))
    await place.asked
    const second = gateCore(stateDir)
    const fromSecond = await second.core.script(scriptReq(id, counter))
    expect(fromSecond).toMatchObject({ code: 5, stdout: 'out-1\nout-2\n' })
    expect(metaOf(stateDir, id)).toMatchObject({ pid: second.wrappers[0]!.pid })

    // The first one's rename finds the id taken.
    place.open()
    expect(await fromFirst).toEqual(fromSecond)
    expect(fs.readFileSync(counter, 'utf8')).toBe('run\n')
    expect(endOf(first.wrappers[0]!)).toEqual(AT_ITS_GATE)
    expect(first.wrappers).toHaveLength(1)
    expect(second.wrappers).toHaveLength(1)
    expect(tempsOf(stateDir)).toEqual([])
    // The folder in place is the second one's still.
    expect(metaOf(stateDir, id)).toMatchObject({ pid: second.wrappers[0]!.pid })
  }, 60_000)

  it('ps names no start for the wrapper (a ps with no lstart): the script runs all the same, its folder names the pid alone, and the next process manager follows it without ever signalling it', async () => {
    const stateDir = path.join(root, 'no-ps')
    const id = 'hs-gate-nops-01'
    const counter = path.join(root, 'no-ps.runs')
    const flag = path.join(root, 'no-ps.go')
    const noPs = { processStart: async () => null }
    const first = gateCore(stateDir, { extra: noPs })
    const fromFirst = first.core.script(waitingScriptReq(id, counter, flag))
    await vi.waitFor(() => expect(fs.existsSync(counter)).toBe(true), { timeout: 30_000, interval: 20 })
    const meta = metaOf(stateDir, id)
    expect(meta).toMatchObject({ scriptId: id, pid: first.wrappers[0]!.pid })
    expect('lstart' in meta).toBe(false)
    // Never listed for a rollback's stop script: that signals only a pid whose start it can check.
    expect(fs.existsSync(path.join(stateDir, 'detached', `host-script-${id}.run`))).toBe(false)

    const second = gateCore(stateDir, { extra: noPs })
    const fromSecond = second.core.script(waitingScriptReq(id, counter, flag))
    await otherScriptRan(second.core, 'no-ps')
    fs.writeFileSync(flag, '')
    const result = await fromFirst
    expect(result).toMatchObject({ code: 5, stdout: 'out-1\n' })
    expect(await fromSecond).toEqual(result)
    expect(fs.readFileSync(counter, 'utf8')).toBe('run\n')
    expect(second.signals).toEqual([])
    // The other script's wrapper is the only one the second started.
    expect(second.wrappers).toHaveLength(1)
  }, 60_000)

  it('ps does not answer at all (asked through a spawn pool that is stalled): the start waits for it a moment only, then the script runs, its folder naming the pid alone', async () => {
    const stateDir = path.join(root, 'ps-hangs')
    const id = 'hs-gate-pshangs-01'
    const counter = path.join(root, 'ps-hangs.runs')
    // A start that waited for ps with no bound would be given up once its 2 s to be on record are over.
    const { core: c, wrappers } = gateCore(stateDir, { extra: { processStart: () => new Promise<string | null>(() => {}), psWaitMs: 50, recordWaitMs: 2_000 } })
    expect(await c.script(scriptReq(id, counter))).toMatchObject({ code: 5, stdout: 'out-1\nout-2\n' })
    expect(fs.readFileSync(counter, 'utf8')).toBe('run\n')
    const meta = metaOf(stateDir, id)
    expect(meta).toMatchObject({ scriptId: id, pid: wrappers[0]!.pid })
    expect('lstart' in meta).toBe(false)
    // What a real start waits: a second, of the ten it has to be on record.
    expect(PS_WAIT_MS).toBe(1_000)
    expect(RECORD_WAIT_MS).toBe(10_000)
  }, 60_000)
})

describe('a folder with no pid, made by a process manager older than the gate', () => {
  it('is never removed and never started again: it is read as it always was (255), and kept', async () => {
    const stateDir = path.join(root, 'unmarked')
    const id = 'hs-gate-unmarked-01'
    const counter = path.join(root, 'unmarked.runs')
    const dir = dirOf(stateDir, id)
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'script'), 'echo left-behind; exit 9\n')
    const left = { scriptId: id, startedAt: Date.now(), timeoutMs: 30_000, maxOutputBytes: 1024 * 1024, mark: 'walnut-left-mark', daemonPid: 2147483646 }
    fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify(left))
    const { core: c, wrappers } = gateCore(stateDir)
    // As before the gate: with no pid on record it is taken for ended, and that answer is kept.
    await vi.waitFor(() => expect(fs.existsSync(path.join(dir, 'result.json'))).toBe(true), { timeout: 20_000, interval: 20 })
    const result = await c.script(scriptReq(id, counter))
    expect(result).toEqual({ code: 255, stdout: '', stderr: 'walnut: the login shell never started the script', timedOut: false, truncated: false })
    expect(metaOf(stateDir, id)).toEqual(left)
    expect(fs.existsSync(counter)).toBe(false)
    expect(wrappers).toEqual([])
  }, 60_000)
})

describe('whatever fails or comes before the wrapper is told to go: no wrapper is left waiting, nothing ran, and the answer says the script was not started', () => {
  it('the write of its pid fails (a full disk): nothing of the run is left, and the same id asked again starts', async () => {
    const stateDir = path.join(root, 'write-fails')
    const id = 'hs-gate-enospc-01'
    const counter = path.join(root, 'write-fails.runs')
    const write = hold('rename', pidWrite(stateDir, id), 'fails')
    // Signals are written down and not sent: the wrapper has only the pipe's end to go by.
    const { core: c, wrappers, signals } = gateCore(stateDir, { deliver: false })
    const result = await c.script(scriptReq(id, counter))
    expect(result).toMatchObject({ code: null, stdout: '', timedOut: false, truncated: false })
    expect(result.stderr).toMatch(/^walnut: the script was not started: its pid could not be written \(ENOSPC/)
    expect(endOf(wrappers[0]!)).toEqual(AT_ITS_GATE)
    expect(signals).toEqual([[wrappers[0]!.pid, 'SIGKILL']])
    expect(fs.existsSync(counter)).toBe(false)
    // Answered once nothing of the run is left: the same id starts at once.
    expect(fs.existsSync(dirOf(stateDir, id))).toBe(false)
    expect(tempsOf(stateDir)).toEqual([])

    write.off()
    expect(await c.script(scriptReq(id, counter))).toMatchObject({ code: 5, stdout: 'out-1\nout-2\n' })
    expect(fs.readFileSync(counter, 'utf8')).toBe('run\n')
    expect(wrappers).toHaveLength(2)
  }, 60_000)

  it('its folder cannot be put in its place: the same', async () => {
    const stateDir = path.join(root, 'place-fails')
    const id = 'hs-gate-place-01'
    const counter = path.join(root, 'place-fails.runs')
    const place = hold('rename', placing(stateDir, id), 'fails')
    const { core: c, wrappers } = gateCore(stateDir, { deliver: false })
    const result = await c.script(scriptReq(id, counter))
    expect(result.stderr).toMatch(/^walnut: the script was not started: its folder could not be put in its place \(ENOSPC/)
    expect(result).toMatchObject({ code: null, stdout: '', timedOut: false })
    expect(endOf(wrappers[0]!)).toEqual(AT_ITS_GATE)
    expect(fs.existsSync(counter)).toBe(false)
    expect(fs.existsSync(dirOf(stateDir, id))).toBe(false)
    expect(tempsOf(stateDir)).toEqual([])

    place.off()
    expect(await c.script(scriptReq(id, counter))).toMatchObject({ code: 5 })
    expect(fs.readFileSync(counter, 'utf8')).toBe('run\n')
  }, 60_000)

  it('the write of its pid does not come back in time: the ask is answered once the start waited its time, the same id answers that until the write is over, and then starts anew on the same process manager', async () => {
    const stateDir = path.join(root, 'write-hangs')
    const id = 'hs-gate-hangs-01'
    const counter = path.join(root, 'write-hangs.runs')
    const write = hold('rename', pidWrite(stateDir, id), 'held')
    // ps answers at once here: the one thing the start waits for is the write the test holds.
    const { core: c, wrappers, signals } = gateCore(stateDir, { deliver: false, extra: { recordWaitMs: 500, processStart: async () => 'Thu Dec 17 10:00:00 2026' } })
    const result = await c.script(scriptReq(id, counter))
    expect(result).toEqual(notStarted('it was not on record within 500 ms'))
    expect(endOf(wrappers[0]!)).toEqual(AT_ITS_GATE)
    expect(signals).toEqual([[wrappers[0]!.pid, 'SIGKILL']])
    expect(fs.existsSync(counter)).toBe(false)
    // The write is still out: nothing is in the run's place, and the id is not started a second time.
    expect(fs.existsSync(dirOf(stateDir, id))).toBe(false)
    expect(await c.script(scriptReq(id, counter))).toEqual(result)
    expect(wrappers).toHaveLength(1)

    // The write comes back, late: the start stops there, and what it had made goes.
    const removed = removalOf((p) => path.basename(p).startsWith(`${id}.`))
    write.open()
    await removed
    expect(tempsOf(stateDir, id)).toEqual([])
    expect(fs.existsSync(dirOf(stateDir, id))).toBe(false)
    write.off()
    expect(await c.script(scriptReq(id, counter))).toMatchObject({ code: 5, stdout: 'out-1\nout-2\n' })
    expect(fs.readFileSync(counter, 'utf8')).toBe('run\n')
    expect(wrappers).toHaveLength(2)
    expect(metaOf(stateDir, id)).toMatchObject({ pid: wrappers[1]!.pid })
  }, 60_000)

  it('its deadline comes while it still waits: answered as not started, not as timed out, and (its folder got into place meanwhile) kept so', async () => {
    const stateDir = path.join(root, 'deadline-gated')
    const id = 'hs-gate-deadline-01'
    const counter = path.join(root, 'deadline-gated.runs')
    const place = hold('rename', placing(stateDir, id), 'held')
    // Its deadline is the one timer of 4321 ms (the clock stands still here), fired by the test.
    const at = Date.now()
    const deadline = timerOf(4_321)
    const { core: c, wrappers, signals } = gateCore(stateDir, { extra: { now: () => at } })
    const req = { ...scriptReq(id, counter), timeoutMs: 4_321 }
    const result = c.script(req)
    await place.asked
    // Its time runs out: the wrapper, still at its gate, is stopped there.
    deadline.fire()
    await ended(wrappers[0]!)
    expect(endOf(wrappers[0]!)).toEqual({ exitCode: null, signalCode: 'SIGTERM' })
    place.open()
    const answer = notStarted('its time (4321 ms) was over before it was on record')
    expect(await result).toEqual(answer)
    expect(signals).toEqual([[wrappers[0]!.pid, 'SIGTERM']])
    expect(fs.existsSync(counter)).toBe(false)
    // In its place, with that answer as its result: asked again, the same, and nothing is started.
    const { endedAt: _at, ...kept } = JSON.parse(fs.readFileSync(path.join(dirOf(stateDir, id), 'result.json'), 'utf8')) as Result & { endedAt: number }
    expect(kept).toEqual(answer)
    expect(await c.script(req)).toEqual(answer)
    expect(wrappers).toHaveLength(1)
    expect(fs.existsSync(counter)).toBe(false)
  }, 60_000)

  it('its deadline stopped its wrapper, and its folder got into place before this process manager read how the wrapper ended: the wrapper, gone, is not signalled again', async () => {
    const stateDir = path.join(root, 'deadline-gone')
    const id = 'hs-gate-deadline-02'
    const counter = path.join(root, 'deadline-gone.runs')
    const place = hold('rename', placing(stateDir, id), 'held')
    // How a wrapper ended is read from its exit file once it is gone, and only then is its run
    // known as over: that read is held, so the start goes on (the folder is put in its place) in between.
    const endRead = hold('readFile', (a) => a[0] === path.join(dirOf(stateDir, id), 'exit'), 'held')
    const at = Date.now()
    const deadline = timerOf(4_321)
    const { core: c, wrappers, signals } = gateCore(stateDir, { extra: { now: () => at } })
    const result = c.script({ ...scriptReq(id, counter), timeoutMs: 4_321 })
    await place.asked
    deadline.fire()
    await ended(wrappers[0]!)
    await endRead.asked
    place.open()
    // The start went on to its end by now: a whole other script ran. The wrapper was reaped, so its
    // pid is nobody's to signal (2026-12-18: it was sent SIGKILL here, by a pid no longer its own).
    await otherScriptRan(c, 'deadline-gone')
    expect(signals).toEqual([[wrappers[0]!.pid, 'SIGTERM']])
    endRead.open()
    expect(await result).toEqual(notStarted('its time (4321 ms) was over before it was on record'))
    expect(signals).toEqual([[wrappers[0]!.pid, 'SIGTERM']])
    expect(fs.existsSync(counter)).toBe(false)
  }, 60_000)

  it('a rollback comes while it still waits: answered as not started, with the rollback\'s note', async () => {
    const stateDir = path.join(root, 'rollback-gated')
    const id = 'hs-gate-rollback-01'
    const counter = path.join(root, 'rollback-gated.runs')
    const write = hold('rename', pidWrite(stateDir, id), 'held')
    const { core: c, wrappers } = gateCore(stateDir)
    const result = c.script(scriptReq(id, counter))
    await write.asked
    expect(c.endForRollback()).toBe(1)
    await ended(wrappers[0]!)
    expect(endOf(wrappers[0]!)).toEqual({ exitCode: null, signalCode: 'SIGTERM' })
    write.open()
    expect(await result).toEqual(notStarted(ROLLBACK_NOTE))
    expect(fs.existsSync(counter)).toBe(false)
    // The start stopped before the folder was put in place: nothing of the run is left.
    expect(fs.existsSync(dirOf(stateDir, id))).toBe(false)
    await vi.waitFor(() => expect(tempsOf(stateDir, id)).toEqual([]), { timeout: 20_000, interval: 20 })
  }, 60_000)

  it('a rollback stopped its wrapper, and the write of its pid came back before this process manager read how the wrapper ended: its folder is still not put in its place', async () => {
    const stateDir = path.join(root, 'rollback-gone')
    const id = 'hs-gate-rollback-02'
    const counter = path.join(root, 'rollback-gone.runs')
    const write = hold('rename', pidWrite(stateDir, id), 'held')
    // How a wrapper ended is read from its exit file, and only then is its run known as over: held, so the record goes on in between.
    const endRead = hold('readFile', (a) => a[0] === path.join(dirOf(stateDir, id), 'exit'), 'held')
    const { core: c, wrappers, signals } = gateCore(stateDir)
    const result = c.script(scriptReq(id, counter))
    await write.asked
    expect(c.endForRollback()).toBe(1)
    await ended(wrappers[0]!)
    await endRead.asked
    write.open()
    // The record went as far as it goes by now: a whole other script ran. 2026-12-18: the folder
    // of a wrapper that was gone was put in its place here, and the id answered "not started" from then on.
    await otherScriptRan(c, 'rollback-gone')
    expect(fs.existsSync(dirOf(stateDir, id))).toBe(false)
    endRead.open()
    expect(await result).toEqual(notStarted(ROLLBACK_NOTE))
    expect(signals).toEqual([[wrappers[0]!.pid, 'SIGTERM']])
    expect(fs.existsSync(counter)).toBe(false)
    expect(fs.existsSync(dirOf(stateDir, id))).toBe(false)
    await vi.waitFor(() => expect(tempsOf(stateDir, id)).toEqual([]), { timeout: 20_000, interval: 20 })
  }, 60_000)

  it('telling it to go throws (its folder is in place by then): answered as not started, and kept so', async () => {
    const stateDir = path.join(root, 'tell-throws')
    const id = 'hs-gate-throws-01'
    const counter = path.join(root, 'tell-throws.runs')
    const { core: c, wrappers, signals } = gateCore(stateDir, {
      deliver: false,
      onWrapper: (child) => { child.stdin!.end = (() => { throw new Error('the pipe is broken in this test') }) as never },
    })
    const answer = notStarted('the pipe is broken in this test')
    expect(await c.script(scriptReq(id, counter))).toEqual(answer)
    expect(endOf(wrappers[0]!)).toEqual(AT_ITS_GATE)
    expect(signals).toEqual([[wrappers[0]!.pid, 'SIGKILL']])
    expect(metaOf(stateDir, id)).toMatchObject({ pid: wrappers[0]!.pid })
    expect(await c.script(scriptReq(id, counter))).toEqual(answer)
    expect(wrappers).toHaveLength(1)
    expect(fs.existsSync(counter)).toBe(false)
  }, 60_000)

  it('the spawn itself throws: nothing of the run is left, and the same id asked again starts', async () => {
    const stateDir = path.join(root, 'spawn-throws')
    const id = 'hs-gate-spawn-01'
    const counter = path.join(root, 'spawn-throws.runs')
    let refuse = true
    const { core: c, wrappers } = gateCore(stateDir, { spawnThrows: () => (refuse ? new Error('spawn EAGAIN') : null) })
    expect(await c.script(scriptReq(id, counter))).toEqual({ code: null, stdout: '', stderr: 'spawn EAGAIN', timedOut: false, truncated: false })
    expect(fs.existsSync(dirOf(stateDir, id))).toBe(false)
    expect(tempsOf(stateDir)).toEqual([])
    expect(wrappers).toEqual([])

    refuse = false
    expect(await c.script(scriptReq(id, counter))).toMatchObject({ code: 5 })
    expect(fs.readFileSync(counter, 'utf8')).toBe('run\n')
  }, 60_000)

  it('a file of the run cannot be opened (before the spawn): the same', async () => {
    const stateDir = path.join(root, 'open-fails')
    const id = 'hs-gate-open-01'
    const counter = path.join(root, 'open-fails.runs')
    const open = fs.promises.open.bind(fs.promises) as (...a: unknown[]) => Promise<unknown>
    let refuse = true
    vi.spyOn(fs.promises, 'open').mockImplementation((async (...a: unknown[]) => {
      // The run's `out`, in its folder under its temp name.
      if (refuse && typeof a[0] === 'string' && path.basename(a[0]) === 'out' && path.basename(path.dirname(a[0])).startsWith(`${id}.`)) throw Object.assign(new Error('EMFILE: too many open files, open'), { code: 'EMFILE' })
      return open(...a)
    }) as typeof fs.promises.open)
    const { core: c, wrappers } = gateCore(stateDir)
    await expect(c.script(scriptReq(id, counter))).rejects.toThrow(/EMFILE/)
    expect(fs.existsSync(dirOf(stateDir, id))).toBe(false)
    expect(tempsOf(stateDir)).toEqual([])
    expect(wrappers).toEqual([])

    refuse = false
    expect(await c.script(scriptReq(id, counter))).toMatchObject({ code: 5 })
    expect(fs.readFileSync(counter, 'utf8')).toBe('run\n')
  }, 60_000)
})

describe('a detached host_exec run starts only once its pid is on record', () => {
  const gateFiles = (stateDir: string): string[] => { try { return fs.readdirSync(path.join(stateDir, 'detached')).filter((n) => n.startsWith('gate.')) } catch { return [] } }

  it('while neither its `spawned` line nor its registry entry is on disk the command does not run (a whole script does, meanwhile); then it runs, once', async () => {
    const stateDir = path.join(root, 'run-held')
    const id = 'hx-gate-held-01'
    const counter = path.join(root, 'run-held.runs')
    const line = hold('appendFile', spawnedLine(stateDir, id), 'held')
    const entry = hold('rename', entryWrite(stateDir, id), 'held')
    const { core: c, wrappers } = gateCore(stateDir)
    let answered = false
    const started = c.run(runReq(id, counter)).then((v) => { answered = true; return v })
    await Promise.all([line.asked, entry.asked])
    // A script, not another run: the audit takes one line after another, and this run's is held.
    await otherScriptRan(c, 'run-held')
    expect(fs.existsSync(counter)).toBe(false)
    expect(answered).toBe(false)
    // Its wrapper is there, waiting, and the run counts as one of this process manager's.
    expect(endOf(wrappers[0]!)).toEqual({ exitCode: null, signalCode: null })
    expect(c.detachedRunning()).toBe(1)
    expect(auditOf(stateDir).filter((l) => l.jobId === id).map((l) => l.event)).toEqual(['start'])

    line.open()
    entry.open()
    expect(await started).toMatchObject({ jobId: id, detached: true })
    expect(await c.read({ jobId: id, taskId: TASK, wait: 60_000 })).toMatchObject({ running: false, exitCode: 4, output: 'out\n' })
    expect(fs.readFileSync(counter, 'utf8')).toBe('run\n')
    // The pipe it was told on has no name left.
    expect(gateFiles(stateDir)).toEqual([])
  }, 60_000)

  for (const [name, which, says] of [
    ['its registry entry cannot be written: its `spawned` line is enough', 'entry', { audit: 'written', registry: 'not written' }],
    ['its `spawned` line cannot be written: its registry entry is enough', 'line', { audit: expect.stringContaining('ENOSPC'), registry: 'written' }],
  ] as Array<[string, 'entry' | 'line', Record<string, unknown>]>) {
    it(`${name}, and it runs, with one warning that names the record it lacks`, async () => {
      const stateDir = path.join(root, `run-one-${which}`)
      const id = `hx-gate-one-${which}-01`
      const counter = path.join(root, `run-one-${which}.runs`)
      if (which === 'entry') hold('rename', entryWrite(stateDir, id), 'fails')
      else hold('appendFile', spawnedLine(stateDir, id), 'fails')
      const { core: c, warned } = gateCore(stateDir)
      await c.run(runReq(id, counter))
      expect(await c.read({ jobId: id, taskId: TASK, wait: 60_000 })).toMatchObject({ running: false, exitCode: 4 })
      expect(fs.readFileSync(counter, 'utf8')).toBe('run\n')
      const starts = warned.filter((w) => /starts with one of its two records missing/.test(w.message))
      expect(starts).toHaveLength(1)
      expect(starts[0]!.fields).toEqual({ jobId: id, ...says })
    }, 60_000)
  }

  it('neither can be written: nothing runs, the answer says so, its end line says so, and the same id may run again', async () => {
    const stateDir = path.join(root, 'run-neither')
    const id = 'hx-gate-neither-01'
    const counter = path.join(root, 'run-neither.runs')
    const line = hold('appendFile', spawnedLine(stateDir, id), 'fails')
    const entry = hold('rename', entryWrite(stateDir, id), 'fails')
    const { core: c, wrappers } = gateCore(stateDir)
    await expect(c.run(runReq(id, counter))).rejects.toMatchObject({ code: 'spawn_failed', message: expect.stringMatching(/^could not start the shell: its pid could not be recorded \(the audit: ENOSPC/) })
    await ended(wrappers[0]!)
    expect(fs.existsSync(counter)).toBe(false)
    // Its `listed` line (the wrapper's start time, once ps named it) may be there too: it is not waited for.
    const lines = auditOf(stateDir).filter((l) => l.jobId === id && l.event !== 'listed')
    expect(lines.map((l) => l.event)).toEqual(['start', 'end'])
    expect(lines[1]).toMatchObject({ error: expect.stringMatching(/^its pid could not be recorded/) })
    expect('ms' in lines[1]!).toBe(false)
    expect(fs.existsSync(path.join(stateDir, 'detached', `host-exec-${id}.run`))).toBe(false)
    expect(c.detachedRunning()).toBe(0)

    line.off()
    entry.off()
    await c.run(runReq(id, counter))
    expect(await c.read({ jobId: id, taskId: TASK, wait: 60_000 })).toMatchObject({ running: false, exitCode: 4 })
    expect(fs.readFileSync(counter, 'utf8')).toBe('run\n')
  }, 60_000)

  it('neither comes back in time: nothing runs, and the answer says how long the start waited', async () => {
    const stateDir = path.join(root, 'run-late')
    const id = 'hx-gate-late-01'
    const counter = path.join(root, 'run-late.runs')
    hold('appendFile', spawnedLine(stateDir, id), 'hangs')
    hold('rename', entryWrite(stateDir, id), 'hangs')
    const { core: c, wrappers } = gateCore(stateDir, { extra: { recordWaitMs: 300, endLineWaitMs: 300 } })
    await expect(c.run(runReq(id, counter))).rejects.toMatchObject({ code: 'spawn_failed', message: 'could not start the shell: its pid was not on record within 300 ms' })
    await ended(wrappers[0]!)
    expect(fs.existsSync(counter)).toBe(false)
  }, 60_000)

  it('its registry entry does not come back: its `spawned` line is enough, it runs without waiting for the entry, and the warning comes once the entry had its time', async () => {
    const stateDir = path.join(root, 'run-entry-hangs')
    const id = 'hx-gate-entry-hangs-01'
    const counter = path.join(root, 'run-entry-hangs.runs')
    hold('rename', entryWrite(stateDir, id), 'hangs')
    // The entry has 300 ms to come back in: past that the start says which record it lacks (the next cases hold that it did not wait for it).
    const { core: c, warned } = gateCore(stateDir, { extra: { recordWaitMs: 300 } })
    await c.run(runReq(id, counter))
    expect(await c.read({ jobId: id, taskId: TASK, wait: 60_000 })).toMatchObject({ running: false, exitCode: 4, output: 'out\n' })
    expect(fs.readFileSync(counter, 'utf8')).toBe('run\n')
    const starts = () => warned.filter((w) => /starts with one of its two records missing/.test(w.message))
    await vi.waitFor(() => expect(starts()).toHaveLength(1), { timeout: 30_000, interval: 20 })
    expect(starts()[0]!.fields).toEqual({ jobId: id, audit: 'written', registry: 'not written within 300 ms' })
  }, 60_000)

  it('its `spawned` line is held: its registry entry is enough, and the command runs while the line is still held', async () => {
    const stateDir = path.join(root, 'run-line-held')
    const id = 'hx-gate-line-held-01'
    const counter = path.join(root, 'run-line-held.runs')
    const line = hold('appendFile', spawnedLine(stateDir, id), 'held')
    // Ten minutes for a record to come in: a start that waited for both (2026-12-18) would sit them out here, and this case with it.
    const { core: c, warned } = gateCore(stateDir, { extra: { recordWaitMs: 10 * 60_000 } })
    const started = c.run(runReq(id, counter))
    await line.asked
    await vi.waitFor(() => expect(fs.existsSync(counter)).toBe(true), { timeout: 30_000, interval: 20 })
    expect(auditOf(stateDir).filter((l) => l.jobId === id).map((l) => l.event)).toEqual(['start'])
    expect(fs.existsSync(path.join(stateDir, 'detached', `host-exec-${id}.run`))).toBe(true)
    line.open()
    expect(await started).toMatchObject({ jobId: id, detached: true })
    expect(await c.read({ jobId: id, taskId: TASK, wait: 60_000 })).toMatchObject({ running: false, exitCode: 4 })
    expect(fs.readFileSync(counter, 'utf8')).toBe('run\n')
    // Both records came in the end: nothing to warn of.
    expect(warned.filter((w) => /starts with one of its two records missing/.test(w.message))).toEqual([])
  }, 60_000)

  it('its registry entry is held: its `spawned` line is enough, and the command runs while the entry is still held', async () => {
    const stateDir = path.join(root, 'run-entry-held')
    const id = 'hx-gate-entry-held-01'
    const counter = path.join(root, 'run-entry-held.runs')
    const entry = hold('rename', entryWrite(stateDir, id), 'held')
    // Ten minutes, as above: nothing here waits for the entry.
    const { core: c, warned } = gateCore(stateDir, { extra: { recordWaitMs: 10 * 60_000 } })
    const started = c.run(runReq(id, counter))
    await entry.asked
    await vi.waitFor(() => expect(fs.existsSync(counter)).toBe(true), { timeout: 30_000, interval: 20 })
    expect(auditOf(stateDir).filter((l) => l.jobId === id && l.event === 'spawned')).toHaveLength(1)
    expect(fs.existsSync(path.join(stateDir, 'detached', `host-exec-${id}.run`))).toBe(false)
    entry.open()
    expect(await started).toMatchObject({ jobId: id, detached: true })
    expect(await c.read({ jobId: id, taskId: TASK, wait: 60_000 })).toMatchObject({ running: false, exitCode: 4 })
    expect(fs.readFileSync(counter, 'utf8')).toBe('run\n')
    // Both records came in the end: nothing to warn of.
    expect(warned.filter((w) => /starts with one of its two records missing/.test(w.message))).toEqual([])
  }, 60_000)

  it('told on its registry entry alone (its `spawned` line never written, its start line in the audit): the next process manager still finds it, reads it running, and its stop reaches it', async () => {
    const stateDir = path.join(root, 'run-entry-only')
    const id = 'hx-gate-entry-only-01'
    hold('appendFile', spawnedLine(stateDir, id), 'fails')
    const first = gateCore(stateDir)
    await first.core.run({ jobId: id, taskId: TASK, command: 'echo started; sleep 30', detach: true, endGroup: true, background: true })
    const entry = path.join(stateDir, 'detached', `host-exec-${id}.run`)
    // Its entry names its pid and, once ps named it, its start; the audit has its start line and no pid.
    await vi.waitFor(() => expect(fs.readFileSync(entry, 'utf8')).toMatch(/^lstart=.+$/m), { timeout: 30_000, interval: 20 })
    expect(auditOf(stateDir).filter((l) => l.jobId === id && l.event === 'spawned')).toEqual([])
    expect(auditOf(stateDir).filter((l) => l.jobId === id && l.event === 'start')).toHaveLength(1)
    const second = gateCore(stateDir)
    const seen = await second.core.read({ jobId: id, taskId: TASK })
    expect(seen).toMatchObject({ running: true, detached: true })
    expect('unsignalled' in seen).toBe(false)
    expect(await second.core.kill({ jobId: id, taskId: TASK })).toMatchObject({ killed: true })
    expect(second.signals[0]).toEqual([first.wrappers[0]!.pid, 'SIGTERM'])
    expect(await second.core.read({ jobId: id, taskId: TASK, wait: 60_000 })).toMatchObject({ running: false, killed: true })
  }, 60_000)

  it('its deadline passes while it waits to be on record: it is never told, and the answer says its time was over, not that it timed out', async () => {
    const stateDir = path.join(root, 'run-deadline')
    const id = 'hx-gate-deadline-01'
    const counter = path.join(root, 'run-deadline.runs')
    const line = hold('appendFile', spawnedLine(stateDir, id), 'held')
    const entry = hold('rename', entryWrite(stateDir, id), 'held')
    // This core's clock: the machine's, plus what the test adds while both records are held.
    let ahead = 0
    const { core: c, wrappers } = gateCore(stateDir, { extra: { now: () => Date.now() + ahead } })
    const started = c.run({ ...runReq(id, counter), timeoutMs: 5_000 })
    started.catch(() => {})
    await Promise.all([line.asked, entry.asked])
    ahead = 6_000
    line.open()
    entry.open()
    await expect(started).rejects.toMatchObject({ code: 'spawn_failed', message: 'could not start the shell: its time (5000 ms) was over before it was on record' })
    await ended(wrappers[0]!)
    expect(fs.existsSync(counter)).toBe(false)
    const lines = auditOf(stateDir).filter((l) => l.jobId === id && (l.event === 'start' || l.event === 'end'))
    expect(lines.map((l) => l.event)).toEqual(['start', 'end'])
    expect('ms' in lines[1]!).toBe(false)
    await expect(c.read({ jobId: id, taskId: TASK })).rejects.toMatchObject({ code: 'unknown_job', message: expect.stringMatching(/^no job hx-gate-deadline-01 on this host: it never started \(its time \(5000 ms\) was over before it was on record\), so nothing ran and it may be run again$/) })
    // To another task it is no job at all, as any run of this one is.
    await expect(c.read({ jobId: id, taskId: 'gate-other-task-9' })).rejects.toMatchObject({ code: 'unknown_job', message: expect.stringMatching(/^no job hx-gate-deadline-01 on this host \(a finished job /) })
  }, 60_000)

  // The server sends `resumable` with `detach` (src/core/hosts/host-exec.ts): such a run is a
  // detached one to an update, which leaves it to the next process manager. 2026-12-18: any end
  // asked while it waited at its gate refused it, so every update dropped the starts it overtook.
  for (const [name, update] of [
    ['a plain update', (c: ReturnType<typeof createHostExec>) => c.endForUpdate('the Walnut server on this host is being updated', 'resumable')],
    ['a forced update', (c: ReturnType<typeof createHostExec>) => c.endForUpdate('the Walnut server on this host is being replaced')],
  ] as Array<[string, (c: ReturnType<typeof createHostExec>) => number]>) {
    it(`${name} asked while a resumable detached run waits at its gate: the run is told all the same, the next process manager adopts it, and its command runs to its end`, async () => {
      const key = name.replace(/\W+/g, '-')
      const stateDir = path.join(root, `run-${key}`)
      const id = `hx-gate-${key}-01`
      const counter = path.join(root, `run-${key}.runs`)
      const flag = path.join(root, `run-${key}.go`)
      const line = hold('appendFile', spawnedLine(stateDir, id), 'held')
      const first = gateCore(stateDir)
      const started = first.core.run({ jobId: id, taskId: TASK, command: `echo run >> '${counter}'; while [ ! -e '${flag}' ]; do sleep 0.05; done; echo out; exit 4`, detach: true, endGroup: true, background: true, resumable: true })
      await line.asked
      update(first.core)
      line.open()
      expect(await started).toMatchObject({ jobId: id, running: true, detached: true, resumable: true })
      // It lives: its wrapper was not signalled, and its command runs.
      await vi.waitFor(() => expect(fs.existsSync(counter)).toBe(true), { timeout: 30_000, interval: 20 })
      expect(first.signals).toEqual([])
      expect(endOf(first.wrappers[0]!)).toEqual({ exitCode: null, signalCode: null })
      expect(auditOf(stateDir).filter((l) => l.jobId === id && (l.event === 'end' || l.event === 'ended-by-update'))).toEqual([])
      // The next process manager follows it to its end.
      const second = gateCore(stateDir)
      expect(await second.core.read({ jobId: id, taskId: TASK })).toMatchObject({ running: true, detached: true })
      expect(auditOf(stateDir).some((l) => l.jobId === id && l.event === 'adopted')).toBe(true)
      fs.writeFileSync(flag, '')
      expect(await second.core.read({ jobId: id, taskId: TASK, wait: 60_000 })).toMatchObject({ running: false, exitCode: 4, output: 'out\n' })
      expect(fs.readFileSync(counter, 'utf8')).toBe('run\n')
    }, 60_000)
  }

  it('a rollback asked while a resumable detached run waits at its gate: it is never told (the process manager after this one could not follow it)', async () => {
    const stateDir = path.join(root, 'run-rollback-resumable')
    const id = 'hx-gate-rollback-02'
    const counter = path.join(root, 'run-rollback-resumable.runs')
    const line = hold('appendFile', spawnedLine(stateDir, id), 'held')
    const { core: c, wrappers } = gateCore(stateDir)
    const started = c.run({ ...runReq(id, counter), resumable: true })
    started.catch(() => {})
    await line.asked
    expect(c.endForRollback()).toBe(1)
    line.open()
    await expect(started).rejects.toMatchObject({ code: 'daemon_going' })
    await ended(wrappers[0]!)
    expect(fs.existsSync(counter)).toBe(false)
    expect(auditOf(stateDir).filter((l) => l.jobId === id && l.event === 'end')).toHaveLength(1)
  }, 60_000)

  it('a rollback asked while it waits: it is never told, and the answer says this process manager is going', async () => {
    const stateDir = path.join(root, 'run-rollback')
    const id = 'hx-gate-rollback-01'
    const counter = path.join(root, 'run-rollback.runs')
    const line = hold('appendFile', spawnedLine(stateDir, id), 'held')
    const { core: c, wrappers } = gateCore(stateDir)
    const started = c.run(runReq(id, counter))
    // Its failure is read below, once the line is let go.
    started.catch(() => {})
    await line.asked
    expect(c.endForRollback()).toBe(1)
    line.open()
    await expect(started).rejects.toMatchObject({ code: 'daemon_going' })
    await ended(wrappers[0]!)
    expect(fs.existsSync(counter)).toBe(false)
    expect(auditOf(stateDir).filter((l) => l.jobId === id && l.event === 'end')).toHaveLength(1)
  }, 60_000)
})

describe('a wrapper is known by its start time or, the wall clock stepped since, by its command line', () => {
  /** ps as it answers once the wall clock was stepped: another start for every process. */
  const steppedPs = { processStart: async (pid: number) => { const s = await processStart(pid); return s === null ? null : `${s} (the clock was stepped)` } }

  it('isWrapperLine: the marker and the run\'s own exit file, as the wrapper carries them', () => {
    const w = wrapperArgv('/bin/sh', ['-l', '-c', 'echo hi'], '/tmp/x/hs-1/exit')
    const line = [w.cmd, ...w.args].join(' ')
    expect(isWrapperLine(line, '/tmp/x/hs-1/exit')).toBe(true)
    expect(isWrapperLine(line, '/tmp/x/hs-1/exi')).toBe(false)
    expect(isWrapperLine(line, '/tmp/x/hs-2/exit')).toBe(false)
    expect(isWrapperLine('sleep 600', '/tmp/x/hs-1/exit')).toBe(false)
    expect(isWrapperLine(null, '/tmp/x/hs-1/exit')).toBe(false)
    // An exit file named last on a line still counts, and one only named inside the command does not.
    expect(isWrapperLine('/bin/sh -c x walnut-detached /tmp/x/hs-1/exit', '/tmp/x/hs-1/exit')).toBe(true)
    expect(isWrapperLine('/bin/sh -c cat /tmp/x/hs-1/exit', '/tmp/x/hs-1/exit')).toBe(false)
  })

  it('a script still running whose wrapper\'s start reads differently now is followed to its real end by the next process manager, never answered as ended', async () => {
    const stateDir = path.join(root, 'stepped-script')
    const id = 'hs-gate-stepped-01'
    const counter = path.join(root, 'stepped-script.runs')
    const flag = path.join(root, 'stepped-script.go')
    const first = gateCore(stateDir)
    const fromFirst = first.core.script(waitingScriptReq(id, counter, flag))
    await vi.waitFor(() => expect(fs.existsSync(counter)).toBe(true), { timeout: 30_000, interval: 20 })
    const second = gateCore(stateDir, { extra: steppedPs })
    let answered = false
    const fromSecond = second.core.script(waitingScriptReq(id, counter, flag)).then((r) => { answered = true; return r })
    await otherScriptRan(second.core, 'stepped')
    expect(answered).toBe(false)
    // Known by its command line: the start ps names now is what its folder and its registry entry
    // list from here on (a rollback's stop script compares starts alone, and would leave it).
    const stepped = `${await processStart(first.wrappers[0]!.pid!)} (the clock was stepped)`
    await vi.waitFor(() => {
      expect(metaOf(stateDir, id).lstart).toBe(stepped)
      expect(fs.readFileSync(path.join(stateDir, 'detached', `host-script-${id}.run`), 'utf8').split('\n')).toContain(`lstart=${stepped}`)
    }, { timeout: 30_000, interval: 20 })
    fs.writeFileSync(flag, '')
    const result = await fromFirst
    expect(result).toMatchObject({ code: 5, stdout: 'out-1\n' })
    expect(await fromSecond).toEqual(result)
    expect(fs.readFileSync(counter, 'utf8')).toBe('run\n')
  }, 60_000)

  it('and a stop from that process manager reaches it', async () => {
    const stateDir = path.join(root, 'stepped-script-stop')
    const id = 'hs-gate-stepped-02'
    const counter = path.join(root, 'stepped-script-stop.runs')
    const first = gateCore(stateDir)
    void first.core.script(waitingScriptReq(id, counter, path.join(root, 'stepped-script-stop.never'))).catch(() => {})
    await vi.waitFor(() => expect(fs.existsSync(counter)).toBe(true), { timeout: 30_000, interval: 20 })
    const second = gateCore(stateDir, { extra: steppedPs })
    const fromSecond = second.core.script(waitingScriptReq(id, counter, path.join(root, 'stepped-script-stop.never')))
    await otherScriptRan(second.core, 'stepped-stop')
    expect(second.core.endForRollback()).toBe(1)
    expect(second.signals[0]).toEqual([first.wrappers[0]!.pid, 'SIGTERM'])
    // It ended there, before its own end (it would have printed a line and exited 5). The answer
    // is its first follower's (both follow it): only that the stop reached it is read here.
    await ended(first.wrappers[0]!)
    const stopped = await fromSecond
    expect(stopped.stdout).toBe('')
    expect(stopped.code).not.toBe(5)
  }, 60_000)

  it('a pid whose start reads differently and whose command line is another program\'s is not the wrapper: never signalled', async () => {
    const stateDir = path.join(root, 'stepped-other')
    const id = 'hs-gate-stepped-03'
    const counter = path.join(root, 'stepped-other.runs')
    const flag = path.join(root, 'stepped-other.go')
    const first = gateCore(stateDir)
    const fromFirst = first.core.script(waitingScriptReq(id, counter, flag))
    await vi.waitFor(() => expect(fs.existsSync(counter)).toBe(true), { timeout: 30_000, interval: 20 })
    // As when the wrapper's pid went to another program: another start, and another command line.
    const second = gateCore(stateDir, { extra: { ...steppedPs, processCommand: async () => '/usr/bin/some-other-program --flag' } })
    const fromSecond = await second.core.script(waitingScriptReq(id, counter, flag))
    expect(fromSecond).toMatchObject({ code: null, timedOut: false })
    expect(second.core.endForRollback()).toBe(0)
    expect(second.signals).toEqual([])
    fs.writeFileSync(flag, '')
    expect(await fromFirst).toMatchObject({ code: 5 })
  }, 60_000)

  it('a detached host_exec run still running whose wrapper\'s start reads differently now reads running on the next process manager, and its stop reaches it', async () => {
    const stateDir = path.join(root, 'stepped-run')
    const id = 'hx-gate-stepped-01'
    const first = gateCore(stateDir)
    await first.core.run({ jobId: id, taskId: TASK, command: 'echo started; sleep 30', detach: true, endGroup: true, background: true })
    // Listed with its start, as ps named it then.
    await vi.waitFor(() => expect(auditOf(stateDir).some((l) => l.jobId === id && l.event === 'listed')).toBe(true), { timeout: 30_000, interval: 20 })
    const second = gateCore(stateDir, { extra: steppedPs })
    const seen = await second.core.read({ jobId: id, taskId: TASK })
    expect(seen).toMatchObject({ running: true, detached: true })
    expect('unsignalled' in seen).toBe(false)
    expect(await second.core.kill({ jobId: id, taskId: TASK })).toMatchObject({ killed: true })
    expect(second.signals[0]).toEqual([first.wrappers[0]!.pid, 'SIGTERM'])
    expect(await second.core.read({ jobId: id, taskId: TASK, wait: 60_000 })).toMatchObject({ running: false, killed: true })
  }, 60_000)
})

describe('the gate\'s text under each sh a machine may have: told to go, the command runs; anything else, nothing does', () => {
  const { found, missing } = shellsHere()
  /** It ended at its gate: no command, no exit file, and its own pid left beside where that file would be, with nothing printed. */
  const NOTHING = { code: GATE_REFUSED, signal: null, status: null, ran: null, said: 'own', heard: '' }

  it('says which shs this machine has: /bin/sh always, and on Linux dash and bash too', () => {
    // Said in the run's output, so a machine that lacks one is seen: the gate was not run under it there.
    console.log(`[detached gate] run under: ${found.map((s) => `${s.name} (${s.cmd})`).join(', ') || 'none'}; NOT ON THIS MACHINE: ${missing.join(', ') || 'none'}`)
    expect(found.map((s) => s.name)).toContain('/bin/sh')
    if (process.platform === 'linux') expect(found.map((s) => s.name)).toEqual(expect.arrayContaining(['dash', 'bash --posix']))
    expect([...found.map((s) => s.name), ...missing].sort()).toEqual(['/bin/sh', 'bash --posix', 'busybox sh', 'dash', 'zsh --emulate sh'])
  })

  for (const name of ['/bin/sh', 'dash', 'bash --posix', 'zsh --emulate sh', 'busybox sh']) {
    const sh = found.find((s) => s.name === name)
    it.skipIf(!sh)(`${name}${sh ? '' : ' (NOT ON THIS MACHINE: not run here)'}`, async () => {
      const got = await gateUnder(sh!, path.join(root, `sh-${name.replace(/\W+/g, '-')}`), own)
      // Told: the command ran with /dev/null for its stdin, the word's variable gone, and a
      // variable named `go` its starter exported as it was.
      expect(got.told).toEqual({ code: 0, signal: null, status: '7', ran: 'tty=no read=eof gate=unset go=the-starters-own', said: null, heard: '' })
      // Its pipe's end with no word, another word, the word with no newline or with a space, no pipe at all.
      expect({ closed: got.closed, other: got.other, noNewline: got.noNewline, padded: got.padded, noPipe: got.noPipe })
        .toEqual({ closed: NOTHING, other: NOTHING, noNewline: NOTHING, padded: NOTHING, noPipe: NOTHING })
      // With no folder to say so in (a script's, not in its place yet) it ends the same, and says nothing of it.
      expect(got.noFolder).toEqual({ ...NOTHING, said: null })
      // A stop while it waits ends it there: no trap is set before the word, and it says nothing.
      expect(got.signalled).toEqual({ code: null, signal: 'SIGTERM', status: null, ran: null, said: null, heard: '' })
    }, 60_000)
  }
})

describe('told to go, a login shell behind the gate sees the stdin it always saw (each sh of this machine)', () => {
  const pairs = gateShells()
  /** /dev/null: a character device, no terminal, and a read of it ends at once. */
  const DEV_NULL = /^chardev=yes tty=no read=eof fd0=(\/dev\/null|-)$/

  for (const [wrapperShell, loginShell] of pairs) {
    it(`${wrapperShell} runs the wrapper, ${loginShell} -l the command`, async () => {
      const dir = path.join(root, `probe-${wrapperShell.replace(/\W/g, '')}-${loginShell.replace(/\W/g, '')}`)
      const p = await probeGate({ wrapperShell, loginShell, dir, groups: own })
      // /dev/null for the profile and the line, the script's own text for the script.
      expect(p.told).toMatchObject({ code: 0, signal: null, status: '7', stdout: `${MARK}\nout-1`, script: 'chardev=no tty=no file=yes' })
      expect(p.told.profile).toMatch(DEV_NULL)
      expect(p.told.line).toMatch(DEV_NULL)
      if (process.platform === 'linux') expect(p.told.profile).toBe('chardev=yes tty=no read=eof fd0=/dev/null')
      // Its pipe closed without the word: the wrapper ends, and nothing ran, the profile included.
      expect(p.closed).toEqual({ code: GATE_REFUSED, signal: null, status: null, profile: null, line: null, script: null, stdout: '' })
    }, 60_000)
  }
})

describe('ratchet: every wrapper is behind the gate, and is told to go in one place for each kind of run, once the run is on record', () => {
  const SRC = path.resolve(__dirname, '../../src')
  const all = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? all(path.join(dir, e.name)) : /\.tsx?$/.test(e.name) ? [path.join(dir, e.name)] : []))
  const files = all(SRC)
  const text = (rel: string): string => fs.readFileSync(path.join(SRC, rel), 'utf8')
  /** Every file of src that has `re` on a line that is no comment, with how often. */
  const uses = (re: RegExp): Record<string, number> => {
    const out: Record<string, number> = {}
    for (const f of files) {
      const n = fs.readFileSync(f, 'utf8').split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).reduce((sum, l) => sum + (l.match(re) ?? []).length, 0)
      if (n) out[path.relative(SRC, f)] = n
    }
    return out
  }
  /** The text of a function declared in `src` from its head to the line that closes it at the head's indent. */
  const bodyOf = (src: string, head: string): string => {
    const from = src.indexOf(head)
    expect(from, head).toBeGreaterThanOrEqual(0)
    const indent = /[ ]*$/.exec(src.slice(0, from))![0]
    const to = src.indexOf(`\n${indent}}\n`, from)
    expect(to, `the end of ${head}`).toBeGreaterThan(from)
    return src.slice(from, to)
  }
  /** `parts` in this order in `body`. */
  const inOrder = (body: string, parts: string[]): void => {
    let at = -1
    for (const p of parts) {
      const next = body.indexOf(p, at + 1)
      expect(next, `"${p}" after what comes before it`).toBeGreaterThan(at)
      at = next
    }
  }
  const scripts = text('providers/host-script-detached.ts')
  const core = text('providers/host-exec-core.ts')
  const wrapper = text('providers/detached-run.ts')

  it('the gate is in front of every wrapper\'s text: one line read, anything but the word ends it with its own status, /dev/null after', () => {
    const w = wrapperArgv('/bin/true', ['a'], '/tmp/x.exit')
    expect(w).toEqual({ cmd: '/bin/sh', args: ['-c', w.args[1], 'walnut-detached', '/tmp/x.exit', '/bin/true', 'a'] })
    expect(w.args[1]!.startsWith([
      `IFS= read -r walnut_detached_gate && [ "$walnut_detached_gate" = go ] || { (printf '%s\\n' "$$" > "$1.refused") 2>/dev/null || :; exit 125; }`,
      'unset walnut_detached_gate',
      'exec </dev/null',
      'x=$1; shift',
    ].join('\n'))).toBe(true)
    expect(GATE_REFUSED).toBe(125)
    // One way out of the gate without the word, and it is the only place the text names its status.
    expect(w.args[1]!.match(/exit 125/g) ?? []).toHaveLength(1)
    // What it leaves there is read back by one function, and goes with the exit file.
    expect(uses(/\bREFUSED_SUFFIX\b/)).toEqual({ 'providers/detached-run.ts': 4, 'providers/host-exec-core.ts': 2 })
    expect(uses(/\brefusedAt\(/)).toEqual({ 'providers/detached-run.ts': 2, 'providers/host-exec-recall.ts': 1 })
    // No way to ask for a wrapper without it: one builder, three arguments, one text.
    expect(wrapperArgv.length).toBe(3)
    expect(wrapper.match(/\['-c', /g) ?? []).toHaveLength(1)
    expect(wrapper).toContain("args: ['-c', GATED_WRAPPER, WRAPPER_NAME, exitFile, cmd, ...args]")
    expect(wrapper).toContain('const GATED_WRAPPER = `${GATE}\\n${WRAPPER}`')
  })

  it('the wrapper\'s text given to the probe of a machine no test runs on is the product\'s own, word for word, and the probe reads nothing else of Walnut', () => {
    const HELPERS = path.resolve(__dirname, '../helpers')
    // tests/helpers/detached-gate-wrapper.sh: what `/bin/sh -c` is given, and one newline.
    expect(fs.readFileSync(path.join(HELPERS, 'detached-gate-wrapper.sh'), 'utf8')).toBe(`${wrapperArgv('/bin/true', [], '/x').args[1]}\n`)
    // tests/helpers/detached-gate-mac-probe.sh takes that file as it is (no text of its own to drift), and loads node's own modules only.
    const probe = fs.readFileSync(path.join(HELPERS, 'detached-gate-mac-probe.sh'), 'utf8')
    expect(probe).toContain('wrapper_file=${1:-$here/detached-gate-wrapper.sh}')
    expect(probe).toContain('text=$(cat "$wrapper_file")')
    expect(probe).toContain("const text = fs.readFileSync(wrapperFile, 'utf8').replace(/\\n$/, '')")
    expect(probe).not.toContain('walnut_detached_gate')
    const loaded = [...probe.matchAll(/\bfrom '([^']+)'|\brequire\('([^']+)'\)/g)].map((m) => m[1] ?? m[2])
    expect([...new Set(loaded)].sort()).toEqual(['node:child_process', 'node:fs', 'node:path'])
    // It signals one pid at a time, each only while that process still names the probe's own folder: no group, no name.
    const kills = probe.split('\n').filter((l) => /\bkill\b/.test(l) && !/^\s*(#|\/\/)/.test(l)).map((l) => l.trim())
    expect(kills).toEqual([
      'case "$(LC_ALL=C "$ps_prog" -ww -o command= -p "$1" 2>/dev/null)" in *"$d"*) kill -9 "$1" 2>/dev/null ;; esac',
      'waiting=no; [ ! -e "$c/code" ] && kill -0 "$(cat "$c/pid")" 2>/dev/null && waiting=yes',
      "if (typeof code !== 'number' && ours(w.pid)) process.kill(w.pid, 'SIGKILL')",
      "if (!pids) { result(false, 'the starter process did not start its wrappers and later children'); try { starter.kill('SIGKILL') } catch {} } else {",
      "starter.kill('SIGKILL')",
      "for (const pid of [pids.a, pids.b]) if (ours(pid)) { try { process.kill(pid, 'SIGKILL') } catch {} }",
    ])
  })

  it('an adoption asks, right before it follows a run, that the run has no end by now', () => {
    // A look's list can be older than another look's adoption of a run and that run's end (one never told ends at once, and is no job from then on).
    const adopt = bodyOf(text('providers/host-exec-adopt.ts'), 'async function adopt(')
    inOrder(adopt, ['d.starting.set(o.jobId, held)', 'if (!(await d.recall.open(o.jobId, o.start.startedAt).catch(() => true))) return', 'd.jobs.set(o.jobId, job)'])
    expect(uses(/\brecall\.open\(/)).toEqual({ 'providers/host-exec-adopt.ts': 1 })
  })

  it('a wrapper is started in two places in all of src, each on a pipe its starter holds', () => {
    // Its builder, and its two callers: a new one is a new start to hold to this.
    expect(uses(/\bwrapperArgv\(/)).toEqual({ 'providers/detached-run.ts': 1, 'providers/host-exec-core.ts': 1, 'providers/host-script-detached.ts': 1 })
    // The marker a wrapper's command line carries is written by that builder alone.
    expect(Object.keys(uses(/\bWRAPPER_NAME\b/))).toEqual(['providers/detached-run.ts'])
    // A script's: spawn's own pipe.
    expect(scripts.match(/deps\.spawn\(/g) ?? []).toHaveLength(1)
    expect(scripts).toContain('const w = wrapperArgv(s.command, s.argv, exitFile)')
    expect(scripts).toMatch(/child = deps\.spawn\(w\.cmd, w\.args, \{ cwd: s\.cwd, detached: true, stdio: \['pipe', /)
    // A host_exec run's: a named pipe's reading end, on both ways it is started (off the loop, and here).
    expect(core).toContain('const w = wrapperArgv(login, plan.args, job.detached.exitFile)')
    expect(core.match(/stdio: \[gate\.stdin, fd, fd\]/g) ?? []).toHaveLength(2)
    expect(core).not.toMatch(/detached: true, stdio: \['ignore', fd, fd\]/)
    expect(bodyOf(core, 'async function start(')).toMatch(/if \(detach\) \{\n\s*try \{ gate = await gates\.take\(\) \} catch/)
  })

  it('the word is said in two places in all of src: a script\'s release, and a run\'s gate, which only tellToGo tells', () => {
    expect(uses(/'go\\n'/)).toEqual({ 'providers/detached-run.ts': 1, 'providers/host-script-detached.ts': 1 })
    expect(uses(/\.tell\(\)/)).toEqual({ 'providers/host-exec-core.ts': 1 })
    expect(uses(/\btellToGo\(/)).toEqual({ 'providers/host-exec-core.ts': 2 })
    expect(uses(/\brelease\(run, child, made\)/)).toEqual({ 'providers/host-script-detached.ts': 1 })
  })

  it('a script: its pid and start are written into its folder under its temp name, the folder is renamed into its place, and only then it is told; any other way out of release closes the pipe', () => {
    inOrder(bodyOf(scripts, 'async function record('), [
      'await writtenWithin(deps.processStart(run.pid!).then(',
      'run.meta.pid = run.pid!',
      'await writeWhole(files(made).meta, JSON.stringify(run.meta))',
      'await fs.promises.rename(made, run.dir)',
      'run.placed = true',
    ])
    const body = bodyOf(scripts, 'async function release(')
    inOrder(body, [
      'run.recording = record(run, made, gone)',
      'const failed = await writtenWithin(run.recording.then(',
      "if (failed === 'late') { run.gaveUp = true; throw new Error(",
      'if (failed) throw failed',
      'if (gone()) return',
      'if (run.signalled) throw new Error(whyNotTold(run))',
      "gate.end('go\\n')",
      'delete run.held',
    ])
    const caught = body.slice(body.indexOf('} catch (err) {'))
    // A wrapper that is over (by the run's account or the child's own) is neither told nor signalled: its pid is no longer the run's.
    expect(body).toContain("const gone = (): boolean => run.ended || typeof child.exitCode === 'number' || typeof child.signalCode === 'string'")
    inOrder(caught, ['if (gone()) return', 'run.notStarted = why', 'gate?.destroy()', "deps.killGroup(run.pid, 'SIGKILL')"])
    // And nothing more of it is put on record: each step of the record asks the same first.
    expect(bodyOf(scripts, 'async function record(')).toContain("const over = () => { if (run.gaveUp || gone()) throw new Error('its start was given up') }")
    // The folder is made under a temp name and the wrapper started on it before any of that.
    inOrder(bodyOf(scripts, 'async function startNew('), ['const made = tempBeside(dir)', 'await fs.promises.mkdir(made, { mode: 0o700 })', 'child = deps.spawn(', 'void release(run, child, made)'])
    // A wrapper that ended while it was held, or at its gate, is answered as not started, whatever ended it.
    expect(bodyOf(scripts, 'function follow(')).toContain('if (run.held || (child as DetachedChild).refused) return endUnstarted(run, run.notStarted ?? whyNotTold(run))')
  })

  it('a host_exec run: it is told only with its `spawned` line or its entry on disk, its wrapper still there and no end asked, and is recorded as a run only after', () => {
    const tell = bodyOf(core, 'async function tellToGo(')
    inOrder(tell, [
      // On record once either is written; not once neither could be, or neither came in time.
      'for (const written of [line, entry]) void written.then((ok) => { if (ok) resolve(null); else if (--left === 0) resolve(',
      'const failed = await writtenWithin(onRecord, waitMs)',
      'if (failed) {',
      "} else if (typeof child.exitCode === 'number' || typeof child.signalCode === 'string') {",
      '} else if (pending.rollback) {',
      '} else if (job.timeoutMs > 0 && now() >= job.startedAt + job.timeoutMs) {',
      'await gate.tell()',
      'if (refused) {',
      'gate.refuse()',
    ])
    // Of the ends asked while it waits, only a rollback's refuses it: an update's is left to endsWhenRecorded.
    expect(tell).not.toContain('whenRecorded?.length')
    expect(core.match(/\.rollback = true/g) ?? []).toHaveLength(1)
    expect(bodyOf(core, 'function endForRollback(')).toContain('p.rollback = true')
    expect(bodyOf(core, 'function endForUpdate(')).not.toContain('rollback')
    const start = bodyOf(core, 'async function start(')
    inOrder(start, [
      "const spawned = audit({ event: 'spawned', jobId: id, pid: job.pid, daemonPid: process.pid })",
      'const listed = adopter.track(job, startLine)',
      'const refused = await tellToGo(job, child, gate, spawned, listed, o.pending)',
      'return refused.going ? going() : startFailed(new Error(refused.why))',
      'jobs.set(id, job)',
      'finished = follow(job, detachedChild(',
    ])
    // A run is in `jobs` in two places: after the word (detached), and a run with pipes.
    expect(core.match(/\bjobs\.set\(id, job\)/g) ?? []).toHaveLength(2)
  })

  it('a folder in its place is removed in one place, prune, once its result is old; every other removal is of a temp name', () => {
    const removed = [...scripts.matchAll(/fs\.promises\.rm\(([^,)]+)/g)].map((m) => m[1])
    expect(removed).toEqual(['run.made', 'made', 'made', 'dir'])
    expect(scripts).not.toMatch(/\b(rmSync|rmdir|rmdirSync)\(/)
    const prune = bodyOf(scripts, 'async function prune(')
    inOrder(prune, ['await removeStaleTemps(deps.root, deps.pidAlive, RESULT_KEEP_MS, now())', 'at = (await fs.promises.stat(files(dir).result)).mtimeMs', 'if (now() - at > RESULT_KEEP_MS) {', 'await fs.promises.rm(dir, { recursive: true, force: true })'])
    // What is under a temp name is taken out of that name first, then removed: a writer still at
    // work loses its own rename as a whole.
    const sweep = bodyOf(text('providers/detached-registry.ts'), 'export async function removeStaleTemps(')
    inOrder(sweep, ['const m = TEMP_RE.exec(name)', 'const taken = tempBeside(p)', 'await fs.promises.rename(p, taken)', 'await fs.promises.rm(taken, { recursive: true, force: true })'])
    expect(sweep.match(/fs\.promises\.rm\(/g) ?? []).toHaveLength(1)
  })
})
