/**
 * One bound for a daemon update, whatever holds it.
 *
 * A clock per hold is not enough: a host whose sessions always run meets one reason or another
 * at every try, and its daemon stays on an old build. The clocks of host_exec runs (3 h) and open
 * ACP turns (6 h) each restart whenever one check does not see them, and the server's in-flight
 * commands, a connect in progress and the daemon's own refusal (a relay, an ACP worker, any
 * request of any client still open: "Daemon has active operations") have no bound of their own.
 *
 * So the bound is on the update itself: since when the host has run a daemon other than the
 * build this server would put there. A deploy while it waits does not restart it (the host is
 * still behind), the reasons taking turns do not either; a check that finds the host on this
 * build clears it. It is kept on disk beside the other hold clocks (acp-upgrade-hold.ts),
 * because every deploy is a new server. Past DAEMON_UPDATE_BEHIND_MAX_MS the update is overdue:
 * every hold in DAEMON_UPDATE_HOLDS gives way (logged), and the swap asks the daemon to go over
 * its own work (daemon-over-busy.ts): `force` on service.update for a daemon that knows it,
 * else a restart by its service; either ends the requests, ACP workers and host_exec runs still
 * open (each run's log says why), as a plain daemon restart always did. Session commands and file
 * writes in flight finish first, and the CLI sessions keep running across the swap.
 */
import { carryHoldClock, dropHoldClocks, readHoldClock, upgradeHoldClock } from './acp-upgrade-hold.js'

export const DAEMON_UPDATE_BEHIND_MAX_MS = 3 * 60 * 60_000

/**
 * A host behind is checked at least every 15 minutes while its server runs (the longest
 * recheck delay, which a held update gap keeps too); one not checked for this long (the server was
 * down, the host offline) starts its clock over rather than being updated at once over work
 * that just began.
 */
export const DAEMON_UPDATE_BEHIND_STALE_MS = 2 * 60 * 60_000

/** How long an overdue update waits for the server's own in-flight writes before it goes over them. */
export const OVERDUE_GATE_WAIT_MS = 30_000

/**
 * Whether `server`'s update is overdue: `server` is the Walnut server's one name for its update
 * clocks (daemon-update-server.ts updateServerName, the same from every host name of it), `running`
 * what the host runs now ('' when unknown: its daemon version, with the walnut file it runs where it
 * names one, so an update of the file alone that landed starts the clock over too), `behind` whether
 * that is another daemon version than the one this server would put there. The clock is per running
 * build: an update that landed (even on a build that is already old again, after a deploy) starts it
 * over, so a daemon just replaced is never overdue.
 *
 * `opts.due` (default `behind`): any update is due, a walnut file build alone included. The clock runs
 * while one is due, so the time a host spent behind on a file build counts toward the bound of the
 * daemon version that follows; only `behind` is ever overdue (a file build alone never forces a swap:
 * one-service-file-build.ts). Without this, a host behind on file builds whose plain tries are all
 * refused as busy would start its clock only at the next new daemon version, and wait the whole bound again.
 * `opts.names`: every name of the server (daemon-update-server.ts updateServerNames): a clock kept under
 * another of them, or under the key's older shape (the daemon version alone), goes on where it was.
 * `behindMs`: how long it has been behind on this build (0 when it is not).
 */
export function daemonUpdateOverdue(server: string, running: string, behind: boolean, now: number = Date.now(), opts: { due?: boolean; names?: readonly string[] } = {}): { overdue: boolean; behindMs: number } {
  // A version that could not be read (or no daemon at all) says nothing: the clock is left as it is.
  if (!running) return { overdue: false, behindMs: 0 }
  const due = behind || (opts.due ?? false)
  const key = `behind:${server}:${running}`
  if (due) {
    const version = running.split(FILE_MARK)[0]
    carryHoldClock(key, [server, ...(opts.names ?? [])].flatMap((n) => [`behind:${n}:${running}`, `behind:${n}:${version}`]), now, DAEMON_UPDATE_BEHIND_STALE_MS)
  }
  dropHoldClocks(`behind:${server}:`, key)
  const { holds, heldMs } = upgradeHoldClock(key, due, DAEMON_UPDATE_BEHIND_MAX_MS, now, DAEMON_UPDATE_BEHIND_STALE_MS)
  return { overdue: behind && !holds, behindMs: heldMs }
}

