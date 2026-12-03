/**
 * Remote-host daemon warmup: connect every explicitly configured host at server
 * startup and keep it warm, so the FIRST interaction with a host (a folder
 * list, a session) never pays ssh + runtime install + upload + tunnel inside a
 * click. Before this, that connect began only when the picker opened.
 *
 * Design constraints (the whole point):
 *   - SEQUENTIAL FOR LOGINS. N hosts at once = N ssh ControlMasters + N deploys
 *     fired in the same second, which corporate SSH front-ends rate-limit (and
 *     which each burn CPU on the remote). One SSH host at a time, always. Right
 *     after a restart (sweep 'resume') the host-network machines, which make no
 *     SSH connection at all, are dialled at once and together, and an SSH host
 *     whose master an earlier server process left running goes first in the
 *     queue, without the startup delay.
 *   - PACED: an idle gap between hosts, so a 6-host warmup never looks like a
 *     burst to anything watching.
 *   - NEVER FATAL: a host that is asleep, off-VPN or misconfigured is the normal
 *     case at startup. Every failure is caught, recorded, logged once, and the
 *     queue moves on.
 *   - ONLY EXPLICIT HOSTS. getConfig() merges every Host block of the user's
 *     real ~/.ssh/config as `discovered: true`; ssh-ing all of those at boot
 *     would be a port scan of the user's infrastructure. Skipped, deliberately.
 *     A human asking for ONE host by name (kick(host)) is a different matter:
 *     that is the same deliberate act as clicking the host's tab, and it dials.
 *     So is a host Walnut runs a server on (`standing`: its switch, or this
 *     computer's tunnel placed there): that server starts only once it is dialled.
 *   - BACKS OFF. A host that keeps failing (a laptop asleep for the weekend)
 *     would otherwise burn a full ssh timeout every resweep, forever. Each
 *     consecutive failure doubles its wait, capped at an hour; a success, a
 *     config edit or a human retry resets it. A host-network machine (`cheapDial`)
 *     costs no login to try, so it is tried every CHEAP_RESWEEP_MS, its wait capped
 *     at CHEAP_MAX_BACKOFF_MS: one that comes back on is linked within minutes
 *     (2026-11-16: home-pc came on at 08:05Z, and nothing dialled it again for
 *     minutes; offline since the night before, its wait had grown toward the hour).
 *   - WAITS FOR CREDENTIALS. An expired SSH certificate, a missing agent or an
 *     SSH proxy's expired login (CREDENTIAL_WAIT_KINDS) is fixed OUTSIDE Walnut,
 *     by a login command, so nobody comes back to click Retry. Those hosts are
 *     re-dialled on their own clock (1, 2, 5 minutes, then every 5) and ONLY
 *     by it (plus a login seen on disk, host-credential-signal.ts): the periodic
 *     resweep skips them, or every failure would advance the clock twice. A host
 *     known only from ~/.ssh/config (one Retry dialled it) stops after a day.
 *   - DIALS AGAIN SOON after a connect that failed for another reason, by
 *     anyone (connectFailed): 10, 30, then 60 s later, then the resweep backoff.
 *     2026-11-03: clouddev's first dial after a deploy timed out while its link
 *     was settling, and nothing dialled it again for 1m45s (the failure cache
 *     held every caller off for 60 s, the resweep comes every 10 minutes), so
 *     every `walnut` call there failed meanwhile.
 */

import { bus, EventNames } from '../event-bus.js'
import { log } from '../../logging/index.js'
import type { SshTarget } from '../../providers/session-io.js'
import {
  classifyHostConnectError, CREDENTIAL_WAIT_KINDS, credentialRetryDelayMs, type HostConnectErrorKind,
} from '../sessions/host-connect-hint.js'

export type HostWarmupState = 'queued' | 'running' | 'done' | 'failed' | 'skipped'

