/**
 * CLI command: open-walnut web [--port 3456] [--dev] [--ephemeral] [--_ephemeral-child]
 * Starts the Express + WebSocket server.
 *
 * --ephemeral: the two-phase isolated server for agent testing (web-ephemeral.ts).
 * Supports up to 3 concurrent agents — each gets its own tmpdir and port.
 * A restart into an update it installed: web-restart.ts.
 */

import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { dropGuardVars, dropKillGuard } from '../providers/kill-guard-core.js'
import { takeExitOnOrphanRequest, watchForOrphan } from '../lib/exit-on-orphan.js'
import { SESSION_IDENTITY_KEYS, noteStartedByTask } from '../providers/session-env.js'
import { fillAccountEnv } from '../lib/account-env.js'
import { takeServerEngineEnv } from '../lib/server-engine-env.js'
import { SWITCH_STOP_REASON } from '../core/leader/stop-notice.js'
import { serverStopWords } from '../core/server-stopping.js'
import { exitLeavingWals } from '../lib/exit-leaving-wals.js'

/** How long a SIGTERMed server may spend in stopServer() before it exits anyway. */
export const SHUTDOWN_BAIL_MS = 7_000
/** A signal during a leader switch's final batch: the process ends within this (a launcher kills at 60 s). */
export const SWITCH_ABORT_BAIL_MS = 30_000

/**
 * A server is never a session. One started from inside a Walnut session (a
 * deploy run by an agent, `open-walnut web` typed in a session's terminal)
 * inherits that session's identity, and the op executor falls back to
 * WALNUT_SESSION_ID for in-process calls that name no caller (an action-card
 * click, a routine watcher's read). Every such call would then act AS that
 * session: its task_create filed beside the deployer's task (moving that task
 * into a new folder), its task_list narrowed to the deployer's folder.
 */
export function forgetInheritedSessionIdentity(env: NodeJS.ProcessEnv = process.env, trial = hasPlaceOfItsOwn(env)): void {
  // Its task directory too (the local daemon, the in-app terminal and every script a child runs
  // would write into another task's), its terminal's id (its daemon and helpers would be listed as
  // that terminal's servers, port-scan-core.ts), and its engine's markers (a Claude Code
  // CLAUDE_CODE_CHILD_SESSION on every process it starts): session-env.ts names them all.
  // A server with a place of its own (a test's, a trial's) first keeps which task started it, so that task
  // can stop what it leaves behind; the person's own server, whichever session deployed it, is nobody's.
  noteStartedByTask(env, !trial)
  for (const k of SESSION_IDENTITY_KEYS) delete env[k]
  // And the check of an agent's kills, which asks whose a process is by that identity (kill-guard-core.ts).
  dropGuardVars(env)
  if (env === process.env) dropKillGuard()
}

/** Whether a server started with `env` keeps its runtime or its home apart from the person's own. */
function hasPlaceOfItsOwn(env: NodeJS.ProcessEnv): boolean {
  return !!env.WALNUT_DAEMON_DIR || (!!env.HOME && env.HOME !== os.userInfo().homedir)
}

/**
 * The env this command started with, for the server a restart into an update starts
 * (web-restart.ts): the server takes some requests out of its own env at boot. Never
 * the session identity, nor the Mac app's orphan request (it names that app's child).
 */
export function bootEnvOf(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = { ...env }
  forgetInheritedSessionIdentity(out)
  delete out.OPEN_WALNUT_EXIT_ON_ORPHAN
  // Each start asks the version it runs for its own (startup-relaunch.ts reexecSelf).
  takeServerEngineEnv(out)
  return out
}