/**
 * Whether `server`'s update is overdue now, read without touching the clock (a check before the decision, which keeps it).
 * It carries no row of another name: right after the server's name changed, it may read "not overdue" for one check,
 * until the decision carries the row over (daemonUpdateOverdue).
 */
export function daemonUpdateOverdueRead(server: string, running: string, now: number = Date.now()): boolean {
  if (!running) return false
  const row = readHoldClock(`behind:${server}:${running}`, now, DAEMON_UPDATE_BEHIND_STALE_MS)
  return !!row && now - row.since >= DAEMON_UPDATE_BEHIND_MAX_MS
}

/** What the host runs, in the overdue clock's terms: its daemon version, and the walnut file it runs where its hello names one. */
export function behindClockRunning(version: string | null | undefined, hostFileBuild: string | null | undefined): string {
  if (!version) return ''
  return hostFileBuild ? `${version}${FILE_MARK}${hostFileBuild}` : version
}
const FILE_MARK = '+file:'

/** The daemon capability that takes `force` on service.update (both twins advertise it; informational for servers). */
export const SERVICE_UPDATE_FORCE_CAP = 'service-update-force-v1'

export type DaemonUpdateHoldKind =
  /** Work that holds the update: it gives way once the update is overdue. */
  | 'hold'
  /** A wait with its own bound (`bound`, a constant exported from `boundFile`). */
  | 'bounded'
  /** Nothing to wait for: a check or an upload that failed, asked again with a backoff. */
  | 'retry'

export interface DaemonUpdateHold {
  file: string
  /** The method the update is put off in. */
  method: string
  /** Text at the call or in the lines just above it (the reason it gives). */
  near: string
  kind: DaemonUpdateHoldKind
  bound?: string
  boundFile?: string
  /** A `hold`: the behaviour test that shows it gives way once the update is overdue (its file, words of its name). */
  proof?: { test: string; name: string }
  why: string
}

const DC = 'src/providers/daemon-connection.ts'
const LD = 'src/providers/local-daemon.ts'
const NU = 'src/providers/daemon-net-update.ts'
const BR = 'src/providers/daemon-busy-retry.ts'

/**
 * Every place a daemon update is put off: each `postponeUpgrade(` of daemon-connection.ts, each
 * `scheduleUpgradeRecheck(` of local-daemon.ts, each `this.postpone(` of daemon-net-update.ts.
 * tests/providers/daemon-update-holds-ratchet.test.ts finds the calls and fails on one not
 * listed, on a `hold` whose method never reads the overdue verdict or that names no behaviour
 * test showing it give way, and on a `bounded` one whose constant is gone.
 */