export interface HostWarmupCandidate {
  key: string
  sshTarget: SshTarget
  discovered?: boolean
  enabled?: boolean
  /**
   * The row is the machine this server runs on (leader/switch/own-host-row.ts, via this-machine-row.ts): the leader's
   * own row a switch left in its config. Never dialled, never warmed, never retried; it reads skipped.
   */
  own?: boolean
  /**
   * Walnut keeps something running there with no click: its Walnut server (the person's
   * switch, or this computer's tunnel placed on it). A host known only from ~/.ssh/config
   * is dialled like a configured one then, or the server there never starts (2026-11-02:
   * a dev desktop picked to carry the tunnel waited for a session to dial it, so the
   * address went dark as soon as the Mac slept).
   */
  standing?: boolean
  /**
   * Trying it costs no login (a machine on the host network: the dial goes through
   * this computer's walnut-net). Tried every CHEAP_RESWEEP_MS while not connected,
   * with a short backoff, instead of the SSH resweep's.
   */
  cheapDial?: boolean
  /**
   * An SSH host whose ControlMaster a server process before this one left running
   * (ssh-control-master.ts): after a restart it is dialled first, with no startup delay
   * (sweep 'resume'), still one SSH host at a time (a deploy on connect uploads over fresh
   * SSH connections). 2026-11-25: 129 restarts in 39 h each cut every host for 9 to 17 s,
   * 7.5 s of it the server's own start and the rest each host waiting its turn behind the
   * startup delay and the pace (newdev, last, 9 s after the server listened).
   */
  masterReusable?: boolean
}

export interface HostWarmupEntry {
  state: HostWarmupState
  /** When this state was recorded (ms epoch). */
  at: number
  error?: string
  /** A credential wait is armed: the host is re-dialled on its own at this time (ms epoch). */
  retryAt?: number
}

export interface HostWarmupDeps {
  listHosts: () => Promise<HostWarmupCandidate[]>
  /**
   * getDaemonConnection — resolves when the daemon is connected. A result with a
   * boolean `connected` is checked (a resolved connect that left the host
   * disconnected is recorded as a failure, not as done).
   */
  connect: (key: string, sshTarget: SshTarget) => Promise<unknown>
  /** isDaemonConnected — an already-warm host is skipped, not re-dialled. */
  isConnected: (key: string) => boolean
  /**
   * True while a connect for this host is already in flight somewhere else (a
   * picker click, the connection's own reconnect loop). The warmup never stacks a
   * second connect on top of one: the reconnect path has no pool-level dedup, so
   * a resweep landing on it would open a second tunnel on the same instance.
   * `sshTarget`, when known: a dial of another machine under this name (the alias
   * now names a new one) is not this host's.
   */
  isConnecting?: (key: string, sshTarget?: SshTarget) => boolean
  now?: () => number
  /** Delay before the first sweep (server settle time). */
  startupDelayMs?: number
  /** Idle gap between two consecutive connects. */
  paceMs?: number
  /** Periodic re-sweep of not-connected hosts; 0 disables. */
  resweepIntervalMs?: number
  /** Cap on the per-host failure backoff between resweeps. */
  maxBackoffMs?: number
  /**
   * Quiet period after a config change before it re-sweeps. Settings autosaves
   * 600ms after the last keystroke, so without this a hostname is dialled (and
   * pinned in the connection pool) half-typed.
   */
  configQuietMs?: number
  onChange?: (key: string, state: HostWarmupState) => void
  /** Error kind of a failed connect; default classifyHostConnectError. */
  classify?: (message: string, host: HostWarmupCandidate) => HostConnectErrorKind
  /** Forget a host's cached connect failure before a deliberate re-dial (connectFailed). */
  clearFailure?: (key: string) => void
  log?: { info: (msg: string, meta?: Record<string, unknown>) => void; warn: (msg: string, meta?: Record<string, unknown>) => void }
}

const DEFAULTS = {
  startupDelayMs: 3_000,
  paceMs: 1_500,
  resweepIntervalMs: 10 * 60_000,
  maxBackoffMs: 60 * 60_000,
  configQuietMs: 8_000,
} as const

/** Why a sweep is running — decides which hosts it may touch. */
type SweepReason = 'resume' | 'startup' | 'resweep' | 'cheap' | 'config' | 'explicit' | 'credential' | 'soon'

