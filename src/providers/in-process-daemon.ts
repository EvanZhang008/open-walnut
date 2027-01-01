/**
 * This computer's session daemon run inside the server's own process (experiment
 * `in_process_daemon`). The server creates the daemon runtime (createDaemonRuntime in
 * daemon-standalone.ts) on its main thread and calls it directly: LocalDaemon starts it in place
 * of spawning a daemon program, and DaemonConnection dials it through an InProcessDaemonSocket
 * (in-process-daemon-socket.ts) instead of a WebSocket. The runtime opens no WebSocket port; its
 * agent-gateway unix socket stays open (a running session's `walnut` command is bound to it).
 *
 * One main runtime per process, for the default daemon dir. A server that also keeps another Walnut's
 * sessions on this machine (cloud-tunnel-daemon.ts) runs a second runtime `beside` it, on a dir of its
 * own: own lock, registry, streams and door, so neither side sees or stops the other's sessions, in the
 * one process. Decided once, at the first ask (the server's boot): turning the experiment on or off
 * takes effect at the next start, which picks the running sessions up from the registry either way
 * (sessions.json is the same).
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import type { DaemonRuntime, DaemonRuntimeOptions, PreparedSwap } from './daemon-runtime-types.js'
import { createHostRuntime } from './host-runtime-core.js'
import { bootPathOf, type BootPath } from './boot-path-memory.js'
import { spawn } from '../lib/spawn-off-thread.js'
import { IN_PROCESS_DAEMON_URL, type InProcessConnect } from './in-process-daemon-socket.js'
import { decideLauncherEnd } from './launcher-leaving.js'
import { DAEMON_BINARIES_DIR, WALNUT_HOME } from '../constants.js'
import { log } from '../logging/index.js'
import { noteDiskAppend, noteDiskWrite } from '../core/observability/disk-writes.js'
import os from 'node:os'
import { readDaemonInstanceOwner, type DaemonLockOwnerInfo } from './daemon-instance-lock.js'
import { startedInSession } from './daemon-dir-owner.js'
import { serviceRuntime } from '../core/server-role.js'
import { assertNoTrialDial, trialDialRefusal } from './daemon-dial-gate.js'
import { foldPrewarmLogLine, type FoldPrewarmReport } from './fold-prewarm.js'
import { registerInProcessDaemonMemory, sumDaemonMemory } from './in-process-daemon-memory.js'

export { IN_PROCESS_DAEMON_URL }

let wanted: Promise<boolean> | null = null
/** What inProcessDaemonWanted answered, once it has (undefined until then). */
let wantedNow: boolean | undefined

/**
 * Does this process run its daemon in process? WALNUT_IN_PROCESS_DAEMON=1 or 0 decides for one
 * process (a test, a person's own run); otherwise the experiment. Asked once per process.
 */
export function inProcessDaemonWanted(): Promise<boolean> {
  wanted ??= (async () => {
    // A host's one Walnut service holds the runtime by what it is (src/binary/service-entry.ts).
    if (serviceRuntime()) return true
    const forced = process.env.WALNUT_IN_PROCESS_DAEMON
    if (forced === '1' || forced === '0') return forced === '1'
    try {
      const [{ getConfig }, { experimentalEnabled }] = await Promise.all([import('../core/config-manager.js'), import('../core/experimental.js')])
      return experimentalEnabled((await getConfig({ view: true })).experimental, 'in_process_daemon')
    } catch {
      return false
    }
  })().then((on) => { wantedNow = on; return on })
  return wanted
}

/**
 * Does this runtime leave walnut-net running across its stop for the next one to take over
 * (net-adopt.ts)? WALNUT_NET_SURVIVES_RESTART=1 or 0 decides for one process; otherwise the
 * experiment net_survives_restart, read at each start of the runtime. A host's service whose updates
 * hand over (host_update_handover, its mode file's `handover`) always does: walnut-net carries the
 * link its leader waits on, and one ended at each swap took 2.1 s to exit, and a dial that went out
 * meanwhile hung for 20 s (2026-12-27).
 */
