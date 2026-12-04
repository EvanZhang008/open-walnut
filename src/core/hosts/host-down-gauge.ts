/**
 * A remote host that stays down is looked into, not shown (2026-11-17, the user: a Mac that
 * was not connected kept asking him to run `walnut net status`; "if there are issues, start a
 * session to investigate it"). Every minute each configured host whose problem is Walnut's to
 * clear (audience.ts hostProblemNeedsYou: not a login of the person's) and that is not connected
 * reports 1 on the gauge `host.down{host=<alias>}`, else 0. The health monitor's built-in alarm
 * `host.down` reads it: after 30 minutes it dials the host again (auto-fix `host-reconnect`),
 * and when that does not hold it opens one fix task for that host (the engine's own rules,
 * `health_monitor.fix_tasks`). The brief carries the host's own words (`hostDownEvidence`).
 *
 * A laptop that cannot be reached at all is asleep or off, not a fault (2026-11-18 and 11-23: two
 * fix tasks each found the same remote MacBook asleep overnight, its Power Nap linking for a minute
 * every 20). So a remote host whose profile says laptop, that is not known always on (declared or
 * measured), and whose failure is "no answer" (`MAY_SLEEP_KINDS`) never counts (`mayBeAsleep`).
 */
import { isFollower } from '../server-role.js'
import { log } from '../../logging/index.js'
import { reportGauge } from '../health-monitor/gauges.js'
import { hostProblemNeedsYou } from '../notifications/audience.js'
import { forgetDaemonUpdateWaits, noteDaemonUpdateWait } from './daemon-update-wait-health.js'
import type { HostStatus } from './host-status.js'
import type { HostCapabilities } from './capabilities.js'
import type { HostConnectErrorKind } from '../sessions/host-connect-hint.js'

export const HOST_DOWN_METRIC = 'host.down'
export const HOST_DOWN_ALARM = 'host.down'
const TICK_MS = 60_000

type DownFields = Pick<HostStatus, 'connected' | 'phase' | 'kind' | 'lastKind' | 'discovered' | 'host'>

/**
 * Is this host down for a reason Walnut, not the person, has to clear? `prev` is its status at
 * the last count when that count found it down: a dial that is still running (any phase but
 * connected or off) keeps it down, with that count's kind when the dial carries none. 2026-12-04:
 * home-pc, off its network for a day, was dialled every 3 minutes, each dial 30 s in `tunnel`;
 * a count that fell inside one read 0, and the alarm cleared while the PC was still away.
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
 * a sample, so a period's last reading stays the last thing known. 2026-12-04: each Mac restart
 * gave home-pc, away all day, three minutes of 0, and the alarm took three hours to ring again.
 */
export function hostDownReading(s: DownFields, walnutDown: boolean, asleep: boolean): 1 | 0 | null {
  if (walnutDown) return asleep ? 0 : 1
  if (s.connected || s.discovered || s.phase === 'off' || s.phase === 'failed' || s.phase === 'reconnecting') return 0
  return null
}

/** Failures a sleeping or switched-off machine gives: nothing answers, nothing is wrong. */
export const MAY_SLEEP_KINDS: readonly HostConnectErrorKind[] = ['unreachable', 'timeout']

/** A remote laptop, not known always on, that simply does not answer: asleep or off. */
export function mayBeAsleep(
  s: Pick<HostStatus, 'kind' | 'lastKind'>,
  machine: { kind: string | null | undefined; alwaysOn: HostCapabilities['alwaysOn'] | undefined },
): boolean {
  if (machine.kind !== 'laptop' || machine.alwaysOn === true) return false
  const kind = s.kind ?? s.lastKind
  return !!kind && (MAY_SLEEP_KINDS as readonly string[]).includes(kind)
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
async function readMachine(host: string): Promise<{ kind: string | null; alwaysOn: boolean | null }> {
  const [{ readHostProfile }, { readHostCapabilities }, { fleetCacheEntry }, { ALWAYS_ON_MIN_SHARE }] = await Promise.all([
    import('./host-profile.js'), import('./capability-reader.js'), import('./fleet-cache.js'), import('./capabilities.js'),
  ])
  const [profile, caps] = await Promise.all([
    readHostProfile(host).catch(() => null), readHostCapabilities(host).catch(() => null),
  ])
  if (caps?.alwaysOn === true) return { kind: profile?.kind ?? null, alwaysOn: true }
  const keptOn = keptOnLastWeek(fleetCacheEntry(host)?.vitals?.value.history?.windows, ALWAYS_ON_MIN_SHARE)
  return { kind: profile?.kind ?? null, alwaysOn: keptOn ? true : caps?.alwaysOn ?? null }
}

let latest = new Map<string, HostStatus>()
let swept = new Set<string>()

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
  const { getDaemonConnectState } = await import('../../providers/daemon-connection.js')
  const next = new Map<string, HostStatus>()
  const down: string[] = []
  const listed = new Set<string>()
  for (const { key, def } of listStatusHosts(await getConfig())) {
    listed.add(key)
    const state = getDaemonConnectState(key)
    const status = buildHostStatus(key, def, state)
    // The same sweep tells Walnut Health of an update that has waited long (daemon-update-wait-health.ts);
    // a host away says nothing new about it.
    if (state.connected) noteDaemonUpdateWait(key, state.daemonUpdateWait ?? null)
    // The machine's facts are read only for a host already down (a file read, rare).
    const prev = latest.get(key)
    // A dial still running says nothing new about why: its phase is current, the last down count's
    // failure stays the evidence (and the kind mayBeAsleep sorts by).
    const seen: HostStatus = prev && !(status.kind ?? status.lastKind)
      ? { ...status, kind: prev.kind ?? prev.lastKind, error: prev.error ?? prev.lastError, hint: prev.hint ?? prev.lastHint }
      : status
    const walnutDown = walnutHostDown(status, prev)
    const asleep = walnutDown && mayBeAsleep(seen, await readMachine(key))
    const isDown = walnutDown && !asleep
    reportGauge(`${HOST_DOWN_METRIC}{host=${key}}`, hostDownReading(status, walnutDown, asleep))
    if (isDown) { next.set(key, seen); down.push(key) }
  }
  // A host removed from the config: its update wait's item recovers and its clocks go, and its
  // gauge (sticky: it rides every row until set again) says it is not down any more.
  forgetDaemonUpdateWaits(listed)
  for (const key of swept) if (!listed.has(key)) reportGauge(`${HOST_DOWN_METRIC}{host=${key}}`, 0)
  swept = listed
  latest = next
  return down
}

let timer: ReturnType<typeof setInterval> | null = null

export function startHostDownWatch(): void {
  if (timer) return
  const tick = () => {
    void reportHostDownGauges().catch((err) => {
      log.obs.warn('host down: count failed', { error: err instanceof Error ? err.message : String(err) })
    })
  }
  tick()
  timer = setInterval(tick, TICK_MS)
  timer.unref?.()
}

export function stopHostDownWatch(): void {
  if (timer) { clearInterval(timer); timer = null }
  latest = new Map()
  swept = new Set()
}