/** Bus subscriber names are the unsubscribe key, so each instance needs its own. */
let instanceSeq = 0

/**
 * Should this process warm hosts at all? Returns the REASON not to (a string for
 * the log), or null to go ahead.
 *
 * Every clause is a real hazard, not caution:
 *   - cloudMode: a replica has no ssh; connecting is the primary's job.
 *   - ephemeral: a throwaway sandbox attaches to production daemons and must
 *     never install or fight over one.
 *   - vitest: 182 test files boot a real server with the user's REAL
 *     ~/.ssh/config merged into config.hosts. A warming server would ssh the
 *     user's actual infrastructure from a unit test.
 *   - the env/config switches are the user's own off ramps.
 */
export function hostWarmupGateReason(opts: {
  cloudMode: boolean
  ephemeral: boolean
  env?: Record<string, string | undefined>
  config?: { hosts_warmup?: { enabled?: boolean } }
}): string | null {
  const env = opts.env ?? {}
  if (opts.cloudMode) return 'cloud mode'
  if (opts.ephemeral) return 'ephemeral server'
  if (env.VITEST) return 'vitest'
  if (env.WALNUT_HOST_WARMUP === '0') return 'WALNUT_HOST_WARMUP=0'
  if (opts.config?.hosts_warmup?.enabled === false) return 'config hosts_warmup.enabled=false'
  return null
}

export class HostWarmup {
  /** How long a host known only from ~/.ssh/config keeps its credential re-dials. */
  static readonly DISCOVERED_CREDENTIAL_WAIT_MS = 24 * 60 * 60_000
  /** The re-dials after a failed connect (connectFailed), in order; then the resweep backoff. */
  static SOON_REDIAL_MS: readonly number[] = [10_000, 30_000, 60_000]
  /** How often a not-connected `cheapDial` host is tried (its own resweep). */
  static CHEAP_RESWEEP_MS = 60_000
  /** The longest a `cheapDial` host's failures hold it off. */
  static CHEAP_MAX_BACKOFF_MS = 2 * 60_000
  private readonly deps: HostWarmupDeps
  private readonly startupDelayMs: number
  private readonly paceMs: number
  private readonly resweepIntervalMs: number
  private readonly maxBackoffMs: number
  private readonly configQuietMs: number
  private readonly now: () => number
  private readonly logger: NonNullable<HostWarmupDeps['log']>
  private readonly busSubscriber = `host-warmup-${++instanceSeq}`

  private stopped = true
  private queue: HostWarmupCandidate[] = []
  private queued = new Set<string>()
  private draining = false
  private states = new Map<string, HostWarmupEntry>()
  /** Consecutive failures per host — the exponent of its resweep backoff. */
  private failures = new Map<string, { count: number; at: number }>()
  /** Hosts waiting on a credential fix: how many re-dials so far, and the armed timer. */
  private credentialWaits = new Map<string, { attempts: number; timer: ReturnType<typeof setTimeout>; at: number; since: number }>()
  private timers = new Set<ReturnType<typeof setTimeout>>()
  /** Re-dials soon after a failed connect: how many so far, and the armed one. */
  private soonRedials = new Map<string, { count: number; timer?: ReturnType<typeof setTimeout> }>()
  /** Hosts queued by a soon re-dial: a failure of one does not lengthen the resweep backoff. */
  private soonDials = new Set<string>()
  /** Resolvers of in-flight pace sleeps, so stop() can release the drain loop. */
  private sleepResolvers = new Set<() => void>()
  private resweepTimer: ReturnType<typeof setInterval> | null = null
  private cheapTimer: ReturnType<typeof setInterval> | null = null
  private configTimer: ReturnType<typeof setTimeout> | null = null
  private busSubscribed = false
  /** Guards the "one connect at a time" invariant — asserted by the tests. */
  private inFlight = 0
  /** Hosts a resume dial is connecting now (dialNow). */
  private resuming = new Set<string>()
  /** Hosts the resume sweep took: the startup sweep leaves them to the soon, credential and resweep clocks. */
  private resumed = new Set<string>()