export async function netSurvivesRestartWanted(): Promise<boolean> {
  const forced = process.env.WALNUT_NET_SURVIVES_RESTART
  if (forced === '1' || forced === '0') return forced === '1'
  if (serviceRuntime()?.handover) return true
  try {
    const [{ getConfig }, { experimentalEnabled }] = await Promise.all([import('../core/config-manager.js'), import('../core/experimental.js')])
    return experimentalEnabled((await getConfig({ view: true })).experimental, 'net_survives_restart')
  } catch {
    return false
  }
}

/** The answer without waiting (undefined until the first ask settled: the server's boot asks it). */
export function inProcessDaemonWantedNow(): boolean | undefined { return wantedNow }

/** Tests only: ask the switch again. */
export function resetInProcessDaemonWantedForTests(): void { wanted = null; wantedNow = undefined }

interface RuntimeModule { createDaemonRuntime(options: DaemonRuntimeOptions): DaemonRuntime | Promise<DaemonRuntime> }
let provided: (() => Promise<RuntimeModule>) | null = null

/**
 * The compiled Walnut file carries the daemon (src/binary/main.ts) and hands its module over here,
 * so the server takes the very build its `walnut __daemon` runs.
 */
export function provideDaemonRuntime(load: () => Promise<RuntimeModule>): void { provided = load }

/**
 * Where the runtime's code is, in the order asked: the compiled file's own (provideDaemonRuntime);
 * run from source, daemon-standalone.ts beside this file; a built server, the runtime bundle the
 * daemon build writes beside the daemon binaries (scripts/build-daemon.sh: daemon-runtime/). The
 * path is computed, never a literal import: the server's own bundle never takes the daemon in.
 */
export function daemonRuntimeCandidates(moduleUrl: string, binariesDir: string): string[] {
  const here = fileURLToPath(moduleUrl)
  if (/\.ts$/.test(here)) return [path.join(path.dirname(here), 'daemon-standalone.ts')]
  const bundle = (dir: string) => path.join(dir, 'daemon-runtime', 'daemon-standalone.js')
  // A built server's code sits in dist/ (dist/cli.js) or a folder below it (dist/<dir>/x.js).
  const dir = path.dirname(here)
  return [...new Set([binariesDir, path.join(dir, 'daemon-binaries'), path.join(dir, '..', 'daemon-binaries')].map(bundle))]
}

/**
 * The runtime's module, and the script that runs the same daemon as a program (its `walnut` PATH
 * shim and plugin jobs run `<execPath> <script> walnut ...`, as under a daemon program): the file
 * loaded, or the compiled file's own entry (argv[1], which the daemon reads as the binary itself).
 */
async function loadRuntimeModule(): Promise<{ module: RuntimeModule; script: string }> {
  if (provided) return { module: await provided(), script: process.argv[1] ?? '' }
  const candidates = daemonRuntimeCandidates(import.meta.url, DAEMON_BINARIES_DIR)
  const found = candidates.find((file) => fs.existsSync(file))
  if (!found) throw new Error(`no process manager runtime to run in process (looked at ${candidates.join(', ')}); build it with \`bun run build:daemon\``)
  return { module: await import(pathToFileURL(found).href) as RuntimeModule, script: found }
}

/**
 * The runtime's module, loaded and evaluated ahead of its start: a new version started beside the running one
 * (web/handover/) does all that needs no ownership before it asks that one to let go. A failure is the start's to say.
 */
export async function preloadRuntimeModule(): Promise<void> {
  await loadRuntimeModule().catch(() => {})
}

/** Whether the server this runtime runs in can hand over to a new version (its door is open, web/handover/server-glue.ts). */
let swapDoorOpen: () => boolean = () => false
export function setSwapDoor(open: () => boolean): void { swapDoorOpen = open }

/** The running service's runtime, asked to let go for a new version (DaemonRuntime.prepareSwap). */
export async function prepareServiceSwap(o: { busyMs: number; wanted(): boolean }): Promise<PreparedSwap> {
  const service = running(main)
  const runtime = service?.service ? service.runtime : null
  if (!runtime?.prepareSwap) return { refused: 'the process manager inside this server cannot hand over now' }
  return runtime.prepareSwap(o)
}

