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
import fs from 'node:fs'
import path from 'node:path'
import { experimentalEnabled, type ExperimentalFlags } from '../experimental.js'
import { formerLeaderHost } from './plugins-on-hosts.js'
import { BACKEND_BOOT_GRACE_MS, backendPlaceOf, backendReportStands, leaderRunsBackend, type BackendHostView, type BackendPlace } from './backend-placement.js'
import { placePlugin, type PlacementHost } from './plugin-placement.js'
import { backendRecordNamesAny, backendRecordOf, noteBackendHeld, noteBackendWroteSecret, recordHold } from './backend-record.js'
import { withoutConfigKeys } from './credential-places.js'
import { handoverStep, stopConfirmed, type HandoverStep } from './backend-handover.js'

/** The parts of the config the placement reads. */
export interface BackendPlacementConfig {
  experimental?: ExperimentalFlags
  plugin_jobs?: Record<string, { run_on?: unknown } | undefined>
  plugins?: Record<string, { enabled?: unknown } | undefined>
  /** Walnut's machines (config.hosts): a pick of a machine that is not one of them places nothing. */
  hosts?: Record<string, unknown>
}

/** What decides whether a plugin may be placed: on the machine that led before (`home`), and on any other (`own`). */
export interface Placeability {
  placeable: (pluginId: string) => boolean
  placeableOwn?: (pluginId: string) => boolean
}

export function backendExperimentOn(config: BackendPlacementConfig): boolean {
  return experimentalEnabled(config.experimental, 'plugin_backend_on_host')
}

/**
 * Every placed plugin and the host it is placed on: picked there, or on the machine that led before by
 * Automatic (`automatic`, automaticBackendHosts). Any machine of Walnut's can be picked. Empty with the
 * experiment off: then nothing is read from disk.
 */
export function placedBackends(config: BackendPlacementConfig, o: Placeability & { formerLeader?: () => string | null; automatic?: ReadonlyMap<string, string> }): Map<string, string> {
  return new Map([...placesOf(config, o)].flatMap(([id, p]) => (p.host ? [[id, p.host] as const] : [])))
}

/** backendPlaceOf for every plugin the config or Automatic names: each placement with how it signs in there. */
export function placesOf(config: BackendPlacementConfig, o: Placeability & { formerLeader?: () => string | null; automatic?: ReadonlyMap<string, string> }): Map<string, BackendPlace> {
  const out = new Map<string, BackendPlace>()
  if (!backendExperimentOn(config)) return out
  const former = (o.formerLeader ?? (() => formerLeaderHost()))()
  const hosts = config.hosts
  for (const id of new Set([...Object.keys(config.plugin_jobs ?? {}), ...(o.automatic?.keys() ?? [])])) {
    const place = backendPlaceOf(id, {
      experimentOn: true, formerLeader: former, runOn: config.plugin_jobs?.[id]?.run_on, enabled: config.plugins?.[id]?.enabled,
      placeable: o.placeable(id), ...(o.placeableOwn ? { placeableOwn: o.placeableOwn(id) } : {}), automatic: o.automatic?.get(id) ?? null,
      ...(hosts ? { knownHost: (h: string) => Object.prototype.hasOwnProperty.call(hosts, h) } : {}),
    })
    if (place.host) out.set(id, place)
  }
  return out
}

/** What Automatic reads (tests hand their own). */
export interface AutomaticDeps {
  /** Each built-in plugin that needs something of its machine (its manifest's `requires`). */
  needs?: () => Promise<ReadonlyArray<{ id: string; requires: readonly string[] }>>
  /** A machine's capability words from its durable facts (core/hosts/capability-reader.ts). */
  capabilities?: (host: string) => Promise<{ tags: readonly string[]; unknown?: readonly string[] } | null>
  /** This machine's system as a capability word: the process's (tests name another). */
  system?: string
}

let builtinNeeds: Promise<Array<{ id: string; requires: string[] }>> | null = null

