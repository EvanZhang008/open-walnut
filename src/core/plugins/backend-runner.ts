/**
 * The leader's side of a plugin backend on another machine (the experiment
 * `plugin_backend_on_host`, backend-placement.ts has the rules): which built-in plugins are placed
 * on the machine that led before the switch (that host's spec names them, host-server/index.ts),
 * and one runner for each of them.
 *
 * The leader keeps running a placed plugin itself until that host's replica reports it live there;
 * only then is the plugin held here (integration-loader.ts settlePluginBackend: discovered with the
 * reason, not run, nothing written to config.yaml). When the report goes (the host away, its daemon
 * running the fallback program, the experiment or the choice turned off, the replica no longer
 * running it), the plugin runs here again. Every change of a host's view, every config change and a
 * slow clock look again; a look that changes nothing does nothing. A look that places another set on
 * a host than before asks for that host's spec again (respec), so the spec follows what is placed
 * there also with no config change (Automatic, once that machine's facts arrive).
 */
import { BACKEND_BOOT_GRACE_MS, backendReportStands, leaderRunsBackend, type BackendHostView } from './backend-placement.js'
import { backendNamedUnconfirmed, backendRecordNamesAny, backendRecordOf, backendWroteSecretOn, noteBackendHeld, noteBackendWroteSecret, recordHold } from './backend-record.js'
import { backendExperimentOn, loaderPlaceability, placesOf, readPlacedBackends, type BackendPlacementConfig } from './backend-places.js'
import { createHandoverGate, reported, type HandoverStage, type SessionLink } from './backend-handover-gate.js'
import { machineInWalnut, machineLinkOf, machineRows } from './backend-machine-link.js'
import type { SilenceHeld } from './backend-handover.js'

export interface LeaderBackendRunnerDeps {
  /** Every placed plugin and its host, now. */
  placed(): Promise<Map<string, string>>
  /** That host's view as the host-server manager keeps it (its last fresh report). */
  view(hostKey: string): BackendHostView | undefined
  /** Load the plugin again by where it runs now (integration-loader.ts settlePluginBackend). */
  settle(pluginId: string): Promise<void>
  /** While that host runs it: its agent tools forward to `host` (backend-op-forward.ts). */
  held?(pluginId: string, host: string): Promise<void>
  /** Before it runs here again, or once that host no longer runs it: its forwarded tools go. */
  released?(pluginId: string): Promise<void>
  log(level: 'info' | 'warn', msg: string, data?: Record<string, unknown>): void
  /**
   * The plugins the loader held from the start (bootBackendHolds), by host: each stays held until
   * its host's first report says whether it runs it there, at most `bootGraceMs`.
   */
  bootHeld?: ReadonlyMap<string, string>
  bootGraceMs?: number
  now?(): number
  /** The durable record (backend-record.ts); tests give their own home. */
  home?: string
  /**
   * Build and send `hostKey`'s spec again (host-server/index.ts reconcileHostServer): asked whenever
   * the set placed there changes, also with no config change (Automatic, once that machine's facts
   * arrive after it connected: its spec was built without the plugin, and nothing else sends it again).
   */
  respec?(hostKey: string): Promise<void>
  /**
   * Whether `pluginId`'s handover must never overlap (a plugin the person installed: nothing counts
   * what it sends, backend-handover.ts). Absent: no plugin is.
   */
  strict?(pluginId: string): boolean
  /**
   * Whether `pluginId` may not be placed on `hostKey` for want of a lease (a built-in plugin on a leader that counts with the solo
   * ledger: the machine must report it stops such a plugin at its lease; with no report it waits). Asked at every look, never kept:
   * a refused plugin is not wanted there, so it is never named in that machine's spec, and what it ran there is stopped and
   * confirmed before the leader runs it again.
   */
  leaseRefused?(pluginId: string, hostKey: string): boolean
  /** A machine's name for a sentence (its label in Settings > Hosts); absent: its key. */
  labelOf?(hostKey: string): string
  /** This leader's session links to a machine's daemon, every row of it, up or down since when (backend-handover-gate.ts linkOf); absent: none is known. */
  linkOf?(hostKey: string): SessionLink | null
  /** Whether a machine is still one of Walnut's (backend-handover-gate.ts inWalnut); absent: every machine is. */
  inWalnut?(hostKey: string): boolean
  /** The plugin backends the spec a host's daemon last took named, and when (backend-handover-gate.ts delivered); absent: a respec that resolved delivered it. */
  delivered?(hostKey: string): { at: number; asOf?: number; named: readonly string[] } | null
  /** The other rows of a host's machine (backend-handover-gate.ts rowsOf); absent: each row is a machine of its own. */
  rowsOf?(hostKey: string): readonly string[]
}

