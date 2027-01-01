/**
 * A host's daemon update that waits, on either update path: the host network's
 * (NetDaemonUpdater, daemon-net-update.ts: its 'postponed', 'skipped' and 'held' phases) and SSH's
 * (DaemonConnection's postponeUpgrade and keepSharedDaemon). A host whose update
 * waits for long ("waiting: service.handover: active ACP workers or relay requests must finish
 * first", or kept as shared because another Walnut uses it) must say so outside the log too.
 *
 * Each wait is one record (kind, what it waits for, since when, for which build), worded by ONE
 * sentence builder: the host's status shows it as a plain note (host-status.ts foldDaemonUpdate,
 * Settings' grey info lines), and a wait that is long reaches Walnut Health once
 * (core/hosts/daemon-update-wait-health.ts): a postponed update still waiting past the overdue
 * bound (daemon-update-behind.ts), or a skip that means something went wrong (WAIT_HEALTH) for more
 * than an hour. A skip the person chose (a host's setting, the switch that turns these updates off)
 * and a steady fact of the host (a shared daemon that lacks nothing, a daemon Walnut cannot update, no
 * build for its system) stay a grey line for their own sake; but a host behind this server's build for
 * a day (BEHIND_HEALTH_MS), whatever it waits for, reaches Health too (otherwise a host held by its
 * setting could run an old build and nothing would say so). That item clears when the host runs the build.
 *
 * Since when: one clock per host, build and kind of wait (WAIT_CLOCKS), kept on disk with the other
 * update hold clocks (acp-upgrade-hold.ts), because every deploy restarts the leader. Within a kind
 * the reason may change (a busy host, then a cooldown) while the build still waits; a move into or
 * out of a skip the person chose, or a shared daemon kept, starts the clock again (a 3-day hold then
 * a short postpone is not a 3-day postpone). The update landing drops it.
 *
 * Behind since when: one more clock per host (behindSince), across builds and kinds of wait, started by the
 * first wait and dropped only when the host runs the build (endUpdateWait) or leaves the config; a host not
 * seen waiting for a day (away) starts it over, so a host back after a long absence gets its normal update first.
 * Seen: at each wait an update path notes, and by the minute Health sweep of a connected host (keepBehindSeen),
 * since a held host's updater checks only when its link comes up and a steady link may not for days.
 *
 * Ended by the build the host settles on, whichever path put it there (noteRunningBuild, at every daemon
 * hello): one still serving RUN_SETTLE_MS after its hello (no other build said hello since; the update's own
 * stay check, daemon-connection.ts STAY_MS) is the host's. The build this server would put there ends the wait;
 * another build drops the behind clocks of every other build (the host did update; a newer build since is
 * its own wait). Each build has its own behind clock and the host is behind since the oldest of them, so a
 * build that answers and is rolled back never starts the count over. The update decision's own probe is not
 * enough to end the wait: the reconnect after a swap skips it, so an old clock would keep counting after the
 * swap landed the current build, and the next deploy would raise "behind for over a day" on a host that was
 * just updated.
 */
import type { NetUpdatePhase, NetUpdateSkip } from './daemon-net-update.js'
import { dropHoldClocks, holdClockKeys, moveHoldClock, readHoldClock, upgradeHoldClock } from './acp-upgrade-hold.js'
import { DAEMON_UPDATE_BEHIND_MAX_MS } from './daemon-update-behind.js'
import { clockTime as clockWords, pointInTime } from '../core/time-words.js'

/** Why an update waits: 'postponed' (work there, another name of the daemon updating it, a link cut), or why it is skipped for now. */
export type DaemonUpdateWaitKind = 'postponed' | NetUpdateSkip

export interface DaemonUpdateWait {
  kind: DaemonUpdateWaitKind
  /** What it waits for, in the update path's own words. */
  why: string
  /** When this build's update began to wait (ms epoch, wall clock). */
  since: number
  /** The build it waits to put there: a host that runs it has no wait. */
  expected: string
  /** When the wait ends by itself, when that is known (the update gap: daemon-update-gap.ts). */
  until?: number
  /** When the host first fell behind this server's build, across builds and kinds of wait (noteUpdateWait). */
  behindSince?: number
}