/** The built-in plugins whose manifest says what they need of their machine, read once from the build's folder. */
function builtinPluginNeeds(): Promise<Array<{ id: string; requires: string[] }>> {
  return builtinNeeds ??= (async () => {
    const [{ getBuiltinPluginDir }, { parseManifestRequires }] = await Promise.all([import('../integration-loader.js'), import('./plugin-requires.js')])
    const dir = getBuiltinPluginDir()
    const out: Array<{ id: string; requires: string[] }> = []
    for (const name of (await fs.promises.readdir(dir).catch(() => [] as string[])).sort()) {
      try {
        const m = JSON.parse(await fs.promises.readFile(path.join(dir, name, 'manifest.json'), 'utf8')) as { id?: unknown; requires?: unknown }
        const requires = parseManifestRequires(m.requires).requires
        if (typeof m.id === 'string' && requires?.length) out.push({ id: m.id, requires })
      } catch { /* no manifest: not a plugin */ }
    }
    return out
  })().catch((err) => { builtinNeeds = null; throw err })
}

/** This machine's system as a capability word: the process it runs in says it (ownCapabilityWords). */
const OWN_SYSTEM = process.platform === 'darwin' ? 'macos' : process.platform === 'win32' ? 'windows' : 'linux'
const SYSTEM_WORDS = ['macos', 'linux', 'windows']

/**
 * This machine's capability words for Automatic, with its system taken from this process, never from
 * its stored facts or declared tags: a `__local__` profile carried over from the machine that led
 * before (probed there before probes were stamped with a machine id) or that machine's declared tags
 * may name macOS on a Linux leader (review of the Automatic commit, A3). iOS needs macOS, so it goes
 * with it; the system is known, so it is no unreported word.
 */
export function ownCapabilityWords(facts: { tags: readonly string[]; unknown?: readonly string[] } | null, system: string = OWN_SYSTEM): { tags: string[]; unknown?: string[] } {
  const tags = (facts?.tags ?? []).filter((t) => !SYSTEM_WORDS.includes(t) && (system === 'macos' || t !== 'ios'))
  const unknown = facts?.unknown?.filter((u) => u !== 'system' && (system === 'macos' || u !== 'ios'))
  return { tags: [...tags, system], ...(unknown ? { unknown } : {}) }
}

/**
 * Automatic (no "Runs on" pick): each built-in plugin that belongs on the machine that led before by
 * what it needs, where plugin-placement.ts placePlugin puts it with nothing chosen (rule 4: this
 * machine lacks a word, that one has them all). Read from each machine's durable facts, never a
 * network read, so it answers the same at boot. Empty with the experiment off or no such machine.
 */
export async function automaticBackendHosts(config: BackendPlacementConfig, former: string | null, deps: AutomaticDeps = {}): Promise<Map<string, string>> {
  const out = new Map<string, string>()
  if (!backendExperimentOn(config) || !former || former === '__local__') return out
  const needs = await (deps.needs ?? builtinPluginNeeds)()
  if (needs.length === 0) return out
  const capabilities = deps.capabilities ?? (async (host: string) => (await import('../hosts/capability-reader.js')).readHostCapabilities(host))
  const [here, there] = await Promise.all([capabilities('__local__').catch(() => null), capabilities(former).catch(() => null)])
  const hosts: PlacementHost[] = [
    { host: '__local__', local: true, ...ownCapabilityWords(here, deps.system) },
    { host: former, local: false, tags: there?.tags ?? [], unknown: there?.unknown ?? ['*'] },
  ]
  for (const p of needs) {
    if (placePlugin({ id: p.id, requires: p.requires }, null, hosts, { formerLeader: former }).placeOn === former) out.set(p.id, former)
  }
  return out
}

/** placedBackends with Automatic read first: what the runner, a host's spec and the boot hold use. */
export async function readPlacedBackends(config: BackendPlacementConfig, o: Placeability & { formerLeader?: () => string | null; deps?: AutomaticDeps }): Promise<Map<string, string>> {
  if (!backendExperimentOn(config)) return new Map()
  const former = (o.formerLeader ?? (() => formerLeaderHost()))()
  const automatic = await automaticBackendHosts(config, former, o.deps)
  return placedBackends(config, { ...o, formerLeader: () => former, automatic })
}