/**
 * What runs this build's fold prewarm (fold-prewarm.ts) before the runtime starts in process: the
 * compiled file itself, or the runtime script; its version keys the prewarm's lock.
 */
export function inProcessRuntimeTarget(): { binaryPath: string; version: string } {
  if (provided) return { binaryPath: process.execPath, version: `compiled:${process.execPath}` }
  const candidates = daemonRuntimeCandidates(import.meta.url, DAEMON_BINARIES_DIR)
  const found = candidates.find((file) => fs.existsSync(file)) ?? candidates[0]!
  let version = `script:${found}`
  try { version = fs.readFileSync(`${found}.version`, 'utf8').trim() || version } catch { /* source: no version file */ }
  return { binaryPath: found, version }
}

/**
 * The PATH the runtime will run with, asked now: the account's login shell's (host-runtime-core.ts
 * computeDaemonPathAsync, the answer computeDaemonPath gives). The runtime used to ask while it was
 * created, with a synchronous child, and the shell's start files held this server's loop 85 to
 * 126 ms at each start on the Mac (2026-12-15). Asked here it runs off this thread (the server's
 * spawn pool) while the runtime's module loads, under the umask the runtime gives its own children
 * (daemon-standalone.ts CHILD_UMASK: this start passes none of its own). Never rejects; null: not
 * answered (the pool did not start the shell); the runtime then asks its login shell itself, the
 * old way.
 *
 * Asked here and not by the runtime through its own spawn pool once it is loaded: that ask starts
 * only after the module's load, and the start then takes that much longer. Measured with the
 * compiled start probe, 30 alternated pairs at load 95 to 134, 305 trigger state files and a login
 * shell of 100 ms: the start's total 652.5 ms asked here against 777.5 ms asked by the runtime
 * (median of the paired differences 108 ms, the runtime's ask slower in 20 pairs of 30); the
 * longest turn of the loop the same (211.1 against 198.9 ms, slower in 15 of 30).
 * The price: the PATH is put together by this build's host-runtime-core.ts, and the runtime may be
 * another build's (loadRuntimeModule: the runtime dir holds whatever the last deploy published).
 * A fix to how the PATH is asked or assembled reaches a runtime inside a server only with that
 * server's build. The compiled file runs one build for both.
 */
function askBootPath(env: NodeJS.ProcessEnv): NonNullable<DaemonRuntimeOptions['bootPath']> {
  try {
    const host = createHostRuntime({
      fs, env, platform: process.platform, arch: process.arch,
      spawn: (file, args, options) =>
        (spawn as unknown as (...a: unknown[]) => unknown)('/bin/sh', ['-c', 'umask 077 && exec "$0" "$@"', file, ...args], options),
    })
    return host.computeDaemonPathAsync().catch(() => null)
  } catch { return Promise.resolve(null) }
}

interface Held { runtime: DaemonRuntime; dir: string; ended: boolean; service: boolean; port: number | null; exitFlushes: Array<() => void> }

/**
 * The exit flushes of the runtimes this process runs (daemon-runtime-types.ts onExitFlush: the
 * queued log lines, the trigger files, a Walnut's copies), written synchronously when the server's
 * process ends while one runs. A crash (uncaughtException, a rejection at boot) ends it through
 * process.exit, which runs the 'exit' listener; a signal before the server's own handler is armed
 * ends it by the signal, which runs none, so that path calls flushInProcessDaemonSync itself
 * (web/server.ts fatalSignal). An error line of a runtime inside a server is queued like any
 * other line (log-appender-core.ts urgentSync): without this a crash right after it lost it.
 * Dropped once its runtime stopped (or ended itself): a stopped runtime writes nothing.
 */