export async function runWeb(options: {
  port?: string
  dev?: boolean
  ephemeral?: boolean
  _ephemeralChild?: boolean
  _trialStart?: boolean
  replica?: boolean
}): Promise<void> {
  // A server started in a directory deleted since (a deploy's build clone) moves
  // out of it first: every child it starts would inherit it (login-session.ts).
  ;(await import('../core/login-session.js')).healCwd()
  // Taken before the boot below edits process.env.
  const bootEnv = bootEnvOf(process.env)
  // Before anything that may take a while: the app may die during an update check.
  const orphanParent = takeExitOnOrphanRequest()
  // An ephemeral server's launcher still has the person's folders; the child it starts gets its own.
  forgetInheritedSessionIdentity(process.env, options.ephemeral || options._ephemeralChild || options._trialStart || undefined)
  // Started from a clean environment (a cron, a script): what it starts still knows its account.
  fillAccountEnv()
  // A looping parent started this server: a restart into an update is exit 75 to it
  // (restart-supervisor.ts). Read and removed before anything can inherit it.
  const { takeRestartSupervised, preloadRestartLoop } = await import('../core/self-update/restart-supervisor.js')
  const supervised = takeRestartSupervised()
  // The engine settings this server started with are its own: nothing it starts inherits them.
  takeServerEngineEnv()
  // The restore drill's trial server (web-trial.ts): before the ephemeral child it also is, so
  // it boots only on the ticket its drill left, and none of a normal start's installs and switches.
  if (options._trialStart) {
    return (await import('./web-trial.js')).runTrialChild({ bailMs: SHUTDOWN_BAIL_MS })
  }
  if (options._ephemeralChild) {
    return (await import('./web-ephemeral.js')).runEphemeralChild()
  }

  if (options.replica) {
    return runHostReplica(options)
  }

  if (options.ephemeral) {
    return (await import('./web-ephemeral.js')).runEphemeralLauncher()
  }

  // Normal server
  // A home that handed the leader over (the leader switch's marker) boots only the standby that
  // says who leads (core/leader/switch/handed-over.ts) and stays byte for byte as it is: no
  // restored-data switch and no update install, both of which write in the home.
  const handedOver = (await import('../core/handed-over-console.js')).hasHandedOverMarker((await import('../constants.js')).WALNUT_HOME)
  // "Use this restored data" (Settings, Backup): the restored folder becomes the data
  // folder now, before anything below reads it (core/backup/restore-switch.ts).
  if (!handedOver) {
    const { WALNUT_HOME } = await import('../constants.js')
    const { applyPendingSwitch } = await import('../core/backup/restore-switch.js')
    const sw = await applyPendingSwitch(WALNUT_HOME)
    if (sw.kind === 'switched') console.log(`Switched to the restored data; the previous data folder is kept at ${sw.aside}`)
    if (sw.kind === 'failed') console.error(`Restored data not switched in: ${sw.error}`)
    if (sw.kind === 'waiting') console.error('A switch to restored data waits: the Walnut that asked for it still runs. Quit it first.')
    // Never start on a data folder that is not in place: Walnut would make a new, empty one.
    if (sw.kind === 'failed' && sw.fatal) { process.exitCode = 1; return }
  }

  // Note: ephemeral WALNUT_HOME guard is in constants.ts (must run at import time,
  // before any derived paths are computed). See resolveWalnutHome() there.

  // Update on restart (src/core/self-update/startup-update.ts): an npm install, or
  // the compiled file in install.sh's layout, with a newer release published
  // installs it now, before anything is listening, and this process becomes a
  // thin parent of the new one. Every other case (a source
  // checkout, updates.auto: false, no newer release, the registry down, a
  // read-only prefix) falls through and starts as it is.
  // The parent that restarted this process after an update learns from this file
  // that it listened, so its exit is no failure to start (startup-update.ts).
  const { READY_FILE_ENV, RESTART_EXIT_CODE } = await import('../core/self-update/startup-update.js')
  const { runStartupUpdate } = await import('../core/self-update/startup-update-run.js')
  const { bootRole, readConfigAuto, runSupervisor } = await import('./web-restart.js')
  const readyFile = process.env[READY_FILE_ENV]
  delete process.env[READY_FILE_ENV]
  let role: Awaited<ReturnType<typeof bootRole>>
  {
    // A thin parent may loop later, after a live install replaced this version's files.
    await preloadRestartLoop()
    const outcome: Awaited<ReturnType<typeof runStartupUpdate>> = handedOver
      ? { kind: 'continue', decision: { action: 'skip', reason: 'disabled', note: 'this home handed the leader over' } }
      : await runStartupUpdate(readConfigAuto, { readyAlso: readyFile })
    if (outcome.kind === 'stopped') {
      // Stopped while it installed (it cleaned up): the shell's code for that signal.
      process.exit(128 + (os.constants.signals[outcome.signal] ?? 0))
    }
    role = await bootRole({
      outcome, supervised, restartCode: RESTART_EXIT_CODE,
      qualifies: async () => (await import('../core/self-update/live-eligible.js')).supervisesFromStart(process.env),
    })
    // The new version asked for a restart into a later update: this parent loops.
    if (role.kind === 'loop') { process.exitCode = await runSupervisor(bootEnv, { firstCode: role.firstCode }); return }
    if (role.kind === 'exit') { process.exitCode = role.code; return }
  }

  // The compiled file in install.sh's layout marks the version it runs from, so no
  // update removes that file while this server still starts it (binary-install.ts).
  try {
    const { detectInstall } = await import('../core/self-update/install-kind.js')
    const install = detectInstall()
    if (install.kind === 'binary' && install.binary) {
      const { markRunning } = await import('../core/self-update/binary-install.js')
      markRunning(install.binary.root, install.binary.version)
    }
  } catch { /* advisory: the server starts either way */ }

  // An install that can update itself while it serves (live-eligible.ts) runs its
  // server as a child from the start, so a restart into an update is that child's
  // exit 75: this process never boots a server (no background work, no heap of its
  // own), forwards signals and ends with the child's code. A parent above it that
  // waits for its ready file (an older thin parent) hears when the child listens.
  if (role.kind === 'supervise') {
    process.exitCode = await runSupervisor(bootEnv, { readyAlso: readyFile })
    return
  }

  // Sanity check: dist/daemon-binaries/*.version must match current daemon source.
  // If not, auto-rebuild. This is the belt to the suspenders of `bun run build`
  // auto-building daemon: it catches someone running `bun dist/cli.js web`
  // directly after editing daemon source.
  //
  // ⚠️ ADVISORY ONLY — NEVER exit on the result. This used to `process.exit(1)`
  // on a failed/non-converging rebuild, which crash-looped a production server
  // 41 times over a cosmetic hash-list disagreement. The guard reports; startup
  // continues regardless. Never reintroduce an exit here.
  const { verifyDaemonBinaryVersion } = await import('../providers/daemon-version-check.js')
  try {
    verifyDaemonBinaryVersion()
  } catch (err) {
    // A throw from the guard (fs/spawn surprise) must not be fatal either.
    process.stderr.write(
      `Walnut server version check errored (continuing): ${err instanceof Error ? err.message : String(err)}\n`,
    )
  }

  const { startServer, stopServer, armGracefulSignalExit, exitTraceFile, shutdownStepSuffix, onSwitchStopRequest, onSupersededRestart, onHandoverRequest, finishHandover } = await import('../web/server.js')

  const port = options.port ? parseInt(options.port, 10) : undefined

  // Keep the process alive — the server runs until SIGINT/SIGTERM.
  //
  // ⚠️ Registered BEFORE `await startServer()`, and armed only once registered.
  // startServer() installs its own always-fatal SIGTERM handler early in boot
  // (see fatalSignal() in web/server.ts): a `kill -15` arriving mid-boot — which
  // every dev-prod.sh deploy sends to the outgoing listener — must kill the
  // process, not be logged and ignored. Registering our graceful handler after
  // startServer() resolved left a multi-second window where the ONLY listener was
  // a log-only one, which in Node overrides the OS default and made the booting
  // server immune to SIGTERM: 62 unkillable servers accumulated on 2026-08-09
  // (peak 43 concurrent) until the Mac starved and macOS killed the user's GUI
  // apps. Handler first, then arm, then boot.
  let shuttingDown = false
  // A leader switch's stop under way (web/server.ts SwitchStop): its final batch runs past the usual bail.
  let switchStop: import('../web/server.js').SwitchStop | null = null
  let bail: ReturnType<typeof setTimeout> | null = null
  // Safety timeout: force-exit if stopServer hangs (e.g. audio save stuck).
  // Longer than the 5s a plugin may take to deactivate (plugin-manager.ts
  // deactivationTimeoutMs), or one slow plugin ends the teardown here before
  // the import and the stores get their turn (2026-10-01: exit 1 at exactly
  // 4s, nothing after the plugins logged); shorter than the deploy's 8s
  // SIGKILL grace (scripts/dev-prod.sh STOP_GRACE_SECS). The trace names the
  // bail, so a code=1 exit is not mistaken for a crash.
  const armBail = (ms: number) => {
    if (bail) clearTimeout(bail)
    bail = setTimeout(() => {
      const msg = `[${new Date().toISOString()}] SERVER EXIT: shutdown bail after ${ms}ms pid=${process.pid}${shutdownStepSuffix()}`
      try { fs.appendFileSync(exitTraceFile(), msg + '\n') } catch { /* best-effort */ }
      process.exit(1)
    }, ms)
  }
  // `signal`: the name Node passes a signal listener; it becomes the stop's reason (stopServer).
  let exitCode = 0
  // A handover's stop (web/handover/): the new server hears `released` once the stop is done.
  let handingOver = false
  const shutdown = async (signal?: unknown, switchArg?: unknown) => {
    // A signal listener is called with (name, number): only onSwitchStopRequest passes a stop.
    const forSwitch = switchArg && typeof switchArg === 'object' && 'run' in switchArg ? switchArg as import('../web/server.js').SwitchStop : undefined
    if (shuttingDown) {
      // A signal during a switch's final batch (a launcher's SIGTERM, then its SIGKILL after 60 s): the batch
      // ends with no final mark (the switch rolls back) and the process within SWITCH_ABORT_BAIL_MS.
      if (switchStop && typeof signal === 'string') {
        switchStop.abort(`stopped by ${signal}`)
        switchStop = null
        armBail(SWITCH_ABORT_BAIL_MS)
      }
      return // a second signal must not race a teardown in flight
    }
    shuttingDown = true
    switchStop = forSwitch ?? null
    armBail(SHUTDOWN_BAIL_MS + (forSwitch ? forSwitch.windowMs : 0))
    let stopFinished = false
    try {
      await stopServer({ reason: forSwitch ? SWITCH_STOP_REASON : typeof signal === 'string' ? signal : undefined, bailMs: SHUTDOWN_BAIL_MS, endsProcess: true })
      stopFinished = true
    } catch {
      // A failed teardown must still terminate — never leave an immune process.
    } finally {
      if (bail) clearTimeout(bail)
    }
    // Bounded (1 s): the new server takes over the moment it hears it, and this process exits.
    // A stop that threw says no released: the new server waits for this exit instead.
    if (handingOver) await finishHandover({ stopFinished })
    // A restart follows (a deploy, an update): the databases' WALs are left to the next server.
    if (stopFinished && !forSwitch && serverStopWords()) exitLeavingWals(exitCode)
    process.exit(exitCode)
  }
  // The switch stop is an API call to this server (routes/leader-switch.ts), never a signal.
  onSwitchStopRequest((stop) => {
    if (shuttingDown) return false
    void shutdown(undefined, stop)
    return true
  })

  // The next version started beside this one (the service launcher's handover): the restart's stop, then
  // `released`, then the exit; the new server answers every request meanwhile held at its gate.
  onHandoverRequest(() => {
    if (shuttingDown) return false
    handingOver = true
    void shutdown('handover')
    return true
  })

  // Another machine took the lead over (the automatic takeover): exit 75 after the teardown, as a live restart does,
  // so a supervisor or launcher starts it again; the marked home then boots as the standby.
  onSupersededRestart((why) => {
    if (shuttingDown) return
    try { fs.appendFileSync(exitTraceFile(), `[${new Date().toISOString()}] SERVER EXIT: ${why}; restarting as the standby pid=${process.pid}\n`) } catch { /* best-effort */ }
    exitCode = 75
    void shutdown('superseded')
  })

  process.on('SIGINT', shutdown)
  process.on('SIGTERM', shutdown)
  process.on('SIGHUP', shutdown)
  armGracefulSignalExit()
  // This process is now the long-running server, and every stop signal ends it through an exit
  // listener: the terminal copy of each log line is queued off the event loop unless stderr is a
  // terminal (logging/terminal-sink.ts), and the exit writes what is left.
  ;(await import('../logging/terminal-sink.js')).useQueuedTerminalLogUnlessTty()
  // The Mac app that started this died without stopping it: stop as it would have.
  watchForOrphan(orphanParent, () => {
    try { fs.appendFileSync(exitTraceFile(), `[${new Date().toISOString()}] SERVER EXIT: the app that started it is gone pid=${process.pid}\n`) } catch { /* best-effort */ }
    void shutdown('parent_gone')
  })

  await startServer({ port, dev: !!options.dev }).catch((err: unknown) => endFailedHandover(err, exitTraceFile))
  // The standby of a handed-over home shares its port with this machine's console replica and
  // stays while it does (core/leader/switch/handed-over.ts); it ends when its home leads again.
  const { standbyEnded } = await import('../web/server.js')
  void standbyEnded()?.then((line) => {
    console.log(line)
    void shutdown('standby_ended')
  })
  // Its own login session and cwd, checked now and every minute; GET /api/config
  // reports it, and the Mac app replaces a server whose session ended.
  ;(await import('../core/login-session.js')).startLoginSessionMonitor()
  if (readyFile) {
    try { fs.writeFileSync(readyFile, `${process.pid}\n`) } catch { /* the parent then reads an exit as a failed start */ }
  }
  // How this server restarts into an update it installed (live-update.ts).
  const { registerLiveRestart } = await import('./web-restart.js')
  await registerLiveRestart({
    supervised, stopServer, exitTraceFile, bailMs: SHUTDOWN_BAIL_MS,
    beginTeardown: () => { if (shuttingDown) return false; shuttingDown = true; return true },
  })

  // Someone watching `walnut web` in a terminal gets the npm-style one-liner when
  // the first check (20 s after listen) finds a newer release. A server started by
  // a service or a deploy script has no TTY and already logs the fact.
  if (process.stderr.isTTY) {
    try {
      const { getUpdateChecker, formatUpdateNotice } = await import('../core/self-update/update-check.js')
      let off: (() => void) | null = null
      off = getUpdateChecker().onChecked((status) => {
        off?.()
        const notice = formatUpdateNotice(status)
        if (notice) process.stderr.write(`\n${notice}\n`)
      })
    } catch { /* advisory only */ }
  }
}