/** Where a plugin's backend is placed and where it really runs now (whereBackendRuns). */
export interface BackendWhere {
  pluginId: string
  /** The machine it is placed on (the machine that led before), or null: the leader runs it. */
  placedOn: string | null
  /** Placed by Automatic, with no pick of the person's ("Home Mac (automatic)"). */
  automatic: boolean
  /** Where it runs now: `placedOn` once that machine reports it live (held here), else `__local__`, the leader. */
  runsOn: string
  /** Placed on a machine other than the one that led before: it signs in there with that machine's own sign-in. */
  own?: true
}

/**
 * Where `pluginId`'s backend really runs, for a page or an agent: the same rule the runner and a
 * host's spec use (backendPlaceOf, with Automatic read as readPlacedBackends reads it), and whether
 * that machine runs it now (the runner's hold). The experiment off: the leader, as before.
 */
export async function whereBackendRuns(pluginId: string, deps: AutomaticDeps & { placeable?: (pluginId: string) => boolean; placeableOwn?: (pluginId: string) => boolean; formerLeader?: string | null } = {}): Promise<BackendWhere> {
  const [{ getConfig }, { registry }, { pluginBackendPlaceable }, { pluginBackendHeldOn }] = await Promise.all([
    import('../config-manager.js'), import('../integration-registry.js'), import('../integration-loader.js'), import('./backend-elsewhere.js'),
  ])
  const config = await getConfig() as BackendPlacementConfig
  const here: BackendWhere = { pluginId, placedOn: null, automatic: false, runsOn: '__local__' }
  if (!backendExperimentOn(config)) return here
  const former = deps.formerLeader !== undefined ? deps.formerLeader : formerLeaderHost()
  const place = (await placesOf(config, {
    placeable: deps.placeable ?? ((id: string) => pluginBackendPlaceable(registry, id, 'home')),
    placeableOwn: deps.placeableOwn ?? ((id: string) => pluginBackendPlaceable(registry, id, 'own')),
    formerLeader: () => former, automatic: await automaticBackendHosts(config, former, deps),
  })).get(pluginId)
  if (!place?.host) return here
  return { pluginId, placedOn: place.host, automatic: place.automatic, runsOn: pluginBackendHeldOn(pluginId) === place.host ? place.host : '__local__', ...(place.mode === 'own' ? { own: true as const } : {}) }
}

/** The placeability the loader answers for every plugin: on the machine that led before, and on any other. */
async function loaderPlaceability(): Promise<Placeability & { strict: (pluginId: string) => boolean }> {
  const [{ registry }, { pluginBackendPlaceable, pluginBackendHandoverStrict }] = await Promise.all([import('../integration-registry.js'), import('../integration-loader.js')])
  return {
    placeable: (id) => pluginBackendPlaceable(registry, id, 'home'),
    placeableOwn: (id) => pluginBackendPlaceable(registry, id, 'own'),
    strict: (id) => pluginBackendHandoverStrict(registry, id),
  }
}

/**
 * The plugins `hostKey`'s replica is told to run: `home` (the machine that led before: its sign-in is read
 * from its handed-over home, settings.pluginBackends) and `own` (any other machine: its own sign-in,
 * settings.pluginBackendsOwn). Both sorted; empty for none. A plugin whose handover must not overlap
 * (an installed one) is named only once its other runner is confirmed stopped (backend-handover.ts).
 */