const exitFlushes = new Set<() => void>()
function runExitFlushes(): void {
  for (const flush of [...exitFlushes]) { try { flush() } catch { /* exiting */ } }
}
function addExitFlush(entry: Held, flush: () => void): void {
  if (!exitFlushes.size) process.on('exit', runExitFlushes)
  exitFlushes.add(flush)
  entry.exitFlushes.push(flush)
}
function dropExitFlushes(entry: Held): void {
  for (const flush of entry.exitFlushes.splice(0)) exitFlushes.delete(flush)
  if (!exitFlushes.size) process.off('exit', runExitFlushes)
}
/** The exit paths that run no 'exit' listener (a fatal signal re-raised): the runtime's queued writes, now. */
export function flushInProcessDaemonSync(): void { runExitFlushes() }
/** Where one runtime of this process sits: the running one, and its start while that runs. */
interface Seat { held: Held | null; starting: Promise<InProcessStart> | null; startingDir: string | null }
const main: Seat = { held: null, starting: null, startingDir: null }
/** The runtimes run beside the main one, by dir. */
const besides = new Map<string, Seat>()
/** The main seat, or the one of the runtime run beside it on `beside`. */
function seatOf(beside?: string): Seat {
  if (beside === undefined) return main
  let seat = besides.get(beside)
  if (!seat) besides.set(beside, seat = { held: null, starting: null, startingDir: null })
  return seat
}
const running = (seat: Seat): Held | null => (seat.held && !seat.held.ended ? seat.held : null)
/** Set by the server's own stop (stopServer): no runtime starts in this process until it boots again. */
let closedForGood = false

/** A start asked for while the server stops: it never runs (and never falls back to a daemon program). */
export class InProcessDaemonClosedError extends Error {
  constructor() { super('the server is stopping: its process manager does not start now'); this.name = 'InProcessDaemonClosedError' }
}

/** startServer: the in-process daemon may start again (a server restarted in the same process, tests). */
export function reopenInProcessDaemon(): void { closedForGood = false }

export type InProcessStart = { kind: 'started'; dir: string } | { kind: 'existing'; port: string }

/**
 * Start the in-process runtime for `dir` with `env` (the env a daemon program would get,
 * LocalDaemon.buildSpawnEnv). `existing`: another daemon still serves the dir (its instance lock),
 * and nothing was started.
 *
 * `service`: this process is a host's one Walnut service (src/binary/service-entry.ts), the
 * follower of `home`. The runtime runs as the launcher's service (mode 'service', its state dir,
 * daemon.pid naming this process, hello `serves: 'walnut-serve'`) and never starts a follower child
 * for `home`: this server is that follower. When it ends itself (`service.update`, `service.handover`
 * from `walnut daemon update`, a follower spec the leader changed) the whole service ends, as a daemon
 * program would: SIGTERM to this process, whose handler stops the server (and writes the launcher's
 * leaving mark) before it exits.
 *
 * `beside`: a second runtime for another Walnut's sessions, next to the main one, never on its dir.
 */
