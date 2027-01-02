/**
 * A remote host that stays down gets a fix task that investigates it, not a repeated request to
 * the person (who should not have to run `walnut net status` by hand for a host that is not
 * connected). Every minute each configured host whose problem is Walnut's to
 * clear (audience.ts hostProblemNeedsYou: not a login of the person's) and that is not connected
 * reports 1 on the gauge `host.down{host=<alias>}`, else 0. The health monitor's built-in alarm
 * `host.down` reads it: after 30 minutes it dials the host again (auto-fix `host-reconnect`),
 * and when that does not hold it opens one fix task for that host (the engine's own rules,
 * `health_monitor.fix_tasks`). The brief carries the host's own words (`hostDownEvidence`).
 *
 * A laptop that cannot be reached at all is asleep or off, not a fault: a fix task would find
 * nothing to repair, and macOS Power Nap can link a sleeping machine briefly now and then.
 * So a remote host whose profile says laptop, that is not known always on (declared or
 * measured), and whose failure is "no answer" (`MAY_SLEEP_KINDS`) never counts (`mayBeAsleep`).
 * A personal computer declared or measured always on can sleep too: with the lid closed on AC,
 * Power Nap wakes it periodically and links it for a few minutes, with longer silences between.
 * Its own ledger tells a sleep from a lost link: the gap
 * before its last link reads `down` (the machine was not running), not `unlinked`. Such a machine
 * counts once silent for `SLEEP_CYCLE_MS` after a link that followed a sleep, or `FIRST_NAP_MS`
 * after one that did not (the lid just closed, or its link is what failed), counted from when this
 * server could last watch (its own sleep is not the host's silence).
 */
import { loopFailed, watchLoop, type WatchLoop } from '../watch-guard/loops.js'
import os from 'node:os'
import { isFollower } from '../server-role.js'
import { log } from '../../logging/index.js'
import { reportGauge } from '../health-monitor/gauges.js'
import { hostProblemNeedsYou } from '../notifications/audience.js'
import { forgetDaemonUpdateWaits, noteDaemonUpdateWait } from './daemon-update-wait-health.js'
import { sweepOldPrograms } from './old-programs-health.js'
import { reachedOnlyThroughDoor } from './host-transports.js'
import { DARK_WAKE_HOLD_WHY, linkMayBeDarkWake } from '../../providers/daemon-update-wait.js'
import type { HostStatus } from './host-status.js'
import type { HostCapabilities } from './capabilities.js'
import type { HostKind } from './host-profile.js'
import type { HostConnectErrorKind } from '../sessions/host-connect-hint.js'

export const HOST_DOWN_METRIC = 'host.down'
export const HOST_DOWN_ALARM = 'host.down'
const TICK_MS = 60_000
/** A pause between two minute sweeps longer than this is this machine's own sleep. */
const OWN_SLEEP_GAP_MS = 5 * 60_000

type DownFields = Pick<HostStatus, 'connected' | 'phase' | 'kind' | 'lastKind' | 'discovered' | 'host'>

/**
 * Is this host down for a reason Walnut, not the person, has to clear? `prev` is its status at
 * the last count when that count found it down: a dial that is still running (any phase but
 * connected or off) keeps it down, with that count's kind when the dial carries none.
 * An unreachable host is dialled again and again, and each dial spends time in `tunnel`; without
 * this, a count that falls inside a dial reads 0 and clears the alarm while the host is still down.
 */
export function walnutHostDown(s: DownFields, prev?: DownFields | null): boolean {
  if (s.connected || s.discovered) return false
  const redialing = !!prev && s.phase !== 'off' && s.phase !== 'connected'
  if (s.phase !== 'failed' && s.phase !== 'reconnecting' && !redialing) return false
  const kind = s.kind ?? s.lastKind ?? (redialing ? prev?.kind ?? prev?.lastKind : undefined)
  return !hostProblemNeedsYou({ ...(kind ? { kind } : {}), hosts: [s.host] }, new Set())
}

/**
 * The gauge's reading: 1 down, 0 up or not Walnut's to clear, null when nothing is known yet (a
 * dial that runs with no failure this count saw: a first dial, or the minutes after a restart,
 * whose fast re-dials keep a host in `tunnel` most of the time). A null leaves the minute without
 * a sample, so a period's last reading stays the last thing known. A 0 here would clear the alarm for a
 * host that is still down each time the server restarts, and delay its next ring.
 */