export interface LeaderBackendRunner {
  /** Why `pluginId`'s backend is not run here now, or null: the loader's question. */
  elsewhere(pluginId: string): string | null
  /** The host that runs it now (its report says live), or null (backend-elsewhere.ts pluginBackendHeldOn). */
  heldOn(pluginId: string): string | null
  /** Whether `hostKey`'s spec may name `pluginId` now: always, but for a plugin whose handover must not overlap and waits for its other runner to stop. */
  namesOn(pluginId: string, hostKey: string): boolean
  /** Look again now (serialized: a look while one runs makes it run once more). */
  look(): Promise<void>
  /** Whether a plugin whose handover must not overlap still waits for a machine to confirm it stopped (as of the last look). */
  pending(): boolean
  /** The machine `pluginId` is picked on that cannot run it, so it runs here, with why; or null. */
  fellBack(pluginId: string): { host: string; why: string; kind: 'code' | 'load' | 'silent'; detail?: string } | null
  /** Where a blocked handover of `pluginId` stands, or null. */
  handoverStage(pluginId: string): HandoverStage | null
  /** The machine `pluginId` is named to whose Walnut is too old to run it with its own sign-in (it stays stopped), or null. */
  tooOldOn(pluginId: string): string | null
  /** The machine `pluginId` is being tried on again after a retry, nothing confirmed since; or null. */
  tryingOn(pluginId: string): string | null
  /** The name a machine goes by in words (its label, else its key). */
  labelOf(hostKey: string): string
  /** Why `hostKey`'s silence does not count now although no report of it stands (its link is up), or null. */
  silenceHeld(hostKey: string): SilenceHeld | null
  /** The plugin is picked again: it is tried on its machine once more. */
  retry(pluginId: string): void
  /**
   * The placement ask of `hostKey` (backend-placement-ask.ts): whether its spec names `pluginId` now, as of the last look.
   * A yes counts as that machine heard (its silence starts again), so the leader never takes over a plugin it just told
   * that machine to run.
   */
  placedOn(pluginId: string, hostKey: string): boolean
}

/** Its entry in a host's last report, or undefined. */
function reportOf(view: BackendHostView | undefined, pluginId: string): { wroteSecret?: unknown; loadedAt?: unknown } | undefined {
  const reports = view?.server?.pluginBackends
  return reports && typeof reports === 'object' ? (reports as Record<string, { wroteSecret?: unknown; loadedAt?: unknown } | undefined>)[pluginId] : undefined
}

const SPEC_UNSENT = '\u0000'