  constructor(deps: HostWarmupDeps) {
    this.deps = deps
    this.startupDelayMs = deps.startupDelayMs ?? DEFAULTS.startupDelayMs
    this.paceMs = deps.paceMs ?? DEFAULTS.paceMs
    this.resweepIntervalMs = deps.resweepIntervalMs ?? DEFAULTS.resweepIntervalMs
    this.maxBackoffMs = deps.maxBackoffMs ?? DEFAULTS.maxBackoffMs
    this.configQuietMs = deps.configQuietMs ?? DEFAULTS.configQuietMs
    this.now = deps.now ?? (() => Date.now())
    this.logger = deps.log ?? { info: (m, x) => log.session.info(m, x), warn: (m, x) => log.session.warn(m, x) }
  }

  start(): void {
    if (!this.stopped) return
    this.stopped = false

    // A config edit that adds or enables a host must warm it without a restart.
    // global + interest (not a named destination): every config writer emits to
    // ['web-ui'] only, so a named subscription would never be woken.
    bus.subscribe(this.busSubscriber, () => {
      if (this.stopped) return
      this.kickAfterConfigQuiet()
    }, { global: true, interest: [EventNames.CONFIG_CHANGED] })
    this.busSubscribed = true

    // What a restart cut and comes back with no login, now (HostWarmupCandidate.masterReusable).
    void this.sweep('resume')
    const t = setTimeout(() => {
      this.timers.delete(t)
      void this.sweep('startup')
      if (this.resweepIntervalMs > 0) {
        this.resweepTimer = setInterval(() => { void this.sweep('resweep') }, this.resweepIntervalMs)
        unref(this.resweepTimer)
        this.cheapTimer = setInterval(() => { void this.sweep('cheap') }, Math.min(HostWarmup.CHEAP_RESWEEP_MS, this.resweepIntervalMs))
        unref(this.cheapTimer)
      }
    }, this.startupDelayMs)
    unref(t)
    this.timers.add(t)

    this.logger.info('host warmup started', {
      startupDelayMs: this.startupDelayMs, paceMs: this.paceMs, resweepIntervalMs: this.resweepIntervalMs,
    })
  }

  stop(): void {
    this.stopped = true
    if (this.busSubscribed) { bus.unsubscribe(this.busSubscriber); this.busSubscribed = false }
    for (const t of this.timers) clearTimeout(t)
    this.timers.clear()
    if (this.resweepTimer) { clearInterval(this.resweepTimer); this.resweepTimer = null }
    if (this.cheapTimer) { clearInterval(this.cheapTimer); this.cheapTimer = null }
    if (this.configTimer) { clearTimeout(this.configTimer); this.configTimer = null }
    // Release a drain loop parked in a pace sleep — otherwise its promise never
    // settles, `draining` stays true, and a later start() can never drain again.
    for (const resolve of this.sleepResolvers) resolve()
    this.sleepResolvers.clear()
    this.queue = []
    this.queued.clear()
    this.credentialWaits.clear()
    this.soonRedials.clear()
    this.soonDials.clear()
    this.resumed.clear()
  }

  /**
   * A connect of `hostKey` failed, whoever dialled it: dial it again soon
   * (SOON_REDIAL_MS), unless its sign-in is what failed (the credential clock
   * owns that) or the soon re-dials are spent. Only hosts the warmup would
   * dial anyway (sweep 'soon' applies the same rules as a resweep).
   */
  connectFailed(hostKey: string, error: string): void {
    if (this.stopped || hostKey === '__local__' || this.credentialWaits.has(hostKey)) return
    const kind = this.classify(error, { key: hostKey, sshTarget: { hostname: hostKey } })
    if (CREDENTIAL_WAIT_KINDS.has(kind)) return
    const soon = this.soonRedials.get(hostKey) ?? { count: 0 }
    if (soon.timer || soon.count >= HostWarmup.SOON_REDIAL_MS.length) return
    const delay = HostWarmup.SOON_REDIAL_MS[soon.count]
    const t = setTimeout(() => {
      this.timers.delete(t)
      const entry = this.soonRedials.get(hostKey)
      if (this.stopped || entry?.timer !== t) return
      entry.timer = undefined
      entry.count += 1
      if (this.isConnected(hostKey) || this.isConnecting(hostKey)) return
      // The sweep decides whether the warmup dials it at all, and only then clears its failure.
      void this.sweep('soon', hostKey)
    }, delay)
    unref(t)
    this.timers.add(t)
    this.soonRedials.set(hostKey, { count: soon.count, timer: t })
  }

