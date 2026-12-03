/**
 * Where each plugin's backend is placed (the experiment `plugin_backend_on_host`, backend-placement.ts
 * has the rules): every placement from the config and Automatic, which plugins a host's spec names
 * (`home` on the machine that led before, `own` on any other), and where a plugin runs now.
 */
import fs from 'node:fs'
import path from 'node:path'
import { experimentalEnabled, type ExperimentalFlags } from '../experimental.js'
import { formerLeaderHost, readFormerLeaderHost, readFormerLeaderHosts } from './plugins-on-hosts.js'
import { backendPlaceOf, strictPlacementRefused, type BackendPlace } from './backend-placement.js'
import { placePlugin, type PlacementHost } from './plugin-placement.js'
import { withoutConfigKeys } from './credential-places.js'
import { ownRowsOf } from '../hosts/this-machine-row.js'
import { isSecretField, type PluginFieldSchema } from './plugin-config-schema.js'

/** The parts of the config the placement reads. */
export interface BackendPlacementConfig {
  experimental?: ExperimentalFlags
  plugin_jobs?: Record<string, { run_on?: unknown } | undefined>
  plugins?: Record<string, { enabled?: unknown } | undefined>
  /** Walnut's machines (config.hosts): a pick of a machine that is not one of them places nothing. */
  hosts?: Record<string, unknown>
  /** What says which row is this machine (hosts/this-machine-row.ts): a pick of it places nothing, the backend runs here. */
  leader_switch?: unknown
}