/**
 * A start that something outside this version stopped: a handover that could not happen (web/handover/takeover.ts),
 * or a dir another process holds. Nothing of the home was touched, and the launcher reads this exit as no
 * fault of the version (service-launcher-script.ts). Any other failure of a start is thrown on.
 */
async function endFailedHandover(err: unknown, exitTraceFile: () => string): Promise<never> {
  // 2026-12-28: a good version was refused for a day because a test script held the dir while it started.
  const { HANDOVER_FAILED_EXIT, failedOutsideTheVersion } = await import('../providers/service-launcher-script.js')
  if (!failedOutsideTheVersion(err)) throw err
  try { fs.appendFileSync(exitTraceFile(), `[${new Date().toISOString()}] SERVER EXIT: ${err.message} pid=${process.pid}\n`) } catch { /* best-effort */ }
  console.error(err.message)
  process.exit(HANDOVER_FAILED_EXIT)
}

// ── Host replica (`walnut web --replica`) ────────────────────────────────

/**
 * The port a host replica listens on: the one its daemon's spec names
 * (WALNUT_HOST_SERVER_PORT), else an explicit --port. Never 3456: on the Mac
 * that is the production Walnut, and the default must never be taken by accident.
 */
export function hostReplicaPort(env: NodeJS.ProcessEnv, flag: string | undefined): number {
  const raw = (env.WALNUT_HOST_SERVER_PORT ?? '').trim() || (flag ?? '').trim()
  const port = Number(raw)
  if (!Number.isInteger(port) || port <= 0 || port >= 65536) {
    throw new Error('walnut web --replica needs WALNUT_HOST_SERVER_PORT (the host\'s Walnut server sets it) or --port <port>')
  }
  if (port === 3456) throw new Error('a host replica never listens on 3456 (the production Walnut\'s port)')
  return port
}

