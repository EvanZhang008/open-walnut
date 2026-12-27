/**
 * Why a dropped host has not come back yet, and what the reconnect loop does
 * about it. daemon-connection.ts's scheduleReconnect used to log the failure
 * kind and nothing else: the phase stayed 'reconnecting' forever, with no
 * cause on any surface and no action. This module keeps the cause per host
 * (read by getDaemonConnectState, so buildHostStatus can say it) and decides
 * the next step, as a pure function the loop and the tests share.
 *
 * Rules (spec G4):
 *  - auth / host_key / dns: standing. The screen says 'failed' (the host will
 *    not come back by itself soon), but recovery never stops: exactly ONE slow
 *    probe (RECONNECT_STANDING_FAILURE_DELAY_MS) is scheduled, and its time is
 *    the real `retryAt`.
 *  - cert_expired / agent_missing / proxy_login: standing, re-dialled on the
 *    credential schedule (1, 2, 5 minutes, then every 5) and at once when a
 *    login is seen (host-credential-signal.ts); `retryAt` = the scheduled one.
 *  - dns / unreachable / timeout within WAKE_GRACE_MS of a wake or network
 *    change: NOT standing (Wi-Fi or VPN is still coming up after the lid opens).
 *  - anything else: plain exponential backoff, no promise of a time; within
 *    WAKE_GRACE_MS of a signal, for a link down less than that awake, it never
 *    waits more than AFTER_SIGNAL_MAX_DELAY_MS.
 */

import type { HostConnectErrorKind } from '../core/sessions/host-connect-hint.js'

/** A dns / unreachable / timeout this soon after a wake or network change is the network waking up. */
export const WAKE_GRACE_MS = 90_000
/**
 * The longest wait between two reconnects this soon after a wake or network change. A failure then is
 * this machine's network (or its walnut-net) coming up, not the host going away, and a host call waits
 * only for an attempt due within its own time (core/hosts/dial-wait.ts). 2026-12-17 23:53Z: after the
 * Mac woke, clouddev's backoff grew to 8, 16 and 30 s while Wi-Fi and then walnut-net came back; a job
 * read with 7.5 s of its time left answered 503 at 23:53:54.9 because the next attempt was 30 s away,
 * and the link was up 1.4 s later.
 */
export const AFTER_SIGNAL_MAX_DELAY_MS = 4_000

// cloud_update / cloud_exec_off / cloud_other_mac: the companion answered and said no; only a
// change on the companion fixes it, so the loop probes slowly (cloud-box-host.ts).
const SLOW_PROBE_KINDS: ReadonlySet<string> = new Set(['auth', 'host_key', 'dns', 'cloud_update', 'cloud_exec_off', 'cloud_other_mac'])
const CREDENTIAL_KINDS: ReadonlySet<string> = new Set(['cert_expired', 'agent_missing', 'proxy_login'])
const WAKE_TRANSIENT_KINDS: ReadonlySet<string> = new Set(['dns', 'unreachable', 'timeout'])

/** A failure a login fixes (cert_expired, agent_missing, proxy_login): the credential schedule's kinds. */
export function isCredentialWaitKind(kind: string): boolean {
  return CREDENTIAL_KINDS.has(kind)
}

/**
 * Between two reconnects while the host's Walnut server is being replaced: the machine is up and, where its
 * walnut-net stays through the update, a dial is refused at once until the new server listens, so asking
 * often costs next to nothing and each wait is time the host reads as away. (Where walnut-net starts anew
 * with the server, one dial waits for it.) 2026-12-27 14:46Z: a dev host's new server listened at 17.1 s, and
 * the backoff (2, 4 s) dialled next at 19.1.
 */
export const UPDATE_REDIAL_MS = 500
/** For at most this much awake time down: an update takes seconds, and a host gone for longer backs off as any other. */
export const UPDATE_REDIAL_FOR_MS = 90_000

