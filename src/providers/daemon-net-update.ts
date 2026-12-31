/**
 * A machine on the host network (`transport: net`) gets this server's daemon build
 * the way an SSH host does, only over the daemon link itself: there is no SSH to
 * it, and nothing on the machine updates its daemon by itself (2026-11-03: a joined
 * Mac ran a daemon 8 hours older than the server, and a fix that lived in the
 * daemon never reached it).
 *
 * When such a host connects with a daemon of another build, and that daemon is a
 * service Walnut may update (a user or cron service, the only scopes the server
 * updates on any host), the server uploads this build's daemon for the host's
 * target and runs `walnut daemon update` there (daemon-service-update.ts through
 * daemon-net-update-io.ts). The daemon is the prebuilt binary in dist/daemon-binaries
 * when this build has one for the target, else, on a compiled server (singleFile(),
 * which ships no daemon binaries), the host's walnut file of this build
 * (host-file.ts), as the SSH path's deployWalnutFile uses: it answers
 * `__daemon --version` with the daemon build. Either way the host checks the upload's
 * sha256 and that version before the service is touched. The same guards as the SSH path: never from a
 * test server, never `__local__`, never while a write is in flight, one attempt per
 * build in UPGRADE_RETRY_COOLDOWN_MS (then again later, waiting longer each time, and
 * no more automatic tries of a build after MAX_AUTO_FAILURES).
 *
 * Contested: once this server put its build there, a connect with another build means
 * something on that machine put its own back (its own Walnut's LocalDaemon updates the
 * same service to its build on every reconnect). Updating again would swap the service
 * back and forth, so the automatic update stops for that build and says so once.
 *
 * A host whose config says `autofix: false` (or a server with WALNUT_HOST_AUTOFIX=0)
 * is held: someone guards that machine and picks the moment. The hold is logged once
 * per build, and the update runs on request (`host_daemon_update`, this file's
 * `request`). WALNUT_NET_DAEMON_UPDATE=0 turns the automatic update off.
 *
 * The host's mode (one-service-mode.ts) rides this update as it rides the SSH one: a switch due on
 * the current build is an update of its own, every update carries the `--serve`/`--no-serve` words,
 * and `--serve` sends the walnut file (it holds the server), never the daemon-only binary
 * (2026-11-22: a mode due on a host network machine went to the SSH check and failed every minute).
 */
import { daemonBusyRefusal, execRunsHold } from './exec-runs-hold.js'
import { busyRetryLeftMs, busyRetryWhy, noteBusyRefusal } from './daemon-busy-retry.js'
import { NETWORK_SETTLE_WHY, networkSettleHoldMs } from './daemon-update-settle.js'
import { ACP_BUSY_FILE, acpTurnsHold, acpTurnsReason } from './acp-upgrade-hold.js'
import { behindClockRunning, daemonUpdateOverdue, daemonUpdateOverdueRead, OVERDUE_GATE_WAIT_MS } from './daemon-update-behind.js'
import { noteUpdateLate, updateServerNames } from './daemon-update-server.js'
import { DAEMON_UPDATE_GAP_RECHECK_MS, daemonUpdateGapHold, daemonUpdateMinGapMs, hostUpdateGap, type UpdateAsk } from './daemon-update-gap.js'
import { daemonBusyWhy } from './daemon-busy-words.js'
import { OVER_BUSY_NEXT_TRY } from './daemon-over-busy.js'
import { log } from '../logging/index.js'
import { HoldNews, holdLog } from './daemon-hold-news.js'
import type { HostFileTarget } from '../core/host-server/host-target.js'
import { updateRemoteDaemonService, type RemoteDaemonUpdateIo } from './daemon-service-update.js'
import { podDelivery } from '../core/pods/pod-delivery.js'
import { thisWalnutSharedVerdict, type DaemonServes } from './daemon-shared.js'
import { netDaemonUpdateTurnedOff } from './daemon-update-paths.js'
import { createNetUpdateIo, netReadText, NetUpdateHeldError, NetUpdateUnansweredError, shq, type NetUpdateConn, type NetUpdateIoOptions } from './daemon-net-update-io.js'
import { LaunchedNetUpdate, type DaemonUpdateView } from './daemon-net-update-record.js'
import { afterUpdateFailure, stageCutByLink } from './daemon-update-readback.js'
import { BUILD_BACKOFF_MS, buildBackedOff, readBuildBackoff, writeBuildBackoff, type BuildBackoffEntry } from './daemon-build-backoff.js'
import type { DaemonLinkKind } from './daemon-update-paths.js'
import type { ServesAs, ServiceModeAsk } from './one-service-mode.js'
import { netDaemonSource, type NetUpdateSource } from './daemon-net-update-source.js'
import { macosOneServiceWanted, serveSlotWhy } from './one-service-targets.js'
import { isTestPod } from '../core/pods/test-pod-name.js'
import { POD_QUIET_CAPABILITY } from '../pods/quiet.js'
import { POD_UPDATE_WAIT_MS, POD_UPDATE_WHY, takePodUpdateTurn } from '../core/pods/update-turns.js'
import { claimDaemonUpdate, daemonUpdateHeldBy, noteUpdateRunnerAtWork, peerUpdatingWhy, type ClaimEnd } from './daemon-update-claim.js'
import { serviceSetWords, setWordsDue, type LinkStanding, type SetAsk } from './service-set-leader.js'
import { provisionServiceSet, type ProvisionServe, type SetProvision } from './service-set-provision.js'
import { DARK_WAKE_HOLD_WHY, DARK_WAKE_LINK_MS, endUpdateWait, linkMayBeDarkWake, noteUpdateWait, SKIP_LOG, waitKindOf, type DaemonUpdateWait } from './daemon-update-wait.js'
import { fileBuildGapOf, noteFileBuildSent, onDaemonVersion, updateKeyBuild, updateKeyOf, updateStillDue, type FileBuildDue, type FileBuildGap } from './one-service-file-build.js'

export { localDaemonBinary, netDaemonSource, type NetSourceDeps, type NetUpdateSource } from './daemon-net-update-source.js'

/** How long a service set look waits for an update round in flight on the link. */
const PROVISION_WAIT_MS = 10 * 60_000

export { decideNetUpdate, MAX_AUTO_FAILURES, NET_UPDATE_CAPABILITIES, scopeFromStatus, type NetUpdateDecision, type NetUpdateFacts, type NetUpdateSkip } from './daemon-net-update-decide.js'
import { decideNetUpdate, MAX_AUTO_FAILURES, scopeFromStatus, type NetUpdateDecision, type NetUpdateFacts, type NetUpdateSkip } from './daemon-net-update-decide.js'

/** The one rule of both update paths for the `--walnut` words (service-set-leader.ts). */
export { setWordsDue }

export interface NetUpdateLink extends NetUpdateConn {
  readonly host: string
  readonly connected: boolean
  readonly daemonVersion: string | null
  readonly daemonStartup: string
  readonly serviceExecutable: string | null
  /** hello `served` (daemon-shared.ts); absent on an older link. */
  readonly daemonServes?: DaemonServes | null
  /** hello `startedAt` (ms epoch on the host); absent on an older link. */
  readonly daemonStartedAt?: number | null
  /** hello `dir`, where the daemon keeps its acp-busy.json; absent on an older link. */
  readonly daemonDir?: string | null
  /** The host's one Walnut service runs another file build than this leader's, as last read (one-service-file-build.ts). */
  readonly fileBuildGap?: FileBuildGap | null
  /** The hello's walnut file build (the overdue clock's running build: daemon-update-behind.ts behindClockRunning); absent on an older link. */
  readonly helloFileBuild?: string | null
  /** When the link came up (ms epoch; 0: never); absent: not known (DARK_WAKE_LINK_MS). */
  readonly linkUpSince?: number
  hasCapability(cap: string): boolean
}

