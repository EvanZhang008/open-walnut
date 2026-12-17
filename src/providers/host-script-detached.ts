/**
 * A plugin script (exec.script) that outlives the daemon that started it ('host-script-detach-v1'):
 * the server names the run (`scriptId`, `hs-...`) and asks with `detach`; its text goes to it on
 * fd 3 from a file, its stdout and stderr go to files, and the detached-run.ts wrapper writes its
 * exit status. When the daemon restarts mid-run, the server asks again with the same id: the
 * next daemon answers with that run's result (following it to its end first), never a second run.
 * A finished run's result is kept RESULT_KEEP_MS for such a late ask.
 *
 * On disk, per run: `<root>/<scriptId>/` with `script`, `out`, `err`, `exit`, `meta.json` (what a
 * later daemon needs: the deadline, the output cap, the mark, the wrapper's pid) and, once ended,
 * `result.json`. A daemon starts by following every run with no result (its deadline holds).
 *
 * The next process manager reads these back, whenever this one is killed, so none of them is ever
 * there half written (detached-registry.ts writeWhole: a temp file, then a rename): a run's folder
 * appears whole, its script and its first meta.json in it (made under a temp name beside it, then
 * renamed), and meta.json and result.json are replaced whole. So a folder is a run that can be
 * read back, and one that is not there never started: asked again, it starts. What a killed
 * process leaves is a temp (`*.t`): a file in a run's folder, gone with the folder; a folder in
 * `<root>`, removed by the next prune.
 *
 * A script runs only once it can be found again: its wrapper waits for a word on its stdin
 * (detached-run.ts GATE), which this process manager says once the wrapper's pid is in meta.json
 * (`release`). Killed before that, the wrapper reads the end of its pipe and ends, and the folder
 * names no pid: that is a script that never ran, and the next process manager, asked for the same
 * id, starts it (`unstarted`). 2026-12-17: the pid was written after the spawn with nothing
 * waiting for it, and a process manager killed in between left a running script the next one
 * took for gone, answered as ended (or as never started), and kept that answer.
 *
 * The answer is the one runBoundedScript gives a run with pipes (host-script-core.ts): stdout after
 * the mark the login shell prints, at most `maxOutputBytes` (more ends the run, `truncated`), the end
 * of stderr, `timedOut` past the deadline.
 *
 * Bundled into host-exec-core (the binary daemon and the host-exec-core.cjs sidecar).
 */
import fs from 'node:fs'
import path from 'node:path'
import type { ChildProcess, SpawnOptions } from 'node:child_process'
import { setAwakeTimeout } from '../lib/awake-deadline.js'
import { detachedChild, exitOf, readExitFile, wrapperArgv } from './detached-run.js'
import { ROLLBACK_NOTE, installStopScript, registerRun, registryFile, removeStaleTemps, tempBeside, unregisterRun, writeWhole } from './detached-registry.js'
import { SCRIPT_STDERR_TAIL, type ScriptResult } from './host-script-core.js'

export const SCRIPT_ID_RE = /^hs-[A-Za-z0-9_-]{4,64}$/
/** How long a finished run's result is kept for a late ask (the caller's daemon restarted). */
/** Said in a let-go run's stderr: nothing stopped it, and it may still run. */
const LET_GO_NOTE = 'the host could not confirm this process was still the script, so Walnut stopped following it at its deadline without signalling it; it may still run'
/** Said to an ask that waited the run's whole time for another process manager here to start it. */
const STILL_STARTING_NOTE = 'another process manager on this host was starting this script and never recorded it, and it cannot be told from one that still is; nothing was run here'
/** How long a run's pid may take to reach meta.json before the run is given up, not started (as host-exec-core.ts END_LINE_WAIT_MS). */
export const RECORD_WAIT_MS = 10_000
/** How often a run another process manager here is still starting is looked at again. */
const STARTING_POLL_MS = 250
/** ps with no answer at adoption is asked again this many times, this far apart, before the run is followed unverified. */
const ADOPT_PS_TRIES = 10
const ADOPT_PS_RETRY_MS = 1_000
export const RESULT_KEEP_MS = 10 * 60_000
const KILL_GRACE_MS = 5_000
/** What a login profile may print before the mark; past it, everything is stdout (host-script-core.ts). */
const PREAMBLE_MAX = 1024 * 1024
const CAP_CHECK_MS = 250

