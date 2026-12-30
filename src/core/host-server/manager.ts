/**
 * The Mac's side of the host servers (docs/plan/walnut-servers-everywhere.md,
 * "A server on a host"). Primary only.
 *
 * For each host whose settings turn it on (`hosts.<key>.server.enabled`, or the default:
 * follower-default.ts), on every connect to that host's daemon (after `leader.configure`, so
 * the daemon knows which Walnut speaks) and after a settings change:
 *
 *   0. a host on only by default, with no follower of this Walnut yet, is looked at first
 *      (eligibility.ts): a build that runs there, enough memory, room on its disk. One that
 *      lacks one stays without a follower, its view says why (`not-eligible`), and memory or
 *      disk is looked at again later (try-later.ts)
 *
 *   1. this Mac's build installed there as the compiled walnut file for the
 *      host's system (host-target.ts probes it, host-file.ts builds or
 *      downloads the file here, install.ts installs it): the host needs nothing
 *      installed, no Node, no npm, no compiler, no network
 *   2. its port (kept in the data dir, so the tunnel's target stays put), asked
 *      of the installed file itself
 *   3. this Mac's tunnel port held open: the door the host server's streams
 *      come in by (the daemon passes them from its link to ours)
 *   4. `server.configure` on the daemon (`<app>/walnut host-server`, or
 *      `web --replica`), with the server's tunnel in its settings; the daemon
 *      keeps it running
 *   5. its first report, through the daemon (`server.status`); only then are the
 *      older builds on the host removed (pruneScript), and the program is kept
 *      in the state file as the one that works
 *
 * A newer build of this Mac does not go to a host whose working program reports
 * now until it has served here for a quiet window, at most a cap after the host
 * fell behind (update-hold.ts says when it goes at once); the 30 s report poll
 * sends it when the window passes.
 *
 * A new build that misses its first report is not left in place of one that
 * worked: the program that last reported is configured again, the new build is
 * marked refused (the state file), and no connect tries it again until Retry.
 * An install that failed on the host is not sent again either until Retry.
 *
 * Which program: a daemon with `replica-host-v1` runs the full server program as a
 * follower (`web --replica`, docs/plan/walnut-replica-servers-impl.md WP2, the
 * default since D13), with the plain host server as the daemon's own crash-loop
 * `fallback`; `hosts.<key>.server_program: 'host-server'` (the rollback) and an
 * older daemon run `host-server` as before.
 *
 * There is no other connection: the host server links to its daemon only, and
 * everything between it and this Mac is a stream on the two links
 * (docs/plan/walnut-servers-everywhere.md, "One kind of link"). Then every 30 s
 * while connected: the server's last report. Turning it off removes the spec
 * (the daemon stops the server), the door hold and the copy target.
 */

import { followerPortTaken } from './follower-port.js'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { log } from '../../logging/index.js'
import { linkFailureFields, linkFailureKind, linkWasSilent, markLinkFailure, markLinkSilent } from '../../providers/link-failure.js'
import { isSshTransportFailure, RemoteCommandError } from '../../providers/remote-sh.js'
import { UploadTransferError } from '../../providers/ssh-upload-route.js'
import { interruptedByShutdown } from '../server-stopping.js'
import { execNeedsBunBeBun } from '../../lib/runtime.js'
import type { HostServerStatus } from '../../providers/host-server-core.js'
import { getExposeProvider } from '../expose/registry.js'
import type { ExposeProviderDefinition } from '../expose/types.js'
import { parseHostTarget, targetProbeScript, type HostTarget } from './host-target.js'
import { NoHostFile } from './host-file.js'
import { reportNamesBuild, validBuildId } from '../companion-build/wire.js'
import {
  checkHostRoot, fileInstallScript, freePortsScript, HOST_ROOT, installCannotRun, launchScript, legacyDataOwnerScript, parseFreePorts, parseInstallState, pruneScript, stateScript,
  walnutDirs, walnutDirsOf, walnutDirsScript,
} from './install.js'
import { DEFAULT_UPDATE_MAX_BEHIND_MS, DEFAULT_UPDATE_QUIET_MS, heldNotice, updateHold } from './update-hold.js'
import { SEND_WITHDRAWN } from '../replication/send-withdrawn.js'
import { requestOver } from './request-over.js'
import { hostProgramRun, hostServerEnvOf, runsPluginBackends, withMachineWitnessDoor, withPluginBackends } from './replica-run.js'
import { FOLLOWER_FLOORS, judgeFollowerRoom, roomProbeScript, type FollowerGateReason } from './eligibility.js'
import { createTryLater, inWords, type TryLaterKind } from './try-later.js'
import { FOLLOWER_GATEWAY_CAPABILITY } from '../../providers/follower-gateway-core.js'
import { pluginsKeepingTasks } from '../plugins/plugin-task-visibility.js'
import { servesThisWalnut, type FollowerFact } from '../../providers/one-service-mode.js'
import { copylessGate, copylessUnfit, copylessWanted, noteCopyless, programIsCopyless, withCopies } from './copyless.js'
import { switchHold, switchLookUnsure, switchRuns, switchWordsFor, type SwitchProgramLook } from './switch-held.js'

export type {
  HostServerHost, HostServerSettings, HostServerPhase, HostServerView, HostCopyTarget, ManagerDeps,
} from './manager-types.js'
import type {
  HostServerHost, HostServerSettings, HostServerPhase, HostServerView, HostCopyTarget, ManagerDeps, WorkingProgram, HostRecord, HostProgram,
} from './manager-types.js'
import { HOST_SERVER_POLL_MS, HOST_SERVER_REPORT_MS, YOUNG_SERVER_MS } from './manager-types.js'
import { configureKeepsProcess, keepsRunningUnanswered, linkFault, linkGone, unansweredMessage, type Unanswered } from './status-unanswered.js'
import { HOST_SERVICE_PORT_BASE, HOST_SERVICE_PORT_SPAN } from './service-ports.js'
import { clause } from '../../utils/format.js'

/** Unpack, check and try the file once: seconds, minutes on a slow disk. */
const INSTALL_TIMEOUT_MS = 5 * 60_000
/** How long an install waits for a link that dropped to come back. */
const LINK_BACK_MS = 60_000
/** How long the link gets to answer one ping after an SSH step failed on a host still counted as connected. */
const LINK_ASK_MS = 10_000
/** Leads the view while the link is down and an upload or install still goes on. */
const DROPPED_LINE = 'The link to the host dropped for a moment; the build keeps going over its own connection.'
const FIRST_REPORT_MS = 60_000
/** Setups on one connection of a host's link that may meet a quiet link before Walnut Health hears of the next (2026-12-16: two at most per connection on a hotspot). */
export const QUIET_SETUPS_PER_LINK = 2
/** A report older than this says the server is not answering its daemon. */
const REPORT_STALE_MS = 20_000
/** The view of a host row that is the machine leading this Walnut (its daemon refused a follower of it, or its hello's machine id is this one's). */
const LEADS_HERE = 'No Walnut server runs on this host: it is the machine that leads this Walnut, which runs Walnut already.'

/** A file this server cannot make for the host waits for Retry or a newer build; any other failure of getting it is tried again later. */
function noFileYet(err: unknown): never {
  if (err instanceof NoHostFile) throw new UntilRetry(err.message, true)
  throw err
}

/** This server began to stop during a reconcile (ManagerDeps.frozen): it ends without a word. */
class StoppingHere extends Error {}

/**
 * A setup step that would fail the same way again, so it waits for Retry (or a newer build):
 * an install that failed on the host, a system no build is made for, a build this computer has
 * no file for. `noBuild`: there is no file that runs on that host (this server has none for its
 * system, or its proof boot failed there), not a passing problem.
 */
class UntilRetry extends Error {
  /** `proofBoot`: the file's own check failed on the host (a full disk or an out of memory end may pass). */
  constructor(message: string, readonly noBuild: boolean, readonly proofBoot = false) { super(message) }
}

/**
 * An SSH step (a script, an upload) that never got through to the host or back: work asked of the
 * host only, so with the link down too it failed with the link, not for the server. With the link up it
 * stays the setup's own failure, and is tried again.
 */
function onlyAskedHost(err: unknown): boolean {
  return isSshTransportFailure(err) || (err instanceof RemoteCommandError && err.timedOut) || err instanceof UploadTransferError
}

