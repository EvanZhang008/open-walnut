/**
 * A detached plugin script survives a process manager killed inside a write of the script's own
 * files (src/providers/host-script-detached.ts, detached-registry.ts writeWhole).
 *
 * 2026-12-16: meta.json was rewritten where it stood (a truncate, then the write). A process
 * manager killed between the two left it empty, and the next one answered the same script asked
 * again with EEXIST: the run was lost, though the script ran on. The process manager is a real
 * process here (tests/helpers/host-exec-core-proc.ts) that kills itself inside the write, at the
 * moment the write leaves the least on disk, whichever way the write is made
 * (HOST_EXEC_PROC_DIE_AT); the next one on the same state dir is asked for the same script.
 *
 * The class guard of the writes is tests/providers/whole-state-writes-ratchet.test.ts.
 *
 * MACHINE SAFETY: every path is a temp dir; the scripts are sh builtins and sleep; the only signals
 * are the helper process's SIGKILL of itself, this file's of the helpers it started (by their
 * handles), and the code under test's of a process group that is still this file's own
 * (tests/helpers/own-process-group.ts).
 */
import { afterAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { ChildProcess } from 'node:child_process'
import { guardedPath } from '../setup/exec-guard.js'
import { startCoreProc } from '../helpers/host-exec-core-proc-client.js'
import { ownGroups } from '../helpers/own-process-group.js'
import { createHostExec, type HostExecDeps } from '../../src/providers/host-exec-core.js'
import { RESULT_KEEP_MS } from '../../src/providers/host-script-detached.js'

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-host-script-killed-write-')))
const home = path.join(root, 'home')
const taskDirRoot = path.join(root, 'tasks')
const PATH = guardedPath([], '/usr/bin:/bin')
fs.mkdirSync(home, { recursive: true })
const cores: Array<ReturnType<typeof createHostExec>> = []
const procs: ChildProcess[] = []
const own = ownGroups(root)

afterAll(() => {
  for (const p of procs) { try { p.kill('SIGKILL') } catch { /* gone */ } }
  for (const c of cores) c.close()
  own.killAll()
  if (root.includes('walnut-host-script-killed-write-')) fs.rmSync(root, { recursive: true, force: true })
})

function core(stateDir: string, extra: Partial<HostExecDeps> = {}) {
  const c = createHostExec({
    spawn: own.spawn, killGroup: own.killGroup,
    shell: '/bin/sh', home, taskDirRoot, stateDir, env: { PATH, HOME: home }, promptProbe: null, ...extra,
  })
  cores.push(c)
  return c
}

/** A process manager in its own process; `dieAt`: it kills itself inside that write (HOST_EXEC_PROC_DIE_AT). */
async function processManager(stateDir: string, dieAt?: 'meta-rewrite' | 'start', extraEnv: Record<string, string> = {}) {
  const d = await startCoreProc({ stateDir, taskDirRoot, home, env: { ...process.env, PATH, ...extraEnv, ...(dieAt ? { HOST_EXEC_PROC_DIE_AT: dieAt } : {}) } })
  procs.push(d.proc)
  return d
}

type Result = { code: number | null; stdout: string; stderr: string; timedOut: boolean; truncated: boolean }
const scriptsOf = (stateDir: string) => path.join(stateDir, 'host-script')
const temps = (dir: string): string[] => { try { return fs.readdirSync(dir).filter((n) => n.endsWith('.t')) } catch { return [] } }
/** A script that says it ran (one line per run in `counter`), prints `lines` lines over about a second, and exits 5. */
const scriptReq = (scriptId: string, counter: string, lines = 10) => ({
  scriptId, detach: true, args: [], timeoutMs: 30_000,
  script: `echo run >> '${counter}'; i=1; while [ $i -le ${lines} ]; do echo out-$i; i=$((i+1)); sleep 0.1; done; exit 5`,
})
const outLines = (n: number) => Array.from({ length: n }, (_, i) => `out-${i + 1}`)

describe('a detached plugin script whose process manager was killed inside a write of its files', () => {
  it('killed inside the rewrite of meta.json (the script running): the next one answers the same run, whole and run once', async () => {
    const stateDir = path.join(root, 'meta-rewrite')
    const counter = path.join(root, 'meta-rewrite-runs.txt')
    const req = scriptReq('hs-killed-meta-01', counter)
    // ps has no answer while the wrapper waits at its gate, so the folder is put in place with the
    // pid alone, and the start time is written into it after the script was told to go: the one
    // write of a run's files where they stand in its place.
    const a = await processManager(stateDir, 'meta-rewrite', { HOST_EXEC_PROC_PS: 'late' })
    void a.ask('script', req).catch(() => {})
    // It dies inside the write of meta.json with the wrapper's start time, the script running.
    await a.exited
    const dir = path.join(scriptsOf(stateDir), 'hs-killed-meta-01')

    const b = await processManager(stateDir)
    const result = await b.ask<Result>('script', req)
    expect(result.code).toBe(5)
    expect(result.stdout.trim().split('\n')).toEqual(outLines(10))
    // Asked once more: the kept result, never a second run.
    expect(await b.ask('script', req)).toEqual(result)
    expect(fs.readFileSync(counter, 'utf8')).toBe('run\n')
    // What the killed one left of its write is a temp file, which nobody took for meta.json: that
    // still reads whole, as the write before it left it (the wrapper's pid, no start time yet).
    expect(temps(dir).map((n) => n.replace(/\.\d+\.\d+\.t$/, ''))).toEqual(['meta.json'])
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'meta.json'), 'utf8'))).toMatchObject({ scriptId: 'hs-killed-meta-01', pid: expect.any(Number), daemonPid: a.pid })
    await b.kill()

    // The temp file goes with the run's folder, once its result is no longer kept.
    core(stateDir, { now: () => Date.now() + RESULT_KEEP_MS + 60_000 })
    await vi.waitFor(() => { expect(fs.existsSync(dir)).toBe(false) }, { timeout: 20_000, interval: 50 })
  }, 60_000)

  it('killed inside the start (the run\'s folder whole under its temp name, not in its place): the same script asked of the next one starts, once, and what was left is removed', async () => {
    const stateDir = path.join(root, 'start')
    const counter = path.join(root, 'start-runs.txt')
    const req = scriptReq('hs-killed-start-01', counter, 3)
    const a = await processManager(stateDir, 'start')
    void a.ask('script', req).catch(() => {})
    await a.exited
    // Nothing ran, and no folder of the run is in its place.
    expect(fs.existsSync(counter)).toBe(false)

    const b = await processManager(stateDir)
    const result = await b.ask<Result>('script', req)
    expect(result.code).toBe(5)
    expect(result.stdout.trim().split('\n')).toEqual(outLines(3))
    expect(fs.readFileSync(counter, 'utf8')).toBe('run\n')
    // The folder the killed one had made under its temp name is removed by the next one (its process is gone).
    await vi.waitFor(() => { expect(temps(scriptsOf(stateDir))).toEqual([]) }, { timeout: 20_000, interval: 50 })
    expect(fs.readdirSync(scriptsOf(stateDir))).toEqual(['hs-killed-start-01'])
    await b.kill()
  }, 60_000)

  it('the same id asked twice at once of one process manager is one run, and both get its result', async () => {
    const stateDir = path.join(root, 'twice')
    const counter = path.join(root, 'twice-runs.txt')
    const c = core(stateDir)
    const req = scriptReq('hs-twice-01', counter, 2)
    const [first, second] = await Promise.all([c.script(req), c.script(req)])
    expect(first).toMatchObject({ code: 5, stdout: 'out-1\nout-2\n' })
    expect(second).toEqual(first)
    expect(fs.readFileSync(counter, 'utf8')).toBe('run\n')
    expect(temps(scriptsOf(stateDir))).toEqual([])
  }, 30_000)

  it('a temp folder of a process that still runs is left alone, and one of a process that is gone is removed', async () => {
    const stateDir = path.join(root, 'sweep')
    const scripts = scriptsOf(stateDir)
    fs.mkdirSync(scripts, { recursive: true })
    // One process manager mid-start (this test's parent stands in: a live pid that is not this process), one long gone.
    const live = path.join(scripts, `hs-sweep-live-01.${process.ppid}.1.t`)
    const gone = path.join(scripts, 'hs-sweep-gone-01.2147483646.1.t')
    for (const d of [live, gone]) { fs.mkdirSync(d); fs.writeFileSync(path.join(d, 'script'), 'echo x') }
    const c = core(stateDir, { pidAlive: (pid) => pid === process.ppid })
    const done = await c.script(scriptReq('hs-sweep-01', path.join(root, 'sweep-runs.txt'), 1))
    expect(done.code).toBe(5)
    await vi.waitFor(() => { expect(fs.existsSync(gone)).toBe(false) }, { timeout: 20_000, interval: 50 })
    expect(fs.existsSync(live)).toBe(true)
    // Neither was ever taken for a run.
    expect(c.detachedScripts()).toBe(0)
  }, 30_000)
})