export async function pluginBackendsOnHost(hostKey: string, config: BackendPlacementConfig): Promise<{ home: string[]; own: string[] }> {
  if (!backendExperimentOn(config)) return { home: [], own: [] }
  const placeability = await loaderPlaceability()
  const places = await placesOf(config, { ...placeability, formerLeader: () => formerLeaderHost(), automatic: await automaticBackendHosts(config, formerLeaderHost()) })
  const { pluginBackendNamedOn } = await import('./backend-elsewhere.js')
  const pick = (mode: 'home' | 'own') => [...places].filter(([id, p]) => p.host === hostKey && p.mode === mode && (!placeability.strict(id) || pluginBackendNamedOn(id, hostKey))).map(([id]) => id).sort()
  return { home: pick('home'), own: pick('own') }
}

/** The plugins `hostKey`'s replica runs from its handed-over home (its spec's settings.pluginBackends); [] for none. */
export async function pluginBackendsForHost(hostKey: string, config: BackendPlacementConfig): Promise<string[]> {
  return (await pluginBackendsOnHost(hostKey, config)).home
}

/**
 * The leader's own settings of each plugin placed on a host, for that host's spec
 * (`settings.pluginBackendSettings`): the leader is the source of a placed plugin's settings, and the
 * handed-over home gives only its credentials. `enabled` is left out (a plugin turned off is placed
 * nowhere), and so is every key that holds a credential (`credentialKeys`, dot paths): nothing secret is sent.
 */
export function pluginBackendSettingsFor(ids: readonly string[], config: { plugins?: Record<string, unknown> }, credentialKeys: (pluginId: string) => readonly string[]): Record<string, Record<string, unknown>> {
  const out: Record<string, Record<string, unknown>> = {}
  for (const id of ids) {
    const entry = config.plugins?.[id]
    const { enabled: _on, ...rest } = entry && typeof entry === 'object' && !Array.isArray(entry) ? entry as Record<string, unknown> : {}
    out[id] = withoutConfigKeys(rest, credentialKeys(id))
  }
  return out
}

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
  /** A machine's name for a sentence (its label in Settings > Hosts); absent: its key. */
  labelOf?(hostKey: string): string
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
}

/** Its entry in a host's last report, or undefined. */
function reportOf(view: BackendHostView | undefined, pluginId: string): { wroteSecret?: unknown; loadedAt?: unknown } | undefined {
  const reports = view?.server?.pluginBackends
  return reports && typeof reports === 'object' ? (reports as Record<string, { wroteSecret?: unknown; loadedAt?: unknown } | undefined>)[pluginId] : undefined
}