/**
 * Open ACP turns on a host network machine hold its update, as on every other path (an SSH host:
 * DaemonConnection.acpTurnsOpen; this Mac: local-daemon.ts): the swap ends a running Codex turn.
 * The daemon's acp-busy.json is read over the link (fs.read), judged by the one reader and the one
 * clock (acp-upgrade-hold.ts: a turn open past ACP_UPGRADE_HOLD_MAX_MS no longer holds it). Null
 * when none is open, or when the file cannot be read (an update is never held on a guess).
 */
export async function acpTurnsHoldOverLink(c: NetUpdateLink, now: number = Date.now()): Promise<string | null> {
  if (!c.connected || !c.daemonDir) return null
  const raw = await netReadText(c)(`${c.daemonDir.replace(/\/+$/, '')}/${ACP_BUSY_FILE}`)
  const { busySids, holds, heldMs } = acpTurnsHold(c.host, raw, now)
  if (busySids.length > 0 && !holds) {
    log.session.warn('DaemonConnection: host network daemon update goes ahead over ACP turns open too long', { host: c.host, busySids, heldMs })
    return null
  }
  return acpTurnsReason(busySids)
}

export interface NetUpdaterDeps {
  conn: NetUpdateLink
  /** The experiment macos_one_service (tests); read from the config by default. */
  macos?: () => Promise<boolean>
  kind: () => DaemonLinkKind
  testServer: () => boolean
  /** This server follows a leader (core/server-role.ts isFollower). */
  follower?: () => boolean
  expectedVersion: () => string | null
  /** Why the daemon must not stop now (session or file writes in flight), or null. */
  hold: () => string | null
  /**
   * Why the host's daemon must not stop now, asked of the host, or null. Default: its host_exec
   * runs (exec-runs-hold.ts), then its open ACP turns (acpTurnsHoldOverLink).
   */
  busy?: () => Promise<string | null>
  cooldownMs: number
  /** Overdue: hold this server's file changes to the host while the swap runs (DaemonConnection); returns the release. */
  fence?: () => () => void
  /** Every host name that reaches this daemon (DaemonConnection.sameDaemonHosts): one update claim for all of them. */
  sameDaemon?: () => Promise<string[]>
  /** The other host names up on this daemon's process now, read with no I/O: with the recorded twins, the server's one name for its update clocks (daemon-update-server.ts). */
  sameDaemonNow?: () => readonly string[]
  /** The gap between automatic replacements (daemon-update-gap.ts); default from the env. */
  minGapMs?: number
  autofixOff?: () => Promise<string | null>
  /** Since when a test pod runs `build` (core/pods/test-pods.ts testPodBuildSince). */
  testPodSince?: (host: string, build: string, now: number) => Promise<number | null>
  /** The host is a machine that sleeps (a laptop); default: its profile's kind (host-down-gauge.ts hostMachineSleeps). */
  machineSleeps?: () => Promise<boolean>
  /** The host's target, read with host-target.ts's probe over exec.run (as the SSH path reads it). */
  target?: (run: (command: string, timeoutMs?: number) => Promise<string>) => Promise<HostFileTarget | null>
  source?: (t: HostFileTarget, expected: string, say: (message: string) => void, opts: { walnutFile: boolean }) => Promise<NetUpdateSource | { missing: string }>
  /** The host's mode (one-service-mode.ts), as DaemonConnection decides it for every link; absent: the host keeps its mode. */
  mode?: NetServiceModeDeps
  /**
   * Whether the host's one Walnut service is to get this leader's walnut file on the daemon version it
   * runs (one-service-file-build.ts fileBuildDue), the same rule the SSH path reads; absent: never.
   */
  fileBuild?: (requested: boolean) => Promise<FileBuildDue>
  update?: typeof updateRemoteDaemonService
  /** The host's own way to big files; default: a task pod's (core/pods/pod-delivery.ts). */
  cloud?: (host: string) => RemoteDaemonUpdateIo['cloud']
  /**
   * Service sets (service-set-move-link.ts; the experiment host_service_sets): the Walnut the lines
   * name (null: no words, as before), where the link stands, the set it is on ('' the default), and
   * the set a line named. Absent: no words.
   */
  sets?: { ask(): Promise<SetAsk | null>; standing(): Promise<LinkStanding>; set(): string; named(set: string | null): Promise<void>; check(): void; /** The link's first look at the host ended (ServiceSetLink.looked). */ looked?(): boolean }
  io?: NetUpdateIoOptions
  settleMs?: number
  recheckMs?: number
  now?: () => number
  env?: Record<string, string | undefined>
}

export interface NetServiceModeDeps {
  /** Read on a live link: a switch alone due, and the words the update carries (serviceModeAsk). */
  read(): Promise<{ due: boolean; serve?: { home: string; on: boolean } }>
  /** An update that ran asked this switch: not asked again with this build (ServiceModeAsk). */
  asked(ask: ServiceModeAsk): void
  /** This build's walnut file cannot go to the host: no offer with this build (this process only), and the build goes without it. */
  unfit(expected: string, why: string): void
}

export type NetUpdatePhase = 'idle' | 'checking' | 'running' | 'updated' | 'failed' | 'skipped' | 'held' | 'postponed'
export interface NetUpdateState {
  phase: NetUpdatePhase; host: string; running: string | null; expected: string | null; message: string; at: number; skip?: NetUpdateSkip
  /** While held by a wait with a known end (the update gap), when it ends (ms epoch). */
  until?: number
}

const MAX_BACKOFF_MS = 6 * 3600_000
/** Skips that end by themselves in an update over this link; every other one leaves the update to nobody here. */
const WAITS_ITS_TIME: ReadonlySet<NetUpdateSkip> = new Set(['recent', 'test-pod', 'pod-turn'])
/** Uploads the link cut while the host stays on one build before the next cut is a failure (Walnut Health's "3 times or more"). */
export const LINK_CUTS_BEFORE_FAILURE = 3
/** How soon an update that waits for the look at this Walnut's own service there is decided again. */
export const SET_LOOK_RECHECK_MS = 2 * 60_000
/** Tries of one build whose walnut file did not reach the host before that build goes without the switch. */
export const STAGE_TRIES_BEFORE_UNFIT = 3

/** Why another build's daemon on this link is kept (daemon-shared.ts), or null. */
export async function sharedWhy(c: Pick<NetUpdateLink, 'host' | 'daemonVersion' | 'daemonServes'>, expected: string | null, now: number): Promise<string | null> {
  if (!expected || !c.daemonVersion || c.daemonVersion === expected) return null
  const v = await thisWalnutSharedVerdict(c.host, { runningVersion: c.daemonVersion, running: c.daemonServes ?? null, now })
  return v.keep ? v.why : null
}

/** Skips a capability this server needs ends at once (UpdateGapHold.holds). */
const GAP_SKIPS: ReadonlySet<NetUpdateSkip | undefined> = new Set<NetUpdateSkip | undefined>(['recent', 'test-pod'])

/** Per host, for the server's life: the host setting that holds updates is news once per build. */
const HELD_BY_HOST_SETTING = new Map<string, HoldNews>()
function heldByHostSetting(host: string): HoldNews {
  let news = HELD_BY_HOST_SETTING.get(host)
  if (!news) HELD_BY_HOST_SETTING.set(host, news = new HoldNews(Number.POSITIVE_INFINITY))
  return news
}