export interface DetachedScriptDeps {
  spawn: (cmd: string, args: string[], opts: SpawnOptions) => ChildProcess
  killGroup: (pid: number, signal: NodeJS.Signals | 0) => void
  /** Where each run keeps its files. */
  root: string
  registryDir: string
  processStart: (pid: number) => Promise<string | null>
  pidAlive: (pid: number) => boolean
  now?: () => number
  /** @internal RECORD_WAIT_MS; tests give a shorter one. */
  recordWaitMs?: number
}

export interface DetachedStart {
  scriptId: string
  script: string
  command: string
  argv: string[]
  env: NodeJS.ProcessEnv
  cwd: string
  mark: string
  timeoutMs: number
  maxOutputBytes: number
}

/**
 * `gated`: the run's wrapper waits to be told to go (a folder of a process manager older than the
 * gate has no such word, and its script may run with no pid on record). `daemonStart`: when the
 * process manager that made the folder started, as ps tells it, beside its pid.
 */
interface Meta { scriptId: string; startedAt: number; timeoutMs: number; maxOutputBytes: number; mark: string; pid?: number; lstart?: string; daemonPid: number; daemonStart?: string; gated?: true }

interface Run {
  id: string
  dir: string
  meta: Meta
  pid: number | null
  timedOut: boolean
  truncated: boolean
  signalled: boolean
  rollback: boolean
  /** Adopted with no start to check its pid, and past its deadline: no longer followed, never signalled. */
  letGo?: boolean
  /** Its wrapper was never told to go (release), and why: nothing ran. */
  notStarted?: string
  /** The write of its pid into meta.json (release); `recordLate`: its start gave up waiting for it, and it may still land. */
  recording?: Promise<void>
  recordLate?: boolean
  ended: boolean
  /** Its result once it ended; settled by `settle` (follow), so a second ask while it starts waits for the same one. */
  done: Promise<ScriptResult>
  settle: (r: ScriptResult) => void
  stop: () => void
}

const files = (dir: string) => ({
  script: path.join(dir, 'script'), out: path.join(dir, 'out'), err: path.join(dir, 'err'),
  exit: path.join(dir, 'exit'), meta: path.join(dir, 'meta.json'), result: path.join(dir, 'result.json'),
})

function readTail(file: string, max: number): string {
  try {
    const size = fs.statSync(file).size
    const len = Math.min(size, max)
    const buf = Buffer.alloc(len)
    const fd = fs.openSync(file, 'r')
    try { fs.readSync(fd, buf, 0, len, size - len) } finally { fs.closeSync(fd) }
    return buf.toString('utf8')
  } catch { return '' }
}

/** Where stdout starts in the out file: just past the mark; null while the mark is not there yet. */
function stdoutStart(outFile: string, mark: string): number | null {
  try {
    const fd = fs.openSync(outFile, 'r')
    try {
      const want = Buffer.from(`${mark}\n`)
      const buf = Buffer.alloc(Math.min(fs.fstatSync(fd).size, PREAMBLE_MAX + want.length))
      fs.readSync(fd, buf, 0, buf.length, 0)
      const at = buf.indexOf(want)
      return at >= 0 ? at + want.length : null
    } finally { fs.closeSync(fd) }
  } catch { return null }
}