export function createLeaderBackendRunner(deps: LeaderBackendRunnerDeps): LeaderBackendRunner {
  const now = () => deps.now?.() ?? Date.now()
  const started = now()
  const grace = deps.bootGraceMs ?? BACKEND_BOOT_GRACE_MS
  /** Held here now: why, and the host that runs it (null when none does: a boot hold, the record's). */
  const away = new Map<string, { why: string; host: string | null }>()
  for (const [id, host] of deps.bootHeld ?? []) away.set(id, { why: bootHoldWords(host), host: null })
  /** The plugins whose tools forward now, by the load of theirs on that host they were read from. */
  const forwarded = new Map<string, string>()
  let busy: Promise<void> | null = null
  let again = false
  /** What each host's spec was last asked to name (respec): a change asks again. */
  const specNamed = new Map<string, string>()
  /** Where the last look placed each plugin, its handover applied (what the specs name). */
  let lastPlaced: ReadonlyMap<string, string> = new Map()
  const gateState = createHandoverGate({
    strict: deps.strict, view: deps.view, now, home: deps.home, respec: deps.respec, labelOf: deps.labelOf, log: deps.log, linkOf: deps.linkOf,
    ...(deps.inWalnut ? { inWalnut: deps.inWalnut } : {}),
    ...(deps.delivered ? { delivered: deps.delivered } : {}),
    ...(deps.rowsOf ? { rowsOf: deps.rowsOf } : {}),
    specNamed: (host) => specNamed.get(host) ?? '', away: (id) => away.has(id), look: () => { void look() },
  })

  /** Ask for the spec of each host whose placed set changed since the last look (the first look: every host it names). */
  function respecChanged(placed: ReadonlyMap<string, string>): void {
    if (!deps.respec) return
    const byHost = new Map<string, string[]>()
    for (const [id, host] of placed) byHost.set(host, [...(byHost.get(host) ?? []), id])
    for (const host of new Set([...specNamed.keys(), ...byHost.keys()])) {
      const ids = (byHost.get(host) ?? []).sort().join(',')
      if (specNamed.get(host) === ids) continue
      const before = new Set((specNamed.get(host) ?? '').split(',').filter((id) => id && id !== SPEC_UNSENT))
      if (ids) specNamed.set(host, ids)
      else specNamed.delete(host)
      const named = new Set(ids.split(',').filter(Boolean))
      gateState.named(host, named, before)
      // Not awaited: a host's setup can take long, and the look goes on. A failure asks again at the
      // next look (unless a newer change asked already): no id list is ever SPEC_UNSENT.
      void deps.respec(host).then(() => { gateState.sent(host, named, before); void look() }).catch((err) => {
        if ((specNamed.get(host) ?? '') === ids) specNamed.set(host, SPEC_UNSENT)
        deps.log('warn', 'plugin backend: the host\'s spec was not sent again; the next look tries again', { host, error: err instanceof Error ? err.message : String(err) })
      })
    }
  }

  /** Where `id` runs now: here (null), or held with why and the host that runs it. */
  function decide(id: string, host: string | null, view: BackendHostView | undefined): { why: string; host: string | null } | null {
    const step = gateState.stepOf(id)
    if (step) {
      // Never two at once: waiting, or placed on a machine that is not yet running it, it is never run here.
      if (!step.may) return { why: step.why, host: null }
      if (step.target) {
        const held = leaderRunsBackend(id, host, view, now())
        if (!held.runs) return { why: held.why, host: step.target }
        return { why: gateState.waitWords(id, step.target, view), host: null }
      }
      return recordHold(id, deps.home) ? { why: recordHold(id, deps.home)!.why, host: null } : null
    }
    const d = leaderRunsBackend(id, host, view, now())
    if (!d.runs && host) return { why: d.why, host }
    // Once it wrote a credential on a machine, never here: not while that machine is away, not on a
    // plugin error there, not with the experiment off, not after this server restarts.
    // Placed on the machine it wrote the credential on: it runs there; anywhere else (or nowhere), it does not.
    const kept = recordHold(id, deps.home, !!host && host === backendWroteSecretOn(id, deps.home))
    if (kept) return { why: kept.why, host: null }
    const boot = deps.bootHeld?.get(id)
    if (boot && boot === host && !reported(view, now()) && now() - started < grace) return { why: bootHoldWords(boot), host: null }
    return null
  }

  async function forward(id: string, host: string | null, view: BackendHostView | undefined): Promise<void> {
    if (!host) {
      if (forwarded.delete(id)) await deps.released?.(id).catch(() => {})
      return
    }
    // Its tools again when that host loaded it again (a replica restart may bring other tools), and
    // until a forward succeeds: a failed one is tried at every look.
    const load = String(reportOf(view, id)?.loadedAt ?? '')
    if (forwarded.get(id) === load || !deps.held) return
    try {
      await deps.held(id, host)
      forwarded.set(id, load)
    } catch (err) {
      deps.log('warn', 'plugin backend: its tools were not forwarded; the next look tries again', { pluginId: id, error: err instanceof Error ? err.message : String(err) })
    }
  }

  async function lookOnce(): Promise<void> {
    const asked = await deps.placed()
    const wanted = deps.leaseRefused ? new Map([...asked].filter(([id, host]) => !deps.leaseRefused!(id, host))) : asked
    const placed = gateState.gate(wanted)
    lastPlaced = placed
    respecChanged(placed)
    for (const id of new Set([...wanted.keys(), ...away.keys(), ...gateState.ids()])) {
      const host = placed.get(id) ?? null
      const view = host ? deps.view(host) : undefined
      if (host && reported(view, now()) && reportOf(view, id)?.wroteSecret === true) noteBackendWroteSecret(id, host, deps.home)
      const next = decide(id, host, view)
      if (next?.host) noteBackendHeld(id, next.host, deps.home)
      const was = away.get(id)
      if (next && was) {
        away.set(id, next)
        // Still held, in other words (its boot hold became the host's report): its record says them.
        if (next.why !== was.why) {
          try { await deps.settle(id) } catch (err) { deps.log('warn', 'plugin backend: its reason could not be updated', { pluginId: id, error: err instanceof Error ? err.message : String(err) }) }
        }
        await forward(id, next.host, view)
        continue
      }
      if (!next && !was) continue
      deps.log('info', next ? 'plugin backend: not run here now, held' : 'plugin backend: runs here again', { pluginId: id, host: next?.host ?? was?.host ?? null, why: next?.why ?? null })
      try {
        if (next) away.set(id, next)
        else { away.delete(id); await forward(id, null, undefined) }
        await deps.settle(id)
        // Stopped here for a handover: the machine it goes to may be named now, so look again at once.
        if (next && gateState.stepOf(id)?.stopLeader) again = true
        if (next) await forward(id, next.host, view)
      } catch (err) {
        // It stays as it ran: the next look tries again.
        if (was === undefined) away.delete(id)
        else away.set(id, was)
        deps.log('warn', 'plugin backend: moving it failed', { pluginId: id, error: err instanceof Error ? err.message : String(err) })
      }
    }
  }

  function look(): Promise<void> {
    if (busy) { again = true; return busy }
    busy = (async () => {
      do {
        again = false
        try { await lookOnce() } catch (err) { deps.log('warn', 'plugin backend: a look failed', { error: err instanceof Error ? err.message : String(err) }) }
      } while (again)
    })().finally(() => { busy = null })
    return busy
  }

  return {
    elsewhere: (id) => away.get(id)?.why ?? null,
    heldOn: (id) => away.get(id)?.host ?? null,
    namesOn: gateState.namesOn,
    pending: gateState.pending,
    fellBack: gateState.fellBack,
    handoverStage: gateState.stageOf,
    tooOldOn: (id) => gateState.tooOldOn(id, deps.view),
    tryingOn: gateState.tryingOn,
    labelOf: (hostKey) => deps.labelOf?.(hostKey) ?? hostKey,
    silenceHeld: gateState.silenceHeld,
    retry: (id) => { gateState.retry(id); void look() },
    placedOn: (id, host) => {
      // Asking at all says that machine's build asks before it starts a plugin again.
      gateState.asked(host)
      if (lastPlaced.get(id) !== host) return false
      gateState.heard(host)
      return true
    },
    look,
  }
}