export function startInProcessDaemon(opts: { dir: string; env: NodeJS.ProcessEnv; service?: { home: string; leads?: string }; beside?: boolean }): Promise<InProcessStart> {
  // A trial start runs no session runtime and takes no daemon dir's lock (daemon-dial-gate.ts): every
  // in-process start passes here (ensureInProcessDaemon, LocalDaemon.holdInProcess, the standby's hold).
  const refused = trialDialRefusal('__local__')
  if (refused) return Promise.reject(refused)
  if (closedForGood) return Promise.reject(new InProcessDaemonClosedError())
  const seat = seatOf(opts.beside ? opts.dir : undefined)
  // One dir, one runtime: never the main one's dir beside it, nor the other way round.
  const taken = opts.beside ? [main] : [...besides.values()]
  if (taken.some((other) => (running(other)?.dir ?? other.startingDir) === opts.dir)) {
    return Promise.reject(new Error(`another process manager inside this server already serves ${opts.dir}`))
  }
  const now = running(seat)
  if (now) {
    if (now.dir !== opts.dir) return Promise.reject(new Error(`the process manager inside this server already serves ${now.dir}`))
    return Promise.resolve({ kind: 'started', dir: now.dir })
  }
  // One start at a time, for one dir: a second caller for another dir is refused, never handed this one.
  if (seat.starting && seat.startingDir !== opts.dir) return Promise.reject(new Error(`the process manager inside this server is starting for ${seat.startingDir}`))
  if (!seat.starting) seat.startingDir = opts.dir
  seat.starting ??= (async (): Promise<InProcessStart> => {
    // The login shell is asked while the runtime's module loads (askBootPath).
    // A host's service starts with the PATH its last start got, the shell asked beside it (boot-path-memory.ts).
    const stateDir = opts.service ? opts.env.WALNUT_DAEMON_STATE_DIR : undefined
    const bootPath = askBootPath(opts.env)
    const startPath: BootPath = stateDir ? bootPathOf(stateDir, () => bootPath) : { now: bootPath }
    const { module: { createDaemonRuntime }, script } = await loadRuntimeModule()
    const service = opts.service
    const entry: Held = { runtime: null as unknown as DaemonRuntime, dir: opts.dir, ended: false, service: !!service, port: null, exitFlushes: [] }
    const launcherFacts = service ? (await import('../web/serve-launcher-beat.js')).serveLauncherFacts : undefined
    // A runtime whose building throws after it registered exit flushes (its module body runs them) leaves none behind.
    try { entry.runtime = await createDaemonRuntime({
      env: opts.env,
      mode: service ? 'service' : 'start',
      ...(service ? { pidFile: true, serves: 'walnut-serve' as const, selfHome: service.home, launcherFacts, ...await ownFileBuild() } : {}),
      ...(service ? { handsOver: () => swapDoorOpen() } : {}),
      ...(service?.leads ? { leadsWalnut: service.leads } : {}),
      listen: false,
      ...(opts.beside ? { beside: true } : {}),
      bootPath: startPath.now,
      ...(startPath.later ? { bootPathLater: startPath.later } : {}),
      // Its lock banner names this server's data dir: a second server's refusal says which one runs (AnotherServiceError).
      serverHome: WALNUT_HOME,
      fromSession: startedInSession(process.env),
      // The door stays open for everyone this server does not call directly (walnut-net, a
      // host's follower server, hub forwards, a leader's tunnel): turning the experiment on
      // takes none of them away. No daemon.pid: this pid is the server's, never a daemon's to signal.
      door: true,
      netSurvivesRestart: await netSurvivesRestartWanted(),
      program: { script },
      onExitFlush: (flush) => addExitFlush(entry, flush),
      noteDiskWrite,
      noteDiskAppend,
      // The last resort's floor: a checkout that is parked gives back more than it keeps, at once.
      roomToPack: async (ask) => {
        const { reserveForRepack } = await import('../integrations/git-repack-room.js')
        const room = await reserveForRepack({ ...ask, lastResort: true })
        return room.ok ? { ok: true, release: room.reservation.release } : room
      },
      // The runtime ended itself (another daemon took its dir, a stop it was asked for): the
      // server stays up; its next dial starts it again or finds the daemon that took the dir.
      exit: (code) => {
        entry.ended = true
        dropExitFlushes(entry)
        if (seat.held === entry) seat.held = null
        log.session.warn('in-process daemon ended itself', { dir: opts.dir, code, ...(service ? { service: true } : {}) })
        if (service) { decideLauncherEnd(); process.kill(process.pid, 'SIGTERM') }
      },
    }) } catch (err) { dropExitFlushes(entry); throw err }
    let started: Awaited<ReturnType<DaemonRuntime['start']>>
    try { started = await entry.runtime.start() } catch (err) {
      // What start() got that far (the dir's lock, its listeners, its clocks) is given back.
      await entry.runtime.stop().catch(() => {})
      dropExitFlushes(entry)
      throw err
    }
    if (started.kind === 'existing') {
      await entry.runtime.stop().catch(() => {})
      dropExitFlushes(entry)
      return { kind: 'existing', port: started.port }
    }
    entry.port = started.port || null
    seat.held = entry
    log.session.info('in-process daemon started', { dir: opts.dir, version: entry.runtime.version, ...(service ? { service: true, port: entry.port } : {}), ...(opts.beside ? { beside: true, port: entry.port } : {}) })
    return { kind: 'started', dir: opts.dir }
  })().finally(() => { seat.starting = null; seat.startingDir = null })
  return seat.starting
}

