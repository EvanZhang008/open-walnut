/**
 * The cloud companion as the backup leader of a Walnut
 * (docs/plan/walnut-control-plane.md). Cloud box only.
 *
 * It listens to the primary's heartbeat (a `leader-heartbeat` frame the
 * primary sends every 15s down its own bridge), and every tick it decides with
 * takeover.ts whether to take the lead of the hosts it reaches, keep it, or let
 * it go. The hosts hold the truth: each daemon grants a claim only when the
 * user allowed it and the daemon itself has not heard the primary, and refuses
 * anything from an old epoch. This module only asks.
 *
 * While it leads a host, that host's daemon hands it the gateway calls it
 * cannot answer itself (backup-gateway.ts), and the companion routes messages
 * between hosts with `leader.deliver`.
 */

import path from 'node:path'
import { log } from '../../logging/index.js'
import { behindOf, createLastWord, type LedStamp } from './last-word.js'
import { decideTakeover, hostsSayAway, type WitnessEntry, type WitnessReport } from './takeover.js'

/** The primary's own alias on the bridge registry: its daemon, never a host this leads. */
const PRIMARY_ALIAS = '__local__'

export interface LeaderHeartbeat {
  walnutId?: unknown
  /** The user lets the companion lead while the primary is away. */
  backup?: unknown
  /** The primary is going down for a restart and expects to be back within this. */
  restartingMs?: unknown
  /** The primary's switch host_runs_sessions is on (protocol.ts LeaderHeartbeatFrame). */
  hostRunsSessions?: unknown
  /** The tasks it changed since the last whole round of the task copy (protocol.ts LeaderHeartbeatFrame). */
  tasksBehind?: unknown
}

export interface BackupLeaderDeps {
  now: () => number
  takeoverMs: number
  /** Hosts with a live bridge right now. */
  hosts: () => string[]
  request: (host: string, cmd: string, params: Record<string, unknown>, timeoutMs: number) => Promise<Record<string, unknown>>
  /** Where the Walnut id and the primary's last word survive a restart, last-word.ts (null: keep them in memory only). */
  stateFile: string | null
  /**
   * Whether this box, leading `host`, answers a wait that was in flight to the primary (an
   * `approval_wait` on an ask the primary keeps: led-asks-gateway.ts answersWaitsOnMacAsks). True:
   * the claim says `takesWaits`, and the host's process manager hands such waits over when it
   * grants the lead (providers/wait-hand-core.ts). Absent or false: the claim says nothing, and the
   * host keeps each wait for the primary until the call's own time is over, as before.
   */
  takesWaits?: (host: string) => Promise<boolean>
  /**
   * Whether this box answers `host` as that machine's own Walnut server (companion-own-server.ts). True: the
   * claim says `ownServer`, and that machine's process manager asks this box before it answers from
   * its slice what this box holds whole (daemon-standalone.ts). The switch is read from the copy of
   * the primary's settings, which cannot change while the primary is away, so once a claim is enough.
   */
  ownServerOf?: (host: string) => Promise<boolean>
  /** Whether the calls on a linked machine wait no longer than on this box's own (companion-own-server.ts boundsWaitsThere): said to each with its rounds. */
  boundsWaits?: () => Promise<boolean>
  /**
   * How many live sessions this box's own machine may hold for the primary now (companion-own-server.ts
   * ownMachineLiveLimit). Said beside `ownServer` and only with it; that machine's process manager keeps
   * to it while this lead lasts (providers/start-places.ts), and hears it again with each round (`leader.witness`). Null: not said, and it keeps its own rule.
   */
  liveLimitOf?: () => Promise<number | null>
  /**
   * Whether a session of any engine on `host` is reached there without the primary (companion-own-server.ts
   * engineDirectOn). Said in the claim and again with each round, so the user's switch holds from the next one.
   */
  engineDirectOf?: (host: string) => Promise<boolean>
  /**
   * With its yes: the mode each such session is in (companion-own-server.ts engineModesOn). Said in the claim and
   * again when one changed: the primary may be back here and not at the host yet, and a stopped session must
   * never start there in the wider mode it had before.
   */
  engineModesOf?: (host: string) => Promise<Record<string, string>>
}