function bootHoldWords(host: string): string {
  return `Placed on ${host}: it waits for that machine to say whether it runs it there.`
}


/** The plugins the loader holds from the start of this server (holdPlacedBackendsAtBoot), by host. */
let bootHeld = new Map<string, string>()

/** The plugins the durable record says a machine still owes the confirmation of a stop for: held at boot, whatever the config says. */
export function addRecordBootHolds(held: Map<string, string>, home?: string): Map<string, string> {
  for (const [id, hosts] of backendNamedUnconfirmed(home)) if (!held.has(id)) held.set(id, hosts[0]!)
  return held
}

/**
 * Before the plugins load on a leader (web/server.ts): every plugin the config places on the machine
 * that led before is held from the first moment, so it never runs here before that machine says
 * whether it runs it (a first sync push here, then the same push there). The runner then decides
 * (bootGraceMs). Whether a plugin may be placed at all is known only once the plugins are found: one
 * that may not runs here at the runner's first look. The experiment off: nothing, and nothing read.
 */
export async function holdPlacedBackendsAtBoot(): Promise<void> {
  const [{ getConfig }, { setPluginBackendAnswers }] = await Promise.all([import('../config-manager.js'), import('./backend-elsewhere.js')])
  const config = await getConfig()
  bootHeld = await readPlacedBackends(config, { placeable: () => true })
  // An installed plugin a machine was named and has not confirmed stopping (a restart mid-handover) never runs
  // here before that machine confirms: the runner's gate reads the same record (backend-handover-gate.ts).
  addRecordBootHolds(bootHeld)
  if (bootHeld.size === 0) return
  const held = new Map(bootHeld)
  setPluginBackendAnswers({ elsewhere: (id) => (held.has(id) ? bootHoldWords(held.get(id)!) : null), heldOn: () => null })
}