/**
 * The build of the walnut file this service process runs (wire.ts buildIdOf), for its hello's
 * `fileBuild`: its leader compares it with its own (one-service-file-build.ts). None for a run that
 * names no commit (from source).
 */
async function ownFileBuild(): Promise<{ fileBuild?: string }> {
  const [{ getBuildInfo }, { buildIdOf }] = await Promise.all([import('../lib/build-info.js'), import('../core/companion-build/wire.js')])
  const info = getBuildInfo()
  return info.commit ? { fileBuild: buildIdOf(info) } : {}
}

/** The running in-process runtime's connect, or null when none runs. */
export function inProcessDaemonConnect(): InProcessConnect | null {
  // A trial start speaks to no daemon, one already running in its own process included (daemon-dial-gate.ts):
  // it throws the trial's refusal (trial_dials_no_host, a no-link failure), so a dial reads why, not "not running".
  assertNoTrialDial('__local__')
  const runtime = running(main)?.runtime
  if (!runtime) return null
  return (onFrame, onClose) => runtime.connect(onFrame, onClose)
}

/** The main runtime runs in this process, or the one run beside it on `beside`. */
export function inProcessDaemonRunning(beside?: string): boolean { return !!running(seatOf(beside)) }

/**
 * The runtime this process holds while it runs, or null: a host's one Walnut service takes the
 * follower seat from it (replica/front.ts), which asks again until the runtime has started.
 */
export function inProcessDaemonRuntime(): DaemonRuntime | null { return running(main)?.runtime ?? null }
// The runtimes share this heap: what they hold goes on the memory ledger (in-process-daemon-memory.ts).
registerInProcessDaemonMemory(() => sumDaemonMemory([main, ...besides.values()].map((seat) => running(seat)?.runtime.memory?.() ?? null)))

/**
 * The launcher's readiness check for the runtime (service-launcher-beat.ts daemonServesCheck), asked
 * of the runtime itself through a client of its own: hello as this very runtime, then status.
 * null when it answers right, else why not.
 */
export async function inProcessDaemonServesCheck(): Promise<string | null> {
  const entry = running(main)
  if (!entry) return 'the process manager inside this server is not running'
  const { askOwnPort, daemonServesCheck } = await import('./service-launcher-beat.js')
  // A host's one service is reached by its leaders through the door: ready only once that answers.
  if (entry.service) {
    if (!entry.port) return 'the service\'s door is not listening'
    const { WebSocket } = await import('#ws')
    const ask = askOwnPort(entry.port, WebSocket as unknown as Parameters<typeof askOwnPort>[1])
    return daemonServesCheck(ask, { instanceId: entry.runtime.instanceId, version: entry.runtime.version })
  }
  const client = entry.runtime.connect(() => {})
  try {
    return await daemonServesCheck((cmd) => client.request(String(cmd.cmd), cmd), { instanceId: entry.runtime.instanceId, version: entry.runtime.version })
  } finally { client.close() }
}

/**
 * Stop it the way a daemon program stops on SIGTERM: drain, save the registry, release the dir's
 * lock; an isolated dir's agents are ended, the production dir's keep running for the next start.
 * Returns the exit code a program would use (null when none ran). `beside`: only the runtime run
 * beside the main one on that dir. The server's own stop (`forGood`) stops every runtime of this
 * process, side by side, each within the budget; the code is the main one's.
 */
export async function stopInProcessDaemon(reason: string, budgetMs?: number, opts: { forGood?: boolean; beside?: string } = {}): Promise<number | null> {
  if (!opts.forGood) return stopSeat(seatOf(opts.beside), reason, budgetMs)
  // The server's own stop: a request still served meanwhile (its ensureRunning) starts no new runtime.
  closedForGood = true
  const others = [...besides.values()].map((seat) => stopSeat(seat, reason, budgetMs).catch((err: unknown) => {
    log.session.warn('in-process daemon stop failed', { beside: true, error: err instanceof Error ? err.message : String(err) })
  }))
  try { return await stopSeat(main, reason, budgetMs) } finally { await Promise.all(others) }
}