export function createHostServerManager(deps: ManagerDeps) {
  const views = new Map<string, HostServerView>()
  /** Hosts whose current reconcile's first look found the server running (stepPatch). */
  const firstLookRan = new Set<string>()
  /** Each host's reconcile pass, counted (the passes of one reconcile run share its promise). */
  const passes = new Map<string, number>()
  /** Hosts whose current pass waits for its settings now, and nothing else (lookEarly). */
  const awaitingSettings = new Set<string>()
  /** A connect's first look waits for the running pass to reach its settings wait (lookEarly). */
  const earlyWanted = new Map<string, HostServerHost>()
  /** The pass a connect's early first look ran during: it counts for the pass after it (lookEarly). */
  const lookedEarly = new Map<string, number>()
  const hosts = new Map<string, HostServerHost>()
  const running = new Map<string, Promise<void>>()
  const rerun = new Set<string>()
  const retries = new Set<string>()
  /** Reconciles that are more than a config change somewhere (a connect, a timer, a settings write, Retry). */
  const hard = new Set<string>()
  /** The settings each host's last reconcile read, so a config change elsewhere does not redo a setup that waits. */
  const lastSettings = new Map<string, string>()
  /** A host row that is another name of a daemon kept under another name: that keeper (followerFact reads its follower). */
  const keeperOf = new Map<string, string>()
  /** The host's setup failed in this pass: why, and whether it tries again by itself (Walnut Health is told once per pass). */
  const failedNow = new Map<string, { message: string; triesAgain: boolean; unanswered?: Unanswered; linkSilent?: boolean }>()
  /** Hosts whose last first-report wait ran out with its status reads unanswered: the link's failure, not the new process's (true: on a quiet link). */
  const missedSlowLink = new Map<string, boolean>()
  /** A first-report wait that ran out, as the error a reconcile throws (tagged no-answer when its reads got none, and quiet when the link heard nothing). */
  const missError = (hostKey: string, missed: string): Error => {
    const quiet = missedSlowLink.get(hostKey)
    if (quiet === undefined) return new Error(missed)
    missedSlowLink.delete(hostKey)
    const err = markLinkFailure(new Error(missed), 'no-answer')
    return quiet ? markLinkSilent(err) : err
  }
  /** Hosts whose latest status read got no answer while the link heard nothing at all (link-failure.ts markLinkSilent). */
  const statusQuiet = new Set<string>()
  /**
   * Setups that met a quiet link, per host, on the connection they met it on. A quiet link is the
   * link's own check to judge, but a host whose server freezes for less than that check's bound
   * (three missed pongs) would read quiet on every try and never drop: past this many on one
   * connection, Walnut Health hears of it again.
   */
  const quietSetups = new Map<string, { epoch: number | undefined; n: number }>()
  /** A setup that runs again by itself, later and later (try-later.ts: a refused login, a failed start, a gate). */
  const tryLater = createTryLater({
    ...(deps.tryLaterMs ? { schedules: deps.tryLaterMs } : {}),
    now: deps.now,
    // A failed proof boot is tried again as Retry does: the install is sent again.
    run: (hostKey, kind) => { if (hosts.get(hostKey)?.connected) void reconcile(hostKey, kind === 'proof' ? { retry: true } : {}) },
  })
  const wantsCopyless = deps.copylessWanted ?? copylessWanted
  const serviceRefused = deps.oneServiceRefused
    ?? (async (hostKey: string) => (await import('../../providers/service-launcher-flag.js')).oneServiceRefused(hostKey).catch(() => true))
  /** The view's sentence for a setup that runs again later, and when (none past the end of a ladder that stops). */
  function retryingLater(hostKey: string, kind: TryLaterKind, message: string, o: { stopAtEnd?: boolean } = {}): { message: string; at: number | undefined } {
    const next = tryLater.later(hostKey, kind, o)
    const end = /[.!?]$/.test(message) ? '' : '.'
    if (!next) return { message: `${message}${end} Walnut stopped trying by itself: a newer build, a reconnect or Retry tries again.`, at: undefined }
    return { message: `${message}${end} Walnut ${kind === 'gate' || kind === 'proof' ? 'looks' : 'tries'} again in ${inWords(next.ms)}.`, at: next.at }
  }
  const polls = new Map<string, ReturnType<typeof setInterval>>()
  /** The next look at a server still filling its report in (followYoung), how many such looks are left, and the start they count for. */
  const youngLooks = new Map<string, { timer: ReturnType<typeof setTimeout> | null; left: number; startedAt: number }>()
  /** When each host's daemon last answered a status read of its server (status-unanswered.ts). */
  const statusAnsweredAt = new Map<string, number>()
  /** When a status read of each host last got no answer at all (its deadline passed on a link still up). */
  const statusUnansweredAt = new Map<string, number>()
  /** What answered before a configure says nothing of the process it may have started: only its
   *  reply naming the very process that reported counts as an answer (status-unanswered.ts). */
  function noteConfigureAnswer(hostKey: string, replyStatus: unknown): void {
    if (configureKeepsProcess(view(hostKey), replyStatus)) statusAnsweredAt.set(hostKey, deps.now())
    else statusAnsweredAt.delete(hostKey)
  }
  /** Per host set up: the copy target, the spec last sent (for a tunnel retry), the server pid the target last heard of. */
  const links = new Map<string, { target?: HostCopyTarget; spec?: Record<string, unknown>; ranAs?: number }>()
  /** Bumped by "retry the tunnel": the server retries when it sees it change. */
  const exposeRetries = new Map<string, number>()
  /** The program each host's daemon was told to run. */
  const asked = new Map<string, 'replica' | 'host-server'>()
  /**
   * The program last configured per host (WP12: the walnut MCP mount of a session
   * there). Kept across a disconnect, unlike `links`: the drain that adopts a host's away ask
   * runs on the reconnect, before this host's reconcile has configured it again.
   */
  const configured = new Map<string, { command: string; args: string[] }>()
  /**
   * Per host, the plugin backends the spec its daemon last took named (both lists), when it answered, and as of when the
   * settings it was built from were read (this server's clock): what a
   * handover counts a drop as delivered by (plugins/backend-handover-gate.ts `delivered`). Only a configure the daemon
   * answered sets it: a reconcile of a host that is not connected, or a setup that failed, resolves without one.
   */
  const backendsTaken = new Map<string, { at: number; asOf: number; named: string[] }>()
  /** When the settings a spec was built from were read (its content is as of then; `backendsTaken` asOf). */
  const specAsOf = new WeakMap<object, number>()
  /** Per host running an older build than this Mac's: why (the view's `notice`). */
  const notices = new Map<string, string>()
  /** The spawn template each host's daemon process holds, by hash (kept across a reconnect to the same process). */
  const templateSent = new Map<string, { instance: string; hash: string }>()
  /** Per host whose newer build is held (update-hold.ts): when it goes; the poll sends it then. */
  const heldUntil = new Map<string, number>()
  const servingSince = deps.servingSince ?? deps.now()
  const quietMs = deps.updateQuietMs ?? DEFAULT_UPDATE_QUIET_MS
  const maxBehindMs = deps.updateMaxBehindMs ?? DEFAULT_UPDATE_MAX_BEHIND_MS
  const isReplica = (p: WorkingProgram) => p.args.includes('--replica')
  /**
   * The program the view shows: the daemon's own word wins (its fallback runs while the Mac sleeps too).
   * A host's one service is the full follower by construction (service-entry.ts starts it only from a
   * replica spec), also before this process configured it (a configure that timed out after a restart).
   */
  const programOf = (hostKey: string, status: HostServerStatus | undefined): HostServerView['program'] =>
    status?.program === 'fallback' ? 'fallback' : asked.get(hostKey) ?? (oneServiceHere(hosts.get(hostKey)) ? 'replica' : undefined)

  function view(hostKey: string): HostServerView {
    let v = views.get(hostKey)
    if (!v) { v = { hostKey, enabled: false, phase: 'off', since: deps.now() }; views.set(hostKey, v) }
    return v
  }

  /**
   * A reconcile step's patch, without its phase and words in the reconcile whose first look found the
   * server there running (a fresh report in the view, the link up): the host's readers (session judges, history reads,
   * resumes) keep it as running through the steps instead of reading it away for their length and
   * closing what they just opened. A configure that replaces the process shows as its own report's
   * phase (firstReport's look: the new pid is not running until it reports). A config write's soft
   * pass keeps a running view the same way (reconcileOnce), so its copy target hears no ready for it:
   * each copy runs its own round on the change it carries. Any other reconcile cycles the phase as before.
   */
  function stepPatch(hostKey: string, patch: Partial<HostServerView>): Partial<HostServerView> {
    const v = view(hostKey)
    if (!firstLookRan.has(hostKey) || v.phase !== 'running' || !v.server || !hosts.get(hostKey)?.connected) return patch
    const { phase: _phase, message: _message, ...rest } = patch
    return rest
  }

  function set(hostKey: string, patch: Partial<HostServerView>): void {
    // The link dropped while the reconcile installs: its next steps update the view it will
    // show when the link returns, and the view says the link dropped meanwhile. A phase that
    // ends the install (running, error, off, ...) ends that and shows as it is.
    const kept = resumeView.get(hostKey)
    if (kept) {
      if (patch.phase === undefined || patch.phase === 'installing') {
        if (patch.message !== undefined) kept.message = patch.message
        const { phase: _phase, message: _message, ...rest } = patch
        patch = { ...rest, message: kept.message ? `${DROPPED_LINE} ${kept.message}` : DROPPED_LINE }
      } else {
        resumeView.delete(hostKey)
      }
    }
    const v = view(hostKey)
    const phaseChanged = patch.phase !== undefined && patch.phase !== v.phase
    Object.assign(v, patch)
    if (phaseChanged) v.since = deps.now()
    if (patch.phase !== undefined && patch.message === undefined && phaseChanged) v.message = undefined
    // Each says something of one phase only.
    if (v.phase !== 'not-eligible') delete v.gate
    if (v.phase !== 'error') delete v.retryAt
    // Only the patch that set this error says it was the link's: any other phase or error is a verdict.
    if (v.phase !== 'error' || (patch.phase !== undefined && patch.unanswered === undefined)) delete v.unanswered
    if (v.phase !== 'installing' && v.phase !== 'waiting-for-host') delete v.upload
    deps.changed?.({ ...v })
    // The copy target is registered while the server still starts; its first
    // round (and the one after a restart) waits for this, not for a task event;
    // a reconcile cycles the phase of the same process (same pid): no restart.
    const link = links.get(hostKey)
    if (phaseChanged && v.phase === 'running' && link?.target) {
      link.target.ready(v.daemon?.pid === undefined || v.daemon.pid !== link.ranAs)
      link.ranAs = v.daemon?.pid
    }
  }

  function readState(): Record<string, HostRecord> {
    try { return JSON.parse(fs.readFileSync(deps.stateFile, 'utf8')) as Record<string, HostRecord> } catch { return {} }
  }

  /** Change one host's record (its port must be there already). */
  function updateRecord(hostKey: string, patch: (r: HostRecord) => void): void {
    const all = readState()
    const r = all[hostKey]
    if (!r) return
    patch(r)
    writeState(all)
  }

  function readRetries(): Record<string, unknown> {
    if (!deps.retryFile) return {}
    try { return JSON.parse(fs.readFileSync(deps.retryFile, 'utf8')) as Record<string, unknown> } catch { return {} }
  }

  /** The tunnel retry count the host was last given (kept across restarts here). */
  function retryCount(hostKey: string): number {
    const kept = exposeRetries.get(hostKey) ?? readRetries()[hostKey]
    return typeof kept === 'number' && Number.isInteger(kept) && kept >= 0 ? kept : 0
  }

  function keepRetryCount(hostKey: string, n: number): void {
    if (!deps.retryFile) return
    try {
      fs.mkdirSync(path.dirname(deps.retryFile), { recursive: true, mode: 0o700 })
      const tmp = `${deps.retryFile}.${process.pid}.tmp`
      fs.writeFileSync(tmp, JSON.stringify({ ...readRetries(), [hostKey]: n }), { mode: 0o600 })
      fs.renameSync(tmp, deps.retryFile)
    } catch (err) {
      log.session.warn('host server: the tunnel retry count was not kept', { host: hostKey, error: err instanceof Error ? err.message : String(err) })
    }
  }

  function writeState(all: Record<string, HostRecord>): void {
    fs.mkdirSync(path.dirname(deps.stateFile), { recursive: true })
    const tmp = `${deps.stateFile}.${process.pid}.tmp`
    fs.writeFileSync(tmp, JSON.stringify(all, null, 2), { mode: 0o600 })
    fs.renameSync(tmp, deps.stateFile)
  }

  async function portsFor(host: HostServerHost, program: HostProgram): Promise<HostRecord> {
    const all = readState()
    const kept = all[host.hostKey]
    if (kept && Number.isInteger(kept.publicPort)) return kept
    const candidates = Array.from({ length: 8 }, () => HOST_SERVICE_PORT_BASE + crypto.randomInt(HOST_SERVICE_PORT_SPAN))
    const free = [...parseFreePorts(await host.runRemoteScript(freePortsScript(program, candidates), 20_000))]
    if (free.length < 1) throw new Error('could not find a free port on the host')
    // A port forgotten after a collision (follower-port.ts) keeps the rest of the record.
    const rec: HostRecord = { ...kept, publicPort: free[0]! }
    all[host.hostKey] = rec
    writeState(all)
    return rec
  }

  /**
   * This Mac's build installed on the host: its id and how to run it. An install
   * that failed there is not sent again until `retry` (the person's Retry): the
   * same file would fail the same way, after the same upload.
   */
  async function ensureInstalled(host: HostServerHost, retry: boolean, known?: HostTarget, queued = false): Promise<{ id: string; root: string; rootSpec: string; program: HostProgram; dataDir: string; logFile: string; runDir: string }> {
    const rootSpec = checkHostRoot(deps.hostRoot ?? HOST_ROOT)
    const remoteHome = rootSpec.startsWith('$HOME') ? (await host.runRemoteScript('printf %s "$HOME"', 10_000)).trim() : ''
    if (rootSpec.startsWith('$HOME') && !remoteHome.startsWith('/')) throw new Error('the host did not say where its home is')
    const root = rootSpec.replace('$HOME', () => remoteHome)
    // Each Walnut's server keeps its own data, log and run dirs on a host it may share with
    // another Walnut. One this Walnut already ran in the shared dirs from before the split
    // stays there (a live data dir is not moved), unless another Walnut marked them since.
    const walnutId = await deps.walnutId()
    const ownsLegacy = readState()[host.hostKey]?.working?.cwd === walnutDirs(root, null).dataDir
      && (await host.runRemoteScript(legacyDataOwnerScript(walnutId, rootSpec), 15_000)).trim() === 'MINE'
    const dirs = { root, rootSpec, ...walnutDirsOf(root, walnutId, ownsLegacy) }
    // The server's cwd is its data dir: a spawn into a dir no one made fails (ENOENT). A daemon
    // with walnut-scope-v1 makes it itself before the spawn; this covers an older one.
    await host.runRemoteScript(walnutDirsScript(dirs), 15_000)
      .catch((err: Error) => log.session.warn('host server: making this Walnut\'s dirs on the host failed', { host: host.hostKey, error: err.message }))
    if (deps.appDir) {
      // Tests: a local tree stands in for an installed build.
      if (!deps.appDir.startsWith('/')) throw new Error('WALNUT_HOST_SERVER_APP_DIR must be an absolute path')
      if (!deps.appCommand && execNeedsBunBeBun()) {
        throw new Error('WALNUT_HOST_SERVER_APP_DIR runs a dist build, which needs bun; this Walnut runs as the compiled file')
      }
      set(host.hostKey, { build: 'local-app', install: { state: 'ready' } })
      return { id: 'local-app', program: { command: deps.appCommand ?? process.execPath, prefix: [`${deps.appDir}/dist/cli.js`], asBun: false }, ...dirs }
    }
    const { id } = await deps.hostFile.buildId().catch(noFileYet)
    const installed = { id, program: { command: `${root}/app/${id}/walnut`, prefix: [], asBun: true }, ...dirs }
    set(host.hostKey, { build: id })
    let state = parseInstallState(await host.runRemoteScript(stateScript(id, rootSpec), 15_000))
    if (state.state === 'ready') { set(host.hostKey, { install: state }); return installed }
    if (state.state === 'failed' && !retry) {
      set(host.hostKey, { install: state })
      throw new UntilRetry(`the install of Walnut ${id} on the host failed: ${clause(state.message ?? '')}. Press Retry to install it again.`, installCannotRun(state.message), installCannotRun(state.message))
    }
    // An install made for the default waits its turn: one host at a time, so a flag turned on (or a
    // restart with it) never sends the file to every host at once over links sessions share.
    let release: (() => void) | null = null
    try {
      if (state.state !== 'running') {
        if (queued) {
          set(host.hostKey, { phase: 'installing', message: 'Waiting for its turn: Walnut installs on one host at a time for hosts on by default.' })
          release = await installTurn()
          if (!hosts.get(host.hostKey)?.connected) throw markLinkFailure(new Error('the host went away while its install waited for its turn'), 'no-link')
          host = hosts.get(host.hostKey) ?? host
        }
        // A system no build of the file is made for: nothing to send, until Retry.
        const probe = known ? null : await host.runRemoteScript(targetProbeScript(), 15_000)
        let target: HostTarget
        try { target = known ?? parseHostTarget(probe!) } catch (err) { throw new UntilRetry(err instanceof Error ? err.message : String(err), true) }
        set(host.hostKey, { phase: 'installing', message: `Getting Walnut ${id} for ${target.target}.`, install: { state: 'running' } })
        const file = await deps.hostFile.file(target.target, (message) => set(host.hostKey, { message }))
          .catch(noFileYet)
        const mb = (n: number) => Math.max(1, Math.round(n / 2 ** 20))
        const sending = (pct?: number) => `Sending Walnut ${id} for ${target.target} to the host (${pct === undefined ? '' : `${pct}%, `}${mb(file.gz.length)} MB).`
        set(host.hostKey, { message: sending() })
        // The daemon deploy's path: one SSH stream, small chunks over their own connections when a
        // proxy kills it; one already there (an earlier try) is not sent again. Those connections
        // are not the daemon link's, so the upload goes on while the link drops and comes back.
        const gzPath = `${root}/incoming/${id}.gz`
        let shown = -1
        const onProgress = (sent: number, total: number): void => {
          const pct = total > 0 ? Math.floor((sent / total) * 100) : 0
          if (pct === shown || (pct - shown < 2 && pct < 100)) return
          shown = pct
          set(host.hostKey, { message: sending(pct), upload: { sent, total } })
        }
        if (!(await host.seedFromDaemon?.(file.sha256, gzPath).catch(() => false))) await host.uploadFile(gzPath, file.gz, { sha256: file.gzSha256, onProgress })
        const script = fileInstallScript({ id, version: file.version, commit: file.commit, sha256: file.sha256, host: target.describe, dataDir: dirs.dataDir, ...(deps.hostRoot ? { root: rootSpec } : {}) })
        await host.uploadFile(`${root}/incoming/${id}.install.sh`, Buffer.from(script))
        await host.runRemoteScript(launchScript(id, rootSpec), 15_000)
        set(host.hostKey, { message: `Installing Walnut ${id} on the host.` })
      } else {
        set(host.hostKey, { phase: 'installing', message: `Installing Walnut ${id} on the host.`, install: state })
      }
      const until = deps.now() + INSTALL_TIMEOUT_MS
      for (;;) {
        await new Promise((r) => setTimeout(r, deps.installPollMs ?? 2_000))
        // The install runs on the host by itself: a link that drops for a moment is waited for.
        if (!(await linkBack(host.hostKey))) throw markLinkFailure(new Error('the host went away during the install'), 'no-link')
        host = hosts.get(host.hostKey) ?? host
        state = parseInstallState(await host.runRemoteScript(stateScript(id, rootSpec), 15_000))
        if (state.state === 'ready') { set(host.hostKey, { install: state }); return installed }
        if (state.state === 'failed') { set(host.hostKey, { install: state }); throw new UntilRetry(`the install of Walnut ${id} on the host failed: ${state.message}`, installCannotRun(state.message), installCannotRun(state.message)) }
        if (state.state === 'absent') throw new Error(`the install on the host stopped without a word (see ${root}/incoming on the host)`)
        if (deps.now() > until) throw new Error('the install on the host took more than 5 minutes')
      }
    } finally {
      release?.()
    }
  }

  /** The turn of installs made for the default: resolves with the release once every earlier one ended. */
  let installTail: Promise<void> = Promise.resolve()
  async function installTurn(): Promise<() => void> {
    let release!: () => void
    const mine = new Promise<void>((r) => { release = r })
    const before = installTail
    installTail = before.then(() => mine)
    await before
    return release
  }

  async function exposeSettingsFor(settings: HostServerSettings): Promise<{ enabled: boolean; definition: ExposeProviderDefinition | null; options: Record<string, string> }> {
    const id = settings.expose.provider
    const definition = id ? getExposeProvider(id) : null
    return { enabled: settings.expose.enabled && !!definition, definition, options: settings.expose.options }
  }

  /** The server's report is recent, and from the process the daemon runs now. */
  function reportFresh(status: HostServerStatus | undefined): boolean {
    // The host's own clock says how old the report is; the two clocks may differ.
    const age = typeof status?.reportAgeMs === 'number' ? status.reportAgeMs : status?.reportedAt ? deps.now() - status.reportedAt : Infinity
    // A report is the program's that runs now only when it names that pid: the daemon files a
    // report under the Walnut it serves, and the process a configure just replaced reports on
    // until it is gone, which would read as the new build answering.
    const reportPid = (status?.report as { pid?: unknown } | undefined)?.pid
    const ours = typeof reportPid !== 'number' || typeof status?.pid !== 'number' || reportPid === status.pid
    return !!status?.report && age <= REPORT_STALE_MS && ours
  }

  /**
   * The last report to keep in the view: a newer one than the view holds (a fresh one, or an
   * old one the daemon still has, dated by its age), else nothing changes. A failed status
   * read or a stale report never takes the kept one away.
   */
  function keptReport(hostKey: string, status: HostServerStatus | undefined, fresh: HostServerView['server'], asked: number): Pick<HostServerView, 'lastReport' | 'lastReportAt'> {
    const report = (fresh ?? status?.report) as HostServerView['server'] | undefined
    if (!report) return {}
    const at = typeof status?.reportAgeMs === 'number' ? asked - status.reportAgeMs
      : typeof status?.reportedAt === 'number' ? status.reportedAt
        : fresh ? asked : null
    if (at === null) return {}
    const was = view(hostKey).lastReportAt
    return was !== undefined && at < was ? {} : { lastReport: report, lastReportAt: at }
  }

  /**
   * The daemon's supervision of the server and the server's last report. Every read ends in
   * followYoung, whoever asked (a poll, a setup's first report, a retry of the tunnel), so a young
   * server any of them reads is followed.
   */
  async function refreshStatus(host: HostServerHost, opts: { onlyRunning?: boolean; still?: () => boolean } = {}): Promise<HostServerStatus | undefined> {
    try { return await readStatus(host, opts) } finally { followYoung(host.hostKey) }
  }

  async function readStatus(host: HostServerHost, opts: { onlyRunning?: boolean; still?: () => boolean }): Promise<HostServerStatus | undefined> {
    const asked = deps.now()
    const daemonEpoch = host.connectionEpoch
    // Only the command's own deadline passing with no answer (a 'no-answer' link failure) is "no
    // answer": a refusal made here before anything was sent is a verdict as before.
    let unanswered = false
    // The link's failure, when that is why there is no status: the view then says no answer, not stopped.
    let linkDown = undefined as Unanswered | undefined
    const daemon = await host.send('server.status', { home: deps.home }, 10_000).catch((err: unknown) => {
      linkDown = linkFault(err, { connected: host.connected, hostCallOnly: true })
      unanswered = linkDown === 'no-answer'
      if (unanswered && linkWasSilent(err)) statusQuiet.add(host.hostKey)
      else statusQuiet.delete(host.hostKey)
      return null
    })
    // No answer on a slow link is no verdict on a server that answered moments ago (status-unanswered.ts).
    if (daemon) { statusAnsweredAt.set(host.hostKey, deps.now()); statusQuiet.delete(host.hostKey) }
    else if (unanswered) statusUnansweredAt.set(host.hostKey, deps.now())
    // A read the link failed says nothing of the server: it changes only a view that says running (once
    // the grace below ran out), never what the host itself said (a server stopped, a failed setup, a
    // retrying first report) nor the drop's own view (2026-12-11 17:47Z: a read the drop cut off set
    // "error" during an outage, and host_get said the server there was not running while it ran all along).
    if (!daemon && linkDown && view(host.hostKey).phase !== 'running') return undefined
    if (!daemon && unanswered && keepsRunningUnanswered(view(host.hostKey), { connected: host.connected, connectionEpoch: host.connectionEpoch, answeredAt: statusAnsweredAt.get(host.hostKey), now: deps.now() })) return undefined
    const status = (daemon?.status ?? undefined) as HostServerStatus | undefined
    const server = reportFresh(status) ? (status!.report as HostServerView['server']) : null
    // A look that only tells a server already running (reconcileOnce's first look): anything else waits for the reconcile.
    if (opts.onlyRunning && !server) return status
    // An early look whose moment passed while it asked (lookEarly): the pass now running owns the view.
    if (opts.still && !opts.still()) return status
    // Kept and off on purpose (host-server-core.ts `held`): that machine's service still leads this Walnut (a leader
    // switch's old machine until its hand-off restarts the service as the follower). Waiting, never an error.
    const held = !server && status?.held === 'leads'
    const phase: HostServerPhase = server ? 'running' : held || status?.state === 'running' || status?.state === 'starting' ? 'starting' : 'error'
    const message = server ? undefined
      : held ? 'Set up on the host; it starts once that machine\'s Walnut service stops leading this Walnut (a leader switch\'s hand-off restarts it as the follower).'
      : status?.state === 'retrying' ? `The server on the host stopped (${status.lastError ?? 'no reason given'}); Walnut there starts it again shortly.`
        : status?.state === 'off' ? 'Walnut on the host is not running the server.'
          : !daemon && linkDown ? unansweredMessage(linkDown)
            : 'Waiting for the server on the host to answer.'
    const e = server?.expose
    const exposeSince = e && typeof e.since === 'number' && typeof status?.reportedAt === 'number' && typeof status.reportAgeMs === 'number'
      ? asked - status.reportAgeMs - Math.max(0, status.reportedAt - e.since)
      : undefined
    set(host.hostKey, { phase, message, ...(phase === 'error' && !daemon && linkDown ? { unanswered: linkDown } : {}), daemon: status, daemonEpoch, server, exposeSince, program: programOf(host.hostKey, status), notice: server ? notices.get(host.hostKey) : undefined, ...keptReport(host.hostKey, status, server, asked) })
    return status
  }

  /** The first look: a fresh report of a server running there sets the view running (stepPatch keeps it so). */
  async function lookRunning(host: HostServerHost, still?: () => boolean): Promise<void> {
    await refreshStatus(host, { onlyRunning: true, ...(still ? { still } : {}) })
    if (view(host.hostKey).phase === 'running' && (!still || still())) firstLookRan.add(host.hostKey)
  }

  /**
   * A connect that finds a reconcile running (at a restart, a config write's soft pass that waits for the
   * plugins): the first look runs during that pass's settings wait, not after it. 2026-12-05: queued behind
   * it, clouddev read as away 9 s past its connect, and each history read of its sessions waited 4 s and
   * answered from the cache. Only during that wait (any other step owns the view: an upload's progress, a
   * configure) and only for that pass, whose end hands the look to the pass the connect queued.
   */
  async function lookEarly(host: HostServerHost): Promise<void> {
    const hostKey = host.hostKey
    const pass = passes.get(hostKey)
    const current = () => hosts.get(hostKey) === host && host.connected && passes.get(hostKey) === pass && awaitingSettings.has(hostKey)
    if (pass === undefined || !current() || view(hostKey).phase === 'running' || !readState()[hostKey]?.working) return
    if (await deps.frozen?.()) return
    // Only the name the machine's server goes by (reconcileOnce's keeper rule).
    const answered = host.daemonKeeper ? await host.daemonKeeper().then((k) => k, () => null) : null
    const keeper = answered ?? hostKey
    if (keeper !== hostKey && keeper !== '__local__') return
    if (!current()) return
    await lookRunning(host, current)
    if (current() && firstLookRan.has(hostKey)) lookedEarly.set(hostKey, pass)
  }

  function dropLink(hostKey: string): void {
    links.get(hostKey)?.target?.unregister()
    links.delete(hostKey)
  }

  function stopPoll(hostKey: string): void {
    const t = polls.get(hostKey)
    if (t) { clearInterval(t); polls.delete(hostKey) }
    const y = youngLooks.get(hostKey)
    if (y?.timer) clearTimeout(y.timer)
    youngLooks.delete(hostKey)
  }

  /** Count a setup that met a quiet link on connection `epoch`: true while that connection has met no more than QUIET_SETUPS_PER_LINK. */
  function quietSetupWithinBound(hostKey: string, epoch: number | undefined): boolean {
    const was = quietSetups.get(hostKey)
    const n = was && was.epoch === epoch ? was.n + 1 : 1
    quietSetups.set(hostKey, { epoch, n })
    return n <= QUIET_SETUPS_PER_LINK
  }

  /** Tell the daemon to run `spec`, and remember what it runs. */
  async function configure(host: HostServerHost, spec: Record<string, unknown> & { command: string; args: string[] }, replica: boolean): Promise<void> {
    const hostKey = host.hostKey
    // Stopping since the settings were read (the steps before take a while): the host stays as it was.
    if (await deps.frozen?.()) throw new StoppingHere()
    const daemonEpoch = host.connectionEpoch
    const reply = await host.send('server.configure', { home: deps.home, spec }, 15_000)
    if (reply.ok !== true) throw new Error(`Walnut on the host refused the server: ${String(reply.error ?? '')}`)
    asked.set(hostKey, replica ? 'replica' : 'host-server')
    configured.set(hostKey, { command: spec.command, args: [...spec.args] })
    const given = (spec.settings ?? {}) as { pluginBackends?: unknown; pluginBackendsOwn?: unknown }
    const listed = (v: unknown): string[] => (Array.isArray(v) ? v.filter((id): id is string => typeof id === 'string') : [])
    backendsTaken.set(hostKey, { at: deps.now(), asOf: specAsOf.get(spec) ?? deps.now(), named: [...listed(given.pluginBackends), ...listed(given.pluginBackendsOwn)] })
    // The first look found a server running; a configure that replaced its process (another pid now)
    // reads as starting until the new one reports, so nothing goes to a process still booting.
    const reportPid = (view(hostKey).server as { pid?: unknown } | null | undefined)?.pid
    const nextPid = (reply.status as HostServerStatus | undefined)?.pid
    const replaced = firstLookRan.has(hostKey) && typeof reportPid === 'number' && typeof nextPid === 'number' && reportPid !== nextPid
    if (replaced) firstLookRan.delete(hostKey)
    // What answered before this configure says nothing of the process it may have started: only its
    // reply naming the very process that reported counts as an answer now (status-unanswered.ts).
    noteConfigureAnswer(hostKey, reply.status)
    set(hostKey, { daemon: reply.status as HostServerStatus, daemonEpoch, program: programOf(hostKey, reply.status as HostServerStatus), ...(replaced ? { phase: 'starting' as const, message: 'Starting the server on the host.' } : {}) })
    const link = links.get(hostKey) ?? {}
    link.spec = spec
    links.set(hostKey, link)
  }

  /**
   * Wait for the server's first report through its daemon: null once it reports, 'held' while that machine's
   * service keeps it off as the leader of this Walnut (refreshStatus says so; the poll sees it start), else why not.
   */
  async function firstReport(host: HostServerHost, logFile: string): Promise<string | null | 'held'> {
    const windowMs = deps.firstReportMs ?? FIRST_REPORT_MS
    const until = deps.now() + windowMs
    for (;;) {
      const askedAt = deps.now()
      const status = await refreshStatus(host)
      if (view(host.hostKey).phase === 'running') return null
      if (status?.held === 'leads') return 'held'
      // The link went while it waited: no word of the new process, and nothing to wait on (the reconnect sets up again).
      if (!host.connected) throw markLinkFailure(new Error('the link to the host dropped while Walnut waited for its server to answer'), 'lost')
      // A read that got no answer on a link still up says nothing of the new process: the wait goes
      // on for one more window (a thin link must not refuse a build that works, status-unanswered.ts).
      const unanswered = (statusUnansweredAt.get(host.hostKey) ?? -Infinity) >= askedAt
      if (deps.now() > until && !(unanswered && host.connected && deps.now() <= until + windowMs)) {
        const slow = unanswered && deps.now() > until + windowMs
        const within = slow ? `${inWords(2 * windowMs)} (its status reads got no answer on a slow link)` : 'a minute'
        // Its status reads got no answer: the link's failure, no word of the new process (missError tags it).
        if (slow) missedSlowLink.set(host.hostKey, statusQuiet.has(host.hostKey))
        else missedSlowLink.delete(host.hostKey)
        return `the server on the host did not answer within ${within}${status?.lastError ? ` (${status.lastError})` : ''}; its log is ${logFile} on the host`
      }
      await new Promise((r) => setTimeout(r, deps.installPollMs ?? 2_000))
    }
  }

  /** The id of the build the host server reports it runs, when it says (`<version>-<commit>`). */
  function reportedId(status: HostServerStatus | undefined): string | null {
    const r = status?.report as { version?: unknown; commit?: unknown } | undefined
    return typeof r?.version === 'string' && typeof r.commit === 'string' && r.commit ? `${r.version}-${r.commit}` : null
  }

  /** Whether the host server's report names build `id` (`ifUnsaid`: when it names none); a dirty build's mark is no other build. */
  function reportsBuild(status: HostServerStatus | undefined, id: string, ifUnsaid: boolean): boolean {
    const said = reportedId(status)
    return said === null ? ifUnsaid : reportNamesBuild(said, id)
  }

  /**
   * This Mac's newer build waits (update-hold.ts) while the host runs the program the state
   * file keeps as working and it reports now, as configured: that program, or null to install.
   */
  async function heldBuild(host: HostServerHost, replica: boolean, retry: boolean): Promise<{ rec: HostRecord; working: WorkingProgram } | null> {
    const hostKey = host.hostKey
    heldUntil.delete(hostKey)
    if (deps.appDir) return null
    const rec = readState()[hostKey]
    const working = rec?.working
    if (!rec || !Number.isInteger(rec.publicPort) || !working) return null
    const mine = await deps.hostFile.buildId().then((b) => b.id, () => null)
    // The same build, no build to send (ensureInstalled says why), or one refused until Retry (kept below).
    if (!mine || working.id === mine || (!retry && rec.refused?.id === mine)) return null
    const status = retry ? undefined
      : (await host.send('server.status', { home: deps.home }, 10_000).catch(() => null))?.status as HostServerStatus | undefined
    const workingReports = !!status && status.program !== 'fallback' && reportFresh(status) && reportsBuild(status, working.id, false)
    const tooOld = workingReports ? await deps.copiesNeedNewer?.(hostKey).catch(() => null) ?? null : null
    const decision = updateHold({
      now: deps.now(), servingSince, behindSince: rec.behindSince, quietMs, maxBehindMs,
      workingReports, retry, programChanged: isReplica(working) !== replica, tooOld,
    })
    if (!decision.hold) {
      if (rec.behindSince !== undefined || decision.why !== 'no-working-program') {
        log.session.info('host server: this computer\'s build goes to the host now', { host: hostKey, running: working.id, build: mine, why: decision.why, ...(tooOld ? { tooOld } : {}) })
      }
      return null
    }
    if (rec.behindSince === undefined) updateRecord(hostKey, (r) => { r.behindSince = decision.behindSince })
    heldUntil.set(hostKey, decision.until)
    notices.set(hostKey, heldNotice(working.id, mine, quietMs, decision.latest))
    set(hostKey, { build: mine })
    log.session.info('host server: this computer\'s newer build waits for a quiet window', {
      host: hostKey, running: working.id, build: mine, until: new Date(decision.until).toISOString(), latest: new Date(decision.latest).toISOString(),
    })
    return { rec, working }
  }

  /**
   * The host runs as THIS Walnut's one service (one-service-mode.ts): its follower is the service
   * itself. Nothing that fails here may take it down (takeDown), raise a gate on it (notEligible) or
   * read it as "no follower": any of those switches the host back to two programs for good.
   */
  function oneServiceHere(host: HostServerHost | undefined): boolean {
    return servesThisWalnut(host?.servesAs?.(), deps.home)
  }

  /**
   * The host is, or is meant to be, this Walnut's one service: it runs as it now, or this Walnut offers
   * it one (a hello that says daemon meanwhile: a start that fell back with the follower spec still
   * kept, which a removed spec would make for good). A failure demotes neither. Not sure counts as
   * offered; a failed read as not, so a host never offered keeps the old way.
   */
  async function oneServiceMeant(host: HostServerHost | undefined): Promise<boolean> {
    if (oneServiceHere(host)) return true
    if (!host?.oneServiceWanted) return false
    return host.oneServiceWanted().then((w) => w !== false, () => false)
  }

  /** The host runs as this Walnut's one service: the program last kept as working, sent as it is. */
  function serviceHolds(host: HostServerHost): { rec: HostRecord; working: WorkingProgram } | null {
    if (!oneServiceHere(host)) return null
    const rec = readState()[host.hostKey]
    if (!rec || !Number.isInteger(rec.publicPort) || !rec.working || !isReplica(rec.working)) return null
    heldUntil.delete(host.hostKey)
    notices.delete(host.hostKey)
    return { rec, working: rec.working }
  }

  function setOff(hostKey: string): void {
    set(hostKey, { enabled: false, phase: 'off', server: null, daemon: undefined, daemonEpoch: undefined, lastReport: undefined, lastReportAt: undefined, copyless: undefined })
  }

  let ownMachine: Promise<string | null> | null = null
  /** The row's daemon's hello names this server's own machine id (an older daemon names none). */
  async function namesThisMachine(host: HostServerHost): Promise<boolean> {
    const said = host.helloMachineId
    if (!said || !deps.ownMachineId) return false
    ownMachine ??= deps.ownMachineId().catch(() => null)
    const own = await ownMachine
    if (!own) ownMachine = null
    return said === own
  }

  const sameIdOtherDaemon = new Set<string>()
  /** Rows read as this computer by their machine id alone (the daemon's word not known yet): looked at again once __local__ links. */
  const thisComputerById = new Set<string>()
  /**
   * The row is this computer: its daemon is this server's own (`__local__`, or reachesThisComputer: the daemon's word,
   * one process). Only when that cannot be told (this computer's own daemon not linked yet, a link or a daemon that names
   * no process) does its hello's machine id decide. A daemon that says it is another process is another machine even
   * when it names this machine's id: an id can come along in a shared HOME (a container that mounts it, a disk image
   * that carries ~/.local/state) or seeded from a copied data dir (machine-id-core.ts); logged once, worth a look.
   */
  async function onThisMachine(host: HostServerHost): Promise<boolean> {
    if (host.hostKey === '__local__') return true
    const reaches = host.reachesThisComputer && host.daemonInstanceId ? await host.reachesThisComputer().catch(() => null) : null
    if (reaches === true) return true
    const sameId = await namesThisMachine(host)
    if (reaches === false && sameId && !sameIdOtherDaemon.has(host.hostKey)) {
      sameIdOtherDaemon.add(host.hostKey)
      log.session.warn('host server: a host names this machine\'s id but its daemon is another process; it is read as another machine', { host: host.hostKey, machineId: host.helloMachineId })
    }
    if (reaches === null && sameId) thisComputerById.add(host.hostKey)
    else thisComputerById.delete(host.hostKey)
    return reaches === false ? false : sameId
  }

  /**
   * A host row that is this computer: a follower of this Walnut there goes (never this machine's own one service), and
   * none is set up. `message`: why, in its view; null: the row's switch is off, and it reads off.
   */
  async function asThisComputer(hostKey: string, host: HostServerHost | undefined, message: string | null): Promise<void> {
    if (!oneServiceHere(host) && !(await takeDown(hostKey, host, 'this-computer'))) return
    if (message === null) setOff(hostKey)
    else notEligible(hostKey, 'this-computer', message)
  }

  /** Per host, when a look at a switch's program first could not tell it runs, in a row (switch-held.ts switchLookUnsure). */
  const switchUnsureSince = new Map<string, number>()
  /** Hosts that hold a switch's program now: the poll checks it still runs. */
  const switchHolding = new Set<string>()

  /** How the switch's program `working` runs there, by its daemon's `status` (switch-held.ts SwitchProgramLook). */
  function switchLook(status: HostServerStatus | undefined, working: WorkingProgram): SwitchProgramLook {
    const fallback = status?.program === 'fallback'
    return {
      reports: !!status && !fallback && reportFresh(status) && reportsBuild(status, working.id, true),
      held: status?.held === 'leads',
      settingUp: !!status && !fallback && (status.state === 'starting' || status.state === 'running'),
      readFailed: !status,
    }
  }

  /** When looks at `hostKey`'s switch program began to be unsure, this one counted (null: this is the first, or it is sure). */
  function unsureSince(hostKey: string, look: SwitchProgramLook): number | null {
    if (!switchLookUnsure(look)) { switchUnsureSince.delete(hostKey); return null }
    const since = switchUnsureSince.get(hostKey)
    if (since === undefined) switchUnsureSince.set(hostKey, deps.now())
    return since ?? null
  }

  /**
   * This row's record, or the switch's record kept under another alias of the same daemon (the old leader read another
   * row as the one its daemon goes by, old-machine-rows.ts): moved under this row, the one that acts for that daemon.
   */
  async function switchRecordOf(host: HostServerHost): Promise<HostRecord | undefined> {
    const all = readState()
    if (all[host.hostKey]?.fromSwitch || !host.daemonNames) return all[host.hostKey]
    const names = await host.daemonNames().catch(() => null)
    const other = names?.aliases.find((a) => a !== host.hostKey && all[a]?.fromSwitch)
    if (!other) return all[host.hostKey]
    log.session.info('host server: the service a leader switch left there was kept under another name of its daemon', { host: host.hostKey, kept: other })
    all[host.hostKey] = all[other]!
    delete all[other]
    writeState(all)
    return all[host.hostKey]
  }

  /**
   * The host service a leader switch left there (its record, switch-held.ts), sent as it runs so its daemon does not
   * restart it at the switch, while it runs there and until this server's first quiet window (switchHold): a fixed time
   * from this server's start, so a daemon's child restarts once then, about 30 minutes after the switch (a host's one
   * Walnut service is kept by serviceHolds and does not). `sentAsIs`: the manager would send that program as it is.
   * Else null: this server's own program goes out (heldBuild, then the install).
   */
  async function switchHeld(host: HostServerHost, replica: boolean, retry: boolean, sentAsIs: (p: WorkingProgram) => boolean): Promise<{ rec: HostRecord; working: WorkingProgram } | null> {
    const hostKey = host.hostKey
    switchHolding.delete(hostKey)
    const rec = await switchRecordOf(host)
    const working = rec?.working
    if (!rec?.fromSwitch || !working || !Number.isInteger(rec.publicPort)) return null
    const status = retry ? undefined : (await host.send('server.status', { home: deps.home }, 10_000).catch(() => null))?.status as HostServerStatus | undefined
    const look = switchLook(status, working)
    const tooOld = look.reports ? await deps.copiesNeedNewer?.(hostKey).catch(() => null) ?? null : null
    const d = switchHold({
      look, unsureSince: unsureSince(hostKey, look), sentAsIs: sentAsIs(working),
      now: deps.now(), servingSince, behindSince: rec.behindSince, quietMs, maxBehindMs, retry, programChanged: isReplica(working) !== replica, tooOld,
    })
    if (!d.hold) {
      switchUnsureSince.delete(hostKey)
      log.session.info('host server: the service a leader switch left there goes, this server\'s own program replaces it', { host: hostKey, running: working.id, why: d.why })
      return null
    }
    if (rec.behindSince === undefined) updateRecord(hostKey, (r) => { r.behindSince = d.behindSince })
    heldUntil.set(hostKey, d.until)
    switchHolding.add(hostKey)
    const mine = deps.appDir ? null : await deps.hostFile.buildId().then((b) => b.id, () => null)
    if (mine && mine !== working.id) notices.set(hostKey, heldNotice(working.id, mine, quietMs, d.latest))
    else notices.delete(hostKey)
    return { rec, working }
  }

  async function reconcileOnce(hostKey: string, retry = false, soft = false): Promise<void> {
    const pass = passes.get(hostKey) ?? 0
    let host = hosts.get(hostKey)
    if (await deps.frozen?.()) return
    // A daemon reached by several aliases keeps ONE server per Walnut: only the name it goes by
    // (daemonKeeperAlias) sets it up or takes it down. 2026-11-20: the found twin `newdev`, off by
    // default, took down the server `clouddev` runs on that same machine.
    // This computer's own daemon under another row keeps the this-computer branch below.
    const answered = host?.connected && host.daemonKeeper ? await host.daemonKeeper().then((k) => k, () => null) : null
    const keeper = answered ?? hostKey
    if (keeper !== hostKey && keeper !== '__local__') {
      keeperOf.set(hostKey, keeper)
      // Nothing is set up or taken down from here, even while the keeper's own link is down:
      // the server it set up keeps running, and a change reaches it when that link is back.
      const up = hosts.get(keeper)?.connected === true
      notEligible(hostKey, 'another-name', up
        ? `This host is another name of ${keeper}: its Walnut server is set up there.`
        : `This host is another name of ${keeper}: its Walnut server is set up there, and a change reaches it once Walnut connects to ${keeper} again.`)
      return
    }
    // Only the daemon's own word ends being another name: a link that is down or an ask that failed
    // keeps the last keeper, so a reconnect never decides the machine's mode from this row's own view.
    if (answered) keeperOf.delete(hostKey)
    // A server that runs there already (this Mac restarted; the host's server ran on) reads as running
    // now, not after the settings below, which wait for every plugin to load (about 12 s at a restart).
    // Until the view says running this Mac takes the host as away: on 2026-12-04, after each of its 17
    // restarts, every history read of a clouddev session waited 4 s for it and answered from the cache.
    // Only a host this Mac set up a server on (its record) is asked, on a connect or a Retry (never a
    // config write's soft pass), and only a fresh report counts; the settings are read meanwhile.
    const settingsAt = deps.now()
    const settingsRead = deps.settingsOf(hostKey)
    settingsRead.catch(() => {}) // awaited below; not an unhandled rejection while the look runs
    // A look the connect made during the pass just before this one (lookEarly) counts for this pass.
    const early = lookedEarly.get(hostKey)
    lookedEarly.delete(hostKey)
    // A soft pass (a config write's) finds the host as the last pass left it: a view running with its server
    // (its last report, at most one status poll old) on a live link stays running through this pass's steps,
    // as this pass's own first look would keep it (stepPatch); what the steps then read of the server (its
    // configure's answer, refreshStatus) still sets the view. Without it every config write
    // read each running host as checking for its pass, and the leader's session side, which keeps a host's
    // channel only while its view runs, closed it and dialed again (2026-12-11, S6 of
    // host-judged-session-cluster-e2e.test.ts).
    if (soft && host?.connected && view(hostKey).phase === 'running' && view(hostKey).server) firstLookRan.add(hostKey)
    else if (early === undefined || early !== pass - 1) firstLookRan.delete(hostKey)
    if (!soft && host?.connected && view(hostKey).phase !== 'running' && readState()[hostKey]?.working) await lookRunning(host)
    // A connect during this pass's earlier steps looks now, while it waits (lookEarly).
    awaitingSettings.add(hostKey)
    const wanted = earlyWanted.get(hostKey)
    earlyWanted.delete(hostKey)
    if (wanted && wanted !== host) void lookEarly(wanted).catch(() => {})
    let settings: Awaited<typeof settingsRead>
    try { settings = await settingsRead } finally { awaitingSettings.delete(hostKey) }
    // Read while this server began to stop (its plugins going): what they say is not the person's.
    if (await deps.frozen?.()) return
    // A link that came up while this pass waited (a config write's soft pass begun before the connect, as at a
    // restart): the pass the connect queued does this host. This one holds the old link or none, so it sets
    // nothing: it would read the host as away over what the connect's look found (2026-12-05).
    const linkNow = hosts.get(hostKey)
    if (linkNow !== host && linkNow?.connected) return
    const waits = tryLater.pending(hostKey)
    const lastWait = tryLater.lastKind(hostKey)
    // A reconnect or Retry after a ladder that stopped (no timer left) starts it from its first step.
    if (!soft && !waits && lastWait === 'failed') tryLater.clear(hostKey)
    // A config change elsewhere (favorites, ordering) does not redo a setup that waits to try again
    // (try-later.ts), nor one that stopped trying by itself or is not eligible, while this host's own
    // settings are the same: the wait keeps its pace, a stop waits for a connect or Retry.
    // The experiment service_without_copy counts as this host's settings: turning it on or off re-judges
    // a host resting on its memory or disk gate (found over SSH: the config change left it gated).
    const print = JSON.stringify({ settings, copyless: await wantsCopyless() })
    const resting = (waits && waits !== 'login') || lastWait === 'failed' || view(hostKey).phase === 'not-eligible'
    if (soft && resting && lastSettings.get(hostKey) === print) return
    lastSettings.set(hostKey, print)
    // Whether the host follows the default only (fleet and replica lists read it: such a host waiting or not eligible is no problem).
    const v0 = view(hostKey)
    if (settings?.byDefault && !settings.carriesTunnel) v0.byDefault = true
    else delete v0.byDefault
    if (settings?.keepAsConfigured) {
      log.session.info('host server: left as configured', { host: hostKey, why: settings.keepAsConfigured })
      return
    }
    // The tunnel's definition as it is now, next to the settings: a provider that goes away
    // during the steps below (plugins stopping) must not turn the host's tunnel off.
    const exposeSettings = settings?.enabled === true ? await exposeSettingsFor(settings) : null
    const enabled = settings?.enabled === true
    // A managed host the person turned off runs the service without a copy, when that can be (copyless.ts).
    const offCopyless = !enabled && settings?.turnedOff === true && host?.connected === true && await wantsCopyless()
    const offNow = async (): Promise<void> => {
      noteCopyless(hostKey, false)
      if (!(await takeDown(hostKey, host, 'off'))) return
      setOff(hostKey)
    }
    // A row whose daemon runs on this server's own machine (its hello names this machine's id) is this computer,
    // whatever its switch says: this server is the Walnut there. A leader switch carries such a row (after a switch
    // back, the row the other leader kept for this machine as its host, its switch often on). Decided before the
    // switch, so a switch turned off never takes down anything but a follower of this Walnut there either.
    // The leading machine's own row (hosts/this-machine-row.ts) never dials, so no link of its own says it is this
    // computer: the config does (deps.ownRows). It reads as this computer all the same, with no connect, and only the view
    // is set: sends nothing over this machine's own daemon. A follower of this Walnut that daemon kept from before the switch
    // (when this machine was a host) is already held off while this machine leads (host-server-core.ts `held`, in configure
    // and at boot), so there is nothing to take down.
    if ((await deps.ownRows?.().catch((): string[] => []))?.includes(hostKey)) {
      if (enabled) notEligible(hostKey, 'this-computer', LEADS_HERE)
      else setOff(hostKey)
      return
    }
    if (host?.connected && await onThisMachine(host)) return asThisComputer(hostKey, host, enabled ? LEADS_HERE : null)
    if (!enabled && !offCopyless) return offNow()
    if (!host?.connected) {
      set(hostKey, { enabled: true, phase: 'waiting-for-host', message: 'It starts once Walnut connects to this host.' })
      return
    }
    if (!host.hasCapability('host-server-v1') || !host.hasCapability('follower-v1') || !host.hasCapability('stream-relay-v1')) {
      // A host's one service of this Walnut (or one meant to be) is never "none" for a hello that lacks them.
      if (await oneServiceMeant(host)) {
        set(hostKey, { enabled: true, phase: 'checking', message: 'This host\'s Walnut did not name the features its server needs; Walnut looks again on its next connect.' })
        return
      }
      set(hostKey, { enabled: true, phase: 'unsupported', message: 'This host\'s Walnut server is older than this feature; it updates on its next connect.' })
      return
    }
    // A host row that is really this computer (its link reaches this computer's own daemon) runs
    // no second Walnut by default: this server is the one there. The person's switch still can.
    // Not known yet (this computer's own daemon is not linked yet, as at a start): nothing is
    // installed on an unknown; it is looked at again soon. This computer running as its own leading
    // one service says walnut-serve with this home in its hello too: the probe still applies. A
    // remote follower service never probes true; for a one-service host only the takedown is skipped.
    if ((settings!.byDefault || offCopyless) && !settings!.carriesTunnel) {
      const self = host.reachesThisComputer ? await host.reachesThisComputer().catch(() => null) : false
      if (self === true && offCopyless) return offNow()
      if (self === true) return asThisComputer(hostKey, host, 'No Walnut server runs on this host by default: it is this computer, which runs Walnut already.')
      if (self === null) {
        const later = tryLater.later(hostKey, 'unsure')!
        set(hostKey, stepPatch(hostKey, { enabled: true, phase: 'checking', message: `Waiting to tell whether this host is this computer (its own Walnut server is not linked yet). Walnut looks again in ${inWords(later.ms)}.` }))
        return
      }
    }
    set(hostKey, stepPatch(hostKey, { enabled, phase: 'checking', message: 'Checking the host.' }))
    try {
      // The full program as this host's replica wherever the daemon can (D13: the default since
      // the WP14 release gate); `server_program: 'host-server'` keeps the plain host server.
      const replica = settings!.program !== 'host-server' && host.hasCapability('replica-host-v1')
      // The built-in plugins whose backend this host's replica runs (experiment plugin_backend_on_host,
      // plugins/backend-placement.ts): the capability in its env, the ids in its settings. None placed:
      // the spec is the bytes it was before.
      const backends = settings!.pluginBackends ?? []
      const ownBackends = settings!.pluginBackendsOwn ?? []
      const specOf = async (p: WorkingProgram, port: number) => {
        const runs = withPluginBackends(p, [...backends, ...ownBackends])
        // Each list is named whenever this program is the replica: decided by the program, not by whether
        // withPluginBackends returned a new object (it returns the same one for a program with no list at all).
        const canRun = runsPluginBackends(p)
        const named = canRun ? backends : []
        const ownNamed = canRun ? ownBackends : []
        const spec = {
          v: 1, home: deps.home, walnutId: await deps.walnutId(),
          command: p.command, args: p.args, cwd: p.cwd, env: runs.env,
          ...(p.fallback ? { fallback: p.fallback } : {}),
          log: p.log, port,
          // Read by the server while it runs: a change here restarts nothing. `pluginsKeepTasks`: the
          // plugins that keep their tasks to their own view, which a follower that loads no plugin
          // manifest stamps its away creates by (plugin-task-visibility.ts).
          settings: {
            expose: copyless ? null : exposeSettings, exposeRetry: retryCount(hostKey), pluginsKeepTasks: pluginsKeepingTasks(), ...(canRun && settings!.reportInstalledPlugins ? { reportInstalledPlugins: true } : {}), ...(named.length || ownNamed.length ? { ...(named.length ? { pluginBackends: named } : {}), ...(ownNamed.length ? { pluginBackendsOwn: ownNamed } : {}), ...(settings!.pluginBackendSettings ? { pluginBackendSettings: settings!.pluginBackendSettings } : {}), ...(settings!.pluginBackendsLeased?.length ? { pluginBackendsLeased: settings!.pluginBackendsLeased } : {}) } : {}),
            // The switch's own words while its host service runs here as it left it (switch-held.ts).
            ...switchWordsFor(readState()[hostKey], p),
          },
        }
        specAsOf.set(spec, settingsAt)
        return spec
      }
      // A newer build of this Mac waits while the program that works there reports (update-hold.ts):
      // the host keeps it, with the settings of now, and nothing is sent.
      // A host on only by default, with nothing of this Walnut yet: one starts only where it runs
      // well (eligibility.ts). The person's own switch, the tunnel placed there, and a host where a
      // follower was ever set up (its port is kept, or its daemon runs one) skip it: a running
      // follower's own memory must never read as the host's lack of it.
      let known: HostTarget | undefined
      // Without a copy (copyless.ts): a turned-off host, a host too small for a copy, or one that ran so
      // before (looked at again each time: it may have grown, or the experiment may be off now).
      let copyless = false
      const wasCopyless = programIsCopyless(readState()[hostKey]?.working)
      if (offCopyless || wasCopyless || await firstOnByDefault(host, settings!)) {
        const out = await host.runRemoteScript(roomProbeScript(deps.hostRoot ?? HOST_ROOT), 15_000)
        const judged = judgeFollowerRoom(out, deps.floors ?? FOLLOWER_FLOORS)
        let target: HostTarget | null = null
        try { target = parseHostTarget(out) } catch { target = null }
        if (offCopyless || ('gate' in judged && copylessGate(judged.gate.reason))) {
          const unfit = !(offCopyless || await wantsCopyless()) ? 'off'
            : !replica ? 'it runs the plain host server, which has no service' : copylessUnfit(host, target, oneServiceHere(host), await serviceRefused(hostKey))
          if (unfit === null) { copyless = true; known = target ?? undefined }
          else if (unfit !== 'off' && !offCopyless) log.session.info('host server: a host too small for a copy cannot run without one yet', { host: hostKey, why: unfit })
          else if (offCopyless) {
            log.session.info('host server: a turned-off host stays off, it cannot run without a copy', { host: hostKey, why: unfit })
            return offNow()
          }
        }
        if (!copyless && 'gate' in judged) {
          // The service ran without a copy here and no longer may: back to the daemon alone.
          if (wasCopyless && !(await takeDown(hostKey, host, 'off'))) return
          noteCopyless(hostKey, false)
          notEligible(hostKey, judged.gate.reason, judged.gate.message, { again: judged.gate.again ? 'gate' : null, room: judged.gate.room })
          return
        }
        if (!copyless && 'target' in judged) known = judged.target
      }
      noteCopyless(hostKey, copyless)
      if (copyless) log.session.info('host server: the host runs the service without a copy', { host: hostKey, why: offCopyless ? 'turned off' : 'too small for a copy' })
      // A host's one Walnut service is this Walnut's follower itself (one-service-mode.ts): no app of
      // its own is installed there; the spec is still sent (the service starts from it, and a daemon
      // put back starts the follower from it), and its status is read over the same server.status.
      // The switch's program as this server would send it: a placed plugin backend or copies turned off change its env.
      const sentAsIs = (p: WorkingProgram) => JSON.stringify(withPluginBackends(withCopies(p, copyless), [...backends, ...ownBackends]).env) === JSON.stringify(p.env)
      const held = (replica ? serviceHolds(host) : null) ?? await switchHeld(host, replica, retry, sentAsIs) ?? await heldBuild(host, replica, retry)
      if (held) {
        const heldRuns = withCopies(held.working, copyless)
        set(hostKey, stepPatch(hostKey, { phase: 'starting', message: 'Starting the server on the host.', port: held.rec.publicPort, copyless: copyless || undefined }))
        await holdDoor(host)
        await configure(host, await specOf(heldRuns, held.rec.publicPort), isReplica(heldRuns))
        if (heldRuns !== held.working) updateRecord(hostKey, (r) => { r.working = heldRuns })
        await afterConfigure(host, isReplica(heldRuns), copyless)
        const missed = await firstReport(host, heldRuns.log)
        if (missed && missed !== 'held') throw missError(hostKey, missed)
        startPoll(hostKey)
        return
      }
      const install = await ensureInstalled(host, retry, known, settings!.byDefault === true && !settings!.carriesTunnel)
      // The link may have dropped and come back as a new connection during the install.
      host = hosts.get(hostKey) ?? host
      const rec = await portsFor(host, install.program)
      set(hostKey, stepPatch(hostKey, { phase: 'starting', message: 'Starting the server on the host.', port: rec.publicPort, copyless: copyless || undefined }))
      await holdDoor(host)
      const { command, prefix } = install.program
      const hostServerEnv = hostServerEnvOf({
        dataDir: install.dataDir, runDir: install.runDir, port: rec.publicPort, leaderHome: deps.home,
        walnutId: await deps.walnutId(), label: await deps.label(hostKey),
      })
      const plain = hostProgramRun({ prefix, env: hostServerEnv, replica, hostKey, gateway: host.hasCapability(FOLLOWER_GATEWAY_CAPABILITY), copyless })
      // The old machine of a leader switch keeps its witness door in this server's own program too (its record).
      const run: Omit<WorkingProgram, 'id' | 'command' | 'cwd' | 'log'> = replica && rec.witnessDoor
        ? { ...plain, env: withMachineWitnessDoor(plain.env, { door: true, idFile: rec.witnessDoor.idFile }) } : plain
      if (settings!.program !== 'host-server' && !replica) {
        log.session.info('host server: the host would run the replica, its daemon cannot run it yet', { host: hostKey })
      }
      const fresh: WorkingProgram = { id: install.id, command, cwd: install.dataDir, log: install.logFile, ...run }
      const working = rec.working && rec.working.id !== fresh.id ? withCopies(rec.working, copyless) : undefined
      let runs = fresh
      if (!retry && working && rec.refused?.id === fresh.id) {
        // This build did not answer before: until Retry, the host keeps the one that worked.
        runs = working
        notices.set(hostKey, olderNotice(fresh.id, working.id, rec.refused.message))
        await configure(host, await specOf(working, rec.publicPort), isReplica(working))
      } else {
        // What ran before this build, by the record or by its own report: kept on the host until this one answers.
        const before = reportedId((await host.send('server.status', { home: deps.home }, 10_000).catch(() => null))?.status as HostServerStatus | undefined)
        notices.delete(hostKey)
        await configure(host, await specOf(fresh, rec.publicPort), replica)
        await afterConfigure(host, replica, copyless)
        const missed = await firstReport(host, fresh.log)
        // Kept off there for now (the machine still leads this Walnut): no verdict on this build yet; the poll sees it start.
        if (missed === 'held') { startPoll(hostKey); return }
        if (!missed) {
          updateRecord(hostKey, (r) => { r.working = fresh; delete r.refused; delete r.behindSince; delete r.fromSwitch })
          if (!deps.appDir) {
            const keep = [...new Set([fresh.id, working?.id, before].filter((k): k is string => !!k && validBuildId(k)))]
            await host.runRemoteScript(pruneScript(keep, install.rootSpec, await deps.walnutId()), 60_000)
              .catch((err: Error) => log.session.warn('host server: removing older builds on the host failed', { host: hostKey, error: err.message }))
          }
          startPoll(hostKey)
          return
        }
        if (!working) throw missError(hostKey, missed)
        // Back to the program that worked; this build waits for Retry.
        log.session.warn('host server: the new build did not answer, running the one before it', { host: hostKey, build: fresh.id, previous: working.id, error: missed })
        updateRecord(hostKey, (r) => { r.refused = { id: fresh.id, message: missed } })
        runs = working
        notices.set(hostKey, olderNotice(fresh.id, working.id, missed))
        await configure(host, await specOf(working, rec.publicPort), isReplica(working))
      }
      await afterConfigure(host, isReplica(runs), copyless)
      const missed = await firstReport(host, runs.log)
      if (missed && missed !== 'held') throw missError(hostKey, missed)
      startPoll(hostKey)
    } catch (err) {
      // This server's own stop cut the setup short: no verdict on the host, and the next start sets it up again.
      if (err instanceof StoppingHere || interruptedByShutdown(err)) return
      const message = err instanceof Error ? err.message : String(err)
      log.session.warn('host server: setup failed', { host: hostKey, error: message })
      // Two Walnuts' followers on one machine (the experiment host_service_sets): a port the other one
      // took meanwhile is chosen again, free, at the next try (portsFor), never kept for good.
      if (followerPortTaken(message) && await (await import('../../providers/service-set-leader.js')).hostServiceSetsWanted()) {
        updateRecord(hostKey, (r) => { delete (r as { publicPort?: number }).publicPort })
        log.session.info('host server: the follower\'s port was taken on the host; the next try picks another', { host: hostKey })
      }
      const refused = err instanceof Error && err.name === 'SshLoginRefusedError'
      // The link failed, not the server (no word from the host): said so, never "stopped" or "did not start".
      // An SSH step gives up long before a silent link is called down: the link is asked first, and its own failure is the cause then.
      const asked = onlyAskedHost(err)
      const link = asked && hosts.get(hostKey)?.connected ? await hosts.get(hostKey)!.send('ping', {}, LINK_ASK_MS).then(() => null, (e: unknown) => e) : null
      const cause = linkFailureKind(link) ? link : err
      const linkDown: Unanswered | undefined = err instanceof UntilRetry || refused ? undefined
        : linkFault(cause, { connected: hosts.get(hostKey)?.connected === true, hostCallOnly: asked })
      // The link went during the setup: no verdict on the host. Its view says the link is down (or the
      // reconnect's own pass sets it up again); no retry ladder, no Walnut Health item, nothing taken down.
      if (linkGone(linkDown)) {
        failedNow.delete(hostKey)
        resumeView.delete(hostKey)
        set(hostKey, hosts.get(hostKey)?.connected
          ? { phase: 'error', message: unansweredMessage(linkDown!, { during: 'setup', detail: message }), unanswered: linkDown }
          : { phase: 'waiting-for-host', message: 'The host is not connected right now.' })
        return
      }
      // No answer, and not a byte from the host all the while: the link went quiet (link-failure.ts
      // markLinkSilent). The view and the retry ladder stay; Walnut Health is not told, as the
      // link's own liveness check and alarm judge a quiet link.
      const linkSilent = linkDown === 'no-answer' && linkWasSilent(cause) && quietSetupWithinBound(hostKey, hosts.get(hostKey)?.connectionEpoch)
      failedNow.set(hostKey, { message, triesAgain: !(err instanceof UntilRetry), ...(linkDown ? { unanswered: linkDown } : {}), ...(linkSilent ? { linkSilent } : {}) })
      // The host's one service is this Walnut's follower (2026-11-24: a first report a lossy link
      // delayed past a minute took it down, and the host came back as two programs for good): a
      // failure leaves it running, never reads as "no follower there", and is only checked again.
      // The host's daemon refused it as the machine that leads this Walnut (host-server-core.ts): this
      // computer, as the probe says; trying again would only be refused again.
      const leadsHere = /this machine leads Walnut /.test(message)
      if (leadsHere) {
        failedNow.delete(hostKey)
        notEligible(hostKey, 'this-computer', LEADS_HERE)
        return
      }
      const service = await oneServiceMeant(hosts.get(hostKey) ?? host)
      if (err instanceof UntilRetry) {
        // The same file would fail the same way: it waits for Retry (or a newer build). On a host
        // that is on only by default, a file that does not run there means no follower there.
        if (err.noBuild && settings!.byDefault && !service) {
          // A proof boot that failed may have met a passing problem (a full disk, a process ended
          // for memory): tried again at a slow pace. No build for the system waits for a connect.
          notEligible(hostKey, 'no-build', `No Walnut server runs on this host: ${message.replace(/\.? Press Retry to install it again\.$/, '').replace(/\.$/, '')}. Its sessions run as before; Retry tries again, and a newer build is tried by itself.`, { again: err.proofBoot ? 'proof' : null })
          return
        }
        tryLater.clear(hostKey)
        set(hostKey, { phase: 'error', message })
        return
      }
      // A refused login is no verdict on the host: it runs again by itself, soon; anything else does
      // too, later and later. Nothing else on the host waits for either.
      // A host on only by default does not keep a server restarting under its daemon between tries,
      // and stops trying by itself at the end of the ladder.
      const byDefault = !refused && settings!.byDefault === true && !settings!.carriesTunnel && !service
      if (byDefault) await takeDown(hostKey, hosts.get(hostKey), 'failed', { keepWait: true })
      // Its status is still read meanwhile: a report that comes late shows as running at once.
      if (service) startPoll(hostKey)
      const said = linkDown ? unansweredMessage(linkDown, { during: 'setup', detail: message }) : message
      const later = retryingLater(hostKey, refused ? 'login' : 'failed', service ? `${said.replace(/\.$/, '')}; the Walnut server on the host is left running` : said, { stopAtEnd: byDefault })
      failedNow.set(hostKey, { message: said, triesAgain: later.at !== undefined, ...(linkDown ? { unanswered: linkDown } : {}), ...(linkSilent ? { linkSilent } : {}) })
      set(hostKey, { phase: 'error', message: later.message, retryAt: later.at, ...(linkDown ? { unanswered: linkDown } : {}) })
    }
  }

  /**
   * No server of this Walnut on the host: the daemon stops one it set up before (also one from
   * before a restart here), and the link, the door hold and the copy target go. False: this server
   * began to stop meanwhile, and the host stays as it was. `keepWait`: a failed start keeps its place
   * on the ladder (try-later.ts).
   *
   * `why`: only 'off' (the settings turn this host's server off: the person's switch, the host
   * removed or turned off) takes down a host whose one service is this Walnut's follower. Removing
   * that spec restarts the service, which then finds no follower spec and starts as the plain daemon
   * (host-server-core.ts configureSelf, service-entry.ts decideServiceEntry); only a daemon update
   * switches it back. Any other reason leaves such a host as it is (false).
   */
  async function takeDown(hostKey: string, host: HostServerHost | undefined, why: 'off' | 'this-computer' | 'failed', o: { keepWait?: boolean } = {}): Promise<boolean> {
    if (why !== 'off' && (why === 'failed' ? await oneServiceMeant(host) : oneServiceHere(host))) {
      log.session.warn('host server: left running, the host is (or is meant to be) this Walnut\'s one service', { host: hostKey, why })
      return false
    }
    stopPoll(hostKey)
    if (!o.keepWait) tryLater.clear(hostKey)
    if (host?.connected && host.hasCapability('host-server-v1')) {
      const st = await host.send('server.status', { home: deps.home }, 10_000).catch(() => null)
      const state = (st?.status as HostServerStatus | undefined)?.state
      if (state && state !== 'off') {
        if (await deps.frozen?.()) return false
        const reply = await host.send('server.configure', { home: deps.home, spec: null }, 15_000).catch(() => undefined)
        // Its daemon holds no spec now: no plugin runs there, and none starts again from what it kept.
        if (reply?.ok === true) backendsTaken.set(hostKey, { at: deps.now(), asOf: deps.now(), named: [] })
        log.session.info('host server: turned off, stopped on the host', { host: hostKey })
      }
    }
    dropLink(hostKey)
    configured.delete(hostKey)
    notices.delete(hostKey)
    heldUntil.delete(hostKey)
    host?.keepStreamLane?.(false)
    await deps.releaseTunnelPort(`host-server:${hostKey}`)
    return true
  }

  /** Whether this host is on only by default and nothing of this Walnut runs or ran there: the gates apply. */
  async function firstOnByDefault(host: HostServerHost, settings: HostServerSettings): Promise<boolean> {
    // The host's one service is this Walnut's follower: one runs there (its own memory is no lack of room).
    if (!settings.byDefault || settings.carriesTunnel || readState()[host.hostKey] || oneServiceHere(host)) return false
    const st = await host.send('server.status', { home: deps.home }, 10_000).catch(() => null)
    const state = (st?.status as HostServerStatus | undefined)?.state
    return !state || state === 'off'
  }

  /** A host on by default that cannot run a follower well now: its view says why, and when it is looked at again. */
  function notEligible(hostKey: string, reason: FollowerGateReason, message: string, o: { again?: 'gate' | 'proof' | null; room?: unknown } = {}): void {
    log.session.info('host server: no follower on this host by default', { host: hostKey, reason, ...(o.room ? { room: o.room } : {}) })
    const checkedAt = deps.now()
    if (!o.again) {
      // Waiting does not change it (no build for the system, too little memory in all, this
      // computer): the next connect or a Retry looks again.
      tryLater.clear(hostKey)
      set(hostKey, { enabled: true, phase: 'not-eligible', message, gate: { reason, checkedAt }, copyless: undefined })
      return
    }
    const later = retryingLater(hostKey, o.again, message)
    // A gated host runs no service without a copy (the experiment went off, or it cannot any more).
    set(hostKey, { enabled: true, phase: 'not-eligible', message: later.message, gate: { reason, checkedAt, ...(later.at !== undefined ? { recheckAt: later.at } : {}) }, copyless: undefined })
  }

  function olderNotice(id: string, older: string, why: string): string {
    return `It runs Walnut ${older}, the build before this computer's: ${id} did not answer on the host (${why}). Try again to start ${id}.`
  }

  function startPoll(hostKey: string): void {
    if (!polls.has(hostKey)) {
      const t = setInterval(() => { void poll(hostKey) }, deps.pollMs ?? HOST_SERVER_POLL_MS)
      t.unref?.()
      polls.set(hostKey, t)
    }
    followYoung(hostKey)
  }

  /**
   * The report this view holds was made in its server's first seconds (YOUNG_SERVER_MS): what it
   * starts after its first report (its session side, which the leader links its sessions' channel
   * by) shows only in a later one, so it is read again at the report's pace until it is that old,
   * not one poll later. 2026-12-15: a host's service restarted inside a hand-over's window; this
   * Mac read its first report 0.4 s before its session side started, and linked the channel only
   * at the next poll, 30 s on, after the hand-over's lost check had already given the session back
   * (tests/e2e/host-judge-handover-restart-e2e.test.ts W3). Both times are the host's own clock.
   * Every status read ends here (refreshStatus), so a restart the link outlives (a host whose process manager runs
   * apart from its server) is followed once a poll sees it, and each start (its startedAt) gets its
   * own looks, even after the last start's report stopped moving while still young.
   */
  function followYoung(hostKey: string): void {
    const v = view(hostKey)
    const startedAt = (v.server as { startedAt?: unknown } | null | undefined)?.startedAt
    const reportedAt = v.daemon?.reportedAt
    const young = v.phase === 'running' && typeof startedAt === 'number' && typeof reportedAt === 'number' && reportedAt - startedAt < YOUNG_SERVER_MS
    const y = youngLooks.get(hostKey)
    if (!young || !polls.has(hostKey)) {
      if (y?.timer) clearTimeout(y.timer)
      youngLooks.delete(hostKey)
      return
    }
    const same = y?.startedAt === startedAt
    if (y?.timer) {
      if (same) return
      clearTimeout(y.timer)
    }
    // At most the looks that fit in the young window, per start: a report that stops moving ends them too.
    const every = deps.reportMs ?? HOST_SERVER_REPORT_MS
    const left = y && same ? y.left : Math.ceil(YOUNG_SERVER_MS / every)
    if (left <= 0) return
    const entry = { timer: null as ReturnType<typeof setTimeout> | null, left: left - 1, startedAt }
    // The read's own end follows on (poll).
    entry.timer = setTimeout(() => {
      entry.timer = null
      void poll(hostKey).catch(() => {})
    }, every)
    entry.timer.unref?.()
    youngLooks.set(hostKey, entry)
  }

  /** What follows a configure: the replica's spawn template, the copy target. */
  /**
   * The door a follower's streams come in by (the tunnel port trusts nothing on loopback) and the
   * stream lane. A service without a copy keeps both: its sessions' channel to this Mac rides them
   * (it has no public port and no console, which its spec and its server leave out).
   */
  async function holdDoor(host: HostServerHost): Promise<void> {
    await deps.holdTunnelPort(`host-server:${host.hostKey}`)
    host.keepStreamLane?.(true)
  }

  async function afterConfigure(host: HostServerHost, replica: boolean, copyless = false): Promise<void> {
    const hostKey = host.hostKey
    const settings = await deps.settingsOf(hostKey)
    const dataDir = (links.get(hostKey)?.spec as { cwd?: string } | undefined)?.cwd
    // A new ask on the host while the Mac is away (WP12): the spawn template its daemon
    // fills from validated fields only (spawn-template.ts, host-start-core.ts). Asks run in
    // the replica's data dir, the host's counterpart of this Mac's WALNUT_HOME.
    if (replica && dataDir) {
      try {
        const { pushHostSpawnTemplate } = await import('../../providers/spawn-template.js')
        // The same daemon process holds the template it was sent on an earlier link: a
        // reconnect sent its 60 KB again in the link's first second (host-slice-pace.ts).
        const instance = host.daemonInstanceId ?? null
        const memo = templateSent.get(hostKey)
        const unlessHash = instance && memo?.instance === instance ? memo.hash : null
        const pushed = await pushHostSpawnTemplate(host, { home: deps.home, hostKey, cwd: dataDir, bypassAllowed: settings?.askBypass === true, unlessHash })
        if (pushed && instance) templateSent.set(hostKey, { instance, hash: pushed.hash })
        else templateSent.delete(hostKey)
        if (pushed && pushed.sent) log.session.info('host server: spawn template pushed', { host: hostKey, cwd: dataDir, bypass: settings?.askBypass === true })
      } catch (err) {
        templateSent.delete(hostKey)
        log.session.warn('host server: the spawn template was not pushed; a new ask there needs this Mac', { host: hostKey, ...linkFailureFields(err) })
      }
    }
    // The copies (task store, search index) for this follower, on a stream through its daemon;
    // none for a service that keeps no copy (copyless.ts).
    const link = links.get(hostKey) ?? {}
    links.set(hostKey, link)
    if (copyless) {
      link.target?.unregister()
      delete link.target
      return
    }
    if (deps.registerTarget && !link.target) {
      link.target = deps.registerTarget(hostKey, async (body, opts) => {
        const h = hosts.get(hostKey)
        if (!h?.connected) throw markLinkFailure(new Error('the host is not connected'), 'no-link')
        const stream = await h.openStream('follower', 'replica')
        // The stream may have waited for the lane or the link: a text no longer this host's stays here.
        if (opts?.stillMay && !await opts.stillMay()) { stream.destroy(); throw new Error(SEND_WITHDRAWN) }
        return requestOver(stream, 'POST', '/bridge/replica', Buffer.from(JSON.stringify(body)), opts?.timeoutMs ?? 60_000)
      }, async () => (await deps.settingsOf(hostKey))?.copies)
      // Already running (a server that ran on through this Mac's restart): no phase change will say so.
      const v = view(hostKey)
      const answeringPid = (v.server as { pid?: unknown } | null | undefined)?.pid
      // Only the process that reports: a replaced one is told by its own report's phase change.
      if (v.phase === 'running' && (typeof answeringPid !== 'number' || answeringPid === v.daemon?.pid)) {
        link.target.ready(v.daemon?.pid === undefined || v.daemon.pid !== link.ranAs)
        link.ranAs = v.daemon?.pid
      }
    }
  }

  async function poll(hostKey: string): Promise<void> {
    const host = hosts.get(hostKey)
    if (!host?.connected || running.has(hostKey)) return
    const was = view(hostKey).phase
    try {
      const status = await refreshStatus(host)
      // A switch's program held here that stopped, or could not be told running over two polls 30 s apart: this
      // server's own program goes out now (switch-held.ts). One failed or stale read is no verdict.
      const working = switchHolding.has(hostKey) ? readState()[hostKey]?.working : undefined
      const look = working ? switchLook(status, working) : null
      if (look && !switchRuns(look, unsureSince(hostKey, look), deps.now())) {
        switchHolding.delete(hostKey)
        heldUntil.delete(hostKey)
        await reconcile(hostKey)
        return
      }
    } catch (err) {
      const linkDown = linkFault(err, { connected: host.connected })
      const raw = err instanceof Error ? err.message : String(err)
      // The link's failure changes only a running view, as a status read's does (refreshStatus).
      if (!linkDown) set(hostKey, { phase: 'error', message: raw })
      else if (view(hostKey).phase === 'running') set(hostKey, { phase: 'error', message: unansweredMessage(linkDown), unanswered: linkDown })
    }
    // A report that came late (a slow link after a failed setup): it runs, so the setup waits no more
    // and Walnut Health hears it settled, as a reconcile that ends running says.
    if (was !== 'running' && view(hostKey).phase === 'running') {
      tryLater.clear(hostKey)
      deps.health?.settled(hostKey)
    }
    // A held build goes once its window passed, or once the program there is too old for the copies.
    // Once per hold: an install that then fails waits for the next connect, deploy or Retry.
    const until = heldUntil.get(hostKey)
    if (until === undefined) return
    const tooOld = deps.now() >= until ? null : await deps.copiesNeedNewer?.(hostKey).catch(() => null) ?? null
    if (deps.now() < until && !tooOld) return
    heldUntil.delete(hostKey)
    await reconcile(hostKey)
  }

  /**
   * Serialized per host; a call while one runs makes it run once more. `retry`:
   * the person asked (Retry): a failed install and a refused build are tried again.
   */
  /**
   * What a host's view said when its link dropped while a reconcile ran there (an upload or an
   * install goes on over its own connections): put back when the link returns, so the view
   * never reads "not connected" for the whole upload (2026-10-31: nine minutes).
   */
  const resumeView = new Map<string, { phase: HostServerPhase; message?: string }>()

  /** True once the host's link is up again, within LINK_BACK_MS. */
  async function linkBack(hostKey: string): Promise<boolean> {
    const until = deps.now() + LINK_BACK_MS
    while (!hosts.get(hostKey)?.connected) {
      if (deps.now() > until) return false
      await new Promise((r) => setTimeout(r, deps.installPollMs ?? 2_000))
    }
    return true
  }

  /**
   * This Walnut's follower on the host as the one Walnut service needs it (one-service-mode.ts): the
   * full follower program running (the spec the service starts from), none (why), or not settled.
   */
  function followerFact(hostKey: string): FollowerFact {
    // Another name of a daemon reaches the same machine, whose follower its keeper sets up: the
    // machine's mode is one decision, read from the keeper's follower, never from this row's own
    // "another name" view: with box-two a second name of box-one, that view reads "none", which would
    // ask a machine box-one runs as one service to go back to two programs, and Walnut Health would
    // count it.
    const keeper = keeperOf.get(hostKey)
    return ownFollowerFact(keeper && keeper !== hostKey ? keeper : hostKey)
  }

  function ownFollowerFact(hostKey: string): FollowerFact {
    const v = views.get(hostKey)
    if (!v || !lastSettings.has(hostKey)) return { kind: 'unknown' }
    if (v.phase === 'running') {
      if (v.program === 'replica') return { kind: 'replica' }
      return {
        kind: 'none',
        why: v.program === 'fallback' ? 'its Walnut server runs its fallback program after a crash loop' : 'its Walnut server is the plain host server, not the full follower',
      }
    }
    // Turned off there by the person: their choice, nothing for Walnut Health.
    if (v.phase === 'off') return { kind: 'none' }
    const said = v.message?.trim().replace(/\.$/, '')
    if (v.phase === 'not-eligible') return { kind: 'none', why: `the host is not eligible for this Walnut's server${said ? ` (${said})` : ''}` }
    if (v.phase === 'unsupported') return { kind: 'none', why: `this Walnut's server cannot run there${said ? ` (${said})` : ''}` }
    return { kind: 'unknown' }
  }

  function reconcile(hostKey: string, opts: { retry?: boolean; soft?: boolean } = {}): Promise<void> {
    if (opts.retry) retries.add(hostKey)
    if (!opts.soft) hard.add(hostKey)
    const current = running.get(hostKey)
    if (current) { rerun.add(hostKey); return current }
    const run = (async () => {
      do {
        rerun.delete(hostKey)
        const retry = retries.delete(hostKey)
        const soft = !hard.delete(hostKey)
        failedNow.delete(hostKey)
        passes.set(hostKey, (passes.get(hostKey) ?? 0) + 1)
        await reconcileOnce(hostKey, retry, soft)
        const { phase } = view(hostKey)
        // A setup that runs, or is off, waits no more (an error, a gate or an open question keeps its wait).
        if (phase === 'running' || phase === 'off') tryLater.clear(hostKey)
        // Walnut Health hears of a start that failed in this pass (never the person), and of one that
        // settled. A refused login is the person's sign-in, which the host's own problem line carries.
        const failed = failedNow.get(hostKey)
        failedNow.delete(hostKey)
        if (phase === 'error' && failed?.linkSilent) log.session.info('host server: setup met a quiet link; Walnut Health is not told (the link\'s own check judges it)', { host: hostKey })
        else if (phase === 'error' && failed && tryLater.pending(hostKey) !== 'login') deps.health?.failed(hostKey, failed.message, failed.triesAgain, failed.unanswered)
        else if (phase === 'running' || phase === 'off' || phase === 'not-eligible') deps.health?.settled(hostKey)
        // This Walnut's follower there is known now: the host's mode may be due a switch (one-service-mode.ts).
        // Its other names read this host's follower (followerFact): they are told too.
        if (followerFact(hostKey).kind !== 'unknown') {
          hosts.get(hostKey)?.serviceModeChanged?.()
          for (const [alias, keeper] of keeperOf) if (keeper === hostKey && alias !== hostKey) hosts.get(alias)?.serviceModeChanged?.()
        }
      } while (rerun.has(hostKey))
    })().finally(() => {
      running.delete(hostKey)
      lookedEarly.delete(hostKey)
      earlyWanted.delete(hostKey)
      // Ended while the link was down (stopping, frozen, left as configured): no step will
      // say so, and the next disconnect must not be read as the same drop.
      if (resumeView.delete(hostKey) && !hosts.get(hostKey)?.connected) {
        set(hostKey, { phase: 'waiting-for-host', message: 'The host is not connected right now.' })
      }
    })
    running.set(hostKey, run)
    return run
  }

  return {
    /** A host's daemon connected and was told which Walnut speaks. */
    connected(host: HostServerHost): Promise<void> {
      hosts.set(host.hostKey, host)
      const kept = resumeView.get(host.hostKey)
      resumeView.delete(host.hostKey)
      if (kept && running.has(host.hostKey)) set(host.hostKey, kept)
      // This computer's own daemon linked: the rows read as this computer by their id alone are judged by its word now.
      if (host.hostKey === '__local__') {
        for (const key of [...thisComputerById]) { thisComputerById.delete(key); void reconcile(key).catch(() => {}) }
        // The leader's own rows read as this computer from the config alone; looked at again once this machine's daemon is linked.
        void deps.ownRows?.().then((own) => { for (const key of own) void reconcile(key).catch(() => {}) }, () => {})
      }
      // The connect's reconcile waits for the one running; its first look does not.
      if (running.has(host.hostKey) && awaitingSettings.has(host.hostKey)) void lookEarly(host).catch(() => {})
      else if (running.has(host.hostKey)) earlyWanted.set(host.hostKey, host)
      return reconcile(host.hostKey)
    },
    disconnected(hostKey: string): void {
      stopPoll(hostKey)
      statusAnsweredAt.delete(hostKey)
      statusUnansweredAt.delete(hostKey)
      dropLink(hostKey)
      // Looks over a link that dropped say nothing of the next one: its first unsure look starts a fresh 30 s.
      switchUnsureSince.delete(hostKey)
      // Not awaited, so its failure is caught here: uncaught, it was an unhandled rejection (2026-10-28 CI).
      void deps.releaseTunnelPort(`host-server:${hostKey}`).catch((err: unknown) => {
        log.session.warn('host server: the tunnel port was not released on disconnect', { host: hostKey, error: err instanceof Error ? err.message : String(err) })
      })
      // A view the first look set running (its settings not read yet) says the link dropped too.
      if (!view(hostKey).enabled && view(hostKey).phase !== 'running') return
      const v = view(hostKey)
      if (running.has(hostKey) && v.phase === 'installing') {
        const was = { phase: v.phase, ...(v.message ? { message: v.message } : {}) }
        set(hostKey, { phase: 'waiting-for-host', message: was.message ? `${DROPPED_LINE} ${was.message}` : DROPPED_LINE })
        resumeView.set(hostKey, was)
        return
      }
      if (resumeView.has(hostKey)) return
      set(hostKey, { phase: 'waiting-for-host', message: 'The host is not connected right now.' })
    },
    reconcile,
    views: (): HostServerView[] => [...views.values()].map((v) => ({ ...v })),
    /** The link to a host's daemon while it is connected (its streams reach the server there), else null. */
    hostLink: (hostKey: string): HostServerHost | null => {
      const h = hosts.get(hostKey)
      return h?.connected ? h : null
    },
    /**
     * The program this Mac configured on a host (the walnut file there and its arguments), or
     * null: the walnut MCP mount of a session that runs there (WP12), so a cold resume on
     * the host never mounts this Mac's execPath.
     */
    programOf: (hostKey: string): { command: string; args: string[] } | null => {
      const p = configured.get(hostKey)
      return p ? { command: p.command, args: [...p.args] } : null
    },
    view: (hostKey: string): HostServerView => ({ ...view(hostKey) }),
    /** The plugin backends the spec `hostKey`'s daemon last took named, and when; null before any configure there. */
    backendsTaken: (hostKey: string): { at: number; asOf: number; named: string[] } | null => {
      const t = backendsTaken.get(hostKey)
      return t ? { at: t.at, asOf: t.asOf, named: [...t.named] } : null
    },
    followerFact,
    /** Ask the host server to start its tunnel again now (a new retry count in its settings). */
    async retryExpose(hostKey: string): Promise<void> {
      const host = hosts.get(hostKey)
      const spec = links.get(hostKey)?.spec
      if (!host?.connected || !spec) throw new Error('the server on that host is not set up')
      const n = retryCount(hostKey) + 1
      exposeRetries.set(hostKey, n)
      keepRetryCount(hostKey, n)
      const next = { ...spec, settings: { ...(spec.settings as Record<string, unknown>), exposeRetry: n } }
      const reply = await host.send('server.configure', { home: deps.home, spec: next }, 15_000)
      if (reply.ok !== true) throw new Error(`Walnut on the host refused it: ${String(reply.error ?? '')}`)
      noteConfigureAnswer(hostKey, reply.status)
      links.get(hostKey)!.spec = next
      await refreshStatus(host)
    },
    stop(): void {
      for (const key of [...polls.keys()]) stopPoll(key)
      tryLater.clearAll()
    },
  }
}

export type HostServerManager = ReturnType<typeof createHostServerManager>