export const DAEMON_UPDATE_HOLDS: readonly DaemonUpdateHold[] = [
  { file: DC, method: 'shouldUpgradeDaemon', near: 'could not check the OS-service state', kind: 'retry', why: 'no answer from the service probe; nothing is stopped without one' },
  { file: DC, method: 'shouldUpgradeDaemon', near: 'postponeUpgrade(gap.why', kind: 'bounded', bound: 'DAEMON_UPDATE_MIN_GAP_MS', boundFile: 'src/providers/daemon-update-gap.ts', why: 'one automatic replacement per gap (2 h), at most one gap in all; skipped when overdue, asked for, or for a capability this server needs' },
  { file: DC, method: 'shouldUpgradeDaemon', near: 'the new build could not be put on the host', kind: 'retry', why: 'the upload failed; asked again with a backoff' },
  { file: DC, method: 'shouldUpgradeDaemon', near: 'right after an update; asked again when its cooldown ends', kind: 'bounded', bound: 'UPGRADE_RETRY_COOLDOWN_MS', boundFile: 'src/providers/daemon-connection.ts', why: 'the host still reports another build right after an update (its version stamp may be broken); asked again once the cooldown ends' },
  { file: DC, method: 'shouldUpgradeDaemon', near: 'the version check did not finish', kind: 'retry', why: 'the version read failed' },
  { file: DC, method: 'shouldUpgradeDaemon', near: 'is on its probation after it replaced another one', kind: 'bounded', bound: 'STAY_MS', boundFile: DC, why: 'the build that runs replaced another lately; the kept files of the one before it are the way back until its stay ends, and a keep for this update would put it over them' },
  { file: DC, method: 'shouldUpgradeDaemon', near: 'files could not be kept to go back to', kind: 'retry', why: 'copying the running Walnut server\'s files failed (an SSH error, a timeout, a runtime not known); the old one is not stopped without its way back, asked again with a backoff. A Walnut server whose runtime is never known (an old one whose hello names none) stays held: a known limit, logged at each try' },
  { file: DC, method: 'shouldUpgradeDaemon', near: 'asked again when its day off ends', kind: 'bounded', bound: 'BUILD_BACKOFF_MS', boundFile: 'src/providers/daemon-build-backoff.ts', why: 'this build answered ok and did not stay serving here: the running Walnut server keeps serving, and the update is asked again when its day off ends (a newer build at once)' },
  { file: DC, method: 'shouldUpgradeDaemon', near: 'did not start in a trial run', kind: 'retry', why: 'the staged build did not serve in a trial run, so it was taken off the disk and the old build keeps serving; asked again with a backoff' },
  { file: DC, method: 'peerUpdateHolds', near: 'peerUpdatingWhy(heldBy)', kind: 'bounded', bound: 'UPDATE_CLAIM_TURN_MS', boundFile: 'src/providers/daemon-update-claim.ts', why: 'another host name of this Walnut server (sameDaemonHosts) holds its update: two updaters on one Walnut server fail on each other\'s lock and each pays an upload; only an update under way holds for sure (at most UPDATE_CLAIM_MAX_MS); a refused try of the other name holds this one within UPDATE_CLAIM_TURN_MS in a row and never once it is overdue, then this name takes its turn (else one name could defer for hours to another whose every try is refused)' },
  { file: DC, method: 'updateGoesOverNet', near: 'reaches the same Walnut server over the host network and updates it', kind: 'hold', proof: { test: 'tests/providers/daemon-connection-deferred-upgrade.test.ts', name: 'the host network link has it in hand and does not get it done: SSH goes once the update is overdue' }, why: 'another name of this Walnut server has its update in hand over a link that is not SSH: a relayed SSH path is cut for uploads; that link is waited for two asks when it is down (NET_LINK_ASKS), and this one goes when it declined, failed or is overdue' },
  { file: DC, method: 'holdUpgradeForFoldPrewarm', near: 'fold checkpoints for the new build are being prepared', kind: 'bounded', bound: 'REMOTE_FOLD_PREWARM_MAX_MS', boundFile: 'src/providers/remote-fold-prewarm.ts', why: 'one prewarm per build; a failed or timed-out one lets the update go ahead' },
  { file: DC, method: 'acpTurnsOpen', near: "'ACP turns are open'", kind: 'hold', proof: { test: 'tests/providers/daemon-connection-service-guard.test.ts', name: 'overdue, open ACP turns no longer hold the update' }, why: 'a swap ends a running ACP turn' },
  { file: DC, method: 'execRunsOpen', near: 'postponeUpgrade(why', kind: 'hold', proof: { test: 'tests/providers/daemon-connection-deferred-upgrade.test.ts', name: 'a host behind past the bound: writes in flight, host_exec runs and a busy daemon no longer hold it' }, why: 'host_exec runs end when the Walnut server they run on is replaced' },
  { file: DC, method: 'holdUpgrade', near: 'postponeUpgrade(hold', kind: 'hold', proof: { test: 'tests/providers/daemon-connection-deferred-upgrade.test.ts', name: 'a host behind past the bound: writes in flight, host_exec runs and a busy daemon no longer hold it' }, why: 'this server\'s commands that change a session or a file are in flight' },
  { file: DC, method: 'runUpgradeRecheck', near: "'a connect was in progress'", kind: 'retry', why: 'the connect decides the update itself, with the same holds and the same clock' },
  { file: DC, method: 'runUpgradeRecheck', near: 'the managed update did not complete', kind: 'bounded', bound: 'UPGRADE_RETRY_COOLDOWN_MS', boundFile: 'src/providers/daemon-connection.ts', why: 'a managed update failed after it started (its Walnut server never answered as the new build); asked again after the cooldown' },
  { file: DC, method: 'runUpgradeRecheck', near: 'the check failed', kind: 'retry', why: 'the decision threw' },
  { file: DC, method: 'updateManagedDaemon', near: 'the service config could not be read', kind: 'retry', why: 'an unreadable service config is not permission to replace it; the running Walnut server keeps serving, and the probe is asked again after the cooldown' },
  { file: DC, method: 'updateManagedDaemon', near: 'the Walnut build for the host is not available', kind: 'retry', why: 'a missing build may become available after download or a build finishes; the old build keeps serving, and availability is checked again after the cooldown' },
  { file: DC, method: 'busyClockHolds', near: 'busyRetryWhy(', kind: 'bounded', bound: 'DAEMON_BUSY_RETRY_MAX_MS', boundFile: BR, why: 'the last try was refused as busy: no try (a new server\'s first included) before the busy clock\'s wait ends, which grows with the refusals and is kept on disk' },
  { file: DC, method: 'updateManagedDaemon', near: 'the previous Walnut update is still running on the host', kind: 'bounded', bound: 'UPDATE_RUNNER_MAX_MS', boundFile: 'src/providers/daemon-update-readback.ts', why: 'the record of an earlier update says its runner may still work on the host; two runners would race on one service, and the record reads as finished once its runner time is over' },
  { file: DC, method: 'updateManagedDaemon', near: 'asked again when its day off ends', kind: 'bounded', bound: 'BUILD_BACKOFF_MS', boundFile: 'src/providers/daemon-build-backoff.ts', why: 'this build answered ok and did not stay serving here: the running Walnut server keeps serving, and the update is asked again when its day off ends (a newer build at once)' },
  { file: DC, method: 'updateManagedDaemon', near: 'probation still watches the new build', kind: 'bounded', bound: 'PROBATION_SECONDS', boundFile: 'src/providers/daemon-update-probation.ts', why: 'the last update\'s probation watches its Walnut server with the copies of the one before it, which a new snapshot would take; asked again when it ends (at most PROBATION_SECONDS plus PROBATION_GRACE_SECONDS for one still starting)' },
  { file: DC, method: 'updateManagedDaemon', near: 'the new build could not be put on the host', kind: 'retry', why: 'the upload failed; asked again with a backoff' },
  { file: DC, method: 'updateManagedDaemon', near: 'postponeUpgrade(said, key', kind: 'bounded', bound: 'UPDATE_RUNNER_MAX_MS', boundFile: 'src/providers/daemon-update-readback.ts', why: 'held right before the launch, after the upload: another update\'s runner or probation at work on the host, or the install lock taken; nothing was changed, and those end on their own' },
  { file: DC, method: 'updateManagedDaemon', near: 'said.slice(deferredAt', kind: 'retry', why: 'the host deferred it (launchd starts no jobs in a dark wake): nothing changed there, and it uses up no forced try; asked again every UPGRADE_RETRY_COOLDOWN_MS for as long as the host defers' },
  { file: DC, method: 'updateManagedDaemon', near: 'asked again when its cooldown ends', kind: 'bounded', bound: 'UPGRADE_RETRY_COOLDOWN_MS', boundFile: 'src/providers/daemon-connection.ts', why: 'a try of this build did not finish; asked again when its cooldown ends' },
  { file: DC, method: 'updateManagedDaemon', near: 'daemonBusyWhy(', kind: 'hold', proof: { test: 'tests/providers/daemon-connection-deferred-upgrade.test.ts', name: 'a host behind past the bound: writes in flight, host_exec runs and a busy daemon no longer hold it' }, why: 'the host refused before it changed anything; overdue, the swap asks it to go over its work' },
  { file: LD, method: 'ensureRunningInner', near: 'ACP turns open', kind: 'hold', proof: { test: 'tests/providers/local-daemon-service-guard.test.ts', name: 'overdue, open ACP turns and host_exec runs on this Mac no longer hold the upgrade' }, why: 'open ACP turns on this Mac' },
  { file: LD, method: 'ensureRunningInner', near: 'file could not be kept to go back to', kind: 'retry', why: 'keeping the running build\'s file failed (a full disk, a clone refused); it is not stopped without its way back, asked again on the upgrade clock' },
  { file: LD, method: 'ensureRunningInner', near: "cold?.kind === 'back'", kind: 'retry', why: 'the kept build serves again after a failed probation; the build on disk is tried next, through its trial, on the upgrade clock' },
  { file: LD, method: 'deferForProbation', near: 'the running build is on its probation', kind: 'bounded', bound: 'STAY_MS', boundFile: 'src/providers/local-daemon-stay.ts', why: 'the build that runs replaced another lately; the file of the one before it is the way back until its stay ends' },
  { file: LD, method: 'refuseReplacement', near: "verdict !== 'wait'", kind: 'bounded', bound: 'LOCAL_REPLACE_RETRY_MS', boundFile: 'src/providers/local-daemon-replace.ts', why: 'the new build failed its trial run (or answered ok and did not stay serving, a day: REAL_DIR_BACKOFF_MS); the old build keeps serving' },
  { file: LD, method: 'startManagedUpdate', near: 'managed update failed; the daemon that serves now is adopted', kind: 'bounded', bound: 'LOCAL_MANAGED_UPDATE_COOLDOWN_MS', boundFile: LD, why: 'a managed update failed; what serves is adopted and the recheck tries again once its cooldown ends (a build that did not stay serving: a day)' },
  { file: LD, method: 'startManagedUpdate', near: 'backoffLeftMs(this._managedFail)', kind: 'bounded', bound: 'BUILD_BACKOFF_MS', boundFile: 'src/providers/daemon-build-backoff.ts', why: 'this build answered ok and did not stay serving on this Mac: the running build keeps serving, and the update is asked again when its day off ends' },
  { file: LD, method: 'deferForBusyClock', near: 'scheduleUpgradeRecheck(busyLeft)', kind: 'bounded', bound: 'DAEMON_BUSY_RETRY_MAX_MS', boundFile: BR, why: 'the last try was refused as busy: no try (a new server\'s first included) before the busy clock\'s wait ends' },
  { file: LD, method: 'startManagedUpdate', near: 'noteBusyRefusal(', kind: 'bounded', bound: 'DAEMON_BUSY_RETRY_MAX_MS', boundFile: BR, why: 'the process manager refused as busy, or another update or a probation was at work: asked again on the busy clock, which grows with the refusals (overdue, the next try forces after OVER_BUSY_PLAIN_MS and has the service restart it by OVER_BUSY_WAIT_MS)' },
  { file: LD, method: 'startManagedUpdate', near: '} else if (outcome !== null) {', kind: 'bounded', bound: 'LOCAL_MANAGED_UPDATE_COOLDOWN_MS', boundFile: LD, why: 'asked again in a minute: a try of this build within LOCAL_MANAGED_UPDATE_COOLDOWN_MS, an unreadable service config, or launchd starting no jobs (asked again for as long as it defers)' },
  { file: LD, method: 'deferForExecRuns', near: 'host_exec runs', kind: 'hold', proof: { test: 'tests/providers/local-daemon-service-guard.test.ts', name: 'overdue, open ACP turns and host_exec runs on this Mac no longer hold the upgrade' }, why: 'host_exec runs on this Mac' },
  { file: NU, method: 'attempt', near: 'peerUpdatingWhy(peer)', kind: 'bounded', bound: 'UPDATE_CLAIM_TURN_MS', boundFile: 'src/providers/daemon-update-claim.ts', why: 'another host name of this Walnut server (sameDaemonHosts) holds its update: two updaters on one Walnut server fail on each other\'s lock and each pays an upload; only an update under way holds for sure (at most UPDATE_CLAIM_MAX_MS); a refused try of the other name holds this one within UPDATE_CLAIM_TURN_MS in a row and never once it is overdue, then this name takes its turn (else one name could defer for hours to another whose every try is refused)' },
  { file: NU, method: 'attempt', near: 'peerUpdatingWhy(claim.heldBy)', kind: 'bounded', bound: 'UPDATE_CLAIM_TURN_MS', boundFile: 'src/providers/daemon-update-claim.ts', why: 'the same, asked again right before the upload: the lookups before it took time' },
  { file: NU, method: 'attempt', near: 'this.launched.unread', kind: 'bounded', bound: 'UPDATE_RUNNER_MAX_MS', boundFile: 'src/providers/daemon-update-readback.ts', why: 'the record of an earlier update says its runner may still work on the host; it reads as finished once its runner time is over' },
  { file: NU, method: 'attempt', near: 'busyRetryWhy(busyLeft)', kind: 'bounded', bound: 'DAEMON_BUSY_RETRY_MAX_MS', boundFile: BR, why: 'the last try of any name of this Walnut server was refused as busy (its one busy clock): no automatic try (a new server\'s first included) before the busy clock\'s wait ends; a request asks now' },
  { file: NU, method: 'attempt', near: 'busyRetryWhy(busyNow)', kind: 'bounded', bound: 'DAEMON_BUSY_RETRY_MAX_MS', boundFile: BR, why: 'the same, asked again once this name holds the claim: another name\'s try may have been refused as busy meanwhile' },
  { file: NU, method: 'attempt', near: 'DARK_WAKE_HOLD_WHY', kind: 'bounded', bound: 'DARK_WAKE_LINK_MS', boundFile: 'src/providers/daemon-update-wait.ts', why: 'the link to a machine that sleeps is younger than a dark wake can hold it: the upload would be cut when the machine sleeps again; an awake machine\'s link passes the bound within minutes, and someone\'s own request goes at once' },
  { file: NU, method: 'attempt', near: 'NETWORK_SETTLE_WHY', kind: 'bounded', bound: 'SETTLE_HOLD_MAX_MS', boundFile: 'src/providers/daemon-update-settle.ts', why: 'this machine woke or changed network less than the window ago: an automatic upload then would take the links a person waits on; each wait ends the window after the last signal, network changes that keep coming hold one build at most SETTLE_HOLD_MAX_MS, and what the update gap lets go at once (asked, overdue, a capability needed, a due mode switch) goes past it' },
  { file: DC, method: 'networkSettleHolds', near: 'NETWORK_SETTLE_WHY', kind: 'bounded', bound: 'SETTLE_HOLD_MAX_MS', boundFile: 'src/providers/daemon-update-settle.ts', why: 'the same on the SSH path, asked once before the decision reads or sends anything; a host already on the build is never held' },
  { file: NU, method: 'attempt', near: 'postpone(held)', kind: 'hold', proof: { test: 'tests/providers/daemon-net-update.test.ts', name: 'overdue (behind past the bound), host_exec runs no longer hold it' }, why: 'writes in flight or host_exec runs on a host network machine' },
  { file: NU, method: 'attempt', near: 'daemonBusyWhy(', kind: 'hold', proof: { test: 'tests/providers/daemon-net-update.test.ts', name: 'a busy refusal is a postponement, never a failure' }, why: 'the host refused before it changed anything; overdue, the next swap goes over its work (--over-busy)' },
  { file: NU, method: 'attempt', near: 'the link dropped while the new build', kind: 'bounded', bound: 'LINK_CUTS_BEFORE_FAILURE', boundFile: NU, why: 'the link dropped during the upload: nothing changed on the host, asked again after the cooldown; the cuts while the host stays on one build are counted, and the next one past the bound is a failure' },
  { file: NU, method: 'attempt', near: 'postpone(msg.slice(deferredAt)', kind: 'retry', why: 'the host deferred it (launchd starts no jobs in a dark wake): nothing changed there; asked again after the cooldown' },
  { file: NU, method: 'attempt', near: 'the walnut file did not reach the host (try', kind: 'bounded', bound: 'STAGE_TRIES_BEFORE_UNFIT', boundFile: NU, why: 'the walnut file for the switch did not reach the host: nothing changed there, asked again after the cooldown; the tries of one build are counted, and the last one takes the offer away for that build' },
  { file: NU, method: 'attempt', near: 'the walnut file could not be put on the host', kind: 'retry', why: 'the walnut file for the switch did not reach the host on its last try: nothing changed there, the offer is taken away for this build (mode.unfit), and the recheck asks the update again without the switch' },
  { file: NU, method: 'attempt', near: 'postpone(err.message', kind: 'retry', why: 'held after the upload: right before the launch (overdue, only a dropped link or a refused grant, since holds() answers null), or by the host itself, overdue or not (another runner or a probation at work, the install lock taken); nothing was changed, each ends on its own' },
]