export class NetDaemonUpdater {
  private timer: ReturnType<typeof setTimeout> | null = null
  private inFlight: Promise<NetUpdateState> | null = null
  private ended = 0
  private lastAttempt: { expected: string; at: number } | null = null
  /** Failed tries of one build, counted per build. */
  private failed: { expected: string; count: number } | null = null
  /** Uploads the link cut (stageCutByLink) while the host ran `from`: a postponement until LINK_CUTS_BEFORE_FAILURE. */
  private linkCuts: { from: string | null; count: number } | null = null
  /** Tries of a build whose walnut file did not reach the host: a postponement until STAGE_TRIES_BEFORE_UNFIT. */
  private stageFails: { expected: string; count: number } | null = null
  /** The build this server put on the host (its update answered ok). */
  private installed: string | null = null
  /** Ends the turn this updater's round under way took among the task pods (core/pods/update-turns.ts). */
  private endTurn: (() => void) | null = null
  /** No automatic try before this (ms epoch, wall clock: it must run out across sleep): the backoff after a failed one. */
  private retryAt = 0
  /** A build that stopped the host's daemon and did not stay serving: a day off, kept across restarts (undefined until read). */
  private notServing: BuildBackoffEntry | null | undefined = undefined
  /** What a skip already said: once per reason and build at warn, however long it lasts. */
  private readonly skipNews = new HoldNews(Number.POSITIVE_INFINITY)
  private overdueNoted: string | null = null
  /** The overdue clock as the last check read it (daemon-update-behind.ts): a late postponement names it (noteUpdateLate). */
  private behindNow: { overdue: boolean; behindMs: number; forces: boolean } = { overdue: false, behindMs: 0, forces: false }
  /** The one name this Walnut server's update clocks go by, from every host name of it (daemon-update-server.ts). */
  private get server(): string { return this.names[0] }
  /** Every name of this Walnut server, its one name first, as the last check read them (updateServerNames). */
  private namesRead: string[] | null = null
  private get names(): string[] { return this.namesRead ?? updateServerNames(this.d.conn.host, this.d.sameDaemonNow?.() ?? []) }
  /** The host's update gap state (daemon-update-gap.ts), its one place: since when a build has been held, whether it holds it now, the ask. */
  private get gap() { return hostUpdateGap(this.d.conn.host) }
  private stopped = false
  private waiters: Array<() => void> = []
  /** The update this server started there, until its record is read (daemon-net-update-record.ts), and the read's timer. */
  private readonly launched: LaunchedNetUpdate
  private readTimer: ReturnType<typeof setTimeout> | null = null
  /** What the update waits for now, and since when (daemon-update-wait.ts). */
  private waiting: DaemonUpdateWait | null = null
  /** The key of the update the last check decided (one-service-file-build.ts updateKeyOf): its wait and gap clock go by it. */
  private key: string | null = null
  state: NetUpdateState

  constructor(private readonly d: NetUpdaterDeps) {
    this.state = { phase: 'idle', host: d.conn.host, running: null, expected: null, message: '', at: 0 }
    this.launched = new LaunchedNetUpdate(d.conn.host, () => (d.now ?? Date.now)(), (expected, reason) => this.buildDidNotStay(expected, reason))
  }

  /** Its daemon update for the host's status. Read on every status frame: fields only, never expectedVersion() (a sync hash). */
  get view(): DaemonUpdateView | null { return this.launched.view(this.d.conn.connected, this.d.conn.daemonVersion, this.d.conn.fileBuildGap ?? null) }

  /** What its update waits for now (none once the host runs that build); fields only, as `view`. */
  get wait(): DaemonUpdateWait | null {
    return this.waiting && updateStillDue(this.waiting.expected, this.d.conn.daemonVersion, this.d.conn.fileBuildGap ?? null) ? this.waiting : null
  }

  /**
   * Whether this link has its server's update in hand: it runs, waits its time, or was not looked at
   * yet. False once it declined for a reason that does not pass by itself, or its try failed: then
   * another name of the server may update it (daemon-connection.ts updateGoesOverNet).
   */
  get carries(): boolean {
    if (this.stopped || this.d.testServer()) return false
    const { phase, skip } = this.state
    // No skip named: the host was not connected at the last look, and a new link looks again.
    return phase === 'skipped' ? !skip || WAITS_ITS_TIME.has(skip) : phase !== 'held' && phase !== 'failed'
  }

  /** The link came up: decide once it settled (a new link's first seconds carry its copies). */
  schedule(delayMs = this.d.settleMs ?? 20_000): void {
    if (this.stopped || this.d.kind() !== 'net') return
    // A record left by an update whose answer never came is read at once, not after the backoff its failure set.
    if (this.launched.unread) {
      if (this.readTimer) clearTimeout(this.readTimer)
      this.readTimer = setTimeout(() => { this.readTimer = null; void this.readBack(false) }, delayMs)
      this.readTimer.unref?.()
    }
    this.later(delayMs)
  }

  stop(): void {
    this.stopped = true
    for (const t of [this.timer, this.readTimer]) if (t) clearTimeout(t)
    this.timer = this.readTimer = null
  }

  /** The reconnect's timer reads only while no check runs: a check still waiting on its update reads it itself. */
  private async readBack(inCheck: boolean): Promise<void> {
    const c = this.d.conn
    if (this.stopped || !c.connected || !this.launched.unread || (!inCheck && this.inFlight)) return
    await this.launched.readBack(c, c.daemonVersion, (dir) => createNetUpdateIo(c, this.d.io).run(`rm -rf ${shq(dir)}`, 15_000), c.fileBuildGap ?? null).catch(() => {})
  }

  /**
   * The build stopped the host's daemon and did not stay serving: a day off for it, kept across
   * restarts, whether the update's answer said so in time or its record was read back later.
   */
  private buildDidNotStay(expected: string, reason: string): Promise<void> {
    const now = (this.d.now ?? Date.now)()
    this.notServing = { expected, at: now, reason }
    this.retryAt = Math.max(this.retryAt, now + BUILD_BACKOFF_MS)
    // The disk write is the promise: the host's record is removed only after it (review 5).
    return writeBuildBackoff(`net:${this.d.conn.host}`, this.notServing)
  }

  /**
   * Run it now (host_daemon_update): past the host setting's hold and the cooldown. Answers once it
   * is decided or started. `gate` (the asking task's grant) is read right before the run starts, before
   * the upload and before the handover: it throws once the asker may no longer have it run, and a
   * refusal there changes nothing on the host. `said.overBusy`: this build goes over the host's work
   * (daemon-over-busy.ts), on this try and the ones after it.
   */
  async request(waitMs = 8_000, gate?: () => void, said: UpdateAsk = {}): Promise<NetUpdateState> {
    const now = this.d.now ?? Date.now
    const until = now() + waitMs
    const expected = this.d.expectedVersion()
    // The ask goes by the update's key: with a file build due, that build too (one-service-file-build.ts).
    const key = expected && this.d.conn.connected ? (await this.fileBuildNow(true)).key ?? expected : expected
    if (this.inFlight) {
      // An update under way: the asker's words count for the tries after it (an over_busy one included).
      // The try under way keeps the decision it made, so over_busy counts from the next one (and says so).
      if (this.state.phase !== 'checking') {
        if (!key) return this.state
        gate?.()
        this.gap.ask(key, said, gate)
        return said.overBusy ? { ...this.state, message: `${this.state.message}; ${OVER_BUSY_NEXT_TRY}` } : this.state
      }
      // An automatic check still deciding: wait for it, then ask past what held it.
      await this.within(this.inFlight, waitMs)
      // Read again: the wait may have ended it.
      if (this.busy() || ['running', 'updated', 'failed'].includes(this.state.phase)) return this.state
    }
    gate?.()
    // The ask stays with its build: a hold that puts it off now does not hand it to the gap after.
    if (key) this.gap.ask(key, said, gate)
    // What held the last try (a busy daemon, say), while this one is still checking: the asker reads it in this answer.
    const before = this.wait
    const run = this.check('request', gate)
    const started = new Promise<void>((r) => { this.waiters.push(r) })
    await this.within(Promise.race([run, started]), Math.max(0, until - now()))
    return this.state.phase === 'checking' && before && before.expected === key
      ? { ...this.state, message: `${this.state.message}; the last try: ${before.why}` } : this.state
  }