export interface ReconnectStepInput {
  /** The host is away for its own update (DaemonConnection.hostUpdating). */
  updating?: boolean
  kind: HostConnectErrorKind | string
  now: number
  /** The backoff delay that led to this failed attempt. */
  delayMs: number
  /** Consecutive credential-wait failures so far (index into the credential schedule). */
  credentialAttempt: number
  /** Epoch ms of the last wake / network-change signal (0 = none). */
  lastSignalAt: number
  /**
   * How long the link has been down while this machine was awake (DaemonConnection.disconnectedAwakeMs).
   * Only a link down less than WAKE_GRACE_MS of it gets the short backoff after a signal: a Mac on
   * battery dark-wakes every minute, so the signal window never closes, and a host really gone for an
   * hour must not be dialled every 4 s (review).
   */
  downAwakeMs?: number
  standingDelayMs: number
  maxDelayMs: number
  credentialDelayMs: (attempt: number) => number
}

export interface ReconnectStep {
  /** Show 'failed' on screen (recovery continues on the slow schedule). */
  standing: boolean
  credentialWait: boolean
  nextDelayMs: number
  /** Epoch ms of the next attempt Walnut really has scheduled; only when standing. */
  retryAt?: number
}

export function decideReconnectStep(i: ReconnectStepInput): ReconnectStep {
  const afterWake = i.lastSignalAt > 0 && i.now - i.lastSignalAt < WAKE_GRACE_MS && WAKE_TRANSIENT_KINDS.has(i.kind)
  if (CREDENTIAL_KINDS.has(i.kind)) {
    const nextDelayMs = i.credentialDelayMs(i.credentialAttempt)
    return { standing: true, credentialWait: true, nextDelayMs, retryAt: i.now + nextDelayMs }
  }
  if (SLOW_PROBE_KINDS.has(i.kind) && !afterWake) {
    return { standing: true, credentialWait: false, nextDelayMs: i.standingDelayMs, retryAt: i.now + i.standingDelayMs }
  }
  if (i.updating && (i.downAwakeMs ?? 0) < UPDATE_REDIAL_FOR_MS) return { standing: false, credentialWait: false, nextDelayMs: UPDATE_REDIAL_MS }
  const afterSignal = i.lastSignalAt > 0 && i.now - i.lastSignalAt < WAKE_GRACE_MS && (i.downAwakeMs ?? 0) < WAKE_GRACE_MS
  const max = afterSignal ? Math.min(i.maxDelayMs, AFTER_SIGNAL_MAX_DELAY_MS) : i.maxDelayMs
  return { standing: false, credentialWait: false, nextDelayMs: Math.min(Math.max(1, i.delayMs) * 2, max) }
}

/** The last failure of the reconnect loop for one host. */
export interface ReconnectCause {
  summary: string
  kind: HostConnectErrorKind | string
  /** When the host dropped (the reconnect began). */
  since: number
  /** When this failure was seen. */
  at: number
  /** When the attempt that failed began (a dial can span a sleep and fail on the wake). */
  attemptStartedAt?: number
  standing: boolean
  retryAt?: number
}

const causes = new Map<string, ReconnectCause>()

export function recordReconnectCause(host: string, cause: ReconnectCause): void {
  causes.set(host, cause)
}

export function getReconnectCause(host: string): ReconnectCause | undefined {
  return causes.get(host)
}

/** The host came back, was removed, or a human dialled it fresh. */
export function clearReconnectCause(host?: string): void {
  if (host === undefined) causes.clear()
  else causes.delete(host)
}

// ── Wake / network-change signals (host-wake-signal.ts stamps these) ──

/**
 * The signal store lives on globalThis, as the logger's outage memory does (outage-repeat.ts reads
 * it): a plugin bundle has its own copy of this module and must see the same wakes, and the test
 * setup clears it without importing the app (tests/setup/outage-repeat-reset.ts).
 */