  /** A host connected, whoever dialled it: its next failure is re-dialled soon again from the first step. */
  connected(hostKey: string): void {
    this.clearSoonRedial(hostKey)
  }

  /**
   * Warm hosts now. With `hostKey`, exactly that host, even if it failed before
   * or is only known from ~/.ssh/config (the human just hit Retry / Connect now;
   * the caller clears the failure cache first). Without one, re-list and warm
   * every eligible host that is not connected, backoff ignored (a deliberate
   * call is not the timer).
   */
  async kick(hostKey?: string): Promise<void> {
    await this.sweep(hostKey ? 'explicit' : 'config', hostKey)
  }

  snapshot(): Record<string, HostWarmupEntry> {
    const out: Record<string, HostWarmupEntry> = {}
    for (const [key, entry] of this.states) out[key] = { ...entry }
    return out
  }

  /** One host's warmup state, without copying the whole snapshot (the live push
   *  path asks this several times per connect). */
  stateOf(hostKey: string): HostWarmupState | undefined {
    return this.states.get(hostKey)?.state
  }

  // ── internals ──

  private kickAfterConfigQuiet(): void {
    if (this.configTimer) { clearTimeout(this.configTimer); this.timers.delete(this.configTimer) }
    const t = setTimeout(() => {
      this.timers.delete(t)
      this.configTimer = null
      void this.sweep('config')
    }, this.configQuietMs)
    unref(t)
    this.timers.add(t)
    this.configTimer = t
  }

  private async sweep(reason: SweepReason, hostKey?: string): Promise<void> {
    if (this.stopped) return
    let hosts: HostWarmupCandidate[]
    try {
      hosts = await this.deps.listHosts()
    } catch (err) {
      this.logger.warn('host warmup: listing hosts failed', { error: errText(err) })
      return
    }
    if (this.stopped) return
    if (reason === 'config') this.failures.clear()
    // Connected since, by any dial: its soon re-dials start over next time.
    for (const key of [...this.soonRedials.keys()]) if (this.isConnected(key)) this.clearSoonRedial(key)

    for (const host of hosts) {
      if (hostKey && host.key !== hostKey) continue
      if (reason === 'resume' && host.cheapDial !== true && host.masterReusable !== true) continue
      if (reason === 'startup' && this.resumed.has(host.key)) continue
      // The minute sweep looks only at host-network machines not connected, and records nothing
      // else (a "done" for every connected host each minute would push their status each minute).
      if (reason === 'cheap' && (host.cheapDial !== true || this.isConnected(host.key))) continue
      // A credential re-dial was asked for by a connect that already ran, so
      // the host is as eligible as when a human asked for it.
      const skip = this.skipReason(host, reason === 'explicit' || reason === 'credential')
      if (skip) {
        // Recorded (so the status surface can say why) but NOT announced: a user
        // with 40 Host blocks in ~/.ssh/config would otherwise get 40 live
        // pushes at boot about hosts Walnut deliberately does not manage.
        this.record(host.key, skip, undefined, false)
        continue
      }
      // Already warm: nothing to do (an explicit kick for a connected host is
      // satisfied by definition).
      if (this.isConnected(host.key)) { this.record(host.key, 'done'); continue }
      // Somebody else is already connecting it: theirs to finish.
      if (this.resuming.has(host.key) || this.isConnecting(host.key, host.sshTarget)) continue
      // The credential clock alone re-dials a waiting host (else each tier advances twice).
      if ((reason === 'resweep' || reason === 'cheap' || reason === 'soon') && this.credentialWaits.has(host.key)) continue
      // Each kind of host has one periodic sweep: a cheap one its own, every other the SSH resweep.
      if (reason === 'resweep' && host.cheapDial === true) continue
      if ((reason === 'resweep' || reason === 'cheap') && !this.dueForResweep(host)) continue
      if (reason === 'explicit' || reason === 'config') this.clearCredentialWait(host.key, true)
      if (reason === 'explicit') this.failures.delete(host.key)
      if (reason === 'resume') {
        this.resumed.add(host.key)
        // No SSH connection at all: together. An SSH host: first in the one-at-a-time queue.
        if (host.cheapDial === true) { void this.dialNow(host); continue }
      }
      // Already queued (a startup or resweep dial): that dial stands, counted as it is.
      if (!this.push(host) || reason !== 'soon') continue
      // The failure cache would answer this dial with the failure it re-dials for.
      this.logger.info('host warmup: dialing again after a failed connect', { host: host.key, attempt: this.soonRedials.get(host.key)?.count })
      try { this.deps.clearFailure?.(host.key) } catch { /* the dial reports it */ }
      this.soonDials.add(host.key)
    }
    this.drainSoon()
  }