/** What a skip says on the host's status; null: no wait to show (nothing to update, or not this path's host). */
export const SKIP_WAIT_LEADS: Record<NetUpdateSkip, ((label: string) => string) | null> = {
  'not-net': null,
  local: null,
  'test-server': null,
  follower: null,
  'no-build-version': null,
  current: null,
  unmanaged: (l) => `The Walnut server on ${l} is not one Walnut can update over the link`,
  'old-daemon': (l) => `The Walnut server on ${l} is too old to be updated over the link`,
  'turned-off': () => 'Walnut updates over the host network are turned off on this Walnut',
  held: (l) => `Walnut updates on ${l} are held by its setting`,
  contested: (l) => `Another build keeps coming back on ${l}, so Walnut does not update its server there again for now`,
  shared: (l) => `${l} keeps the Walnut server another Walnut uses there, so this Walnut does not update it`,
  'gave-up': (l) => `The Walnut update on ${l} failed too many times, so Walnut stopped trying by itself`,
  cooldown: (l) => `The Walnut update on ${l} waits for its cooldown`,
  recent: (l) => `The Walnut server on ${l} started a short while ago, so its update waits`,
  'platform-unknown': (l) => `Walnut cannot tell which system ${l} runs, so its Walnut server is not updated`,
  'no-binary': (l) => `There is no Walnut of this build for the system ${l} runs`,
  'service-set': (l) => `The Walnut update on ${l} waits for this Walnut's own service there`,
  refused: (l) => `The Walnut update asked for ${l} was refused`,
  'pod-turn': (l) => `The Walnut update on ${l} waits its turn`,
  'test-pod': (l) => `${l} is updated once a day at most`,
}

/**
 * How the log says a skip: 'warn' for what somebody may have to look into, 'info' for one that is as
 * designed (a wait that ends by itself, a choice of the person's), null for no line. A warning is one
 * line per host and server start, so a designed wait at warn raises the log-spike alarm once there are
 * many hosts or many deploys: the 2 h gap did on 2026-12-25, some forty task pods in line on
 * 2026-12-31. What goes wrong behind such a wait warns at its own place (a set's look that failed:
 * service-set-move-link.ts), and a host behind for a day reaches Walnut Health whatever it waits for
 * (BEHIND_HEALTH_MS).
 */
export const SKIP_LOG: Record<NetUpdateSkip, 'warn' | 'info' | null> = {
  'not-net': null, local: null, 'test-server': null, follower: null, 'no-build-version': null, current: null, cooldown: null,
  // Said by a line of its own (daemon-net-update.ts skipped).
  held: null,
  recent: 'info', 'test-pod': 'info', 'pod-turn': 'info', 'service-set': 'info', shared: 'info', 'turned-off': 'info',
  unmanaged: 'warn', 'old-daemon': 'warn', contested: 'warn', 'gave-up': 'warn', 'platform-unknown': 'warn', 'no-binary': 'warn', refused: 'warn',
}

/** What each phase of the host network's updater is for the wait: one ('wait', or 'skip' by its reason), none, or 'keep' (a check under way leaves it as it is). */
export const PHASE_WAITS: Record<NetUpdatePhase, 'wait' | 'skip' | 'keep' | null> = {
  idle: null, checking: 'keep', running: null, updated: null, failed: null, skipped: 'skip', held: 'skip', postponed: 'wait',
}

/** The wait a phase (and its skip reason) is, null for none, 'keep' to leave it as it is. */
export function waitKindOf(phase: NetUpdatePhase, skip?: NetUpdateSkip): DaemonUpdateWaitKind | 'keep' | null {
  const p = PHASE_WAITS[phase]
  if (p === 'keep' || p === 'wait') return p === 'wait' ? 'postponed' : 'keep'
  if (p === 'skip' && skip && SKIP_WAIT_LEADS[skip]) return skip
  return null
}