/**
 * The leader's runner, wired, and only while the experiment is on: with it off nothing is started, no
 * door route is mounted (but the settling ones, while the record names a plugin placed before) and
 * no clock ticks; one listener of config changes starts it when it is turned
 * on, and when it is turned off again the runner gives back what it held (one last look with nothing
 * placed) and goes. While it runs: the placement from the config (read again on every config change
 * and every minute), each host's view from the host-server manager, the loader's question
 * (backend-elsewhere.ts), and the backend door's routes (backend-leader-writes.ts,
 * backend-leader-sends.ts). `settle` is the server's own lane around the loader's settlePluginBackend
 * (its sync polling stops and starts around it). Returns the stop (a server's stop: nothing is moved).
 */
let settleLane: ((pluginId: string) => Promise<void>) | null = null

/**
 * Settle `pluginId` again now, in the server's own lane (the person signed it in here again,
 * plugin-jobs-routes.ts): held or run here, as the loader's answers say. Nothing while no runner's
 * switch listens (a replica, a test server that starts none).
 */
export async function settleBackendHere(pluginId: string): Promise<void> {
  await settleLane?.(pluginId)
}

/** The person picked `pluginId` again (PUT .../jobs/run-on): a machine it fell back from is tried once more. */
export function retryBackendPlacement(pluginId: string): void {
  retryLane?.(pluginId)
}
let retryLane: ((pluginId: string) => void) | null = null