  /** '' = eligible. Only host-intrinsic reasons live here. */
  private skipReason(host: HostWarmupCandidate, explicit: boolean): HostWarmupState | '' {
    if (host.key === '__local__') return 'skipped'
    // The leading machine's own row (this-machine-row.ts): this machine, never dialled, whoever asks (even a person's Connect).
    if (host.own === true) return 'skipped'
    if (host.enabled === false) return 'skipped'
    // ~/.ssh/config entries the user never asked Walnut to manage — unless the
    // user is asking right now, for this one, or Walnut runs a server there.
    if (host.discovered === true && !explicit && host.standing !== true) return 'skipped'
    if (!host.sshTarget?.hostname) return 'skipped'
    return ''
  }

  private isConnected(key: string): boolean {
    try { return this.deps.isConnected(key) } catch { return false }
  }

  private isConnecting(key: string, sshTarget?: SshTarget): boolean {
    try { return this.deps.isConnecting?.(key, sshTarget) ?? false } catch { return false }
  }

  /** Exponential per-host backoff: interval × 2^(failures-1), capped. */
  private dueForResweep(host: HostWarmupCandidate): boolean {
    const f = this.failures.get(host.key)
    if (!f) return true
    const wait = host.cheapDial === true
      ? Math.min(HostWarmup.CHEAP_MAX_BACKOFF_MS, HostWarmup.CHEAP_RESWEEP_MS * 2 ** Math.max(0, f.count - 1))
      : Math.min(this.maxBackoffMs, this.resweepIntervalMs * 2 ** Math.max(0, f.count - 1))
    return this.now() - f.at >= wait
  }

  /** Queue a dial; false when it was queued already. */
  private push(host: HostWarmupCandidate): boolean {
    if (this.queued.has(host.key)) return false
    this.queued.add(host.key)
    this.queue.push(host)
    this.record(host.key, 'queued')
    return true
  }

  private record(key: string, state: HostWarmupState, error?: string, notify = true, retryAt?: number): void {
    const entry: HostWarmupEntry = { state, at: this.now() }
    if (error) entry.error = error
    if (retryAt !== undefined) entry.retryAt = retryAt
    this.states.set(key, entry)
    if (!notify) return
    try { this.deps.onChange?.(key, state) } catch { /* observers never break warmup */ }
  }

  private drainSoon(): void {
    if (this.draining || this.stopped || this.queue.length === 0) return
    this.draining = true
    void this.drain().finally(() => {
      this.draining = false
      // A host pushed between drain() seeing an empty queue and this finally
      // would otherwise sit there until the next sweep.
      if (this.queue.length > 0) this.drainSoon()
    })
  }