/**
 * A host replica: the full server program as a follower of the Mac, started by
 * its host's daemon (docs/plan/walnut-replica-servers-impl.md, WP1). It never
 * updates itself, rebuilds a native module or the daemon binaries (the Mac
 * installs it), and startServer refuses a run dir or data dir that is not its own.
 */
async function runHostReplica(options: { port?: string; dev?: boolean }): Promise<void> {
  if (!process.env.WALNUT_ROLE) process.env.WALNUT_ROLE = 'replica'
  // Refused before anything logs (an unset run dir would log into /tmp/open-walnut)
  // and without the logger: the reason goes to stderr, the exit is at once.
  let port: number
  const { LOG_DIR, WALNUT_HOME } = await import('../constants.js')
  try {
    const { role, placement } = await import('../core/server-role.js')
    if (role() !== 'replica' || placement() !== 'host') {
      throw new Error(`walnut web --replica runs a host replica, but this env says role ${role()}, placement ${placement()}`)
    }
    const { assertReplicaBootSafe } = await import('../replica/boot-guard.js')
    assertReplicaBootSafe({ env: process.env, walnutHome: WALNUT_HOME })
    // The commander default is 3456 whether or not --port was given: only an explicit other one counts.
    port = hostReplicaPort(process.env, options.port === '3456' ? undefined : options.port)
  } catch (err) {
    process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`)
    process.exit(2)
  }
  // Every file a host replica makes is 0600, every dir 0700 (startServer sets it too).
  process.umask(0o077)
  // Its two dirs are claimed before the logger makes the run dir: a dir it
  // finds empty (or makes) gets the replica's marker, and only a marked dir
  // ever has its modes repaired (startServer does that).
  const { claimReplicaDir } = await import('../replica/boot-guard.js')
  for (const dir of [WALNUT_HOME, LOG_DIR]) claimReplicaDir(dir)
  // The run dir is proven its own: now the logger may make it and prune old
  // logs (cli.ts skipped this for `web --replica`), so a long-lived replica
  // keeps three days of logs like every other Walnut.
  const { initLogging } = await import('../logging/index.js')
  initLogging()
  const { startServer, stopServer, armGracefulSignalExit, shutdownStepSuffix, exitTraceFile, onHandoverRequest, finishHandover } = await import('../web/server.js')
  let shuttingDown = false
  // A handover's stop (web/handover/), as runWeb's: the new version hears `released` once the stop is done.
  let handingOver = false
  const shutdown = async (signal?: unknown) => {
    if (shuttingDown) return
    shuttingDown = true
    const bail = setTimeout(() => {
      try { fs.appendFileSync(exitTraceFile(), `[${new Date().toISOString()}] SERVER EXIT: shutdown bail after ${SHUTDOWN_BAIL_MS}ms pid=${process.pid}${shutdownStepSuffix()}\n`) } catch { /* best-effort */ }
      process.exit(1)
    }, SHUTDOWN_BAIL_MS)
    let stopFinished = false
    try {
      await stopServer({ reason: typeof signal === 'string' ? signal : undefined, bailMs: SHUTDOWN_BAIL_MS, endsProcess: true })
      stopFinished = true
    } catch { /* a failed teardown must still terminate */ }
    clearTimeout(bail)
    if (handingOver) await finishHandover({ stopFinished })
    process.exit(0)
  }
  // A host's one Walnut service whose updates hand over: the next version, started beside this one, asked it to go.
  onHandoverRequest(() => {
    if (shuttingDown) return false
    handingOver = true
    void shutdown('handover')
    return true
  })
  process.on('SIGINT', shutdown)
  process.on('SIGTERM', shutdown)
  process.on('SIGHUP', shutdown)
  armGracefulSignalExit()
  // A long-running server, like runWeb's, its signals handled: the terminal copy of the log is queued (logging/terminal-sink.ts).
  ;(await import('../logging/terminal-sink.js')).useQueuedTerminalLogUnlessTty()
  await startServer({ port, dev: !!options.dev }).catch((err: unknown) => endFailedHandover(err, exitTraceFile))
}