export interface BackupLeaderStatus {
  walnutId: string | null
  leading: Array<{ host: string; epoch: number; since: number }>
  /** Leads kept but not counted: the host has not been heard for the takeover window (since `unheardSince`). */
  setAside: Array<{ host: string; epoch: number; since: number; unheardSince: number }>
  primaryLastSeenAt: number
  primaryHeard: boolean
  /** What the primary's last heartbeat said of `cloud_bridge.backup_leader`; null before one. */
  backupAllowed: boolean | null
  restartingUntil: number | null
  lastDecision: string | null
  takeoverMs: number
  /** What the primary's last heartbeat said of its switch host_runs_sessions (false before one). */
  hostRunsSessions: boolean
}

/** How often the lead of its own machine is stamped in the state file. */
const LED_STAMP_MS = 10_000
/**
 * How long after its last stamp a restarted companion may go on leading its own machine without the
 * takeover window (resume below). A deploy or a crash is back well within it; past it this companion
 * was away itself for long, and it looks for the primary as at any first start.
 */
const RESUME_WITHIN_MS = 5 * 60_000
/** How often this machine's process manager hears that this box is its own Walnut server, led or not. */
const OWN_SERVER_SAY_MS = 30_000
const WITNESS_TIMEOUT_MS = 5_000
const CLAIM_TIMEOUT_MS = 5_000
/** A restart notice never holds the takeover off longer than this. */
const MAX_RESTART_MS = 10 * 60_000