  private busy(): boolean {
    return this.inFlight !== null
  }

  /**
   * The service set check and first install over this link (service-set-provision.ts), with this
   * build's daemon for the host's system staged there as an update stages it. Never while an update runs.
   * With `serve` (straight into the one Walnut service) the walnut file goes, which holds the server;
   * a build that has none for the host goes without the service, and `serve.onUnfit` says why.
   */
  async provisionSet(ask: SetAsk, opts: { refresh?: boolean; serve?: ProvisionServe } = {}): Promise<SetProvision> {
    const c = this.d.conn
    const expected = this.d.expectedVersion()
    const no = (message: string): SetProvision => ({ set: null, installed: false, ok: false, message })
    if (!expected) return no('this server names no Walnut build')
    if (!c.connected) return no('the host is not connected')
    // The link's first look and this updater's own round start together after a connect, and a round
    // asks for the look itself (attempt: sets.check): the look waits for the round, bounded, instead of
    // being refused (drill round 2, N1: refused there, the look never came back for 30 min).
    const until = (this.d.now ?? Date.now)() + PROVISION_WAIT_MS
    while (this.inFlight) {
      const left = until - (this.d.now ?? Date.now)()
      if (left <= 0) return no('a Walnut update is running on the host')
      await this.within(this.inFlight, left)
    }
    if (!c.connected) return no('the host is not connected')
    const io = { ...createNetUpdateIo(c, this.d.io), cloud: (this.d.cloud ?? podDelivery)(c.host) }
    const target = await (this.d.target ?? probeTarget)((command, ms) => io.run(command, ms)).catch(() => null)
    if (!target) return no('the host\'s system could not be read')
    const say = (message: string) => log.session.info('service set: getting the daemon file for a host network machine', { host: c.host, message })
    const lookup = (walnutFile: boolean) => (this.d.source ?? netDaemonSource)(target, expected, say, { walnutFile })
    // Straight into the service only on a Mac (a Linux set switches after its move, as before), and only as the table allows.
    let serve = opts.serve && target.startsWith('darwin-') ? opts.serve : undefined
    // The table's no is the mode decision's own reason (wantedNow): nothing is marked unfit for it.
    if (serve && serveSlotWhy(target, 'net', { macos: await (this.d.macos ?? macosOneServiceWanted)() })) serve = undefined
    let src = await lookup(!!serve)
    if (serve && 'missing' in src) {
      serve.onUnfit(src.missing.slice(0, 300))
      serve = undefined
      src = await lookup(false)
    }
    if ('missing' in src) return no(src.missing)
    return provisionServiceSet('file' in src ? { binary: src.file, base: c.serviceExecutable } : { binary: null, gz: src.gz, sha256: src.sha256, base: c.serviceExecutable }, expected, io, ask, { ...opts, serve })
  }