interface SignalStore {
  lastSignalAt: number
  /** The last wake signal alone (a network change is no sleep): wokeSinceAttempt reads it. */
  lastWakeAt: number
  /**
   * Every signal noted so far, counted the moment it is noted: daemon-connection.ts tells what a link
   * said before a signal from what it said after by this count, never by the clock (review 6: a ping
   * and a signal in the same millisecond can come in either order).
   */
  signalCount: number
  /**
   * Whether the process is thawed right now and the wake tick has not run yet (host-wake-signal.ts
   * registers it): on a wake, a reconnect timer can fire and fail before the 5 s tick notes it.
   */
  thawed: (() => boolean) | null
}
const SIGNAL_KEY = Symbol.for('open-walnut.hostSignal')
function store(): SignalStore {
  const g = globalThis as { [SIGNAL_KEY]?: SignalStore }
  const s = (g[SIGNAL_KEY] ??= { lastSignalAt: 0, lastWakeAt: 0, signalCount: 0, thawed: null })
  // A store an older copy of this module made (a plugin bundle) has no wake field yet.
  s.lastWakeAt ??= 0
  return s
}

export function noteHostSignal(at: number, kind: 'wake' | 'network' = 'network'): void {
  const s = store()
  s.lastSignalAt = Math.max(s.lastSignalAt, at)
  if (kind === 'wake') s.lastWakeAt = Math.max(s.lastWakeAt, at)
  s.signalCount += 1
}

/** Epoch ms of this machine's last wake from sleep (a dark wake too), 0 when none was seen. */
export function lastHostWakeAt(): number {
  return store().lastWakeAt
}

/** Whether this machine woke within `ms`, a wake its 5 s tick has not noted yet included. */
export function hostWokeWithin(ms: number, now: number = Date.now()): boolean {
  const s = store()
  if (s.lastWakeAt > 0 && now - s.lastWakeAt < ms) return true
  try { return s.thawed?.() ?? false } catch { return false }
}

/**
 * The epoch ms of the wake that came after `cause`'s attempt began, or null when none did.
 * A dial that began before a sleep (or in a dark wake: a few seconds of CPU with the lid shut)
 * failed for a network that was asleep, not for anything true after the wake (2026-12-11 17:45Z:
 * a dial begun in a dark wake at 17:41:01 ran out of time 0.6 s after the real wake, and the page
 * said "the Walnut server did not start" while it ran all along). A thaw the wake tick has not
 * noted yet counts as a wake now. Only within WAKE_GRACE_MS of the wake: past it "just woke" is no
 * longer true, and the failure reads as the last attempt again (the loop has dialled since, or stopped).
 */
export function wokeSinceAttempt(cause: Pick<ReconnectCause, 'at' | 'attemptStartedAt'>, now: number = Date.now()): number | null {
  const s = store()
  const began = cause.attemptStartedAt ?? cause.at
  if (s.lastWakeAt > 0 && began < s.lastWakeAt) return now - s.lastWakeAt < WAKE_GRACE_MS ? s.lastWakeAt : null
  try { return s.thawed?.() ? now : null } catch { return null }
}

export function lastHostSignalAt(): number {
  return store().lastSignalAt
}

/** How many wake or network signals were noted so far. */
export function hostSignalCount(): number {
  return store().signalCount
}

export function setThawReader(read: () => boolean): void {
  store().thawed = read
}

/** Forget `read`, only if it is still the registered one (a newer start keeps its own). */
export function clearThawReader(read: () => boolean): void {
  const s = store()
  if (s.thawed === read) s.thawed = null
}

/**
 * True when this machine's own wake or network change explains a link failure seen now:
 * a signal inside WAKE_GRACE_MS, or a thaw the wake tick has not seen yet. A Mac asleep with
 * its lid shut dark-wakes every 10 to 20 minutes for a few seconds; each wake redials every
 * host and each dial fails while the network is still down (2026-11-28: 30 "reconnect
 * failed" warns an hour, five hosts at a time, every one within 30 s of a wake signal).
 */
export function ownWakeExplains(now: number = Date.now()): boolean {
  const s = store()
  if (s.lastSignalAt > 0 && now - s.lastSignalAt < WAKE_GRACE_MS) return true
  try { return s.thawed?.() ?? false } catch { return false }
}

/** Test seam: forget the last signal's time. The count only grows: a link still open must never see it go back. */
export function resetHostSignalForTest(): void {
  store().lastSignalAt = 0
  store().lastWakeAt = 0
}