export function createBackupLeader(deps: BackupLeaderDeps) {
  const bootAt = deps.now()
  let walnutId: string | undefined
  let lastHeartbeatAt: number | null = null
  let backupAllowed: boolean | null = null
  let hostRunsSessions = false
  let restartingUntil: number | null = null
  let lastDecision: string | null = null
  /** `goneSince`: the first tick that did not hear the host (cleared by its next good report). `ownServer`: claimed as that machine's own server. */
  const leading = new Map<string, { epoch: number; since: number; goneSince?: number; ownServer?: true; modesSaid?: string }>()
  /** Claims on their way to a host, until this box recorded what the host answered (claimSettled). */
  const claiming = new Map<string, Promise<void>>()
  let ticking: Promise<void> | null = null
  /** What the primary's last heartbeat said of the task copy here, over a restart too where nothing can have been missed. */
  const word = createLastWord({ stateFile: deps.stateFile, bootAt })
  /** The lead of its own machine as the companion before this restart stamped it, until the machine's book answered. */
  let before: LedStamp | null = null
  let loaded = false
  /** What each machine was told before any lead (sayOwnServer), and when. */
  const toldOwnServer = new Map<string, { on: boolean; at: number }>()

  async function load(): Promise<void> {
    const onDisk = await word.load()
    walnutId ??= onDisk
    if (loaded) return
    loaded = true
    if (onDisk === walnutId) before = word.led()
  }


  /** A heartbeat from the primary's own bridge (events-v1 trusts only that one). */
  function noteHeartbeat(hb: LeaderHeartbeat): void {
    lastHeartbeatAt = deps.now()
    backupAllowed = hb.backup === true
    hostRunsSessions = hb.hostRunsSessions === true
    const ms = typeof hb.restartingMs === 'number' && hb.restartingMs > 0 ? Math.min(hb.restartingMs, MAX_RESTART_MS) : 0
    restartingUntil = ms > 0 ? lastHeartbeatAt + ms : null
    if (typeof hb.walnutId === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(hb.walnutId)) walnutId = hb.walnutId
    void word.heard(behindOf(hb.tasksBehind), lastHeartbeatAt, walnutId)
  }

  /** The lead of its own machine in the state file, for the companion after a restart (resume): its epoch, and that it was held a moment ago. */
  async function stampLead(now: number): Promise<void> {
    const own = [...leading].find(([, l]) => l.ownServer)
    const stamped = word.led()
    if (own ? stamped?.host === own[0] && stamped.epoch === own[1].epoch && now - stamped.at < LED_STAMP_MS : !stamped) return
    await word.stamp(own ? { host: own[0], epoch: own[1].epoch, at: now } : null, walnutId)
  }

  /**
   * Leads its own machine again after a restart of this box, at once and at the same epoch, with no claim.
   *
   * What makes it safe is the machine's own book (providers/leader-core.ts), which outlives both: it still
   * names this companion at exactly the epoch it held. The primary's return always raises that epoch before
   * the primary acts there, so a primary that came back in between is seen here, and one that comes back
   * after fences this companion as it does one that never restarted. The takeover window finds out whether
   * the primary is away; that was found out before the restart, and the book says nothing changed since.
   */
  async function resume(hosts: string[], now: number): Promise<void> {
    if (!before) return
    const led = before
    if (lastHeartbeatAt !== null || !walnutId || now - led.at > RESUME_WITHIN_MS || leading.size > 0) { before = null; return }
    if (!hosts.includes(led.host)) return
    if (!(await deps.ownServerOf?.(led.host).catch(() => false))) { before = null; return }
    const [report] = await witnesses([led.host])
    if (!report || report.error) return
    before = null
    const e = report.walnuts?.find((w) => w.walnutId === walnutId)
    if (!e || e.holder !== 'backup' || e.epoch !== led.epoch || e.primaryConnected || lastHeartbeatAt !== null) {
      log.leader.info('backup leader: does not lead its own machine again after a restart; it waits as at a first start', { host: led.host, epoch: led.epoch, holder: e?.holder ?? null, now: e?.epoch ?? null })
      return
    }
    leading.set(led.host, { epoch: led.epoch, since: deps.now(), ownServer: true })
    log.leader.info('backup leader: leads its own machine again after a restart', { host: led.host, epoch: led.epoch, stampedAgoMs: now - led.at })
  }

  /**
   * Its own machine's process manager hears that this box answers it as its own Walnut server before any
   * lead: what its sessions ask in the takeover window then comes here at once (providers/unled-calls-core.ts).
   * Every linked one hears how long a call there waits.
   */
  async function sayOwnServer(hosts: string[], now: number): Promise<void> {
    if (!deps.ownServerOf || !walnutId) return
    const boundedWaits = deps.boundsWaits ? await deps.boundsWaits().catch(() => false) : undefined
    for (const host of hosts) {
      const told = toldOwnServer.get(host)
      if (told && now - told.at < OWN_SERVER_SAY_MS && now >= told.at) continue
      const ownServer = await deps.ownServerOf(host).catch(() => false)
      const on = ownServer || boundedWaits === true
      // Off is said once to each: a server of this box before this one may have said it was on.
      if (!on && (told ? !told.on : boundedWaits === undefined)) continue
      try {
        const r = await deps.request(host, 'leader.witness', { walnutId, ownServer, ...(boundedWaits !== undefined ? { boundedWaits } : {}) }, WITNESS_TIMEOUT_MS)
        if (r.ok === true) toldOwnServer.set(host, { on, at: now })
      } catch { /* the next round says it */ }
    }
  }

  const modesOf = async (host: string): Promise<{ engineModes?: Record<string, string> }> => {
    const engineModes = deps.engineModesOf ? await deps.engineModesOf(host).catch(() => null) : null
    return engineModes ? { engineModes } : {}
  }

  /**
   * What a round says again to a host this box leads: whether a session of any engine is reached there (the
   * switch as it is now), and to this box's own machine the live limit as it is now, since this box's own sessions start and end.
   */
  async function saidNow(host: string): Promise<Record<string, unknown>> {
    const l = leading.get(host)
    if (!l || !walnutId) return {}
    const [liveLimit, engineDirect] = await Promise.all([
      l.ownServer && deps.liveLimitOf ? deps.liveLimitOf().catch(() => null) : null,
      deps.engineDirectOf ? deps.engineDirectOf(host).catch(() => null) : null,
    ])
    if (liveLimit === null && engineDirect === null) return {}
    // Not what the host was last told: one changed, the switch came on in the middle of the lead, or they could not be read before.
    const now = engineDirect ? await modesOf(host) : {}
    const modes = now.engineModes && JSON.stringify(now.engineModes) !== l.modesSaid ? now : {}
    return { walnutId, epoch: l.epoch, ...(liveLimit !== null ? { ownServer: true, liveLimit } : {}), ...(engineDirect !== null ? { engineDirect } : {}), ...modes }
  }

  async function witnesses(hosts: string[]): Promise<WitnessReport[]> {
    return Promise.all(hosts.map(async (host): Promise<WitnessReport> => {
      try {
        const said = await saidNow(host)
        const r = await deps.request(host, 'leader.witness', said, WITNESS_TIMEOUT_MS)
        if (r.ok !== true) return { host, error: String(r.error ?? 'refused') }
        const led = leading.get(host)
        if (said.engineModes && led?.epoch === said.epoch) led!.modesSaid = JSON.stringify(said.engineModes)
        return { host, walnuts: Array.isArray(r.walnuts) ? r.walnuts as WitnessEntry[] : [] }
      } catch (err) {
        return { host, error: err instanceof Error ? err.message : String(err) }
      }
    }))
  }

  /**
   * A led host this companion has not heard for the takeover window (its bridge gone, or its
   * witness call failing) is set aside: it no longer counts as led here, and its lead is kept.
   * Only a host's own report says the primary took its lead back (takeover.ts), and such a host
   * gives none, so "this companion leads" read true for good with the primary long back, and the
   * phone's calls were answered here (v1-forward/proxy.ts `companion-leads`). The lead itself stays:
   * the host's own book still names this companion at that epoch and sends it the calls it cannot
   * answer (backup-gateway.ts leadOf), so forgetting it would leave the host served by nobody until
   * the primary reaches it. Its next good report makes it count again.
   */
  function setAside(l: { goneSince?: number }, now: number): boolean {
    return l.goneSince !== undefined && now - l.goneSince >= deps.takeoverMs
  }

  /** The hosts counted as led now: every lead not set aside. */
  function ledNow(now: number): Array<[string, { epoch: number; since: number }]> {
    return [...leading].filter(([, l]) => !setAside(l, now))
  }

  /** Note which led hosts were heard this round (`heard`: a witness report with no error). */
  function noteHeard(heard: Set<string>, now: number): void {
    for (const [host, l] of leading) {
      if (heard.has(host)) {
        delete l.goneSince
        continue
      }
      const was = setAside(l, now)
      l.goneSince ??= now
      if (!was && setAside(l, now)) log.leader.info('backup leader: a led host is not heard; its lead is set aside until it is', { host, epoch: l.epoch, ledMs: now - l.since })
    }
  }

  async function tickOnce(): Promise<void> {
    await load()
    const now = deps.now()
    const heardAt = lastHeartbeatAt
    const primaryLastSeenAt = heardAt ?? bootAt
    const quiet = now - primaryLastSeenAt
    const windowMs = Math.max(deps.takeoverMs, restartingUntil && restartingUntil > now ? restartingUntil - primaryLastSeenAt : 0)
    const hosts = deps.hosts().filter((h) => h !== PRIMARY_ALIAS)
    for (const h of [...toldOwnServer.keys()]) if (!hosts.includes(h)) toldOwnServer.delete(h)
    await resume(hosts, now)
    await sayOwnServer(hosts, now)
    // Nothing to ask while the primary is heard and no led host is linked (one set aside that is
    // linked again is asked: its report says whether the lead is still ours).
    if (!hosts.some((h) => leading.has(h)) && quiet < windowMs) {
      noteHeard(new Set(), now)
      return
    }
    if (hosts.length === 0 && leading.size === 0) return
    const reports = await witnesses(hosts)
    // Never of a beat that came during this round, and never by this box's own silence alone.
    const noteAway = async (): Promise<void> => {
      if (quiet < windowMs || lastHeartbeatAt !== heardAt || !walnutId) return
      if (hostsSayAway(reports, walnutId, (h) => leading.has(h), deps.takeoverMs)) await word.away([...leading.keys()], walnutId)
    }
    noteHeard(new Set(reports.filter((r) => !r.error).map((r) => r.host)), now)
    // Before a claim: a host's book names the primary again only until this box leads it anew.
    if (walnutId) await word.checkBack(reports, walnutId)
    const decision = decideTakeover({
      now, takeoverMs: deps.takeoverMs, primaryLastSeenAt,
      ...(restartingUntil ? { restartingUntil } : {}),
      ...(walnutId ? { walnutId } : {}),
      leading: new Map([...leading].map(([h, l]) => [h, l.epoch])),
      reports,
    })
    if (decision.reason !== lastDecision) {
      log.leader.info('backup leader: decision', { action: decision.action, reason: decision.reason, walnutId: decision.walnutId ?? walnutId ?? null, leading: [...leading.keys()] })
    }
    lastDecision = decision.reason
    if (decision.action === 'demote') {
      for (const host of decision.hosts) {
        const had = leading.get(host)
        leading.delete(host)
        if (had) log.leader.info('backup leader: gave the lead back', { host, epoch: had.epoch, ledMs: now - had.since, reason: decision.reason })
      }
      await noteAway()
      return
    }
    if (decision.action !== 'claim') return await noteAway()
    if (!walnutId) { walnutId = decision.walnutId; void word.save(walnutId) }
    for (const { host, epoch } of decision.claims) {
      const claim = claimHost(host, decision.walnutId, epoch, quiet)
      claiming.set(host, claim)
      try { await claim } finally { if (claiming.get(host) === claim) claiming.delete(host) }
    }
    await noteAway()
  }

  /** One claim of `host`'s lead; never throws. The lead is recorded in the same step its grant is read. */
  async function claimHost(host: string, id: string, epoch: number, quiet: number): Promise<void> {
    try {
      // Asked before the claim: the host hands its waits over the moment it grants it.
      const takesWaits = deps.takesWaits ? await deps.takesWaits(host).catch(() => false) : false
      const ownServer = deps.ownServerOf ? await deps.ownServerOf(host).catch(() => false) : false
      const liveLimit = ownServer && deps.liveLimitOf ? await deps.liveLimitOf().catch(() => null) : null
      const engineDirect = deps.engineDirectOf ? await deps.engineDirectOf(host).catch(() => false) : false
      const modes = engineDirect ? await modesOf(host) : {}
      const r = await deps.request(host, 'leader.claim', {
        walnutId: id, epoch, ...(takesWaits ? { takesWaits: true } : {}), ...(ownServer ? { ownServer: true } : {}), ...(liveLimit !== null ? { liveLimit } : {}), ...(engineDirect ? { engineDirect: true, ...modes } : {}),
      }, CLAIM_TIMEOUT_MS)
      if (r.ok === true && typeof r.epoch === 'number') {
        leading.set(host, { epoch: r.epoch, since: deps.now(), ...(ownServer ? { ownServer: true as const } : {}), ...(modes.engineModes ? { modesSaid: JSON.stringify(modes.engineModes) } : {}) })
        log.leader.info('backup leader: leads host', { host, epoch: r.epoch, walnutId: id, primarySilentMs: quiet, ...(takesWaits ? { takesWaits: true } : {}), ...(liveLimit !== null ? { liveLimit } : {}), ...(engineDirect ? { engineDirect: true } : {}) })
      } else {
        log.leader.info('backup leader: claim refused', { host, epoch, code: r.errorKind ?? null, error: r.error ?? null })
      }
    } catch (err) {
      log.leader.warn('backup leader: claim failed', { host, error: err instanceof Error ? err.message : String(err) })
    }
  }

  /**
   * Resolves once no claim of `host`'s lead is on its way. The host hands this box a wait right
   * after it grants a claim (providers/wait-hand-core.ts), and that frame can be read here before
   * the grant's own answer was: the gateway waits for this before it asks leadFor, so such a wait
   * is answered as the leader's and never "this box does not lead this host right now".
   */
  function claimSettled(host: string): Promise<void> {
    return claiming.get(host) ?? Promise.resolve()
  }

  /** One decision round; overlapping calls join the running one. */
  function tick(): Promise<void> {
    if (!ticking) ticking = tickOnce().then(() => stampLead(deps.now())).finally(() => { ticking = null })
    return ticking
  }

  /** A lead of before this box's restart may be taken up again by the next round (resume). */
  async function mayResume(): Promise<boolean> {
    await load()
    return before !== null
  }

  /** The lead this companion holds on `host`, if any. */
  function leadFor(host: string): { walnutId: string; epoch: number } | null {
    const l = leading.get(host)
    if (!l || !walnutId) return null
    // Set aside and its bridge gone: nothing reaches the host from here, so a phone's stop of one of
    // its sessions is not sent to it but goes the primary's way. Linked again (its own frames come in
    // over that bridge: backup-gateway.ts leadOf), the lead its book names answers at once.
    if (setAside(l, deps.now()) && !deps.hosts().includes(host)) return null
    return { walnutId, epoch: l.epoch }
  }

  /** A host refused a command as stale: it is not ours any more. */
  function lostHost(host: string, reason: string): void {
    const had = leading.get(host)
    if (!had) return
    leading.delete(host)
    log.leader.info('backup leader: lost the lead of a host', { host, epoch: had.epoch, reason })
  }

  function status(): BackupLeaderStatus {
    return {
      walnutId: walnutId ?? null,
      leading: ledNow(deps.now()).map(([host, l]) => ({ host, epoch: l.epoch, since: l.since })),
      setAside: [...leading].filter(([, l]) => setAside(l, deps.now())).map(([host, l]) => ({ host, epoch: l.epoch, since: l.since, unheardSince: l.goneSince! })),
      primaryLastSeenAt: lastHeartbeatAt ?? bootAt,
      primaryHeard: lastHeartbeatAt !== null,
      backupAllowed,
      restartingUntil,
      lastDecision,
      takeoverMs: deps.takeoverMs,
      hostRunsSessions,
    }
  }

  return { noteHeartbeat, tasksBehind: word.now, lastBeatAt: word.at, tick, mayResume, leadFor, claimSettled, lostHost, status, isLeading: () => ledNow(deps.now()).length > 0 }
}