export function hostDownReading(s: DownFields, walnutDown: boolean, asleep: boolean): 1 | 0 | null {
  if (walnutDown) return asleep ? 0 : 1
  if (s.connected || s.discovered || s.phase === 'off' || s.phase === 'failed' || s.phase === 'reconnecting') return 0
  return null
}

/** Failures a sleeping or switched-off machine gives: nothing answers, nothing is wrong. */
export const MAY_SLEEP_KINDS: readonly HostConnectErrorKind[] = ['unreachable', 'timeout']

/**
 * How long a personal computer kept always on may be silent after its link was last up before it
 * counts as down. Power Nap links a sleeping Mac every 25 to 60 min (measured 2026-12-13); three
 * hours keeps a sleep from ringing and still finds a machine that stopped within the evening.
 */
export const SLEEP_CYCLE_MS = 3 * 60 * 60_000
/** Silence allowed after a link that did not follow a sleep: the first Power Nap link came 42 min after the lid closed. */
export const FIRST_NAP_MS = 60 * 60_000
/** A `down` outage that ended this long before a reading is the sleep that reading woke from. */
const WOKE_WITHIN_MS = 30 * 60_000
/** A ledger reading tells about the latest link only when taken this close to it (a Power Nap link lasts 2 to 10 min). */
const PAIR_MS = 15 * 60_000
/** An `unlinked` stretch this short after a wake is the link coming up, not a lost link. */
const LINK_UP_MINUTES = 5

/** Which profile kinds sleep (a personal computer); the type keeps a new kind from being left out. */
export const MACHINE_SLEEPS: Readonly<Record<HostKind, boolean>> = {
  laptop: true, 'public-cloud-vm': false, 'private-cloud-vm': false, 'dev-box': false, unknown: false,
}

/**
 * `host` is a machine that may be asleep with a dark wake now and then: a personal computer by its
 * profile's kind that is not known to be kept on (its capabilities, or its last week's uptime). False when unknown.
 */
export async function hostMachineSleeps(host: string): Promise<boolean> {
  const machine = await readMachine(host, undefined, null)
  return !!machine.kind && MACHINE_SLEEPS[machine.kind as HostKind] === true && machine.alwaysOn !== true
}

export interface MachineFacts {
  /** The profile's kind: `laptop` is any personal computer (host-profile.ts). */
  kind: string | null | undefined
  alwaysOn: HostCapabilities['alwaysOn'] | undefined
  /** When its link was last seen up, epoch ms (this server's sweeps, or the fleet's last reading). */
  lastUpAt?: number | null
  /** Its ledger at the last reading: the gap before that link was a sleep (`down`), not a lost link. */
  wokeFromSleep?: boolean
  /** Since when this server has watched without sleeping itself, epoch ms (null: since it started). */
  watchedSince?: number | null
}

type LedgerOutage = { kind?: string; to?: number; minutes?: number } | null | undefined

/**
 * The host's latest link followed a sleep: the ledger reading at `readAt` belongs to that link (taken
 * within PAIR_MS of `lastUpAt`), and its newest outage, past a short `unlinked` stretch of the link
 * coming up, is a `down` (the machine was not running) that ended just before the reading.
 */
export function wokeFromSleep(outages: readonly LedgerOutage[] | null | undefined, readAt: number | null | undefined, lastUpAt: number | null | undefined): boolean {
  if (typeof readAt !== 'number' || typeof lastUpAt !== 'number' || lastUpAt - readAt > PAIR_MS) return false
  for (const o of Array.isArray(outages) ? outages : []) {
    if (!o) continue
    if (o.kind === 'unlinked' && typeof o.minutes === 'number' && o.minutes <= LINK_UP_MINUTES) continue
    return o.kind === 'down' && typeof o.to === 'number' && readAt - o.to <= WOKE_WITHIN_MS && o.to <= readAt + 60_000
  }
  return false
}

/**
 * Since when this server has watched without a gap of its own: a sweep after a longer pause than
 * OWN_SLEEP_GAP_MS (this machine slept), or, on the first sweep, its boot when that was minutes
 * ago (it was off). A restart on a machine long up (a deploy) changes nothing.
 */
export function watchStart(prev: number | null, lastSweepAt: number | null, sweptAt: number, bootAt: number): number | null {
  if (lastSweepAt === null) return sweptAt - bootAt < 3 * OWN_SLEEP_GAP_MS ? bootAt : prev
  return sweptAt - lastSweepAt > OWN_SLEEP_GAP_MS ? sweptAt : prev
}

/**
 * A remote personal computer that simply does not answer: asleep or off. One not known always
 * on, at any time; one kept always on, while within `SLEEP_CYCLE_MS` of a link that followed a
 * sleep, or `FIRST_NAP_MS` of any other link, counted from when this server could last watch.
 */