  /** Sequential drain: ONE connect at a time, with an idle gap between hosts. */
  private async drain(): Promise<void> {
    while (!this.stopped) {
      const host = this.queue.shift()
      if (!host) return
      this.queued.delete(host.key)
      const soonDial = this.soonDials.delete(host.key)
      if (this.isConnected(host.key)) { this.record(host.key, 'done'); continue }
      // A resume dial has it: its own record stands.
      if (this.resuming.has(host.key)) continue
      if (this.isConnecting(host.key, host.sshTarget)) {
        // Queued behind a long connect, and meanwhile somebody else took this
        // host on. Nothing to say about it any more.
        this.states.delete(host.key)
        continue
      }

      await this.connectOne(host, soonDial, true)

      if (this.stopped) return
      if (this.queue.length > 0 && this.paceMs > 0) await this.sleep(this.paceMs)
    }
  }

  /**
   * One dial and what it records. `queued`: the drain's one-at-a-time lane (its inFlight
   * invariant); a resume dial of a host-network machine runs beside it, each host at most once at a time.
   */
  private async connectOne(host: HostWarmupCandidate, soonDial: boolean, queued: boolean): Promise<void> {
    this.record(host.key, 'running')
    const started = this.now()
    if (queued) this.inFlight++
    if (queued && this.inFlight > 1) {
      // Should be impossible; loud rather than silently parallel.
      this.logger.warn('host warmup: concurrent connect detected', { host: host.key, inFlight: this.inFlight })
    }
    const hadCredentialWait = this.credentialWaits.has(host.key)
    try {
      const result = await this.deps.connect(host.key, host.sshTarget)
      if (!resolvedConnected(result)) {
        // connect() has an early return for "somebody else is mid-connect";
        // a warmup that reported done on that would lie to every surface.
        throw new Error('connect finished without a live connection')
      }
      this.failures.delete(host.key)
      this.clearCredentialWait(host.key, true)
      this.clearSoonRedial(host.key)
      this.record(host.key, 'done')
      this.logger.info('host warmup: connected', { host: host.key, elapsedMs: this.now() - started })
      if (hadCredentialWait) this.redialCredentialPeers(host.key)
    } catch (err) {
      const message = errText(err)
      const prior = this.failures.get(host.key)
      // A soon re-dial is the same outage dialled again, not one more: it keeps the
      // backoff where it was (three of them once made the next resweep an hour away).
      this.failures.set(host.key, soonDial
        ? { count: Math.max(prior?.count ?? 0, 1), at: prior?.at ?? this.now() }
        : { count: (prior?.count ?? 0) + 1, at: this.now() })
      const kind = this.classify(message, host)
      const retryAt = CREDENTIAL_WAIT_KINDS.has(kind) ? this.armCredentialWait(host) : undefined
      if (retryAt === undefined) this.clearCredentialWait(host.key, true)
      this.record(host.key, 'failed', message, true, retryAt)
      // Expected at startup (host asleep, VPN down) — warn, never throw. Once per outage:
      // the same failure re-dialled on the credential schedule is folded (outage-repeat.ts).
      this.logger.warn('host warmup: connect failed', {
        host: host.key, elapsedMs: this.now() - started, error: message, linkFailure: message,
        consecutiveFailures: this.failures.get(host.key)?.count, kind,
        ...(retryAt !== undefined ? { credentialRetryInMs: retryAt - this.now() } : {}),
      })
    } finally {
      if (queued) this.inFlight--
    }
  }

  /** A resume dial: now, beside the queue and the other resume dials. */
  private async dialNow(host: HostWarmupCandidate): Promise<void> {
    if (this.resuming.has(host.key) || this.queued.has(host.key)) return
    this.resuming.add(host.key)
    try {
      this.logger.info('host warmup: dialing at once after a restart', { host: host.key })
      await this.connectOne(host, false, false)
    } finally {
      this.resuming.delete(host.key)
    }
  }

  private classify(message: string, host: HostWarmupCandidate): HostConnectErrorKind {
    try {
      if (this.deps.classify) return this.deps.classify(message, host)
      const t = host.sshTarget
      const target = t?.user ? `${t.user}@${t.hostname}` : t?.hostname ?? host.key
      return classifyHostConnectError(message, target, [host.key, t?.hostname ?? '', t?.user ?? ''], { net: t?.via === 'net' }).kind
    } catch { return 'unknown' }
  }