export type BackupLeader = ReturnType<typeof createBackupLeader>

// ── The cloud box's one instance ──

let instance: BackupLeader | null = null
let timer: ReturnType<typeof setInterval> | null = null
const RESUME_LOOK_MS = 500

export function takeoverMsFromEnv(): number {
  const n = Number(process.env.WALNUT_LEADER_TAKEOVER_MS)
  return Number.isFinite(n) && n >= 500 ? Math.floor(n) : 60_000
}

/** The instance, created on first use (a box with the backup-leader capability only; null elsewhere). */
export async function getBackupLeader(): Promise<BackupLeader | null> {
  const [{ LEADER_STATE_DIR }, { hasCapability }] = await Promise.all([import('../../constants.js'), import('../capabilities.js')])
  if (!hasCapability('backup-leader')) return null
  if (!instance) {
    const registry = await import('../../web/ws/bridge-registry.js')
    instance = createBackupLeader({
      now: () => Date.now(),
      takeoverMs: takeoverMsFromEnv(),
      hosts: () => registry.bridgeHosts({ executionOnly: true }).map((h) => h.hostAlias),
      request: (host, cmd, params, timeoutMs) => registry.bridgeRequest(host, cmd, params, timeoutMs),
      stateFile: path.join(LEADER_STATE_DIR, 'companion.json'),
      takesWaits: async (host) => {
        const [{ answersWaitsOnMacAsks }, { ledAskDeps }] = await Promise.all([import('./led-asks-gateway.js'), import('./backup-gateway.js')])
        return answersWaitsOnMacAsks(await ledAskDeps(), host)
      },
      ownServerOf: async (host) => (await import('./companion-own-server.js')).answersAsOwnServer(host),
      boundsWaits: async () => (await import('./companion-own-server.js')).boundsWaitsThere(),
      liveLimitOf: async () => (await import('./companion-own-server.js')).ownMachineLiveLimit(),
      engineDirectOf: async (host) => (await import('./companion-own-server.js')).engineDirectOn(host),
      engineModesOf: async (host) => (await import('./companion-own-server.js')).engineModesOn(host),
    })
  }
  return instance
}