export function createDetachedScripts(deps: DetachedScriptDeps) {
  const now = deps.now ?? Date.now
  const runs = new Map<string, Run>()
  // The starts under way here, by id, each until its run ended or its start failed (start).
  const starting = new Map<string, Promise<ScriptResult>>()
  let scriptPut = false

  function resultOf(run: Run, status: number | null, signal: string | null): ScriptResult {
    const f = files(run.dir)
    const stderr = readTail(f.err, SCRIPT_STDERR_TAIL)
    const start = stdoutStart(f.out, run.meta.mark)
    let size = 0
    try { size = fs.statSync(f.out).size } catch { /* none */ }
    // The mark never came: the login shell ended (an `exit` in a profile) or hung before the script.
    if (start === null && size <= PREAMBLE_MAX && !run.timedOut) {
      return { code: 255, stdout: '', stderr: `${stderr}walnut: the login shell never started the script`.slice(-SCRIPT_STDERR_TAIL), timedOut: false, truncated: false }
    }
    const from = start ?? 0
    const len = Math.max(0, Math.min(size - from, run.meta.maxOutputBytes))
    const buf = Buffer.alloc(len)
    try {
      const fd = fs.openSync(f.out, 'r')
      try { fs.readSync(fd, buf, 0, len, from) } finally { fs.closeSync(fd) }
    } catch { /* gone */ }
    const truncated = run.truncated || size - from > run.meta.maxOutputBytes
    const end = status !== null ? exitOf(status, run.signalled) : { code: null, signal }
    return {
      code: run.timedOut || truncated ? null : end.code,
      stdout: buf.toString('utf8'),
      stderr: (run.rollback ? `${stderr}\nwalnut: ${ROLLBACK_NOTE}` : run.letGo ? `${stderr}\nwalnut: ${LET_GO_NOTE}` : stderr).slice(-SCRIPT_STDERR_TAIL),
      timedOut: run.timedOut,
      truncated,
    }
  }

  /** Follow a run to its end: its deadline, its output cap, then its result on disk. */
  function follow(run: Run, child: ChildProcess): void {
    const f = files(run.dir)
    let killTimer: ReturnType<typeof setTimeout> | undefined
    run.stop = () => {
      if (run.ended || run.pid === null) return
      run.signalled = true
      try { deps.killGroup(run.pid, 'SIGTERM') } catch { /* gone */ }
      killTimer ??= setTimeout(() => {
        if (run.ended || run.pid === null) return
        try { deps.killGroup(run.pid, 0); deps.killGroup(run.pid, 'SIGKILL') } catch { /* the group is empty */ }
      }, KILL_GRACE_MS)
      killTimer.unref?.()
    }
    const deadline = setTimeout(() => { run.timedOut = true; run.stop() }, Math.max(0, run.meta.startedAt + run.meta.timeoutMs - now()))
    deadline.unref?.()
    let markAt: number | null = null
    let looking = false
    const cap = setInterval(() => {
      if (run.ended || looking) return
      looking = true
      void fs.promises.stat(f.out).then((st) => {
        if (run.ended || st.size <= run.meta.maxOutputBytes) return
        markAt ??= stdoutStart(f.out, run.meta.mark)
        if (st.size - (markAt ?? 0) > run.meta.maxOutputBytes) { run.truncated = true; run.stop() }
      }, () => {}).finally(() => { looking = false })
    }, CAP_CHECK_MS)
    cap.unref?.()
    const settle = run.settle
    child.on('error', (err) => {
      if (run.ended) return
      run.ended = true
      clearTimeout(deadline); clearInterval(cap)
      // Its wrapper never started (release): nothing ran.
      if (run.notStarted !== undefined) { void endUnstarted(run, `${run.notStarted} (${err.message})`); return }
      settle({ code: null, stdout: '', stderr: err.message, timedOut: false, truncated: false })
    })
    child.on('exit', (_code: number | null, signal: string | null) => {
      if (run.ended) return
      run.ended = true
      clearTimeout(deadline); clearInterval(cap)
      if (killTimer) clearTimeout(killTimer)
      void (async () => {
        if (run.notStarted !== undefined) return endUnstarted(run, run.notStarted)
        const status = await readExitFile(f.exit)
        // No status, and a result is there: another process manager here follows this run too (two
        // at once in a handover), wrote its result and removed the exit file. That result is the
        // run's, not a second reading of what is left of it.
        const kept = status === null ? await keptResult(f.result) : null
        if (kept) { settle(kept); return }
        const result = resultOf(run, status, signal)
        try { await writeWhole(f.result, JSON.stringify({ ...result, endedAt: now() })) } catch { /* kept in memory */ }
        settle(result)
        for (const file of [f.script, f.exit, `${f.exit}.t`]) { try { await fs.promises.unlink(file) } catch { /* gone */ } }
        await unregisterRun(deps.registryDir, 'host-script', run.id)
      })()
    })
  }

  /**
   * The end of a run whose wrapper was never told to go (release): nothing ran, and nothing of the
   * run is kept. Its folder goes, then the ask is answered with why: the same id asked again starts
   * the script. Only when the write of its pid did not come back in time is the ask answered first
   * (that write may never come back): the folder goes once the write is over, and until then the
   * id answers this, so a write that lands late lands in no later run's folder.
   */
  async function endUnstarted(run: Run, why: string): Promise<void> {
    const answer: ScriptResult = { code: null, stdout: '', stderr: `walnut: the script was not started: ${why}`, timedOut: false, truncated: false }
    if (run.recordLate) run.settle(answer)
    await run.recording?.catch(() => {})
    await fs.promises.rm(run.dir, { recursive: true, force: true }).catch(() => {})
    if (runs.get(run.id) === run) runs.delete(run.id)
    run.settle(answer)
  }

  async function list(run: Run): Promise<void> {
    if (run.pid === null) return
    if (!scriptPut) { scriptPut = true; void installStopScript(deps.registryDir) }
    const lstart = await deps.processStart(run.pid)
    if (!lstart || run.ended) return
    // The start a later daemon checks before it adopts or signals this pid (fromDisk).
    run.meta.lstart = lstart
    await writeMeta(run)
    await registerRun(deps.registryDir, { kind: 'host-script', id: run.id, pid: run.pid, pgid: run.pid, lstart, noteFile: files(run.dir).err, note: `walnut: ${ROLLBACK_NOTE}` })
    if (run.ended) await unregisterRun(deps.registryDir, 'host-script', run.id)
  }

  function newRun(id: string, dir: string, meta: Meta): Run {
    let settle: (r: ScriptResult) => void = () => {}
    const done = new Promise<ScriptResult>((resolve) => { settle = resolve })
    return { id, dir, meta, pid: meta.pid ?? null, timedOut: false, truncated: false, signalled: false, rollback: false, ended: false, done, settle, stop: () => {} }
  }

  /** A run's kept result (result.json); null while it has none. */
  async function keptResult(file: string): Promise<ScriptResult | null> {
    try {
      const kept = JSON.parse(await fs.promises.readFile(file, 'utf8')) as ScriptResult & { endedAt?: number }
      const { endedAt: _e, ...result } = kept
      return result
    } catch { return null }
  }

  /** A run on disk: its kept result, or (no result yet) the run followed from here. */
  async function fromDisk(id: string): Promise<ScriptResult | null> {
    const dir = path.join(deps.root, id)
    const f = files(dir)
    const kept = await keptResult(f.result)
    if (kept) return kept
    let meta: Meta
    try { meta = JSON.parse(await fs.promises.readFile(f.meta, 'utf8')) as Meta } catch { return null }
    if (runs.has(id)) return runs.get(id)!.done
    // Never told to go, or not yet: nothing is read from it here (unstarted; its callers decide).
    if (meta.gated === true && meta.pid === undefined) return null
    const run = newRun(id, dir, meta)
    runs.set(id, run)
    const pid = run.pid
    let alive = pid !== null && deps.pidAlive(pid)
    // Signalled only when the process holding its pid started when the listed one did; ps with no
    // answer is asked again (never read as "killed"), and a run with no start recorded (its daemon died
    // right after the spawn) is followed but never signalled, and let go past its deadline.
    let verified = false
    if (alive) {
      let listed: string | null = meta.lstart ?? null
      if (!listed) { try { listed = /^lstart=(.*)$/m.exec(await fs.promises.readFile(registryFile(deps.registryDir, 'host-script', id), 'utf8'))?.[1] ?? null } catch { /* not listed */ } }
      if (listed) {
        let nowStart: string | null = null
        for (let i = 0; i < ADOPT_PS_TRIES && nowStart === null && deps.pidAlive(pid!); i++) {
          nowStart = await deps.processStart(pid!)
          if (nowStart === null) await new Promise((r) => setTimeout(r, ADOPT_PS_RETRY_MS))
        }
        if (nowStart !== null) { verified = nowStart === listed; alive = verified } else alive = deps.pidAlive(pid!)
      }
    }
    if (!verified) run.pid = null
    const letGo = meta.startedAt + meta.timeoutMs + 60_000
    const wrapperAlive = () => {
      if (!alive || pid === null || !deps.pidAlive(pid)) return false
      if (verified || now() < letGo) return true
      run.letGo = true
      return false
    }
    follow(run, detachedChild({ exitFile: f.exit, wrapperAlive, killedBy: () => (run.letGo ? null : 'SIGKILL'), signalled: () => run.signalled }))
    return run.done
  }

  /** meta.json again, whole: with the child's start time (a later daemon reads it back). Never rejects. */
  const writeMeta = (run: Run): Promise<void> => writeWhole(files(run.dir).meta, JSON.stringify(run.meta)).catch(() => {})

  // This process's own start, as ps tells it, written beside its pid in each run's meta.json: a
  // later process manager tells this one from another program that got its pid (ownerGone).
  // Asked again while ps gave no answer.
  let selfStart: string | null = null
  const ownStart = async (): Promise<string | null> => (selfStart ??= await deps.processStart(process.pid).catch(() => null))

  /**
   * Whether the process manager that made a run's folder is gone, for certain: no process has its
   * pid, or the process that has it started at another time than the one written in the folder
   * (the pid went to another program, or to a later process manager). Anything less is not known
   * and reads as still there: no start time in the folder, or ps with no answer.
   */
  async function ownerGone(meta: Meta): Promise<boolean> {
    if (!deps.pidAlive(meta.daemonPid)) return true
    if (!meta.daemonStart) return false
    const startNow = await deps.processStart(meta.daemonPid).catch(() => null)
    return startNow !== null && startNow !== meta.daemonStart
  }

  /**
   * A folder of a run started with the gate whose pid never reached meta.json: its wrapper was not
   * told to go, so the script has not run. 'never-ran': and never will, the process manager that
   * started it being gone (its wrapper read the end of its pipe and ended). 'starting': that
   * process manager is still there, or cannot be told from one that is: the run is its own to
   * start, and the folder is left alone. null for any other folder: one with a pid, and one of a
   * process manager older than the gate (no `gated`), whose script may run with no pid on record
   * and is read as it always was.
   */
  async function unstarted(meta: Meta): Promise<'never-ran' | 'starting' | null> {
    if (meta.gated !== true || meta.pid !== undefined) return null
    return (await ownerGone(meta)) ? 'never-ran' : 'starting'
  }

  /** A run folder's meta.json when the run has no result yet; null with a result, or with no readable meta.json. */
  async function pending(dir: string): Promise<Meta | null> {
    const f = files(dir)
    if (await fs.promises.access(f.result).then(() => true, () => false)) return null
    try { return JSON.parse(await fs.promises.readFile(f.meta, 'utf8')) as Meta } catch { return null }
  }

  /**
   * Removes the folder of a run that never ran, when it is still the one `meta` was read from. It
   * is taken out of its place first (a rename: two process managers here never both take it), read
   * again, then removed. One that changed meanwhile (another process manager made the run anew) is
   * put back, and this answers false. Rejects when the folder cannot be taken out of its place.
   */
  async function removeNeverRan(dir: string, meta: Meta): Promise<boolean> {
    const taken = tempBeside(dir)
    try { await fs.promises.rename(dir, taken) } catch (err) {
      // Another process manager here removed it first.
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return true
      throw err
    }
    let same = false
    try {
      const there = JSON.parse(await fs.promises.readFile(files(taken).meta, 'utf8')) as Meta
      same = there.gated === true && there.pid === undefined && there.daemonPid === meta.daemonPid && there.startedAt === meta.startedAt
    } catch { /* not the folder that was read */ }
    if (same) await fs.promises.rm(taken, { recursive: true, force: true }).catch(() => {})
    else await fs.promises.rename(taken, dir).catch(() => {})
    return same
  }

  /**
   * The run a folder of this id holds, asked again (its first answer was lost): its result, never a
   * second run. A folder whose script never ran (unstarted) is removed and the script started, as
   * when no folder was there; one another process manager here is still starting is looked at
   * again until its pid is on record, that process manager is gone, or the run's time is over. A
   * folder nothing can be read back from (one a process manager older than writeWhole was killed
   * in) fails the ask, as it did.
   */
  async function earlier(s: DetachedStart, dir: string): Promise<ScriptResult> {
    const id = s.scriptId
    for (;;) {
      const here = runs.get(id)?.done
      if (here) return here
      const meta = await pending(dir)
      const state = meta ? await unstarted(meta) : null
      if (meta && state === 'never-ran') {
        if (await removeNeverRan(dir, meta)) return startNew(s)
        continue
      }
      if (meta && state === 'starting') {
        if (now() >= meta.startedAt + meta.timeoutMs + 60_000) return { code: null, stdout: '', stderr: `walnut: ${STILL_STARTING_NOTE}`, timedOut: false, truncated: false }
        await new Promise((r) => setTimeout(r, STARTING_POLL_MS))
        continue
      }
      const result = await fromDisk(id)
      if (result) return result
      // Its folder went meanwhile (another process manager here removed one that never ran): as when none was there.
      if (!(await fs.promises.access(dir).then(() => true, () => false))) return startNew(s)
      // Or it is another run's by now, not told to go yet: looked at again.
      const there = await pending(dir)
      if (there && there.gated === true && there.pid === undefined) continue
      throw Object.assign(new Error(`EEXIST: the run ${id} left files that cannot be read back (no result.json, no meta.json) in ${dir}`), { code: 'EEXIST' })
    }
  }

  function start(s: DetachedStart): Promise<ScriptResult> {
    // The same id asked again while its run is here or still starting: that run, never one beside it.
    const here = runs.get(s.scriptId)?.done ?? starting.get(s.scriptId)
    if (here) return here
    const started = startNew(s)
    starting.set(s.scriptId, started)
    const over = () => { if (starting.get(s.scriptId) === started) starting.delete(s.scriptId) }
    void started.then(over, over)
    return started
  }

  /** A write a run's start waits for: null once it is made, its error when it could not be, 'late' past RECORD_WAIT_MS awake. */
  function recorded(write: Promise<void>): Promise<Error | 'late' | null> {
    return new Promise((resolve) => {
      const t = setAwakeTimeout(() => resolve('late'), deps.recordWaitMs ?? RECORD_WAIT_MS).unref()
      void write.then(() => { t.clear(); resolve(null) }, (err: unknown) => { t.clear(); resolve(err instanceof Error ? err : new Error(String(err))) })
    })
  }

  /**
   * Tells a run's wrapper to go, once the run can be found again: its pid is in meta.json first.
   * Whatever fails before the word is said (the write fails, or does not come back within
   * RECORD_WAIT_MS awake; anything thrown here) closes the pipe without it, so no wrapper is left
   * waiting: it reads the end of the pipe and ends, the script does not run, and the ask is
   * answered with why (endUnstarted). Its group is ended too, should it not read the pipe's end.
   */
  async function release(run: Run, child: ChildProcess): Promise<void> {
    const gate = child.stdin
    // The wrapper went before it was told (its end is the run's): nothing to tell.
    gate?.on('error', () => {})
    let why: string
    try {
      if (run.pid === null) throw new Error('its wrapper did not start')
      if (!gate) throw new Error('its wrapper has no pipe to be told on')
      run.meta.pid = run.pid
      run.recording = writeWhole(files(run.dir).meta, JSON.stringify(run.meta))
      const failed = await recorded(run.recording)
      if (failed === 'late') run.recordLate = true
      if (failed) throw new Error(failed === 'late' ? `its pid was not on disk within ${deps.recordWaitMs ?? RECORD_WAIT_MS} ms` : `its pid could not be written (${failed.message})`)
      // It ended meanwhile, never told: its end is the run's (follow).
      if (run.ended) return
      gate.end('go\n')
      void list(run)
      return
    } catch (err) {
      if (run.ended) return
      why = (err as Error)?.message ?? String(err)
    }
    run.notStarted = why
    try { gate?.destroy() } catch { /* closed */ }
    if (run.pid !== null) { try { deps.killGroup(run.pid, 'SIGKILL') } catch { /* gone */ } }
  }

  async function startNew(s: DetachedStart): Promise<ScriptResult> {
    const dir = path.join(deps.root, s.scriptId)
    await fs.promises.mkdir(deps.root, { recursive: true, mode: 0o700 })
    if (await fs.promises.access(dir).then(() => true, () => false)) return earlier(s, dir)
    const daemonStart = await ownStart()
    const meta: Meta = { scriptId: s.scriptId, startedAt: now(), timeoutMs: s.timeoutMs, maxOutputBytes: s.maxOutputBytes, mark: s.mark, daemonPid: process.pid, ...(daemonStart ? { daemonStart } : {}), gated: true }
    // The run's folder appears whole: made beside its place with its script and meta.json in it,
    // then renamed there. Killed before the rename, nothing of the run is in its place, and the
    // same id asked of the next process manager starts it; after, that one reads it back.
    const made = tempBeside(dir)
    try {
      await fs.promises.mkdir(made, { mode: 0o700 })
      await writeWhole(files(made).script, s.script)
      await writeWhole(files(made).meta, JSON.stringify(meta))
      await fs.promises.rename(made, dir)
    } catch (err) {
      await fs.promises.rm(made, { recursive: true, force: true }).catch(() => {})
      // Another process manager here put the run's folder there first (two at once in a handover): its run.
      const code = (err as NodeJS.ErrnoException).code
      if (code === 'ENOTEMPTY' || code === 'EEXIST') return earlier(s, dir)
      throw err
    }
    const f = files(dir)
    // Whatever fails from here on, before the wrapper is told to go, leaves nothing of the run:
    // nothing ran, and the same id asked again starts it.
    const opened = await Promise.allSettled([fs.promises.open(f.script, 'r'), fs.promises.open(f.out, 'a', 0o600), fs.promises.open(f.err, 'a', 0o600)])
    const closeFiles = () => { for (const o of opened) if (o.status === 'fulfilled') void o.value.close().catch(() => {}) }
    const [scriptFh, outFh, errFh] = opened
    if (scriptFh.status !== 'fulfilled' || outFh.status !== 'fulfilled' || errFh.status !== 'fulfilled') {
      closeFiles()
      await fs.promises.rm(dir, { recursive: true, force: true }).catch(() => {})
      throw (opened.find((o) => o.status === 'rejected') as PromiseRejectedResult).reason
    }
    const run = newRun(s.scriptId, dir, meta)
    runs.set(s.scriptId, run)
    let child: ChildProcess
    try {
      // Its stdin is the pipe it is told to go on (release); past that word it is /dev/null, as it was.
      const w = wrapperArgv(s.command, s.argv, f.exit, { gate: true })
      child = deps.spawn(w.cmd, w.args, { cwd: s.cwd, detached: true, stdio: ['pipe', outFh.value.fd, errFh.value.fd, scriptFh.value.fd], env: s.env })
    } catch (err) {
      closeFiles()
      run.ended = true
      runs.delete(s.scriptId)
      const failed = { code: null, stdout: '', stderr: (err as Error).message, timedOut: false, truncated: false }
      run.settle(failed)
      await fs.promises.rm(dir, { recursive: true, force: true }).catch(() => {})
      return failed
    }
    // Closed once the child holds its own copies (Bun hands the fds over when it starts it).
    child.once('spawn', closeFiles)
    child.once('error', closeFiles)
    run.pid = typeof child.pid === 'number' ? child.pid : null
    follow(run, detachedChild({ exitFile: f.exit, wrapper: child, signalled: () => run.signalled }))
    void release(run, child)
    return run.done
  }

  /** Results past RESULT_KEEP_MS go, with their files; and the folder of a start a killed process manager never finished. */
  async function prune(): Promise<void> {
    await removeStaleTemps(deps.root, deps.pidAlive, RESULT_KEEP_MS, now())
    let names: string[] = []
    try { names = await fs.promises.readdir(deps.root) } catch { return }
    for (const name of names) {
      if (!SCRIPT_ID_RE.test(name) || (runs.has(name) && !runs.get(name)!.ended)) continue
      const dir = path.join(deps.root, name)
      let at: number
      try { at = (await fs.promises.stat(files(dir).result)).mtimeMs } catch { continue }
      if (now() - at > RESULT_KEEP_MS) {
        runs.delete(name)
        await fs.promises.rm(dir, { recursive: true, force: true }).catch(() => {})
      }
    }
  }

  /** Every run an earlier daemon here left with no result is followed from here (its deadline holds). */
  async function adoptAll(): Promise<number> {
    let names: string[] = []
    try { names = await fs.promises.readdir(deps.root) } catch { return 0 }
    let n = 0
    for (const name of names) {
      if (!SCRIPT_ID_RE.test(name) || runs.has(name)) continue
      const dir = path.join(deps.root, name)
      if (await fs.promises.access(files(dir).result).then(() => true, () => false)) continue
      // One whose script never ran goes; one another process manager here is still starting is its own.
      const meta = await pending(dir)
      const state = meta ? await unstarted(meta) : null
      if (meta && state === 'never-ran') { await removeNeverRan(dir, meta).catch(() => {}); continue }
      if (state === 'starting') continue
      if (await fromDisk(name)) n++
    }
    return n
  }

  return {
    start,
    /** The result of a run of this id here (running, or kept), else null. */
    resultOf: (id: string): Promise<ScriptResult | null> => runs.get(id)?.done ?? fromDisk(id),
    adoptAll,
    prune,
    running: (): number => { let n = 0; for (const r of runs.values()) if (!r.ended) n++; return n },
    /** A rollback: every running one is stopped, its answer saying why (detached-registry.ts ROLLBACK_NOTE). */
    endForRollback: (): number => {
      let n = 0
      for (const r of runs.values()) if (!r.ended && !r.rollback) { r.rollback = true; r.stop(); n++ }
      return n
    },
  }
}

export type DetachedScripts = ReturnType<typeof createDetachedScripts>