/** "4:07 AM", in this server's own time zone (the status's reader is its user). */
export function clockTime(at: number): string {
  return clockWords(at)
}

/** "4:07 AM" today, "Nov 22, 4:07 AM" on another day (a wait over a day must not read as one of a few hours). */
export function sinceTime(at: number, now: number = Date.now()): string {
  const today = new Date(at).toDateString() === new Date(now).toDateString()
  return today ? clockWords(at) : pointInTime(at, { now, dated: true })
}

/** The one sentence a waiting update says, on the host's status and in Walnut Health. */
export function daemonUpdateWaitSentence(label: string, w: Pick<DaemonUpdateWait, 'kind' | 'why' | 'since' | 'until'>, now: number = Date.now()): string {
  const why = w.why.replace(/^waiting:\s*/, '').trim()
  const lead = w.kind === 'postponed' ? `The Walnut update on ${label} waits` : SKIP_WAIT_LEADS[w.kind]?.(label) ?? `The Walnut update on ${label} waits`
  const span = w.until && w.until > now ? `since ${sinceTime(w.since, now)}, until ${sinceTime(w.until, now)}` : `since ${sinceTime(w.since, now)}`
  return `${lead} (${span})${why ? `: ${why}` : ''}`
}

/** A postponed update this long is past the bound every hold gives way at, and still waits. */
export const LONG_POSTPONE_MS = DAEMON_UPDATE_BEHIND_MAX_MS
export const LONG_SKIP_MS = 60 * 60_000

/**
 * Which waits reach Walnut Health, and after how long; null: never (a grey line only). Never: a skip
 * the person chose (held, turned-off), and a steady fact of the host (a shared daemon that lacks
 * nothing, one Walnut cannot update, no build for its system, a move to the own service, which has its
 * own notice). The skips with no wait (SKIP_WAIT_LEADS null) are never one either.
 */
export const WAIT_HEALTH: Record<DaemonUpdateWaitKind, number | null> = {
  postponed: LONG_POSTPONE_MS,
  'gave-up': LONG_SKIP_MS, contested: LONG_SKIP_MS, refused: LONG_SKIP_MS, cooldown: LONG_SKIP_MS,
  // The update gap holds one build 2 h at most in all (daemon-update-gap.ts): past the 3 h bound it is no gap.
  recent: LONG_POSTPONE_MS,
  held: null, 'turned-off': null,
  // A line of pods that came due together, let through a few at a time: a wait by design.
  'pod-turn': null,
  // A pod for tests keeps its build for a day by design.
  'test-pod': null,
  shared: null, unmanaged: null, 'old-daemon': null, 'platform-unknown': null, 'no-binary': null, 'service-set': null,
  'not-net': null, local: null, 'test-server': null, follower: null, 'no-build-version': null, current: null,
}

/**
 * A host behind this server's build this long reaches Walnut Health whatever it waits for, the person's
 * own hold and the host's steady facts included: an automatic update lands within hours (the 2 h gap,
 * the 3 h bound), so a day behind is a host left behind, never one on its way. One held by the
 * person's choice is told as a state, which rings no alarm (daemon-update-wait-health.ts waitAsChosen).
 */
export const BEHIND_HEALTH_MS = 24 * 3600_000

/**
 * A link this young to a machine that sleeps may be one a dark wake holds: macOS wakes a closed,
 * sleeping laptop for a few seconds (Power Nap, maintenance) and the link to it dies some tens of
 * seconds after it sleeps again. On a laptop on battery such wakes (pmset: "DarkWake from Deep Idle")
 * can repeat every several minutes. An upload started on such a link is cut with it, and the wait
 * would reach Walnut Health though nothing is wrong. macOS grants a maintenance wake 180 s at most;
 * a link past this has a machine that is really awake.
 */