export async function startLeaderBackendRunner(o: Pick<LeaderBackendRunnerDeps, 'settle' | 'held' | 'released' | 'log'>): Promise<() => void> {
  const [{ getConfig }, { bus, EventNames }, { setPluginBackendAnswers }] = await Promise.all([
    import('../config-manager.js'), import('../event-bus.js'), import('./backend-elsewhere.js'),
  ])
  let live: Running | null = null
  /** A runner whose experiment was turned off but that waits for a machine to confirm a stop (it stops itself once none does). */
  let lingering: Running | null = null
  let lane: Promise<void> = Promise.resolve()
  let stopped = false
  /**
   * With the experiment off, the routes that only settle what a host began (a send's report, a
   * send's or a write's status) stay while the leader's record names a plugin placed before: a
   * report the machine it ran on still owes then ends its op here, instead of leaving it unknown.
   * The door takes them only from the host the record names (backend-leader-door.ts).
   */
  let settles: (() => void) | null = null
  const keepSettles = async (on: boolean) => {
    const want = !on && !stopped && backendRecordNamesAny()
    if (want && !settles) {
      const [{ installBackendLeaderWrites }, { installBackendLeaderSends }] = await Promise.all([import('./backend-leader-writes.js'), import('./backend-leader-sends.js')])
      const offWrites = installBackendLeaderWrites({ settlesOnly: true })
      const offSends = installBackendLeaderSends({}, { settlesOnly: true })
      settles = () => { offWrites(); offSends() }
    } else if (!want && settles) { settles(); settles = null }
  }
  const check = () => {
    lane = lane.then(async () => {
      if (stopped) return
      const on = backendExperimentOn(await getConfig())
      if (on && !live) { lingering?.stop(); lingering = null; live = await startRunning(o) }
      else if (!on && live) { const was = live; live = null; lingering = was; await was.giveBack() }
      // Off at boot with a machine still owing the confirmation of a stop (a restart mid-handover): a runner waits for it.
      else if (!on && !lingering && backendNamedUnconfirmed().size > 0) { lingering = await startRunning(o); await lingering.giveBack() }
      // Off at boot: what the loader held at boot runs here (the record's holds stay).
      else if (!on && bootHeld.size) { const ids = [...bootHeld.keys()]; bootHeld = new Map(); setPluginBackendAnswers(null); for (const id of ids) await o.settle(id).catch(() => {}) }
      await keepSettles(on)
    }).catch((err) => o.log('warn', 'plugin backends: turning the runner on or off failed', { error: err instanceof Error ? err.message : String(err) }))
  }
  const name = 'plugin-backend-runner:switch'
  bus.subscribe(name, check, { global: true, interest: [EventNames.CONFIG_CHANGED] })
  // A machine whose lease stopped a plugin asks whether it is still placed there: whichever runner there is answers.
  const offAsk = (await import('./backend-placement-ask.js')).installPlacementAsk((id, host) => (live ?? lingering)?.placedOn(id, host) ?? false)
  check()
  await lane
  const settleHere = (id: string) => o.settle(id)
  const retryHere = (id: string) => live?.retry(id)
  settleLane = settleHere
  retryLane = retryHere
  return () => {
    stopped = true
    if (settleLane === settleHere) settleLane = null
    if (retryLane === retryHere) retryLane = null
    settles?.()
    settles = null
    offAsk()
    bus.unsubscribe(name)
    live?.stop()
    live = null
    lingering?.stop()
    lingering = null
  }
}

interface Running {
  /** The experiment was turned off: what it held runs here again, then everything goes. */
  giveBack(): Promise<void>
  /** The server stops: everything goes, nothing moves. */
  stop(): void
  /** The plugin is picked again. */
  retry(pluginId: string): void
  /** The placement ask (LeaderBackendRunner.placedOn). */
  placedOn(pluginId: string, hostKey: string): boolean
}