/**
 * Every place a daemon update is not done and no clock asks again, logged as such: each says why
 * that is right (a setting, a permanent condition, or a wait that brings the update back itself).
 * The ratchet fails on a log of an update deferred, refused or held in these files that is
 * neither next to a listed hold nor listed here.
 */
export const DAEMON_UPDATE_STOPS: readonly { file: string; near: string; why: string }[] = [
  { file: DC, near: 'managed daemon update not available for this service', why: 'a test server or no known safe user-level service scope; a clock cannot grant service ownership, so the running Walnut server keeps serving' },
  { file: LD, near: 'managed update not available for this service', why: 'a source-only build, a non-production runtime dir or no known safe user-level service scope; the running build keeps serving' },
  { file: LD, near: 'local daemon: deferred upgrade check failed', why: 'the recheck itself failed: a failed managed update has already set the next recheck (ensureRunningInner), and any other failure is a start that every caller of ensureRunning retries' },
  { file: LD, near: '; trying again later', why: 'updateManagedDaemon answers \'busy\' to startManagedUpdate, which sets the recheck (its listed hold)' },
  { file: LD, near: 'upgrade DEFERRED (preparing fold checkpoints)', why: 'the prewarm runs at most REMOTE_FOLD_PREWARM_MAX_MS and calls ensureRunning itself when it ends (deferUpgradeForFoldPrewarm)' },
  { file: NU, near: 'daemon update held by the host setting', why: "the host's own setting (autofix: false) or the user's: updated on request" },
  { file: NU, near: 'host network daemon not updated', why: 'each skip names its reason; the gap, the cooldown, an unknown system, a missing walnut file and a failure ask again on their own clock (later), the rest wait for a request, a setting or the next build' },
]