export const DARK_WAKE_LINK_MS = 4 * 60_000

/** Why an automatic update waits on such a link (daemon-net-update.ts). */
export const DARK_WAKE_HOLD_WHY = `the link to this machine, which sleeps, came up less than ${DARK_WAKE_LINK_MS / 60_000} minutes ago and may be a dark wake's, which would cut the upload; the update waits until the link has stayed up that long`

/** The link came up `linkUpAt` (ms epoch; 0 or absent: not known) and is younger than DARK_WAKE_LINK_MS. */
export function linkMayBeDarkWake(linkUpAt: number | null | undefined, now: number): boolean {
  return typeof linkUpAt === 'number' && linkUpAt > 0 && now - linkUpAt < DARK_WAKE_LINK_MS
}

/** The host has been behind this server's build for BEHIND_HEALTH_MS or more. */
export function updateBehindIsLong(w: Pick<DaemonUpdateWait, 'behindSince'>, now: number): boolean {
  return w.behindSince !== undefined && now - w.behindSince >= BEHIND_HEALTH_MS
}

/** Long enough for Walnut Health. */
export function updateWaitIsLong(w: Pick<DaemonUpdateWait, 'kind' | 'since'>, now: number): boolean {
  const after = WAIT_HEALTH[w.kind]
  return after !== null && now - w.since >= after
}

/** Which clock a wait counts on: a move between these starts it again (the person's choice, a shared daemon kept, everything else). */
export const WAIT_CLOCKS: Record<DaemonUpdateWaitKind, 'own-choice' | 'shared' | 'waits'> = {
  // A test pod's day is by design: a wait that follows it counts from its own start.
  held: 'own-choice', 'turned-off': 'own-choice', 'test-pod': 'own-choice', shared: 'shared',
  postponed: 'waits', 'gave-up': 'waits', contested: 'waits', refused: 'waits', cooldown: 'waits', recent: 'waits', 'pod-turn': 'waits',
  unmanaged: 'waits', 'old-daemon': 'waits', 'platform-unknown': 'waits', 'no-binary': 'waits', 'service-set': 'waits',
  'not-net': 'waits', local: 'waits', 'test-server': 'waits', follower: 'waits', 'no-build-version': 'waits', current: 'waits',
}

/** A wait not seen again for this long (a host away a day) starts over. */
const WAIT_STALE_MS = 24 * 3600_000
const prefix = (host: string) => `update-wait:${host}:`
/** The host's behind clocks (their own prefix: a wait's dropHoldClocks never takes them; the colon keeps `home` apart from `home-pc`). */
const behindPrefix = (host: string) => `update-behind:${host}:`
/** The build each host's daemon said it runs at its last hello in this process, and that hello's turn (noteRunningBuild). */
const runningBuild = new Map<string, { build: string; seq: number }>()
let helloSeq = 0
/** A build still the host's this long after its hello settled there (the update's own stay check: daemon-connection.ts STAY_MS). */
export const RUN_SETTLE_MS = 15 * 60_000
/**
 * The behind clock of the build the host runs, once a hello said which; before that, the oldest one already
 * on disk (an earlier process's, or one from before builds were known).
 */
function behindKey(host: string): string {
  const run = runningBuild.get(host)
  if (run !== undefined) return behindPrefix(host) + run.build
  return holdClockKeys(behindPrefix(host))[0] ?? behindPrefix(host)
}
/** Mark every behind clock of the host seen (a stale one goes); since when the oldest counts (null: none). */
function seeBehindClocks(host: string, now: number): number | null {
  let oldest: number | null = null
  for (const key of holdClockKeys(behindPrefix(host))) {
    if (!readHoldClock(key, now, WAIT_STALE_MS)) { upgradeHoldClock(key, false, 0, now); continue }
    const since = now - upgradeHoldClock(key, true, Number.POSITIVE_INFINITY, now, WAIT_STALE_MS).heldMs
    if (oldest === null || since < oldest) oldest = since
  }
  return oldest
}
/** Hosts whose wait ended (the update landed, or there was none to make) since their last wait. */
const ended = new Set<string>()