/** Start the decision loop (server.ts, cloud box only). */
export async function startBackupLeader(): Promise<{ stop: () => void } | null> {
  const leader = await getBackupLeader()
  if (!leader) return null
  const n = Number(process.env.WALNUT_LEADER_TICK_MS)
  const every = Number.isFinite(n) && n >= 100 ? Math.floor(n) : 5_000
  if (timer) clearInterval(timer)
  timer = setInterval(() => { void leader.tick().catch((err) => log.leader.warn('backup leader: tick failed', { error: err instanceof Error ? err.message : String(err) })) }, every)
  timer.unref?.()
  // A lead of before a restart is taken up as soon as this machine's process manager is linked, not a whole round later.
  void (async () => {
    while (timer && instance === leader && await leader.mayResume()) {
      await leader.tick().catch(() => {})
      await new Promise((r) => { setTimeout(r, Math.min(every, RESUME_LOOK_MS)).unref?.() })
    }
  })().catch(() => {})
  log.leader.info('backup leader: watching the primary', { takeoverMs: takeoverMsFromEnv(), tickMs: every })
  return { stop: () => { if (timer) clearInterval(timer); timer = null } }
}

/** Tests only. */
export function _resetBackupLeaderForTesting(): void {
  if (timer) clearInterval(timer)
  timer = null
  instance = null
}