/** What decides whether a plugin may be placed: on the machine that led before (`home`), and on any other (`own`). */
export interface Placeability {
  placeable: (pluginId: string) => boolean
  placeableOwn?: (pluginId: string) => boolean
  /** A plugin the person installed is refused in `own` mode on a machine that keeps a handed-over home (every former leader). */
  ownRefusedOn?: (pluginId: string, host: string) => boolean
  /** A plugin whose handover never overlaps is named in a machine's spec, and handed to it, only while that machine can hand it over (backend-placement.ts strictPlacementRefused: a built-in one on a solo leader needs it to report it stops such a plugin at its lease, every one that it asks before it starts one again). The row of Runs on keeps showing the pick (whereBackendRuns does not ask this). */
  leaseRefusedOn?: (pluginId: string, host: string) => boolean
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
  // The leading machine's own row is this machine: a plugin "run on" it runs here, on the leader, as it does on no pick.
  const own = ownRowsOf(config)
  for (const id of new Set([...Object.keys(config.plugin_jobs ?? {}), ...(o.automatic?.keys() ?? [])])) {
    const place = backendPlaceOf(id, {
      experimentOn: true, formerLeader: former, runOn: config.plugin_jobs?.[id]?.run_on, enabled: config.plugins?.[id]?.enabled,
      placeable: o.placeable(id), ...(o.placeableOwn ? { placeableOwn: o.placeableOwn(id) } : {}), automatic: o.automatic?.get(id) ?? null,
      ...(hosts ? { knownHost: (h: string) => Object.prototype.hasOwnProperty.call(hosts, h) && !own.includes(h) } : {}),
      ...(o.ownRefusedOn ? { ownRefused: (h: string) => o.ownRefusedOn!(id, h) } : {}),
      ...(o.leaseRefusedOn ? { leaseRefused: (h: string) => o.leaseRefusedOn!(id, h) } : {}),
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
  const former = o.formerLeader ? o.formerLeader() : await readFormerLeaderHost()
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
  const former = deps.formerLeader !== undefined ? deps.formerLeader : await readFormerLeaderHost()
  const place = (await placesOf(config, {
    placeable: deps.placeable ?? ((id: string) => pluginBackendPlaceable(registry, id, 'home')),
    placeableOwn: deps.placeableOwn ?? ((id: string) => pluginBackendPlaceable(registry, id, 'own')),
    ownRefusedOn: (await loaderPlaceability()).ownRefusedOn!,
    formerLeader: () => former, automatic: await automaticBackendHosts(config, former, deps),
  })).get(pluginId)
  if (!place?.host) return here
  return { pluginId, placedOn: place.host, automatic: place.automatic, runsOn: pluginBackendHeldOn(pluginId) === place.host ? place.host : '__local__', ...(place.mode === 'own' ? { own: true as const } : {}) }
}

/** The placeability the loader answers for every plugin: on the machine that led before, and on any other. */
export async function loaderPlaceability(): Promise<Placeability & { strict: (pluginId: string) => boolean; leaseNeeded: (pluginId: string) => boolean }> {
  const [{ registry }, { pluginBackendPlaceable, pluginBackendHandoverStrict }, keepers, hostServer] = await Promise.all([
    import('../integration-registry.js'), import('../integration-loader.js'), readFormerLeaderHosts(), import('../host-server/index.js'),
  ])
  // A built-in plugin whose handover is strict only because the leader counts with the solo ledger: its machine must stop it at its lease.
  const leaseNeeded = (id: string) => pluginBackendHandoverStrict(registry, id) && !pluginBackendHandoverStrict(registry, id, false)
  return {
    // An installed plugin only (its sends nothing counts): the solo ledger's strictness does not move a built-in plugin's sign-in.
    ownRefusedOn: (id, host) => keepers.includes(host) && pluginBackendHandoverStrict(registry, id, false),
    // Read at each question, never kept: a machine downgraded after it was placed on, or one that has not reported, is not placed on.
    leaseRefusedOn: (id, host) => pluginBackendHandoverStrict(registry, id) && strictPlacementRefused(hostServer.peekHostServerViews().find((v) => v.hostKey === host), { leaseNeeded: leaseNeeded(id) }),
    placeable: (id) => pluginBackendPlaceable(registry, id, 'home'),
    placeableOwn: (id) => pluginBackendPlaceable(registry, id, 'own'),
    strict: (id) => pluginBackendHandoverStrict(registry, id),
    leaseNeeded,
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
  const former = await readFormerLeaderHost()
  const places = await placesOf(config, { ...placeability, formerLeader: () => former, automatic: await automaticBackendHosts(config, former) })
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
export function pluginBackendSettingsFor(
  ids: readonly string[],
  config: { plugins?: Record<string, unknown> },
  credentialKeys: (pluginId: string) => readonly string[],
  /** The settings schema of an installed plugin (`null`: it declares none), undefined for a built-in one. */
  installedSchema?: (pluginId: string) => PluginFieldSchema | null | undefined,
): Record<string, Record<string, unknown>> {
  const out: Record<string, Record<string, unknown>> = {}
  for (const id of ids) {
    const entry = config.plugins?.[id]
    const { enabled: _on, ...rest } = entry && typeof entry === 'object' && !Array.isArray(entry) ? entry as Record<string, unknown> : {}
    const schema = installedSchema?.(id)
    // A plugin the person installed names no credential place of its own that Walnut knows: only the keys its
    // manifest declares, and none it marks secret or password (or names like a secret), ever leave; with no schema none do.
    out[id] = schema === undefined ? withoutConfigKeys(rest, credentialKeys(id)) : declaredPlainSettings(rest, schema)
  }
  return out
}

/**
 * What of `value` may leave for another machine: the scalar leaves `schema` declares (a string, number, integer or
 * boolean field, holding such a value) whose key and format do not mark a secret, and the declared objects that hold
 * them. A list, an object with free-form keys (additionalProperties), an undeclared key and a field of no declared
 * type are never sent: any of them may hold a secret under any name (isSecretField is the one rule for the keys).
 */
export function declaredPlainSettings(value: Record<string, unknown>, schema: PluginFieldSchema | null): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  const props = schema?.properties
  if (!props) return out
  for (const [key, v] of Object.entries(value)) {
    const field = props[key]
    if (!field || isSecretField(key, field)) continue
    if (field.type === 'object') {
      if (!field.properties || !v || typeof v !== 'object' || Array.isArray(v)) continue
      const inner = declaredPlainSettings(v as Record<string, unknown>, field)
      if (Object.keys(inner).length) out[key] = inner
    } else if (isScalarField(field.type) && isScalarValue(field.type, v)) out[key] = v
  }
  return out
}

const isScalarField = (type: string | undefined) => type === 'string' || type === 'number' || type === 'integer' || type === 'boolean'
const isScalarValue = (type: string | undefined, v: unknown) => (type === 'string' ? typeof v === 'string' : type === 'boolean' ? typeof v === 'boolean' : typeof v === 'number')

