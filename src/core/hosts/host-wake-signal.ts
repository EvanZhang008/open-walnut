/**
 * "The lid just opened" and "the network just changed", for a node server
 * that has no powerMonitor. Cheap observations share one module:
 *  - wake: a 5s unref'd timer; a tick that finds the machine slept since the
 *    last one (lib/sleep-ledger.ts: the wall clock ran on while the monotonic
 *    one stood still), or two ticks more than 30s apart where the monotonic
 *    clock counts sleep too;
 *  - full wake: after a wake, while macOS says it is a dark wake (no display,
 *    core/leader/machine-full-wake.ts), each tick looks again, and the first
 *    full reading is a wake of its own;
 *  - network: every 10s compare the set of os.networkInterfaces() addresses
 *    that name a network (link-local and rotating IPv6 interface ids excluded).
 * Each signal redials every failed or reconnecting host at most ONCE (C51), a
 * host at most once per HOST_REDIAL_MIN_INTERVAL_MS (a full wake once more),
 * and stamps daemon-reconnect-cause.ts so a dns / unreachable / timeout seen in
 * the next 90s reads as the network waking up, not a standing failure (C50).
 *
 * Why the full wake (2026-12-17 23:52:40Z): a Mac asleep on battery dark-woke
 * every minute; the last dark wake (23:52:32) went back to sleep for 3 s and the
 * lid opened (`DarkWake to FullWake`). The 3 s freeze made no 30 s gap, so the
 * full wake gave no signal: the dial begun in the dark wake was never cut, its
 * walnut-net was not looked at, and every host call joined that dial until the
 * network change 22 s later. A dark wake the lid turns into a full one with no
 * sleep at all reads the same, and so would every lid open after maintenance.
 */

import os from 'node:os'
import { log } from '../../logging/index.js'
import { clearThawReader, noteHostSignal, setThawReader } from '../../providers/daemon-reconnect-cause.js'
import { noteWakeWithoutSleep, sleptBetween } from '../../lib/sleep-ledger.js'
import { trackInFlight, inFlightSettled } from '../../utils/in-flight.js'

export const WAKE_TICK_MS = 5_000
export const WAKE_GAP_MS = 30_000
export const NETWORK_POLL_MS = 10_000
/** A flapping interface must not turn into a redial every poll: one per host per minute. */
export const HOST_REDIAL_MIN_INTERVAL_MS = 60_000
/**
 * How long after a wake a dark one is watched for the full wake (macOS's state, read each tick). A
 * dark wake lasts seconds; one a lid opens turns full within them. Bounded so a machine that reads
 * dark for good (a display that stays off) is not asked every tick.
 */
export const DARK_WATCH_MS = 60_000
/**
 * A dark reading counts only from a look this long after the wake: a lid opened from a long sleep may
 * read dark for a second before it turns full, and that is one wake, not a dark one and then a full
 * one (review: the second signal would cut the dial the first had just begun).
 */
export const DARK_CONFIRM_MS = 4_000
/**
 * Less sleep than this between two ticks is no wake: the ledger places a sleep's end at the look that
 * found it, a few ms after the tick that asked, so the next tick sees those ms again (review).
 */
export const SLEPT_MIN_MS = 1_000

export type HostSignalKind = 'wake' | 'network'

/**
 * What a signal was, past its kind. `slept`: a sleep the clocks saw (a gap alone may be a frozen
 * loop); `fullWake`: the full wake that ended a dark wake (the display came on).
 */
export interface HostSignalDetail { slept?: boolean; fullWake?: boolean }

/**
 * A full wake after a dark one comes once per lid open, seconds after the dark wake's redial and its
 * walnut-net look: the per-host minute and walnut-net's look pace, which keep a flapping interface or
 * a stall read as a wake from redialling, do not hold it back. A sleep alone keeps both (a dark wake
 * every minute, a wall clock step).
 */
export function isConfirmedWake(detail: HostSignalDetail | undefined): boolean {
  return detail?.fullWake === true
}