/** A host's view that is a fresh report of its replica (whatever it says of each plugin). */
function reported(view: BackendHostView | undefined, now: number): boolean {
  return !!view && backendReportStands(view, now) && view.program === 'replica'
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
  /**
   * A plugin whose handover must not overlap (deps.strict): where the handover stands, the hosts it was
   * named to that have not confirmed it stopped, and when each spec that dropped it was delivered.
   */
  const handover = new Map<string, HandoverStep & { target: string | null }>()
  const told = new Map<string, Set<string>>()
  const toldSeeded = new Set<string>()
  const droppedAt = new Map<string, number>()
  const asking = new Set<string>()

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
      for (const id of named) {
        if (!deps.strict?.(id)) continue
        told.set(id, (told.get(id) ?? new Set()).add(host))
        droppedAt.delete(`${host}\0${id}`)
      }
      const dropped = [...before].filter((id) => !named.has(id) && deps.strict?.(id))
      // Not awaited: a host's setup can take long, and the look goes on. A failure asks again at the
      // next look (unless a newer change asked already): no id list is ever SPEC_UNSENT.
      void deps.respec(host).then(() => { for (const id of dropped) droppedAt.set(`${host}\0${id}`, now()); void look() }).catch((err) => {
        if ((specNamed.get(host) ?? '') === ids) specNamed.set(host, SPEC_UNSENT)
        deps.log('warn', 'plugin backend: the host\'s spec was not sent again; the next look tries again', { host, error: err instanceof Error ? err.message : String(err) })
      })
    }
  }

  /**
   * The handover rule for plugins whose sends nothing counts (deps.strict), applied to where they are
   * told to run (`raw`): a plugin placed on a host is named in that host's spec only once the leader
   * stopped running it and every other machine it was named to confirmed it stopped; one placed here
   * runs here only once every machine confirmed. What it may name now is the returned set.
   */
  function gate(raw: ReadonlyMap<string, string>): Map<string, string> {
    handover.clear()
    if (!deps.strict) return new Map(raw)
    const out = new Map(raw)
    for (const id of new Set([...raw.keys(), ...told.keys()])) {
      if (!deps.strict(id)) continue
      const target = raw.get(id) ?? null
      if (!toldSeeded.has(id)) {
        toldSeeded.add(id)
        // After a restart: the machine its record says ran it may still run it.
        const ran = backendRecordOf(id, deps.home)?.host
        if (ran && ran !== '__local__') told.set(id, (told.get(id) ?? new Set()).add(ran))
      }
      const unconfirmed: Array<{ host: string; label: string }> = []
      for (const host of [...(told.get(id) ?? [])]) {
        if (host === target) continue
        const key = `${host}\0${id}`
        if (stopConfirmed(deps.view(host), id, droppedAt.get(key), (v) => reported(v, now()))) { told.get(id)!.delete(host); continue }
        // Told once (before a restart), and its spec was never dropped by this runner: send it again
        // (it no longer names the plugin), and a report after that confirms.
        if (!droppedAt.has(key) && !asking.has(key) && deps.respec && !(specNamed.get(host) ?? '').split(',').includes(id)) {
          asking.add(key)
          void deps.respec(host).then(() => { droppedAt.set(key, now()); void look() }, () => {}).finally(() => asking.delete(key))
        }
        unconfirmed.push({ host, label: deps.labelOf?.(host) ?? host })
      }
      const step = handoverStep({ target, leaderStopped: away.has(id), unconfirmed, ...(target ? { targetLabel: deps.labelOf?.(target) ?? target } : {}) })
      handover.set(id, { ...step, target })
      if (target && !step.may) out.delete(id)
    }
    return out
  }

  /** Where `id` runs now: here (null), or held with why and the host that runs it. */
  function decide(id: string, host: string | null, view: BackendHostView | undefined): { why: string; host: string | null } | null {
    const step = handover.get(id)
    if (step) {
      // Never two at once: waiting, or placed on a machine that is not yet running it, it is never run here.
      if (!step.may) return { why: step.why, host: null }
      if (step.target) {
        const held = leaderRunsBackend(id, host, view, now())
        if (!held.runs) return { why: held.why, host: step.target }
        return { why: `Placed on ${deps.labelOf?.(step.target) ?? step.target}: it waits for that machine to start it, and is not run here meanwhile (nothing counts what it sends).`, host: null }
      }
      return recordHold(id, deps.home) ? { why: recordHold(id, deps.home)!.why, host: null } : null
    }
    const d = leaderRunsBackend(id, host, view, now())
    if (!d.runs && host) return { why: d.why, host }
    // Once it wrote a credential on a machine, never here: not while that machine is away, not on a
    // plugin error there, not with the experiment off, not after this server restarts.
    const kept = recordHold(id, deps.home)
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
    const wanted = await deps.placed()
    const placed = gate(wanted)
    respecChanged(placed)
    for (const id of new Set([...wanted.keys(), ...away.keys(), ...handover.keys()])) {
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
        if (next && handover.get(id)?.stopLeader) again = true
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
    namesOn: (id, host) => { const step = handover.get(id); return !step || (step.may && step.target === host) },
    look,
  }
}

function bootHoldWords(host: string): string {
  return `Placed on ${host}, the machine that led before the switch: it waits for that machine to say whether it runs it there.`
}


/** The plugins the loader holds from the start of this server (holdPlacedBackendsAtBoot), by host. */
let bootHeld = new Map<string, string>()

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

