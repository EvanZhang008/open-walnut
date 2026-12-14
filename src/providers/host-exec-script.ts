/**
 * exec.script ('host-script-v1'): a plugin's short script (`walnut.hosts.run`, through
 * src/core/hosts/host-script.ts), run as host_exec runs a line (the login shell first, then
 * bash) but bounded in memory with its stdout and stderr apart: no job, no log file, no audit
 * line, so a plugin that polls neither fills the disk nor pushes a task's jobs out of host_exec's.
 *
 * With `detach` and a `scriptId` (the server's, 'host-script-detach-v1'), the run outlives this
 * daemon instead (host-script-detached.ts): the same id asked again answers that run's result.
 *
 * Bundled into host-exec-core (the binary daemon and the host-exec-core.cjs sidecar).
 */
import { randomBytes } from 'node:crypto'
import type { ChildProcess, SpawnOptions } from 'node:child_process'
import { permissionMessage, permissionRisk } from './host-exec-guards.js'
import { bad, resolveCwd, shellPlan, shellQuote, type ExecError } from './host-exec-line.js'
import { checkScriptInput, runBoundedScript, SCRIPT_REMOTE_MAX_OUTPUT, type ScriptResult } from './host-script-core.js'
import { SCRIPT_ID_RE, type DetachedScripts } from './host-script-detached.js'

export interface ScriptRunnerDeps {
  spawn: (cmd: string, args: string[], opts: SpawnOptions) => ChildProcess
  killGroup: (pid: number, signal: NodeJS.Signals | 0) => void
  /** The user's login shell; the line runs in `bash()` after it (null: sh). */
  shell: string
  bash: () => string | null
  home: string
  env: NodeJS.ProcessEnv
  /** The macOS guards apply. */
  mac: boolean
  /** Runs asked for with `detach` (host-script-detached.ts); without it every run has pipes. */
  detached?: DetachedScripts
  /** A dir the script finds first on PATH (host-exec-core.ts HostExecDeps.pathFirst). */
  pathFirst?: string
}

export function createScriptRunner(deps: ScriptRunnerDeps) {
  // Each running script's stop: a handover waits for them, and a forced update or close stops them.
  const running = new Set<() => void>()
  // The detached ones among them not started yet.
  const pendingDetached = new Set<() => void>()
  async function script(req: Record<string, unknown>): Promise<ScriptResult | ExecError> {
    const input = checkScriptInput(req)
    if ('error' in input) return bad(input.error)
    // Counted from the call, as when every step before the spawn was synchronous: a handover waits
    // for it, and a stop that comes before its spawn stops it as it starts.
    const stop: { it: (() => void) | null; asked: boolean } = { it: null, asked: false }
    const stopper = () => { stop.asked = true; stop.it?.() }
    running.add(stopper)
    // A detached one still pending is stopped by a rollback too: the daemon after it could not follow it.
    const scriptId = deps.detached && req.detach === true && typeof req.scriptId === 'string' && SCRIPT_ID_RE.test(req.scriptId) ? req.scriptId : null
    if (scriptId !== null) pendingDetached.add(stopper)
    try {
      const cwd = await resolveCwd(req.cwd, deps.home)
      if (typeof cwd !== 'string') return cwd
      // A place macOS guards shows a dialog on this Mac's screen, and the script waits on it.
      if (deps.mac && req.allowPrompts !== true) {
        const risk = permissionRisk(input.script, cwd, deps.home)
        if (risk) return bad(permissionMessage(risk, 'this Mac'), 'may_prompt')
      }
      // What the login profile prints comes before the mark, and is not the script's stdout.
      const mark = `walnut-script-${randomBytes(9).toString('hex')}`
      const login = deps.shell || '/bin/sh'
      // The script comes on fd 3, so the profile, which has no stdin, never reads it; the script reads it as its stdin, as with ssh.
      const plan = shellPlan(login, deps.bash(), `printf '%s\\n' ${mark}; exec sh -s --${input.args.map((a) => ` ${shellQuote(a)}`).join('')} <&3 3<&-`, deps.pathFirst)
      const maxOutputBytes = Math.min(input.maxOutputBytes, SCRIPT_REMOTE_MAX_OUTPUT)
      if (deps.detached && scriptId !== null) {
        // A detached one outlives the daemon: it is not counted here.
        running.delete(stopper)
        pendingDetached.delete(stopper)
        // Stopped while it was pending (stopAll counted it, or a rollback): it never starts.
        if (stop.asked) return bad('the Walnut process manager on this host is ending (an update, a rollback or a restart), so the script did not start; run it again once it is back', 'daemon_going')
        void deps.detached.prune()
        return deps.detached.start({
          scriptId, script: input.script, command: login, argv: plan.args, env: { ...deps.env, ...plan.env }, cwd,
          mark, timeoutMs: input.timeoutMs, maxOutputBytes,
        })
      }
      const run = runBoundedScript({
        spawn: deps.spawn, command: login, argv: plan.args, env: { ...deps.env, ...plan.env }, cwd,
        killGroup: deps.killGroup, stdoutAfter: mark, scriptOnFd3: true, onStop: (s) => { stop.it = s },
      }, { ...input, maxOutputBytes })
      if (stop.asked) stop.it?.()
      return await run
    } finally { running.delete(stopper); pendingDetached.delete(stopper) }
  }
  return {
    script,
    /** Scripts running now with pipes: a handover waits for them (a detached one outlives the daemon). */
    count: () => running.size,
    /** Detached scripts running now. */
    detachedCount: () => deps.detached?.running() ?? 0,
    /** Stop every running script with pipes (its answer says timedOut); returns how many. */
    stopAll: (): number => { const all = [...running]; for (const s of all) s(); return all.length },
    /** A rollback: the detached ones are stopped (their answer says why). */
    endForRollback: (): number => {
      const pending = [...pendingDetached]
      for (const s of pending) s()
      return pending.length + (deps.detached?.endForRollback() ?? 0)
    },
  }
}