/** macOS's word on the wake (core/leader/machine-full-wake.ts): undefined when this machine can never say. */
export type FullWakeReading = { full: boolean; unread?: boolean } | undefined

export interface HostWakeSignalDeps {
  now?: () => number
  /** Sorted address list; defaults to os.networkInterfaces(). */
  addresses?: () => string[]
  /** Hosts to redial right now (failed or reconnecting). */
  hostsToRedial: () => string[]
  redial: (host: string, signal: HostSignalKind) => void
  /** Also on every signal, before the redials: the links still up are asked whether they answer. */
  recheck?: (signal: HostSignalKind, detail: HostSignalDetail) => void
  /** Milliseconds of `[from, to]` this machine slept (default: lib/sleep-ledger.ts sleptBetween). */
  slept?: (from: number, to: number) => number
  /** Whether this is a full wake or a dark one (default: machine-full-wake.ts, macOS only). */
  fullWake?: () => Promise<FullWakeReading>
  setInterval?: (fn: () => void, ms: number) => { unref?: () => void }
  clearInterval?: (t: unknown) => void
}

type IfaceAddress = { address: string; family: string | number; internal: boolean }

/**
 * The part of an address that changes when the NETWORK changes, or null for one
 * that never names a network. Link-local (169.254/16, fe80::/10: awdl0, llw0,
 * utun) comes and goes on its own, and IPv6 privacy addresses rotate their
 * interface id every few hours, so an IPv6 address counts by its /64 prefix.
 */
export function networkKeyOf(name: string, a: IfaceAddress): string | null {
  if (a.internal) return null
  const family = String(a.family).replace(/^6$/, 'IPv6').replace(/^4$/, 'IPv4')
  const addr = a.address.toLowerCase()
  if (family === 'IPv4') return /^169\.254\./.test(addr) ? null : `${name}|IPv4|${addr}`
  if (/^fe[89ab]/.test(addr)) return null
  const head = addr.split('%')[0].split('::')[0].split(':').slice(0, 4)
  while (head.length < 4) head.push('0')
  return `${name}|IPv6|${head.join(':')}::/64`
}

export function networkAddressSet(ifaces: Record<string, IfaceAddress[] | undefined> = os.networkInterfaces()): string[] {
  const out = new Set<string>()
  for (const [name, list] of Object.entries(ifaces)) {
    for (const a of list ?? []) {
      const key = networkKeyOf(name, a)
      if (key) out.add(key)
    }
  }
  return [...out].sort()
}

export interface HostWakeSignal {
  /** One clock tick (exposed so tests drive time without real timers). */
  tick: () => void
  /** One network poll. */
  poll: () => void
  /** Fire a signal by hand (tests and the fixture). */
  fire: (kind: HostSignalKind, detail?: HostSignalDetail) => string[]
  /** Every look at macOS's wake state started so far has ended (tests wait on it, never on a clock). */
  settled: () => Promise<void>
  stop: () => void
}

const defaultFullWake = async (): Promise<FullWakeReading> => (await import('../leader/machine-full-wake.js')).machineFullWake()