export async function startLeaderBackendRunner(o: Pick<LeaderBackendRunnerDeps, 'settle' | 'held' | 'released' | 'log'>): Promise<() => void> {
  const [{ getConfig }, { bus, EventNames }, { setPluginBackendAnswers }] = await Promise.all([
    import('../config-manager.js'), import('../event-bus.js'), import('./backend-elsewhere.js'),
  ])
  let live: Running | null = null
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
      if (on && !live) live = await startRunning(o)
      else if (!on && live) { const was = live; live = null; await was.giveBack() }
      // Off at boot: what the loader held at boot runs here (the record's holds stay).
      else if (!on && bootHeld.size) { const ids = [...bootHeld.keys()]; bootHeld = new Map(); setPluginBackendAnswers(null); for (const id of ids) await o.settle(id).catch(() => {}) }
      await keepSettles(on)
    }).catch((err) => o.log('warn', 'plugin backends: turning the runner on or off failed', { error: err instanceof Error ? err.message : String(err) }))
  }
  const name = 'plugin-backend-runner:switch'
  bus.subscribe(name, check, { global: true, interest: [EventNames.CONFIG_CHANGED] })
  check()
  await lane
  const settleHere = (id: string) => o.settle(id)
  settleLane = settleHere
  return () => {
    stopped = true
    if (settleLane === settleHere) settleLane = null
    settles?.()
    settles = null
    bus.unsubscribe(name)
    live?.stop()
    live = null
  }
}

interface Running {
  /** The experiment was turned off: what it held runs here again, then everything goes. */
  giveBack(): Promise<void>
  /** The server stops: everything goes, nothing moves. */
  stop(): void
}

async function startRunning(o: Pick<LeaderBackendRunnerDeps, 'settle' | 'held' | 'released' | 'log'>): Promise<Running> {
  const [{ getConfig }, hosts, { bus, EventNames }, { setPluginBackendAnswers }, placeability] = await Promise.all([
    import('../config-manager.js'), import('../host-server/index.js'), import('../event-bus.js'), import('./backend-elsewhere.js'), loaderPlaceability(),
  ])
  let placed: Promise<Map<string, string>> | null = null
  let off = false
  let labels: Record<string, { label?: string } | undefined> = {}
  const runner = createLeaderBackendRunner({
    placed: () => (off ? Promise.resolve(new Map<string, string>()) : (placed ??= getConfig().then((c) => { labels = c.hosts ?? {}; return readPlacedBackends(c, placeability) })
      .catch((err) => { placed = null; throw err }))),
    view: (hostKey) => hosts.peekHostServerViews().find((v) => v.hostKey === hostKey),
    settle: o.settle,
    ...(o.held ? { held: o.held } : {}),
    ...(o.released ? { released: o.released } : {}),
    log: o.log,
    bootHeld,
    bootGraceMs: BACKEND_BOOT_GRACE_MS,
    respec: (hostKey) => hosts.reconcileHostServer(hostKey),
    strict: placeability.strict,
    labelOf: (hostKey) => labels[hostKey]?.label?.trim() || hostKey,
  })
  // A boot hold whose host never reports ends at its grace: one look then (the minute clock may be later).
  const graceEnd = bootHeld.size ? setTimeout(() => { void runner.look() }, BACKEND_BOOT_GRACE_MS + 1_000) : null
  graceEnd?.unref?.()
  bootHeld = new Map()
  setPluginBackendAnswers(runner)
  // The backend door's routes: what a placed plugin writes to Walnut, and each of its outward sends
  // counted once against this leader's write permission, come to this leader.
  const offWrites = (await import('./backend-leader-writes.js')).installBackendLeaderWrites()
  const offSends = (await import('./backend-leader-sends.js')).installBackendLeaderSends()
  const fresh = () => { placed = null; void runner.look() }
  const offView = hosts.onHostServerView(() => { void runner.look() })
  const name = 'plugin-backend-runner'
  bus.subscribe(name, fresh, { global: true, interest: [EventNames.CONFIG_CHANGED] })
  const timer = setInterval(fresh, 60_000)
  timer.unref?.()
  void runner.look()
  const stop = () => {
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
      await runner.look()
      stop()
    },
    stop,
  }
}
