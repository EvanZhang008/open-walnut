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
 * there half written (detached-registry.ts writeWhole: a temp file, then a rename), and a run's
 * folder appears in its place whole and only once the run can be found again:
 *   1. the folder is made under a temp name beside its place, with the script and the output files;
 *   2. the wrapper is started on them, and waits at its gate (detached-run.ts GATE): no command yet;
 *   3. meta.json goes into the folder with the wrapper's pid and the start time ps names for it;
 *   4. the folder is renamed into its place. That rename is what takes the id: it fails when a
 *      folder of the id is there already (another process manager here was first: its run answers);
 *   5. only then the wrapper is told to go (`release`).
 * So a folder in its place always names its wrapper's pid, and a script runs only once it does.
 * A process manager killed before step 4 leaves nothing in the run's place (asked again, the
 * script starts) and a wrapper that reads the end of its pipe and ends; killed between 4 and 5,
 * a folder whose wrapper ended the same way and said so beside its exit file (detached-run.ts
 * REFUSED_SUFFIX): the next process manager answers that the script was not started, and keeps
 * that answer as the run's result (the folder is in its place: the id is taken, and a caller
 * that wants the script run asks with a new id, as host-script.ts does for every call). A
 * wrapper that could not say so (killed at its gate) reads as a run whose login shell never
 * started the script (255), as before. What a killed process leaves under a temp name
 * (`*.t`) is removed by the next prune (removeStaleTemps), a folder taken out of its name first:
 * a prune that is wrong about a writer still at work makes that start fail, with nothing run and
 * said so, never a script that ran twice or a run read as one that did not.
 * A folder in its place is removed in one place only: prune, once its result is RESULT_KEEP_MS old.
 *
 * 2026-12-17: the folder was put in place first and the pid written after the spawn with nothing
 * waiting for it; a process manager killed in between left a running script the next one took
 * for gone, answered as ended (or as never started), and kept that answer. A folder of a process
 * manager older than this (in its place with no pid) is read as it always was: never removed,
 * never started again, answered 255.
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
import { NEVER_TOLD, detachedChild, exitOf, isWrapperLine, readExitFile, wrapperArgv, type DetachedChild } from './detached-run.js'
import { ROLLBACK_NOTE, installStopScript, registerRun, registryFile, removeStaleTemps, tempBeside, unregisterRun, writeWhole, writtenWithin } from './detached-registry.js'
import { SCRIPT_STDERR_TAIL, type ScriptResult } from './host-script-core.js'

export const SCRIPT_ID_RE = /^hs-[A-Za-z0-9_-]{4,64}$/
/** Said in a let-go run's stderr: nothing stopped it, and it may still run. */
const LET_GO_NOTE = 'the host could not confirm this process was still the script, so Walnut stopped following it at its deadline without signalling it; it may still run'
/**
 * How long a run may take to be on record (its wrapper's start time asked of ps, its pid in
 * meta.json, its folder in its place) before its start is given up and nothing runs, counted
 * awake (as host-exec-core.ts END_LINE_WAIT_MS): its wrapper waits at its gate meanwhile.
 */
export const RECORD_WAIT_MS = 10_000
/**
 * How long a start waits for ps to name its wrapper's start time before it goes on without one,
 * counted awake. ps is asked through the process manager's spawn pool, and a pool that is not
 * answering must not hold every script's start: the run is then recorded with its pid alone, as
 * when ps has no answer, and asked again once it was told to go (list).
 */
export const PS_WAIT_MS = 1_000
/** ps with no answer at adoption is asked again this many times, this far apart, before the run is followed unverified. */
const ADOPT_PS_TRIES = 10
const ADOPT_PS_RETRY_MS = 1_000
/** How long a finished run's result is kept for a late ask (the caller's daemon restarted). */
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
  /** The command line of the process at a pid (detached-registry.ts processCommandLine); null: none, or unknown. */
  processCommand: (pid: number) => Promise<string | null>
  pidAlive: (pid: number) => boolean
  now?: () => number
  /** @internal RECORD_WAIT_MS; tests give a shorter one. */
  recordWaitMs?: number
  /** @internal PS_WAIT_MS; tests give a shorter one. */
  psWaitMs?: number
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