export function startHostWakeSignal(deps: HostWakeSignalDeps): HostWakeSignal {
  const now = deps.now ?? Date.now
  const addresses = deps.addresses ?? networkAddressSet
  const slept = deps.slept ?? sleptBetween
  const fullWake = deps.fullWake ?? defaultFullWake
  let lastTick = now()
  let lastAddrs = addresses().join(',')
  const lastRedialAt = new Map<string, number>()
  // The dark wake watched for its full wake: since and until when, and whether a look found it dark.
  let watch: { since: number; until: number; sawDark: boolean } | null = null
  let looking = false
  const looks = new Set<Promise<void>>()

  const fire = (kind: HostSignalKind, detail: HostSignalDetail = {}): string[] => {
    const at = now()
    noteHostSignal(at, kind)
    try { deps.recheck?.(kind, detail) } catch (err) {
      log.session.warn('host link recheck after a signal failed to start', { signal: kind, error: err instanceof Error ? err.message : String(err) })
    }
    // A Set: one signal never redials the same host twice, even if listed twice. A confirmed wake
    // (isConfirmedWake) is no flap: it redials again.
    const confirmed = isConfirmedWake(detail)
    const hosts = [...new Set(deps.hostsToRedial())].filter((h) => confirmed || at - (lastRedialAt.get(h) ?? -Infinity) >= HOST_REDIAL_MIN_INTERVAL_MS)
    log.session.info('host wake signal', { signal: kind, hosts, ...(detail.slept ? { slept: true } : {}), ...(detail.fullWake ? { fullWake: true } : {}) })
    for (const host of hosts) {
      lastRedialAt.set(host, at)
      try { deps.redial(host, kind) } catch (err) {
        log.session.warn('host redial after wake failed to start', { host, error: err instanceof Error ? err.message : String(err) })
      }
    }
    return hosts
  }

  /** Is the wake watched still dark? The first full reading after a dark one is the full wake. */
  const lookAtWake = (t: number): void => {
    if (!watch || looking) return
    if (t > watch.until) { watch = null; return }
    looking = true
    // A reading answers the watch it was asked for: one that comes back after a sleep began a new
    // watch says nothing of it (review).
    const mine = watch
    const askedAt = t
    const work = fullWake().then((w) => {
      if (watch !== mine) return
      // This machine can never say (not macOS): nothing to watch.
      if (w === undefined) { watch = null; return }
      // Unread this time (a timeout right after a wake): asked again at the next tick.
      if (w.unread) return
      if (!w.full) { if (askedAt - mine.since >= DARK_CONFIRM_MS) mine.sawDark = true; return }
      const wasDark = mine.sawDark
      watch = null
      if (!wasDark) return
      // The display came on with no sleep the clocks saw: a wake for every wake-driven rule. The
      // ledger notes it too, so a wait begun in the dark wake gets the grace after it (awake-deadline.ts).
      noteWakeWithoutSleep(now())
      fire('wake', { fullWake: true })
    }).catch((err: unknown) => {
      log.session.debug('host wake signal: the wake state could not be read', { error: err instanceof Error ? err.message : String(err) })
    }).finally(() => { looking = false })
    trackInFlight(looks, work)
  }

  const tick = (): void => {
    const t = now()
    const gap = t - lastTick
    const from = lastTick
    lastTick = t
    // A sleep the clocks show (the ledger's, from 5 s: a 10 s maintenance sleep makes no 30 s gap), or
    // a gap where the monotonic clock counts sleep too. A shorter one (23:52:37 to 23:52:40, 3 s) is
    // found by the dark wake's watch below.
    const sleptMs = slept(from, t)
    if (gap > WAKE_GAP_MS || sleptMs >= SLEPT_MIN_MS) {
      fire('wake', sleptMs >= SLEPT_MIN_MS ? { slept: true } : {})
      // Whether it is a dark wake decides if a full one follows: looked at now, and at each tick.
      watch = { since: t, until: t + DARK_WATCH_MS, sawDark: false }
    }
    lookAtWake(t)
  }

  const poll = (): void => {
    let next: string
    try { next = addresses().join(',') } catch { return }
    if (next === lastAddrs) return
    lastAddrs = next
    fire('network')
  }

  const si = deps.setInterval ?? ((fn: () => void, ms: number) => setInterval(fn, ms))
  const ci = deps.clearInterval ?? ((t: unknown) => clearInterval(t as ReturnType<typeof setInterval>))
  // A link failure logged in the seconds after a thaw, before this tick runs, still reads as
  // this machine's own wake (ownWakeExplains, outage-repeat.ts).
  const thawed = (): boolean => { const t = now(); return t - lastTick > WAKE_GAP_MS || slept(lastTick, t) >= SLEPT_MIN_MS }
  setThawReader(thawed)
  const t1 = si(tick, WAKE_TICK_MS)
  const t2 = si(poll, NETWORK_POLL_MS)
  t1.unref?.()
  t2.unref?.()
  return { tick, poll, fire, settled: () => inFlightSettled(looks), stop: () => { ci(t1); ci(t2); watch = null; clearThawReader(thawed) } }
}