async function startRunning(o: Pick<LeaderBackendRunnerDeps, 'settle' | 'held' | 'released' | 'log'>): Promise<Running> {
  const [{ getConfig }, hosts, { bus, EventNames }, { setPluginBackendAnswers }, placeability, { peekDaemonConnection }, { daemonTwinsOfNow }] = await Promise.all([
    import('../config-manager.js'), import('../host-server/index.js'), import('../event-bus.js'), import('./backend-elsewhere.js'), loaderPlaceability(),
    import('../../providers/daemon-connection.js'), import('../hosts/daemon-twins.js'),
  ])
  let placed: Promise<Map<string, string>> | null = null
  let off = false
  /** Walnut's machines as the config last read them (null before the first read: every machine counts as one of them). */
  let labels: Record<string, { label?: string; enabled?: unknown } | undefined> | null = null
  const rows = { peek: peekDaemonConnection, twins: daemonTwinsOfNow, hostKeys: () => Object.keys(labels ?? {}) }
  const runner = createLeaderBackendRunner({
    // The hosts are read at every fresh look, also with the experiment off (a runner that lingers for a stop still waits on
    // them: a machine removed meanwhile ends its wait).
    placed: () => (placed ??= getConfig().then((c) => { labels = (c.hosts ?? {}) as NonNullable<typeof labels>; return off ? new Map<string, string>() : readPlacedBackends(c, { ...placeability, leaseRefusedOn: undefined }) })
      .catch((err) => { placed = null; throw err })),
    view: (hostKey) => hosts.peekHostServerViews().find((v) => v.hostKey === hostKey),
    settle: o.settle,
    ...(o.held ? { held: o.held } : {}),
    ...(o.released ? { released: o.released } : {}),
    log: o.log,
    bootHeld,
    bootGraceMs: BACKEND_BOOT_GRACE_MS,
    respec: (hostKey) => hosts.reconcileHostServer(hostKey),
    strict: placeability.strict,
    leaseRefused: placeability.leaseRefusedOn,
    labelOf: (hostKey) => labels?.[hostKey]?.label?.trim() || hostKey,
    // Every row that reaches that machine's daemon: it hears this leader on any of them (backend-machine-link.ts).
    linkOf: (hostKey) => machineLinkOf(hostKey, rows),
    // One of Walnut's while any row of that machine is: a row still on dials it again, and the machine hears this leader there.
    inWalnut: (hostKey) => machineInWalnut(hostKey, rows, (key) => labels === null || (Object.hasOwn(labels, key) && labels[key]?.enabled !== false)),
    delivered: (hostKey) => hosts.hostServerBackendsTaken(hostKey),
    rowsOf: (hostKey) => machineRows(hostKey, rows),
  })
  // A boot hold whose host never reports ends at its grace: one look then (the minute clock may be later).
  const graceEnd = bootHeld.size ? setTimeout(() => { void lookThenMaybeStop() }, BACKEND_BOOT_GRACE_MS + 1_000) : null
  graceEnd?.unref?.()
  bootHeld = new Map()
  setPluginBackendAnswers(runner)
  // The backend door's routes: what a placed plugin writes to Walnut, and each of its outward sends
  // counted once against this leader's write permission, come to this leader.
  const offWrites = (await import('./backend-leader-writes.js')).installBackendLeaderWrites()
  const offSends = (await import('./backend-leader-sends.js')).installBackendLeaderSends()
  // After the experiment is turned off the runner stays only while a plugin whose handover must not
  // overlap waits for its machine to confirm the stop: then it runs here again, and the runner goes.
  const lookThenMaybeStop = async () => { await runner.look(); if (off && !runner.pending()) stop() }
  const fresh = () => { placed = null; void lookThenMaybeStop() }
  const offView = hosts.onHostServerView(() => { void lookThenMaybeStop() })
  const name = 'plugin-backend-runner'
  bus.subscribe(name, fresh, { global: true, interest: [EventNames.CONFIG_CHANGED] })
  const timer = setInterval(fresh, 60_000)
  timer.unref?.()
  void runner.look()
  let stopped = false
  const stop = () => {
    if (stopped) return
    stopped = true
    if (graceEnd) clearTimeout(graceEnd)
    offView()
    bus.unsubscribe(name)
    clearInterval(timer)
    offWrites()
    offSends()
    setPluginBackendAnswers(null)
  }
  return {
    async giveBack() {
      off = true
      placed = null
      await runner.look()
      if (!runner.pending()) stop()
    },
    stop,
    retry: runner.retry,
    placedOn: runner.placedOn,
  }
}