export function mayBeAsleep(s: Pick<HostStatus, 'kind' | 'lastKind'>, machine: MachineFacts, now = Date.now()): boolean {
  if (!machine.kind || MACHINE_SLEEPS[machine.kind as HostKind] !== true) return false
  const kind = s.kind ?? s.lastKind
  if (!kind || !(MAY_SLEEP_KINDS as readonly string[]).includes(kind)) return false
  if (machine.alwaysOn !== true) return true
  const up = machine.lastUpAt
  if (typeof up !== 'number' || !Number.isFinite(up) || up > now + 60_000) return false
  const from = Math.max(up, machine.watchedSince ?? 0)
  return now - from < (machine.wokeFromSleep ? SLEEP_CYCLE_MS : FIRST_NAP_MS)
}

/** Its last 7-day uptime window, stale or not, says it is kept on (a full day watched at least). */
export function keptOnLastWeek(windows: ReadonlyArray<{ days?: number; minutes?: number; online?: number | null } | null | undefined> | null | undefined, minShare: number): boolean {
  const week = Array.isArray(windows) ? windows.find((w) => w?.days === 7) : undefined
  return !!week && typeof week.online === 'number' && typeof week.minutes === 'number'
    && week.minutes >= 24 * 60 && week.online >= minShare
}

/**
 * The machine's kind and whether it is kept on. A down host's fleet reading turns stale, and
 * capabilities then drop its uptime (null): here the last 7-day share still counts, or an
 * always-on laptop would lose its alarm exactly when it goes down.
 */
async function readMachine(host: string, linkedAt: number | undefined, watchedSince: number | null): Promise<MachineFacts> {
  const [{ readHostProfile }, { readHostCapabilities }, { fleetCacheEntry }, { ALWAYS_ON_MIN_SHARE }] = await Promise.all([
    import('./host-profile.js'), import('./capability-reader.js'), import('./fleet-cache.js'), import('./capabilities.js'),
  ])
  const [profile, caps] = await Promise.all([
    readHostProfile(host).catch(() => null), readHostCapabilities(host).catch(() => null),
  ])
  const kept = fleetCacheEntry(host)
  // The fleet's last answer from the host is on disk, so a restart of this server still knows it.
  const lastUpAt = Math.max(linkedAt ?? 0, kept?.vitals?.at ?? 0) || null
  const woke = wokeFromSleep(kept?.vitals?.value.history?.outages, kept?.vitals?.at, lastUpAt)
  const base = { kind: profile?.kind ?? null, lastUpAt, wokeFromSleep: woke, watchedSince }
  if (caps?.alwaysOn === true) return { ...base, alwaysOn: true }
  const keptOn = keptOnLastWeek(kept?.vitals?.value.history?.windows, ALWAYS_ON_MIN_SHARE)
  return { ...base, alwaysOn: keptOn ? true : caps?.alwaysOn ?? null }
}

let latest = new Map<string, HostStatus>()
let swept = new Set<string>()
/** The hosts of the last sweep whose outage this gauge can report (hostDownWatches). */
let watched = new Set<string>()
/** When each host's link was last up at a sweep (a Power Nap link of a few minutes is seen). */
let linkedAt = new Map<string, number>()
/** The last sweep, and when this server last woke from its own sleep (a gap between sweeps). */
let lastSweepAt: number | null = null
let watchedSince: number | null = null

/**
 * Does the `host.down` alarm look into this host's outages? Not into those of a found host nobody
 * connected explicitly (walnutHostDown), nor of one reached only through its door, which is never
 * dialled; and of none before the first sweep. Walnut Health's own count of errors
 * (health-investigate.ts) leaves a host's outage to this alarm only when it does.
 */
export function hostDownWatches(alias: string): boolean {
  return watched.has(alias)
}

/** The brief's evidence for one host: what its status said at the last count. */
export function hostDownEvidence(alias: string | undefined): string[] {
  const s = alias ? latest.get(alias) : undefined
  if (!s) return []
  return [
    `## The host (Settings > Remote hosts > ${s.label ?? s.host}; Walnut Health lists it under Remote hosts)`,
    `- State: ${s.phase}${s.phaseLabel ? `: ${s.phaseLabel}` : ''}`,
    ...(s.kind ?? s.lastKind ? [`- Kind: \`${s.kind ?? s.lastKind}\``] : []),
    ...(s.error ?? s.lastError ? [`- Error: ${(s.error ?? s.lastError)!.replace(/\s+/g, ' ').slice(0, 400)}`] : []),
    ...(s.hint ?? s.lastHint ? [`- Its hint: ${s.hint ?? s.lastHint}`] : []),
    'A machine that is simply off or asleep (a laptop, someone else\'s computer) is not a fault: say so in one line and finish, or, when the person no longer uses it, suggest turning it off in Settings in your NEED_ACTION line.',
  ]
}