async function stopSeat(seat: Seat, reason: string, budgetMs?: number): Promise<number | null> {
  if (seat.starting) await seat.starting.catch(() => {})
  const entry = running(seat)
  if (!entry) return null
  seat.held = null
  entry.ended = true
  log.session.info('in-process daemon stopping', { dir: entry.dir, reason })
  // Its own log says the same reason (daemon-command-drain.ts STOP_LINE).
  const stopping = entry.runtime.stop(reason)
  // Its exit flushes stay while the stop runs (a crash meanwhile still writes its last lines), and go once it ended.
  void stopping.then(() => dropExitFlushes(entry), () => dropExitFlushes(entry))
  if (budgetMs !== undefined) {
    // The server's own exit will not wait past its bail: what a stop saves last (the registry, the
    // fold checkpoints) is saved now when the drain is still running at the budget.
    let timer: ReturnType<typeof setTimeout> | undefined
    const late = await Promise.race([stopping.then(() => false), new Promise<true>((r) => { timer = setTimeout(() => r(true), budgetMs) })])
    clearTimeout(timer)
    if (late) {
      log.session.warn('in-process daemon stop ran past its budget; its registry and checkpoints are saved now', { dir: entry.dir, budgetMs })
      entry.runtime.saveNow()
      return null
    }
  }
  const code = await stopping
  log.session.info('in-process daemon stopped', { dir: entry.dir, code })
  return code
}

export type InProcessVerdict = { kind: 'in-process'; url: string } | { kind: 'declined'; why: string }

/** The other Walnut server that runs a daemon dir in its own process: its pid, and its data dir and port when it says them. */
export interface OtherService {
  pid: number
  /** Its data dir (its lock banner; an older server's says none). */
  home?: string
  /** Its web port (the server lock in that data dir, when it names the same pid). */
  port?: number
  /** It is a host's one Walnut service, run by the service launcher. */
  service?: true
}

/**
 * One server per daemon dir: another Walnut server already runs the session daemon of this dir in
 * its own process (its lock banner says inProcess). This one refuses, and never stops it the way it
 * stops a daemon program (its door answers on daemon.port, as a program's does). The message says
 * which server runs (pid, port, data dir) and the three ways on.
 */