interface Meta { scriptId: string; startedAt: number; timeoutMs: number; maxOutputBytes: number; mark: string; pid?: number; lstart?: string; daemonPid: number }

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
  /** Started here and not told to go yet (release): its wrapper waits at its gate, and nothing ran. */
  held?: true
  /** It will never be told, and why (release); its wrapper's end then answers the ask (endUnstarted). */
  notStarted?: string
  /** Its folder under its temp name, until it is in its place (`placed`). */
  made?: string
  placed?: true
  /** A folder of its id was in its place first (another process manager here started it): that run answers this ask (`yieldTo`). */
  lost?: true
  yieldTo?: () => Promise<ScriptResult>
  /** Putting it on record (record); `gaveUp`: its start no longer waits for that, and it stops before its next step. */
  recording?: Promise<void>
  gaveUp?: true
  ended: boolean
  /** Its result once it ended; settled by `settle` (follow), so a second ask while it starts waits for the same one. */
  done: Promise<ScriptResult>
  settle: (r: ScriptResult | PromiseLike<ScriptResult>) => void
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
      // Its wrapper never started, so it was never told: nothing ran.
      if (run.held) { void endUnstarted(run, run.notStarted ? `${run.notStarted} (${err.message})` : err.message); return }
      settle({ code: null, stdout: '', stderr: err.message, timedOut: false, truncated: false })
    })
    child.on('exit', (_code: number | null, signal: string | null) => {
      if (run.ended) return
      run.ended = true
      clearTimeout(deadline); clearInterval(cap)
      if (killTimer) clearTimeout(killTimer)
      void (async () => {
        // Not told to go when its wrapper ended (still held here, or the wrapper says it ended at
        // its gate): nothing ran, whatever ended it (the pipe's end, its deadline, a rollback).
        if (run.held || (child as DetachedChild).refused) return endUnstarted(run, run.notStarted ?? whyNotTold(run))
        const status = await readExitFile(f.exit)
        // No status, and a result is there: another process manager here follows this run too (two
        // at once in a handover), wrote its result and removed the exit file. That result is the
        // run's, not a second reading of what is left of it.
        const kept = status === null ? await keptResult(f.result) : null
        if (kept) { settle(kept); return }
        const result = resultOf(run, status, signal)
        const written = await writeWhole(f.result, JSON.stringify({ ...result, endedAt: now() })).then(() => true, () => false)
        settle(result)
        // The exit file goes only once the result is kept: until then it is where another process
        // manager that follows this run too, and the next one, read how it ended.
        if (written) { for (const file of [f.script, f.exit, `${f.exit}.t`]) { try { await fs.promises.unlink(file) } catch { /* gone */ } } }
        await unregisterRun(deps.registryDir, 'host-script', run.id)
      })()
    })
  }

  /**
   * Why a run whose wrapper ended at its gate was not told to go, when its start did not give it
   * up itself (release). One no longer held here was started by an earlier process manager
   * (fromDisk), which was gone before the word: its wrapper said so (detached-run.ts refusedAt).
   */
  const whyNotTold = (run: Run): string =>
    !run.held ? NEVER_TOLD
      : run.rollback ? ROLLBACK_NOTE
        : run.timedOut ? `its time (${run.meta.timeoutMs} ms) was over before it was on record`
          : run.signalled ? 'it was stopped before it was on record'
            : 'its wrapper ended before it was told to go'

  /**
   * The end of a run whose wrapper was never told to go: nothing ran, and the ask is answered with
   * why. Putting it on record is waited for first (record), since that says where its folder is.
   * Still under its temp name: the folder is removed, nothing of the run is kept, and the same id
   * asked again starts the script; when another process manager here had the id first (`lost`),
   * the ask is answered with that one's run. In its place already (the rename came, the word did
   * not): it stays there, as every folder in its place does, with this answer as its result, so
   * the same id asked again is answered the same and nothing is started.
   * Only when the start gave up waiting (`gaveUp`: a write that may never come back) is the ask
   * answered first, and the id answers that until the write is over.
   */
  async function endUnstarted(run: Run, why: string): Promise<void> {
    const answer: ScriptResult = { code: null, stdout: '', stderr: `walnut: the script was not started: ${why}`, timedOut: false, truncated: false }
    if (run.gaveUp) run.settle(answer)
    await run.recording?.catch(() => {})
    if (run.placed) {
      await writeWhole(files(run.dir).result, JSON.stringify({ ...answer, endedAt: now() })).catch(() => {})
      run.settle(answer)
      return
    }
    if (run.made) await fs.promises.rm(run.made, { recursive: true, force: true }).catch(() => {})
    if (runs.get(run.id) === run) runs.delete(run.id)
    run.settle(run.lost && run.yieldTo ? run.yieldTo() : answer)
  }

  /** Lists a run told to go for a rollback's stop (detached-registry.ts), once its wrapper's start time is known. */
  async function list(run: Run): Promise<void> {
    if (run.pid === null) return
    if (!scriptPut) { scriptPut = true; void installStopScript(deps.registryDir) }
    // Named while its wrapper waited at its gate (record); asked once more when ps had no answer then.
    if (!run.meta.lstart) {
      const lstart = await deps.processStart(run.pid)
      if (!lstart || run.ended) return
      run.meta.lstart = lstart
      await writeMeta(run)
    }
    if (run.ended) return
    await registerRun(deps.registryDir, { kind: 'host-script', id: run.id, pid: run.pid, pgid: run.pid, lstart: run.meta.lstart, noteFile: files(run.dir).err, note: `walnut: ${ROLLBACK_NOTE}` })
    if (run.ended) await unregisterRun(deps.registryDir, 'host-script', run.id)
  }

  function newRun(id: string, dir: string, meta: Meta): Run {
    let settle: (r: ScriptResult | PromiseLike<ScriptResult>) => void = () => {}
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
    const run = newRun(id, dir, meta)
    runs.set(id, run)
    const pid = run.pid
    let alive = pid !== null && deps.pidAlive(pid)
    // Signalled only when the process holding its pid started when the listed one did, or (the wall
    // clock was stepped since: ps names another start for the same process) is still this run's
    // wrapper by its command line; ps with no answer is asked again (never read as "killed"), and
    // a run with no start recorded (ps had none at its start) is followed but never signalled,
    // and let go past its deadline.
    let verified = false
    let relist = false
    if (alive) {
      let listed: string | null = meta.lstart ?? null
      if (!listed) { try { listed = /^lstart=(.*)$/m.exec(await fs.promises.readFile(registryFile(deps.registryDir, 'host-script', id), 'utf8'))?.[1] ?? null } catch { /* not listed */ } }
      if (listed) {
        let nowStart: string | null = null
        for (let i = 0; i < ADOPT_PS_TRIES && nowStart === null && deps.pidAlive(pid!); i++) {
          nowStart = await deps.processStart(pid!)
          if (nowStart === null) await new Promise((r) => setTimeout(r, ADOPT_PS_RETRY_MS))
        }
        if (nowStart !== null) {
          verified = nowStart === listed || isWrapperLine(await deps.processCommand(pid!), f.exit)
          alive = verified
          // Known by its command line alone (the wall clock was stepped): the start ps names now is
          // what its folder and its registry entry list from here on, as a host_exec run's entry
          // does (host-exec-adopt.ts). 2026-12-18: they kept the old one, so a rollback's stop
          // script, which only compares starts, took the run for another program and left it.
          if (verified && nowStart !== listed) { run.meta.lstart = nowStart; relist = true }
        } else alive = deps.pidAlive(pid!)
      }
    }
    if (!verified) run.pid = null
    if (relist) void writeMeta(run).then(() => list(run))
    const letGo = meta.startedAt + meta.timeoutMs + 60_000
    const wrapperAlive = () => {
      if (!alive || pid === null || !deps.pidAlive(pid)) return false
      if (verified || now() < letGo) return true
      run.letGo = true
      return false
    }
    // In its place (it was read from there): a wrapper that says it ended at its gate was never
    // told to go, and that answer is kept in the folder as every result is (endUnstarted).
    run.placed = true
    follow(run, detachedChild({ exitFile: f.exit, wrapperAlive, ...(pid !== null ? { wrapperPid: pid } : {}), killedBy: () => (run.letGo ? null : 'SIGKILL'), signalled: () => run.signalled }))
    return run.done
  }

  /** meta.json again, whole: with the wrapper's start time (a later daemon reads it back). Never rejects. */
  const writeMeta = (run: Run): Promise<void> => writeWhole(files(run.dir).meta, JSON.stringify(run.meta)).catch(() => {})

  const exists = (p: string): Promise<boolean> => fs.promises.access(p).then(() => true, () => false)

  /**
   * The run a folder of this id holds, asked again (its first answer was lost): its result, never a
   * second run. A folder nothing can be read back from (one a process manager older than writeWhole
   * was killed in) fails the ask, as it did.
   */
  async function earlier(s: DetachedStart, dir: string): Promise<ScriptResult> {
    const result = runs.get(s.scriptId)?.done ?? await fromDisk(s.scriptId)
    if (result) return result
    // Its folder went meanwhile (its result was kept its time): as when none was there.
    if (!(await exists(dir))) return startNew(s)
    throw Object.assign(new Error(`EEXIST: the run ${s.scriptId} left files that cannot be read back (no result.json, no meta.json) in ${dir}`), { code: 'EEXIST' })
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

  /**
   * Puts a run on record, its wrapper waiting at its gate: the start time ps names for the wrapper
   * (what a later process manager checks before it adopts or signals that pid; none when ps has no
   * answer within PS_WAIT_MS, and the run is then followed and never signalled until list has
   * one), meta.json with the pid in the folder
   * under its temp name, and the folder renamed into its place. The rename takes the id: with a
   * folder of the id there already it fails (`lost`). Rejects with why; stops before its next
   * step once the start gave up waiting or the wrapper ended (`gone`, release's).
   */
  async function record(run: Run, made: string, gone: () => boolean): Promise<void> {
    const over = () => { if (run.gaveUp || gone()) throw new Error('its start was given up') }
    // 2026-12-18: awaited with no bound, a spawn pool that did not answer gave up every start after RECORD_WAIT_MS.
    let lstart: string | null = null
    await writtenWithin(deps.processStart(run.pid!).then((named) => { lstart = named; return null }, () => null), deps.psWaitMs ?? PS_WAIT_MS)
    over()
    run.meta.pid = run.pid!
    if (lstart) run.meta.lstart = lstart
    try { await writeWhole(files(made).meta, JSON.stringify(run.meta)) } catch (err) { throw new Error(`its pid could not be written (${(err as Error).message})`) }
    over()
    try { await fs.promises.rename(made, run.dir) } catch (err) {
      const code = (err as NodeJS.ErrnoException).code
      if (code === 'ENOTEMPTY' || code === 'EEXIST') { run.lost = true; throw new Error('another process manager on this host started it first') }
      throw new Error(`its folder could not be put in its place (${(err as Error).message})`)
    }
    run.placed = true
  }

  /**
   * Tells a run's wrapper to go, once the run is on record (record), and at no other time.
   * Whatever fails before the word is said (a step of the record fails, or the record is not made
   * within RECORD_WAIT_MS awake; a stop that came meanwhile; anything thrown here) closes the pipe
   * without it, so no wrapper is left waiting: it reads the end of the pipe and ends, the script
   * does not run, and the ask is answered with why (endUnstarted). Its wrapper is ended too,
   * should it not read the pipe's end.
   */
  async function release(run: Run, child: ChildProcess, made: string): Promise<void> {
    const gate = child.stdin
    // The wrapper went before it was told (its end is the run's): nothing to tell.
    gate?.on('error', () => {})
    // Its wrapper is over: by the run's account (follow) or, first, by the child's own (follow
    // reads the exit file in between). Its end answers the ask, nothing more of the run is put on
    // record, and its pid, reaped, is no longer this run's to signal. 2026-12-18: only `run.ended`
    // was asked, so in between a wrapper its deadline had just stopped was sent SIGKILL by its
    // pid, and the folder of one a rollback had just stopped was still put in its place.
    const gone = (): boolean => run.ended || typeof child.exitCode === 'number' || typeof child.signalCode === 'string'
    let why: string
    try {
      if (run.pid === null) throw new Error('its wrapper did not start')
      if (!gate) throw new Error('its wrapper has no pipe to be told on')
      run.recording = record(run, made, gone)
      const waitMs = deps.recordWaitMs ?? RECORD_WAIT_MS
      const failed = await writtenWithin(run.recording.then(() => null, (err: unknown) => (err instanceof Error ? err : new Error(String(err)))), waitMs)
      if (failed === 'late') { run.gaveUp = true; throw new Error(`it was not on record within ${waitMs} ms`) }
      if (failed) throw failed
      // Its wrapper ended meanwhile, never told: its end answers the ask (follow).
      if (gone()) return
      // A stop came meanwhile (its deadline, a rollback): its wrapper is on its way out, and is not told.
      if (run.signalled) throw new Error(whyNotTold(run))
      gate.end('go\n')
      delete run.held
      void list(run)
      return
    } catch (err) {
      if (gone()) return
      why = (err as Error)?.message ?? String(err)
    }
    run.notStarted = why
    try { gate?.destroy() } catch { /* closed */ }
    if (run.pid !== null) { try { deps.killGroup(run.pid, 'SIGKILL') } catch { /* gone */ } }
  }

  async function startNew(s: DetachedStart): Promise<ScriptResult> {
    const dir = path.join(deps.root, s.scriptId)
    await fs.promises.mkdir(deps.root, { recursive: true, mode: 0o700 })
    if (await exists(dir)) return earlier(s, dir)
    const meta: Meta = { scriptId: s.scriptId, startedAt: now(), timeoutMs: s.timeoutMs, maxOutputBytes: s.maxOutputBytes, mark: s.mark, daemonPid: process.pid }
    // The run's folder is made beside its place, under a temp name, and the wrapper started on it:
    // it is put in its place only once it names the wrapper's pid (release), so whatever fails or
    // kills this process before that leaves nothing of the run in its place.
    const made = tempBeside(dir)
    const m = files(made)
    let closeFiles = () => {}
    let fds: [number, number, number]
    try {
      await fs.promises.mkdir(made, { mode: 0o700 })
      await writeWhole(m.script, s.script)
      const opened = await Promise.allSettled([fs.promises.open(m.script, 'r'), fs.promises.open(m.out, 'a', 0o600), fs.promises.open(m.err, 'a', 0o600)])
      closeFiles = () => { for (const o of opened) if (o.status === 'fulfilled') void o.value.close().catch(() => {}) }
      const [scriptFh, outFh, errFh] = opened
      if (scriptFh.status !== 'fulfilled' || outFh.status !== 'fulfilled' || errFh.status !== 'fulfilled') throw (opened.find((o) => o.status === 'rejected') as PromiseRejectedResult).reason
      fds = [outFh.value.fd, errFh.value.fd, scriptFh.value.fd]
    } catch (err) {
      closeFiles()
      await fs.promises.rm(made, { recursive: true, force: true }).catch(() => {})
      throw err
    }
    const run = newRun(s.scriptId, dir, meta)
    run.held = true
    run.made = made
    run.yieldTo = () => earlier(s, dir)
    runs.set(s.scriptId, run)
    // Its exit file is named where the folder will be: the wrapper writes it only after the word.
    const exitFile = files(dir).exit
    let child: ChildProcess
    try {
      // Its stdin is the pipe it is told to go on (release); past that word it is /dev/null, as it was.
      const w = wrapperArgv(s.command, s.argv, exitFile)
      child = deps.spawn(w.cmd, w.args, { cwd: s.cwd, detached: true, stdio: ['pipe', ...fds], env: s.env })
    } catch (err) {
      closeFiles()
      run.ended = true
      runs.delete(s.scriptId)
      const failed = { code: null, stdout: '', stderr: (err as Error).message, timedOut: false, truncated: false }
      run.settle(failed)
      await fs.promises.rm(made, { recursive: true, force: true }).catch(() => {})
      return failed
    }
    // Closed once the child holds its own copies (Bun hands the fds over when it starts it).
    child.once('spawn', closeFiles)
    child.once('error', closeFiles)
    run.pid = typeof child.pid === 'number' ? child.pid : null
    follow(run, detachedChild({ exitFile, wrapper: child, signalled: () => run.signalled }))
    void release(run, child, made)
    return run.done
  }

  /**
   * Results past RESULT_KEEP_MS go, with their files: the one place a folder in its place is
   * removed. And what a killed process manager left under a temp name (the folder of a start it
   * never finished, a write's temp), which never was a run.
   */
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
      if (await exists(files(path.join(deps.root, name)).result)) continue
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