export async function reportHostDownGauges(): Promise<string[]> {
  if (isFollower()) return []
  const { getConfig } = await import('../config-manager.js')
  const { buildHostStatus, listStatusHosts } = await import('./host-status.js')
  const { fleetEntries } = await import('./fleet.js')
  const { getDaemonConnectState } = await import('../../providers/daemon-connection.js')
  const next = new Map<string, HostStatus>()
  const down: string[] = []
  const sweptAt = Date.now()
  watchedSince = watchStart(watchedSince, lastSweepAt, sweptAt, sweptAt - os.uptime() * 1000)
  lastSweepAt = sweptAt
  const listed = new Set<string>()
  const watching = new Set<string>()
  const config = await getConfig()
  for (const { key, def } of listStatusHosts(config)) {
    listed.add(key)
    const state = getDaemonConnectState(key)
    const status = buildHostStatus(key, def, state)
    if (!status.discovered && !reachedOnlyThroughDoor(def)) watching.add(key)
    // The same sweep tells Walnut Health of an update that has waited long (daemon-update-wait-health.ts);
    // a host away says nothing new about it.
    // A link a dark wake may hold (a young one to a machine that sleeps: daemon-update-wait.ts
    // DARK_WAKE_LINK_MS) is no awake host: its wait is not news while the lid stays shut.
    if (state.connected) {
      const wait = state.daemonUpdateWait ?? null
      // The hold that waits a dark wake out ends seconds past the bound: a wait still on it is no news either.
      const napping = !!wait && (linkMayBeDarkWake(state.connectedAt, sweptAt) || wait.why.includes(DARK_WAKE_HOLD_WHY)) && await hostMachineSleeps(key)
      noteDaemonUpdateWait(key, wait, sweptAt, { napping })
    }
    if (state.connected) linkedAt.set(key, Date.now())
    // The machine's facts are read only for a host already down (a file read, rare).
    const prev = latest.get(key)
    // A dial still running says nothing new about why: its phase is current, the last down count's
    // failure stays the evidence (and the kind mayBeAsleep sorts by).
    const seen: HostStatus = prev && !(status.kind ?? status.lastKind)
      ? { ...status, kind: prev.kind ?? prev.lastKind, error: prev.error ?? prev.lastError, hint: prev.hint ?? prev.lastHint }
      : status
    const walnutDown = walnutHostDown(status, prev)
    const asleep = walnutDown && mayBeAsleep(seen, await readMachine(key, linkedAt.get(key), watchedSince))
    const isDown = walnutDown && !asleep
    reportGauge(`${HOST_DOWN_METRIC}{host=${key}}`, hostDownReading(status, walnutDown, asleep))
    if (isDown) { next.set(key, seen); down.push(key) }
  }
  // A host removed from the config: its update wait's item recovers and its clocks go, and its
  // gauge (sticky: it rides every row until set again) says it is not down any more.
  forgetDaemonUpdateWaits(listed)
  // The same sweep has each connected machine (once, whatever names reach it) say what an earlier setup left running on it; never waited for here.
  void sweepOldPrograms(new Set(fleetEntries(config).map((e) => e.host)))
  for (const key of swept) if (!listed.has(key)) { reportGauge(`${HOST_DOWN_METRIC}{host=${key}}`, 0); linkedAt.delete(key) }
  swept = listed
  watched = watching
  latest = next
  return down
}

let timer: ReturnType<typeof setInterval> | null = null
let beat: WatchLoop | null = null

export function startHostDownWatch(): void {
  if (timer) return
  beat = watchLoop('host-down', TICK_MS)
  const tick = () => {
    beat?.tick(() => reportHostDownGauges().catch((err) => {
      loopFailed('host-down', err)
      log.obs.warn('host down: count failed', { error: err instanceof Error ? err.message : String(err) })
    }))
  }
  tick()
  timer = setInterval(tick, TICK_MS)
  timer.unref?.()
}

export function stopHostDownWatch(): void {
  if (timer) { clearInterval(timer); timer = null }
  beat?.stop()
  latest = new Map()
  swept = new Set()
  watched = new Set()
  linkedAt = new Map()
  lastSweepAt = null
  watchedSince = null
}