export class AnotherServiceError extends Error {
  readonly pid: number
  constructor(readonly dir: string, readonly other: OtherService) {
    const facts = [`pid ${other.pid}`, ...(other.port ? [`port ${other.port}`] : []), ...(other.home ? [`data dir ${other.home}`] : [])].join(', ')
    super(`Another Walnut ${other.service ? 'service' : 'server'} (${facts}) already runs the sessions of ${dir} in its own process: `
      + 'only one Walnut server at a time runs the sessions of a dir. '
      + `Use that one${other.port ? ` (http://localhost:${other.port})` : ''}, stop it first, `
      + 'or start this one with a data dir and a Walnut server dir of its own (OPEN_WALNUT_HOME and WALNUT_DAEMON_DIR, as a test or sandbox server does).')
    this.name = 'AnotherServiceError'
    this.pid = other.pid
  }
}

/** The holder's data dir is known and is not ours (paths compared resolved): a refusal that stays while it lives. */
export function anotherHome(otherHome: string | null | undefined, ownHome: string): boolean {
  return !!otherHome && path.resolve(otherHome) !== path.resolve(ownHome)
}

/** The other server that holds `dir` in its own process, or null (none, a daemon program, or this process). */
export async function anotherServiceHolds(dir: string, read: (o: { runtimeDir: string; uid: number }) => Promise<DaemonLockOwnerInfo | null> = readDaemonInstanceOwner): Promise<OtherService | null> {
  const owner = await read({ runtimeDir: dir, uid: os.userInfo().uid }).catch(() => null)
  if (!owner?.inProcess || owner.pid === process.pid) return null
  const other: OtherService = { pid: owner.pid, ...(owner.service ? { service: true as const } : {}) }
  if (owner.home) {
    other.home = owner.home
    const { readInstanceLockAt } = await import('../core/instance-lock.js')
    const lock = readInstanceLockAt(owner.home)
    if (lock?.pid === owner.pid && Number.isInteger(lock.port) && lock.port! > 0) other.port = lock.port!
  }
  return other
}

/**
 * LocalDaemon's way to its daemon in process: a daemon program that still serves the dir is
 * stopped first (stopProgram, which refuses one a service manager runs), then the runtime starts.
 * `declined`: the dir stays with the daemon that serves it, and the caller dials that one.
 */
export async function ensureInProcessDaemon(deps: {
  dir: string
  readPort: () => number | null
  alive: (port: number) => Promise<boolean>
  stopProgram: () => Promise<void>
  env: () => Promise<NodeJS.ProcessEnv>
  /** Who holds the dir's lock (anotherServiceHolds): tests hand their own. */
  otherService?: () => Promise<OtherService | null>
  /** This process is a host's one Walnut service, the follower of `home` (startInProcessDaemon). */
  service?: { home: string; leads?: string }
  /** A second runtime beside the main one (startInProcessDaemon): its url is its door's, which its callers dial. */
  beside?: boolean
  /**
   * Folds the registry's streams in a child process first (fold-prewarm.ts), so the start adopts
   * from fresh checkpoints: in process its re-fold holds the server's thread (A3b measure: about
   * 10 ms per MB not yet folded, 16 s for 30 sessions of 50 MB). A failure is logged, never fatal;
   * so is what it did (foldPrewarmLogLine), with the registry it was for.
   */
  prewarm?: () => Promise<FoldPrewarmReport>
}): Promise<InProcessVerdict> {
  // Before the answer for a runtime already running: a trial is handed no in-process daemon (daemon-dial-gate.ts).
  assertNoTrialDial('__local__')
  const seat = seatOf(deps.beside ? deps.dir : undefined)
  const urlNow = (): string => (deps.beside ? `ws://localhost:${running(seat)?.port ?? 0}` : IN_PROCESS_DAEMON_URL)
  if (running(seat)) return { kind: 'in-process', url: urlNow() }
  if (closedForGood) throw new InProcessDaemonClosedError()
  const other = await (deps.otherService ?? (() => anotherServiceHolds(deps.dir)))()
  if (other) throw new AnotherServiceError(deps.dir, other)
  const port = deps.readPort()
  if (port && await deps.alive(port)) {
    try {
      log.session.info('in-process daemon: stopping the daemon program that serves this dir first', { dir: deps.dir, port })
      await deps.stopProgram()
    } catch (err) {
      return { kind: 'declined', why: err instanceof Error ? err.message : String(err) }
    }
  }
  if (deps.prewarm) {
    const t0 = Date.now()
    await deps.prewarm().then(
      (report) => {
        try {
          const line = foldPrewarmLogLine(report)
          log.session[line.level](`in-process daemon: ${line.msg}`, { dir: deps.dir, ...line.data, ms: Date.now() - t0 })
        } catch { /* a log line never stops the start */ }
      },
      (err: unknown) => log.session.warn('in-process daemon: fold prewarm failed; adopting without it', { dir: deps.dir, error: err instanceof Error ? err.message : String(err) }),
    )
  }
  let started: InProcessStart
  try {
    started = await startInProcessDaemon({ dir: deps.dir, env: await deps.env(), ...(deps.service ? { service: deps.service } : {}), ...(deps.beside ? { beside: true } : {}) })
  } catch (err) {
    // While the server stops nothing starts, a daemon program in its place neither.
    if (err instanceof InProcessDaemonClosedError) throw err
    return { kind: 'declined', why: err instanceof Error ? err.message : String(err) }
  }
  if (started.kind === 'existing') return { kind: 'declined', why: `another Walnut server holds the dir (port ${started.port || 'none'})` }
  return { kind: 'in-process', url: urlNow() }
}