  /**
   * Re-dial `host` on the credential schedule (credentialRetryDelayMs). The
   * attempt count survives each re-dial, so the waits grow 1 → 2 → 5 minutes,
   * then stay at 5. Returns when the re-dial fires.
   */
  private armCredentialWait(host: HostWarmupCandidate): number | undefined {
    const prior = this.credentialWaits.get(host.key)
    if (prior) { clearTimeout(prior.timer); this.timers.delete(prior.timer) }
    const since = prior?.since ?? this.now()
    // A ~/.ssh/config host dialled by one Retry gets a day, not ssh every 5 minutes forever.
    if (host.discovered === true && host.standing !== true && this.now() - since >= HostWarmup.DISCOVERED_CREDENTIAL_WAIT_MS) {
      this.credentialWaits.delete(host.key)
      this.logger.info('host warmup: giving up the credential wait for a host not in config', { host: host.key })
      return undefined
    }
    const attempts = prior?.attempts ?? 0
    const delay = credentialRetryDelayMs(attempts)
    const t = setTimeout(() => {
      this.timers.delete(t)
      if (this.stopped) return
      const wait = this.credentialWaits.get(host.key)
      if (wait?.timer !== t) return
      void this.sweep('credential', host.key)
    }, delay)
    unref(t)
    this.timers.add(t)
    const at = this.now() + delay
    this.credentialWaits.set(host.key, { attempts: attempts + 1, timer: t, at, since })
    return at
  }

  /** Forget a host's soon re-dials (it connected). */
  private clearSoonRedial(key: string): void {
    const soon = this.soonRedials.get(key)
    if (!soon) return
    if (soon.timer) { clearTimeout(soon.timer); this.timers.delete(soon.timer) }
    this.soonRedials.delete(key)
  }

  /** Forget a host's credential wait (connected, a different failure, a human retry, a config edit). */
  private clearCredentialWait(key: string, resetAttempts: boolean): void {
    const wait = this.credentialWaits.get(key)
    if (!wait) return
    clearTimeout(wait.timer)
    this.timers.delete(wait.timer)
    if (resetAttempts) this.credentialWaits.delete(key)
  }

  /** One login (a certificate, an agent) fixes every host behind it: redial each other waiting host once, now (C59). */
  private redialCredentialPeers(except: string): void {
    const peers = [...this.credentialWaits.keys()].filter((k) => k !== except)
    if (peers.length) this.logger.info('host warmup: a credential wait cleared, redialling the other waiting hosts', { host: except, peers })
    for (const key of peers) { this.clearCredentialWait(key, false); void this.sweep('credential', key) }
  }

  /** When the host's next credential re-dial fires (ms epoch), if one is armed. */
  credentialRetryAt(hostKey: string): number | undefined {
    return this.credentialWaits.get(hostKey)?.at
  }

  /** Hosts waiting on their credential clock, with when their last dial failed (none mid-dial). */
  credentialWaiters(): Array<{ host: string; failedAt: number }> {
    const out: Array<{ host: string; failedAt: number }> = []
    for (const key of this.credentialWaits.keys()) {
      const entry = this.states.get(key)
      if (entry?.state === 'failed') out.push({ host: key, failedAt: entry.at })
    }
    return out
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const done = () => { this.sleepResolvers.delete(done); resolve() }
      const t = setTimeout(() => { this.timers.delete(t); done() }, ms)
      unref(t)
      this.timers.add(t)
      this.sleepResolvers.add(done)
    })
  }
}

function resolvedConnected(result: unknown): boolean { // `connected: false` is a failure; anything else is trusted
  if (result && typeof result === 'object' && 'connected' in result) {
    return (result as { connected: unknown }).connected !== false
  }
  return true
}

function errText(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

function unref(timer: unknown): void { // never hold the process open; typed for DOM lib builds
  if (timer && typeof timer === 'object' && 'unref' in timer) {
    (timer as { unref: () => void }).unref()
  }
}