  private async within(p: Promise<unknown>, ms: number): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined
    await Promise.race([p.then(() => {}, () => {}), new Promise<void>((r) => { timer = setTimeout(r, ms) })])
    clearTimeout(timer)
  }

  /** The next automatic check, never before the backoff after a failure (a reconnect does not cut it short). */
  private later(ms: number): void {
    if (this.timer) clearTimeout(this.timer)
    const wait = Math.max(ms, this.retryAt - (this.d.now ?? Date.now)())
    this.timer = setTimeout(() => { this.timer = null; void this.check('auto') }, wait)
    this.timer.unref?.()
  }

  private set(phase: NetUpdatePhase, message: string, extra: Partial<NetUpdateState> = {}): NetUpdateState {
    const c = this.d.conn
    this.state = { phase, host: c.host, running: c.daemonVersion, expected: this.d.expectedVersion(), message, at: (this.d.now ?? Date.now)(), ...extra }
    // Only a gap's own skip keeps it held: any other answer decided past it, or on another hold.
    if (phase !== 'checking' && !GAP_SKIPS.has(extra.skip)) this.gap.release()
    const kind = waitKindOf(phase, extra.skip)
    if (kind !== 'keep') {
      const expected = this.waitKey()
      this.waiting = kind && expected ? noteUpdateWait(c.host, kind, message, expected, this.state.at, extra.until) : null
      if (!kind && (phase === 'updated' || extra.skip === 'current')) endUpdateWait(c.host)
    }
    if (phase !== 'checking') for (const w of this.waiters.splice(0)) w()
    return this.state
  }

  /** Checks that have ended so far, each with its decision set (a test waits for the next one instead of a clock). */
  get checksEnded(): number {
    return this.ended
  }

  private check(trigger: 'auto' | 'request', gate?: () => void): Promise<NetUpdateState> {
    if (this.inFlight) return this.inFlight
    const run = this.attempt(trigger, gate).finally(() => { this.endTurn?.(); this.endTurn = null }).catch((err) => this.set('failed', err instanceof Error ? err.message : String(err)))
      .finally(() => { this.inFlight = null; this.ended++ })
    this.inFlight = run
    return run
  }

  /** The file build due on the daemon version the host runs (fileBuildDue), and the key the update's records go by. */
  private async fileBuildNow(requested: boolean): Promise<{ due: FileBuildDue; key: string | null }> {
    const expected = this.d.expectedVersion()
    const c = this.d.conn
    const due: FileBuildDue = expected && onDaemonVersion(c.daemonVersion, expected) && this.d.fileBuild
      ? await this.d.fileBuild(requested).catch((): FileBuildDue => ({ due: false })) : { due: false }
    return { due, key: expected ? updateKeyOf(expected, fileBuildGapOf(due)) : null }
  }

  /** The key the update's wait and gap clock go by: the last check's, while it is of this build. */
  private waitKey(): string | null {
    const expected = this.d.expectedVersion()
    return expected && this.key && updateKeyBuild(this.key) === expected ? this.key : expected
  }

  private async facts(trigger: 'auto' | 'request', modeDue: boolean, overdue: boolean, file: { due: FileBuildDue; key: string | null }): Promise<NetUpdateFacts> {
    const c = this.d.conn
    const env = this.d.env ?? process.env
    const expected = this.d.expectedVersion()
    const key = file.key ?? expected
    return {
      kind: this.d.kind(), host: c.host, testServer: this.d.testServer(),
      follower: await (this.d.follower ? Promise.resolve(this.d.follower()) : defaultFollower()), expected: this.d.expectedVersion(),
      running: c.daemonVersion, startup: c.daemonStartup, serviceExecutable: c.serviceExecutable,
      has: (cap) => c.hasCapability(cap), autofixOff: await (this.d.autofixOff ?? (() => defaultAutofixOff(c.host)))(),
      turnedOff: netDaemonUpdateTurnedOff(env),
      requested: trigger === 'request', modeDue, lastAttempt: this.lastAttempt, now: (this.d.now ?? Date.now)(), cooldownMs: this.d.cooldownMs,
      shared: await sharedWhy(c, this.d.expectedVersion(), (this.d.now ?? Date.now)()),
      contested: !!this.installed && this.installed === this.d.expectedVersion() && c.daemonVersion !== this.installed,
      failedTries: this.failed && this.failed.expected === key ? this.failed.count : 0,
      daemonAgeMs: c.daemonStartedAt ? (this.d.now ?? Date.now)() - c.daemonStartedAt : null,
      minGapMs: this.d.minGapMs ?? daemonUpdateMinGapMs(env),
      gapHeldForMs: key ? this.gap.heldForMs(key, (this.d.now ?? Date.now)()) : 0,
      testPodSince: isTestPod(c.host) && c.daemonVersion ? await (this.d.testPodSince ?? defaultTestPodSince)(c.host, behindClockRunning(c.daemonVersion, c.helloFileBuild), (this.d.now ?? Date.now)()) : null,
      overdue, capNeeded: this.gap.needs(c.daemonVersion), gapAsked: !!key && this.gap.asked(key),
      fileBuild: file.due.due ? file.due.leader : null,
      fileBuildHeld: !file.due.due && file.due.why ? file.due.why : null,
    }
  }

  private async attempt(trigger: 'auto' | 'request', gate?: () => void): Promise<NetUpdateState> {
    const c = this.d.conn
    const refused = (): string | null => {
      try { gate?.(); return null } catch (err) {
        // The asker may no longer have it run: its ask goes, so the gap holds this build again (UpdateGapHold.unask).
        // By the key it was asked under (a walnut file due too: one-service-file-build.ts).
        const key = this.waitKey()
        if (key) this.gap.unask(key)
        return err instanceof Error ? err.message : String(err)
      }
    }
    if (this.stopped || !c.connected) return this.set('skipped', 'the host is not connected')
    this.set('checking', 'checking the host\'s Walnut server')
    // Back after an update whose answer never came over the link: read what it left there, also
    // one a server before this one launched (kept on disk, daemon-net-update-record.ts).
    await this.launched.load()
    await this.readBack(true)
    // The mode as decided now, from this link's hello (never a version read over SSH: there is none).
    const mode: Awaited<ReturnType<NetServiceModeDeps['read']>> = c.connected && this.d.mode ? await this.d.mode.read().catch(() => ({ due: false })) : { due: false }
    // The bound on the whole update (daemon-update-behind.ts), read before any skip so a round that
    // skips (a cooldown, the gap) still counts as seen: behind this long, the gap, the writes in
    // flight and the host_exec runs no longer hold it, and the daemon goes over its own work.
    const expectedNow = this.d.expectedVersion()
    // A one-service host on this daemon version may run another walnut file: a new build too (one-service-file-build.ts).
    const file = c.connected ? await this.fileBuildNow(trigger === 'request') : { due: { due: false } as FileBuildDue, key: expectedNow }
    this.key = file.key
    // The asked build runs there: its ask is done (UpdateGapHold.runs), and so are its forced swaps.
    if (expectedNow && c.daemonVersion) this.gap.runs(c.daemonVersion, file.key ?? expectedNow, fileBuildGapOf(file.due))
    // Only another daemon version is ever overdue: each deploy is a new walnut file, so a file build alone
    // would force a swap over a busy host's work every 3 h. A request still goes over (gap.overBusy).
    // The clock runs while any build is due, so a file build's wait counts toward the daemon version after it;
    // one clock for every host name of the server (daemon-update-server.ts).
    this.namesRead = updateServerNames(c.host, this.d.sameDaemonNow?.() ?? [])
    const otherVersion = !!expectedNow && !!c.daemonVersion && c.daemonVersion !== expectedNow
    // Only with the walnut file the host runs known (its hello names it) is a file build's wait counted.
    // A test pod is never overdue: an older build serves its tests, and going over its work would end one.
    const behind = isTestPod(c.host) ? { overdue: false, behindMs: 0 } : daemonUpdateOverdue(this.server, behindClockRunning(c.daemonVersion, c.helloFileBuild), otherVersion, (this.d.now ?? Date.now)(),
      { due: !!c.helloFileBuild && file.due.due, names: this.names })
    this.behindNow = { ...behind, forces: otherVersion }
    // The busy clock's options: `behindMs` only for another daemon version, the only update that becomes overdue.
    const busyOpts = (over: boolean) => ({ overdue: over, ...(otherVersion ? { behindMs: behind.behindMs } : {}), names: this.names })
    const facts = await this.facts(trigger, mode.due, behind.overdue, file)
    if (this.notServing === undefined) this.notServing = await readBuildBackoff(`net:${c.host}`)
    if (trigger === 'auto' && file.key && buildBackedOff(this.notServing, file.key, (this.d.now ?? Date.now)())) {
      this.retryAt = Math.max(this.retryAt, this.notServing!.at + BUILD_BACKOFF_MS)
      if (!this.stopped) this.later(0)
      return this.set('failed', `this build did not stay serving on the host, so it is tried again in a day or with a newer build: ${this.notServing!.reason}`)
    }
    const first = decideNetUpdate(facts)
    if (first.go === false) return this.skipped(first, trigger)
    // Service sets: another Walnut's daemon while this one has its own set there (its sessions move;
    // the shared one is left as it is), or the set not known yet (the link's first look finds it).
    const setAsk = this.d.sets ? await this.d.sets.ask() : null
    const standing = setAsk ? await this.d.sets!.standing() : 'unknown'
    // An unknown set holds only until the link's first look ended (low 15): then it is an older host or a failed look.
    if (setAsk && (standing === 'shared' || (standing === 'unknown' && !(this.d.sets!.looked?.() ?? false)))) {
      this.d.sets!.check()
      return this.skipped({ go: false, skip: 'service-set', why: standing === 'shared'
        ? 'the Walnut server there is another Walnut\'s, and this Walnut moves to its own service there'
        : 'which service on that machine is this Walnut\'s is not known yet',
      // The end of that look calls no update by itself (a move does: it links again), so it is asked again here.
      ...(standing === 'unknown' ? { retryInMs: SET_LOOK_RECHECK_MS } : {}) }, trigger)
    }
    const set = setAsk ? this.d.sets!.set() : ''
    // The update line names the Walnut only where the watched set is the one its CLI picks (setWordsDue).
    const lineAsk = setWordsDue(setAsk, standing, set) ? setAsk : null
    const words = serviceSetWords(lineAsk)
    // Its runner may still be in its check; a second update would swap the service under it.
    if (this.launched.unread) { noteUpdateRunnerAtWork(c.host); return this.postpone('the previous Walnut update is still running on the host') }
    const expected = facts.expected!
    // What this update's records go by (its file build too, when one is due).
    const key = file.key ?? expected
    if (behind.overdue && this.overdueNoted !== expected) {
      this.overdueNoted = expected
      log.session.warn('DaemonConnection: host network daemon update overdue; it goes ahead over the work that held it', {
        host: c.host, running: c.daemonVersion, expected, behindMs: behind.behindMs,
      })
    }
    // Overdue, or asked with over_busy (host_daemon_update): the CLI goes over the daemon's own work, in at most a minute (daemon-over-busy.ts).
    // An over_busy ask stops forcing after MAX_FORCED_TRIES such swaps of its build (UpdateGapHold.overBusy).
    const goesOver = behind.overdue || this.gap.overBusy(key)
    if (goesOver && !behind.overdue) log.session.info('DaemonConnection: host network daemon update asked over busy; it goes over the work in progress there', { host: c.host, running: c.daemonVersion, expected })
    // The last try of any name of this server was refused as busy (daemon-busy-retry.ts, the server's one clock):
    // none before its wait ends, a new server's first included; said before the peer check, so the reason is the
    // server's, never the other name's. Someone's own request (host_daemon_update) asks now.
    const busyLeft = trigger === 'auto' ? busyRetryLeftMs(this.server, c.daemonVersion ?? '', busyOpts(goesOver), (this.d.now ?? Date.now)()) : 0
    if (busyLeft > 0) return this.postpone(busyRetryWhy(busyLeft), busyLeft)
    // Another host name of this daemon is updating it (daemon-update-claim.ts): nothing goes up from here. Asked
    // over the work, a refused try of that name no longer holds this one (ClaimAsk.overBusy).
    const peer = await daemonUpdateHeldBy(c.host, () => this.sameDaemonNames(), Date.now(), { overdue: behind.overdue, overBusy: goesOver })
    if (peer) return this.postpone(peerUpdatingWhy(peer))
    // Right after a wake or a network change the upload would take the links a person waits on
    // (daemon-update-settle.ts): an automatic one waits, unless the gap would let it go at once.
    const settleMs = await networkSettleHoldMs({
      host: c.host, expected, running: c.daemonVersion, asked: trigger === 'request' || this.gap.asked(expected),
      overdue: goesOver, needs: !!facts.capNeeded, modeDue: mode.due, fileDue: file.due.due, now: (this.d.now ?? Date.now)(),
    })
    if (settleMs > 0) return this.postpone(NETWORK_SETTLE_WHY, settleMs + 5_000)
    // A young link to a machine that sleeps may be a dark wake's (daemon-update-wait.ts DARK_WAKE_LINK_MS):
    // the upload would be cut when the machine sleeps again a few seconds on, every wake of a shut lid.
    // An automatic try waits until the link outlived any dark wake; someone's own request (and its retries) goes now.
    const youngMs = trigger === 'auto' && !this.gap.asked(expected) ? await this.darkWakeHoldMs() : 0
    if (youngMs > 0) return this.postpone(DARK_WAKE_HOLD_WHY, youngMs + 5_000)
    // One that lacks what this server needs cannot be used until it is updated: it waits for no turn. One
    // that only cannot say yet that it is idle works as before, and every pod of an older build is one.
    if (trigger === 'auto' && (!facts.capNeeded || facts.capNeeded === POD_QUIET_CAPABILITY)) {
      this.endTurn = takePodUpdateTurn(c.host)
      if (!this.endTurn) return this.skipped({ go: false, skip: 'pod-turn', why: POD_UPDATE_WHY, retryInMs: POD_UPDATE_WAIT_MS }, trigger)
    }
    const holds = async (): Promise<string | null> => {
      if (!goesOver) return this.d.hold() ?? await this.hostBusy()
      // Overdue: the writes in flight get a moment to end (as on the SSH path), then go over the rest.
      const until = Date.now() + OVERDUE_GATE_WAIT_MS
      while (this.d.hold() && Date.now() < until) await new Promise((resolve) => setTimeout(resolve, 1_000))
      return null
    }
    // Overdue, the old daemon may be restarted unprepared, and an older one's shutdown does not
    // wait for a file write: from the launch on (after the upload), this server's file changes
    // wait for the swap (daemon-over-busy.ts).
    let release: (() => void) | undefined
    let forced = false
    const io = { cloud: (this.d.cloud ?? podDelivery)(c.host), ...createNetUpdateIo(c, {
      ...this.d.io,
      beforeLaunch: async () => {
        const no = !c.connected ? 'the link dropped' : refused() ?? await holds()
        if (no === null && goesOver && !release) release = this.d.fence?.()
        // A swap over the host's work, counted for the over_busy ask's bound (the SSH path counts the same).
        if (no === null && goesOver && !forced) { forced = true; this.gap.forcedTry(key) }
        return no
      },
      cancelled: () => this.stopped,
      // By the update's key: its read back judges and holds that build (a walnut file due too), never the daemon version alone.
      onLaunched: (directory) => this.launched.started(directory, key, c.daemonVersion),
    }) }
    const held = await holds()
    if (held) return this.postpone(held)
    // The status runs the host's own executable, which may predate sets: it names the Walnut only for
    // this Walnut's own set (a sets build installed it); the default set's status is today's line.
    const scope = scopeFromStatus(await io.run(`${shq(facts.serviceExecutable!)} walnut daemon status${set ? words : ''} 2>/dev/null || true`, 60_000))
    if (!('scope' in scope)) return this.skipped({ go: false, skip: 'unmanaged', why: scope.why }, trigger)
    // Only now the lookups: the probe is one more command, and the walnut file may be a download or a build.
    facts.target = await (this.d.target ?? probeTarget)((command, ms) => io.run(command, ms)).catch(() => null)
    const say = (message: string) => log.session.info('DaemonConnection: getting the walnut file for a host network daemon', { host: c.host, message })
    const lookup = (t: HostFileTarget, walnutFile: boolean) => (this.d.source ?? netDaemonSource)(t, expected, say, { walnutFile })
    // `--serve` needs the walnut file (it holds the server), as the SSH path's slot does; so does a file build due.
    let serve = mode.serve
    // Only a system the one table lets take it (one-service-targets.ts: a Mac with macos_one_service on).
    // The table's no is the mode decision's own reason (wantedNow): nothing is marked unfit for it.
    if (serve?.on && facts.target && serveSlotWhy(facts.target, 'net', { macos: await (this.d.macos ?? macosOneServiceWanted)() })) {
      serve = undefined
      facts.modeDue = false
    }
    facts.source = facts.target ? await lookup(facts.target, serve?.on === true || (file.due.due && serve?.on !== false)) : { missing: 'unknown system' }
    if (serve?.on && facts.target && 'missing' in facts.source) {
      // No walnut file of this build for the host: no offer with this build (Walnut Health says why), the build goes as before.
      this.d.mode?.unfit(expected, facts.source.missing.slice(0, 300))
      serve = undefined
      facts.modeDue = false
      if (c.daemonVersion !== expected) facts.source = await lookup(facts.target, false)
    }
    const decision = decideNetUpdate(facts)
    // A lookup that found nothing waits a cooldown too: it may have been a download.
    this.lastAttempt = { expected: key, at: (this.d.now ?? Date.now)() }
    if (decision.go !== true) return this.skipped(decision as Extract<NetUpdateDecision, { go: false }>, trigger)
    const src = decision.source
    // The status and the lookups took time: the asker's grant is read again before the upload.
    const no = refused()
    if (no) return this.skipped({ go: false, skip: 'refused', why: no }, trigger)
    const from = c.daemonVersion
    const asked: ServesAs | null = serve ? (serve.on ? 'walnut-serve' : 'daemon') : null
    // Claimed for every name of this daemon before the first upload byte; the lookups above took time.
    const claim = await claimDaemonUpdate(c.host, () => this.sameDaemonNames(), Date.now(), { overdue: behind.overdue, overBusy: goesOver })
    if ('heldBy' in claim) return this.postpone(peerUpdatingWhy(claim.heldBy))
    // Kept for the settle window once the update went through or may still run on the host (its answer
    // lost); 'held' when the host refused it before it changed anything (this name asks again, its file
    // already on the host: the others wait for it within their turn); a failure, or 'own-path' (this
    // link's own way there failed: a cut upload, a file that did not reach the host), frees them at once.
    // Every end is classified in tests/providers/daemon-update-held-ratchet.test.ts.
    let claimKept: ClaimEnd = false
    try {
      // Asked again with the claim held: another name's try may have been refused as busy while this one claimed.
      const busyNow = trigger === 'auto' ? busyRetryLeftMs(this.server, c.daemonVersion ?? '', busyOpts(goesOver), (this.d.now ?? Date.now)()) : 0
      if (busyNow > 0) { claimKept = 'busy'; return this.postpone(busyRetryWhy(busyNow), busyNow) }
      log.session.info('DaemonConnection: updating a host network machine\'s daemon over its link', {
        host: c.host, from, expected, scope: scope.scope, target: decision.target, source: 'file' in src ? 'daemon binary' : `walnut file ${src.id}`, trigger,
        ...(asked ? { mode: asked } : {}), ...(file.due.due ? { fileBuild: { running: file.due.host, to: file.due.leader } } : {}),
      })
      this.set('running', `uploading ${expected} and updating its ${scope.scope} service`)
      await (this.d.update ?? updateRemoteDaemonService)('file' in src ? { binary: src.file, base: facts.serviceExecutable } : { binary: null, gz: src.gz, sha256: src.sha256, base: facts.serviceExecutable }, expected, io, scope.scope, {
        overBusy: goesOver,
        // The build's hold before its record (the staging dir) is removed on the host.
        onBuildFailed: (error) => this.buildDidNotStay(key, error.message.slice(0, 300)),
        ...(serve ? { serve } : {}),
        ...(lineAsk ? { walnut: lineAsk, ...(set ? { set } : {}), onServiceSet: (named: string | null) => this.d.sets!.named(named) } : {}),
      })
      claimKept = true
    } catch (err) {
      // The upload was paid for: the next try waits a cooldown, it is not a failure.
      // Read from its record after the launch too (a probation, the install lock): answered, and no failure.
      if (err instanceof NetUpdateHeldError) {
        if (err.runnerAtWork) noteUpdateRunnerAtWork(c.host)
        claimKept = 'held'
        if (forced) this.gap.forcedTryUndone(key)
        this.lastAttempt = null
        this.launched.answered()
        this.launched.outcome(key, null)
        return this.postpone(err.message, this.d.cooldownMs)
      }
      const msg = err instanceof Error ? err.message : String(err), deferredAt = msg.indexOf('update deferred: ')
      // The build stopped the daemon and did not stay serving (daemon-service-update.ts): a day, kept
      // across restarts, written before the record goes (a server killed in between keeps one of
      // them). 2026-11-04 review: 10, 20, 40 min ... each try stopped the healthy daemon again.
      const buildFailed = (err as { buildFailed?: unknown }).buildFailed === true
      if (buildFailed) void this.buildDidNotStay(key, msg.slice(0, 300))
      // Unanswered: the record stays on the host, read when it is back; any other end is read already.
      if (!(err instanceof NetUpdateUnansweredError)) this.launched.answered()
      // The answer never came: the update may still run there, so the other names wait it out too.
      else claimKept = true
      // This updater was stopped while the host's runner works (its link closed, or this server is
      // stopping for a deploy): nothing failed here, and the record the runner leaves is read back
      // once the host is back, which judges it (an error there if it did not go through).
      // 2026-11-29: a deploy restart mid-update logged "update failed" and kept a health alarm on,
      // while the next server read the record back as a busy daemon that changed nothing.
      // Not a put-off: a stopped updater asks nothing again; whoever reaches the host next reads the record.
      if (err instanceof NetUpdateUnansweredError && this.stopped) {
        const why = 'this server stopped waiting for the update (its link closed or the server is stopping); the runner goes on on the host, and its record is read back once the host is back'
        log.session.info('DaemonConnection: host network daemon update left to its runner on the host', { host: c.host, from, expected, why })
        return this.set('running', why)
      }
      // 2026-11-04: deferred on the host (launchd starting no jobs in a dark wake), so nothing changed there: no failure, asked again after the cooldown.
      if (deferredAt >= 0) {
        claimKept = 'held'
        if (forced) this.gap.forcedTryUndone(key)
        this.launched.outcome(key, null)
        return this.postpone(msg.slice(deferredAt), this.d.cooldownMs)
      }
      // The daemon refused before it changed anything (busy, or its drain ran out): asked again,
      // not a failure that gives the build up after a few, on the busy clock (daemon-busy-retry.ts).
      // Overdue, within a few minutes; otherwise not before the cooldown, since a try may upload again.
      // On the server's one clock: every host name of it waits it out, and the claim is freed ('busy').
      if (!buildFailed && daemonBusyRefusal(err)) {
        claimKept = 'busy'
        this.lastAttempt = null
        this.launched.outcome(key, null)
        // A try begun before the bound and refused after it is overdue now: its next try comes within
        // minutes, not after the cooldown (2026-12-11: clouddev's try of 05:56Z, refused at 06:03Z, waited 10 min).
        const at = (this.d.now ?? Date.now)()
        const overNow = goesOver || (otherVersion && daemonUpdateOverdueRead(this.server, behindClockRunning(c.daemonVersion, c.helloFileBuild), at))
        const wait = noteBusyRefusal(this.server, from ?? '', busyOpts(overNow), at)
        return this.postpone(daemonBusyWhy(err, { host: c.host, forced: goesOver }),
          overNow ? wait : Math.max(this.d.cooldownMs, wait))
      }
      // The link dropped while the new daemon was put on the host (a cut upload, a command lost
      // with the link): nothing changed there and the next connection tries again, as the SSH path
      // postpones its stage failures. 2026-11-18: all 13 "update failed" errors of 3 days were such
      // cuts, each in the same millisecond as the link's drop. A link that cuts every try is a failure.
      if (!buildFailed && stageCutByLink(err, c.connected)) {
        // Counted per running build, not per new one: a host whose link cuts every upload stays
        // behind across deploys, and that is still said as a failure after a few.
        const cuts = this.linkCuts?.from === from ? this.linkCuts.count + 1 : 1
        this.linkCuts = { from, count: cuts }
        if (cuts < LINK_CUTS_BEFORE_FAILURE) {
          claimKept = 'own-path'
          this.launched.outcome(key, null)
          return this.postpone(`the link dropped while the new build was put on the host, so nothing changed there (${msg.split('\n')[0].slice(0, 200)})`, this.d.cooldownMs)
        }
      }
      // Nothing went onto the host (DaemonUpdateStageError, by name as on the SSH path). A walnut file
      // that did not go there is tried again after the cooldown (a passing fault: a full disk, a slow link);
      // the third try of the same build takes the offer away for it, and the build is asked again without it.
      const staging = err instanceof Error && err.name === 'DaemonUpdateStageError'
      if (staging && serve?.on) {
        const tries = this.stageFails?.expected === expected ? this.stageFails.count + 1 : 1
        this.stageFails = { expected, count: tries }
        claimKept = 'own-path'
        this.lastAttempt = null
        this.launched.outcome(key, null)
        const first = msg.split('\n')[0].slice(0, 200)
        if (tries < STAGE_TRIES_BEFORE_UNFIT) {
          return this.postpone(`the walnut file did not reach the host (try ${tries} of ${STAGE_TRIES_BEFORE_UNFIT}), so nothing changed there; tried again after the cooldown (${first})`, this.d.cooldownMs)
        }
        this.d.mode?.unfit(expected, msg.slice(0, 300))
        return this.postpone(`the walnut file could not be put on the host, so the update goes without the switch (${first})`)
      }
      // A switch whose update failed past its staging is not asked again with this build (each try restarts the host's service).
      if (asked && !staging) this.d.mode?.asked({ expected, want: asked, failed: msg.split('\n')[0].slice(0, 300) })
      this.failed = { expected: key, count: this.failed?.expected === key ? this.failed.count + 1 : 1 }
      const count = this.failed.count
      this.launched.outcome(key, msg)
      const retryInMs = buildFailed ? BUILD_BACKOFF_MS : Math.min(this.d.cooldownMs * 2 ** (count - 1), MAX_BACKOFF_MS)
      log.session.error(`DaemonConnection: host network daemon update failed; ${afterUpdateFailure(err)}`, {
        host: c.host, from, expected, error: msg.slice(0, 600), failures: count, retryInMs,
      })
      this.retryAt = (this.d.now ?? Date.now)() + retryInMs
      if (!this.stopped) this.later(0)
      return this.set('failed', msg)
    } finally { release?.(); claim.release(claimKept) }
    this.failed = null
    this.linkCuts = null
    this.stageFails = null
    this.retryAt = 0
    this.installed = expected
    // The switch went with an update that ran: not asked again with this build, whatever the host chose.
    if (asked) this.d.mode?.asked({ expected, want: asked })
    // So did this leader's walnut file: a host still on another one after it is not sent it again by itself.
    // By every name of the daemon (the claim's), so another name of the same service does not send it once more.
    if (file.due.due) noteFileBuildSent(await this.sameDaemonNames(), file.due.leader)
    this.launched.answered()
    this.launched.outcome(key, null)
    log.session.info('DaemonConnection: host network machine\'s daemon updated', { host: c.host, from, expected })
    return this.set('updated', `its Walnut server was updated to ${expected}`)
  }

  private skipped(d: Extract<NetUpdateDecision, { go: false }>, trigger: 'auto' | 'request'): NetUpdateState {
    const c = this.d.conn
    if (d.skip === 'held') {
      const expected = this.d.expectedVersion()
      // Said once per build and host for this server: an updater is made per connection, and a
      // host whose link drops (2026-11-14: 62 a day for one home machine) said it again at each.
      holdLog(heldByHostSetting(c.host), expected ?? '', 'held by the host setting', 'DaemonConnection: daemon update held by the host setting', { host: c.host, running: c.daemonVersion, expected, why: d.why })
      return this.set('held', d.why, { skip: d.skip })
    }
    // A skip that ends by itself (the gap after a daemon started, the cooldown, a lookup that may
    // pass) is decided again when it ends, not at the next reconnect, which a steady link never makes.
    if (d.retryInMs && !this.stopped) {
      const expected = this.waitKey()
      if (GAP_SKIPS.has(d.skip) && expected && d.until) this.gap.held(expected, d.until, (this.d.now ?? Date.now)())
      // A gap is decided again at least every DAEMON_UPDATE_GAP_RECHECK_MS, so the 3 h bound's clock stays seen.
      this.later(GAP_SKIPS.has(d.skip) ? Math.min(d.retryInMs + 5_000, DAEMON_UPDATE_GAP_RECHECK_MS) : d.retryInMs + 5_000)
    }
    // A warning once per reason and build (a link that comes back every few minutes would say it every
    // time), each time for one asked for, and never for a skip that is as designed (SKIP_LOG).
    const level = SKIP_LOG[d.skip]
    if (level) {
      const expected = this.d.expectedVersion()
      holdLog(trigger === 'request' ? new HoldNews() : this.skipNews, expected ?? '', d.skip, 'DaemonConnection: host network daemon not updated', {
        host: c.host, running: c.daemonVersion, expected, skip: d.skip, why: d.why, trigger,
      }, level === 'info')
    }
    return this.set('skipped', d.why, { skip: d.skip, ...(d.until ? { until: d.until } : {}) })
  }

  /** How long the link must still stay up before an automatic try, when it may be a dark wake's (0: not one). */
  private async darkWakeHoldMs(): Promise<number> {
    const upAt = this.d.conn.linkUpSince ?? 0
    const now = (this.d.now ?? Date.now)()
    if (!linkMayBeDarkWake(upAt, now)) return 0
    const sleeps = await (this.d.machineSleeps ?? (() => defaultMachineSleeps(this.d.conn.host)))().catch(() => false)
    return sleeps ? Math.max(0, upAt + DARK_WAKE_LINK_MS - now) : 0
  }

  private hostBusy(): Promise<string | null> {
    const c = this.d.conn
    return (this.d.busy ?? (async () => await execRunsHold(c, c.host) ?? await acpTurnsHoldOverLink(c, (this.d.now ?? Date.now)())))()
  }

  /** Every host name of this daemon (sameDaemonHosts), this one included; just this one when unknown. */
  private async sameDaemonNames(): Promise<string[]> {
    const host = this.d.conn.host
    try { return [...new Set([host, ...(this.d.sameDaemon ? await this.d.sameDaemon() : [])])] } catch { return [host] }
  }

  private postpone(reason: string, delayMs = this.d.recheckMs ?? 60_000): NetUpdateState {
    // A wait asked again every minute (a 2 h host_exec run) is logged when its reason changes.
    if (this.state.phase !== 'postponed' || this.state.message !== `waiting: ${reason}`) {
      log.session.info('DaemonConnection: host network daemon update postponed', { host: this.d.conn.host, reason, retryInMs: delayMs })
    }
    // Behind past the bound for a late update: one warn line now and then names why, and when it goes over the work.
    const c = this.d.conn
    noteUpdateLate(this.server, { host: c.host, ...this.behindNow, reason, expected: this.key ?? this.d.expectedVersion() ?? '', running: c.daemonVersion ?? '' }, (this.d.now ?? Date.now)())
    if (!this.stopped) this.later(delayMs)
    return this.set('postponed', `waiting: ${reason}`)
  }
}