/** The update of `expected` on `host` waits now: since when it has waited (kept across leader restarts). */
export function noteUpdateWait(host: string, kind: DaemonUpdateWaitKind, why: string, expected: string, now: number = Date.now(), until?: number): DaemonUpdateWait {
  const key = `${prefix(host)}${WAIT_CLOCKS[kind]}:${expected}`
  dropHoldClocks(prefix(host), key)
  ended.delete(host)
  const { heldMs } = upgradeHoldClock(key, true, Number.POSITIVE_INFINITY, now, WAIT_STALE_MS)
  // The clock of the build running now (made if new), then since when the oldest counts.
  upgradeHoldClock(behindKey(host), true, Number.POSITIVE_INFINITY, now, WAIT_STALE_MS)
  const behindSince = seeBehindClocks(host, now) ?? now
  return { kind, why, since: now - heldMs, expected, ...(until ? { until } : {}), behindSince }
}

/** How often the sweep marks a behind clock seen (each mark is a write of the clocks' file). */
const BEHIND_SEEN_EVERY_MS = 60 * 60_000

/**
 * The minute sweep found the host connected with a wait: its behind clock is seen, so a quiet link (no update
 * check for a day) never starts it over and turns its Health item off and on. Marked at most hourly; no clock: nothing.
 */
export function keepBehindSeen(host: string, now: number = Date.now()): void {
  for (const key of holdClockKeys(behindPrefix(host))) {
    const cur = readHoldClock(key, now, WAIT_STALE_MS)
    if (cur && now - cur.seen >= BEHIND_SEEN_EVERY_MS) upgradeHoldClock(key, true, Number.POSITIVE_INFINITY, now, WAIT_STALE_MS)
  }
}

/** The host runs the build (its update landed, or there was none to make): no wait is left. */
export function endUpdateWait(host: string): void {
  dropHoldClocks(prefix(host), '')
  dropHoldClocks(behindPrefix(host), '')
  ended.add(host)
}

/**
 * The host's daemon said at its hello which build it runs (`build`); `expected` is the build this server
 * would put there. A new build there settles after RUN_SETTLE_MS unless another build says hello first (a
 * build that answers and is rolled back is not the host's): then the build this server would put there
 * ends the wait, on any path, and another build drops the behind clocks of every other build. A reconnect
 * of the same build changes nothing. A clock from before builds were known counts for the build running now.
 */
export function noteRunningBuild(host: string, build: string | null, expected: string | null): void {
  if (!build) return
  const run = runningBuild.get(host)
  if (run?.build === build) return
  const seq = ++helloSeq
  runningBuild.set(host, { build, seq })
  if (!run) moveHoldClock(behindPrefix(host), behindPrefix(host) + build)
  const t = setTimeout(() => settleRunningBuild(host, seq, expected), RUN_SETTLE_MS)
  t.unref?.()
}

/** The build of hello `seq` is still the host's (no other hello since): the host settled on it. */
function settleRunningBuild(host: string, seq: number, expected: string | null): void {
  const run = runningBuild.get(host)
  if (!run || run.seq !== seq) return
  if (expected && run.build === expected) { endUpdateWait(host); return }
  dropHoldClocks(behindPrefix(host), behindPrefix(host) + run.build)
}

/** The host's wait ended since it last waited (endUpdateWait): its Health item recovers at once. */
export function updateWaitEnded(host: string): boolean {
  return ended.has(host)
}

/** A host no longer listed (removed, turned off): its clocks go. */
export function forgetUpdateWait(host: string): void {
  dropHoldClocks(prefix(host), '')
  dropHoldClocks(behindPrefix(host), '')
  runningBuild.delete(host)
  ended.delete(host)
}

/** Tests only: a new process, which has seen no hello yet. */
export function _forgetRunningBuildsForTest(): void {
  runningBuild.clear()
}