async function defaultMachineSleeps(host: string): Promise<boolean> {
  return (await import('../core/hosts/host-down-gauge.js')).hostMachineSleeps(host)
}

async function defaultTestPodSince(host: string, build: string, now: number): Promise<number | null> {
  // A list that cannot be read holds it: a test pod works as it is.
  return (await import('../core/pods/test-pods.js')).testPodBuildSince(host, build, now).catch(() => now)
}

async function defaultFollower(): Promise<boolean> {
  return (await import('../core/server-role.js')).isFollower()
}

/** Why automatic updates are held for `host` ('config', 'env', 'config-unreadable'), or null. `load` is a test seam. */
export async function defaultAutofixOff(host: string, load?: () => Promise<{ hosts?: Record<string, unknown> } | null>): Promise<string | null> {
  const [{ autofixDisabledReason }, { getConfig }] = await Promise.all([import('../core/hosts/host-autofix.js'), import('../core/config-manager.js')])
  // A config that cannot be read holds the update: a machine someone guards is never changed on a guess.
  const config = await (load ?? (() => getConfig({ view: true })))().catch(() => null)
  if (!config) return 'config-unreadable'
  return autofixDisabledReason(process.env, config.hosts?.[host] as Parameters<typeof autofixDisabledReason>[1])
}

/** The host's target as the SSH path reads it (host-target.ts: musl, Rosetta and 32-bit systems included), over exec.run. */
async function probeTarget(run: (command: string, timeoutMs?: number) => Promise<string>): Promise<HostFileTarget | null> {
  const { parseHostTarget, targetProbeScript } = await import('../core/host-server/host-target.js')
  return parseHostTarget(await run(targetProbeScript(), 15_000)).target
}
