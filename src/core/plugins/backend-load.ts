/**
 * What the plugin loader keeps for a plugin backend placed on another machine (the experiment
 * plugin_backend_on_host), so that integration-loader.ts carries only its few hooks:
 *
 *  - a load source: a host replica on the machine that led before a switch loads only the plugins
 *    its leader placed there, with the settings it read from that machine's handed-over home
 *    (replica/plugin-backends.ts). Unset, every other server: config.yaml and the whole walk;
 *  - the plugins a leader holds: their backend runs on another machine (backend-elsewhere.ts), so
 *    they are discovered here with the reason and never run a second time;
 *  - the settle step: whether a plugin must be loaded again, held or run, when that changes.
 */
import { registry as defaultRegistry, type IntegrationRegistry } from '../integration-registry.js'
import { getConfig } from '../config-manager.js'
import { pluginBackendElsewhere } from './backend-elsewhere.js'

export type PluginConfigs = Record<string, Record<string, unknown> & { enabled?: boolean }>

/** Where one registry's plugins and their settings come from, when not this server's own config. */
export interface PluginLoadSource {
  configs: PluginConfigs
  /** Only these plugin ids are read and loaded; every other one is left alone. */
  only: ReadonlySet<string>
  /**
   * Where a plugin that is not built in keeps its code, by id: its folder in the handed-over home
   * (`<home>/plugins/<id>`), loaded in place (its bundle or snapshot goes to this server's cache,
   * never into that folder).
   */
  dirs?: ReadonlyMap<string, string>
}

const sources = new WeakMap<IntegrationRegistry, PluginLoadSource>()
const held = new WeakMap<IntegrationRegistry, Set<string>>()

function heldSet(registry: IntegrationRegistry): Set<string> {
  let set = held.get(registry)
  if (!set) held.set(registry, set = new Set())
  return set
}

/** Every later load of `registry` reads `source`, until another one is set. */
export function setLoadSource(registry: IntegrationRegistry, source: PluginLoadSource): void {
  sources.set(registry, { configs: source.configs, only: new Set(source.only), ...(source.dirs ? { dirs: new Map(source.dirs) } : {}) })
}

export function loadSourceOf(registry: IntegrationRegistry): PluginLoadSource | undefined {
  return sources.get(registry)
}

/** The plugin settings a load of this registry reads: its load source's, else config.yaml's. */
export async function pluginConfigsOf(registry: IntegrationRegistry): Promise<PluginConfigs> {
  const source = sources.get(registry)
  return source ? source.configs : (await getConfig()).plugins ?? {}
}

/**
 * What a placed plugin patched of its own settings, kept in its load source's copy in memory: the
 * patch itself went to the leader (plugin-write-forward.ts), and the handed-over home is never
 * written. No load source: nothing to do (config.yaml is the settings, and the patch wrote it).
 */
export function patchSourceConfig(registry: IntegrationRegistry, id: string, partial: Record<string, unknown>, o: { replace?: boolean } = {}): void {
  const source = sources.get(registry)
  if (!source || !source.only.has(id)) return
  // `replace`: the leader's settings of it as they are now (replica/plugin-backends.ts), not a patch.
  source.configs[id] = o.replace ? { ...partial } : { ...(source.configs[id] ?? {}), ...partial }
}

/**
 * `config` with plugin `id`'s own settings as its load read them: on a host replica that runs it for
 * its leader, the settings of the handed-over home (this server's config.yaml has none of them);
 * anywhere else `config` itself, the same object. For a built-in plugin that reads its settings off
 * getConfig() (tests/core/plugins/placed-settings-ratchet.test.ts lists them).
 */
export function settingsAsLoaded<C extends { plugins?: Record<string, unknown> }>(id: string, config: C, registry: IntegrationRegistry = defaultRegistry): C {
  const source = sources.get(registry)
  if (!source || !source.only.has(id)) return config
  return { ...config, plugins: { ...(config.plugins ?? {}), [id]: source.configs[id] ?? {} } }
}

/** Whether a load of `registry` reads plugin `id` (always, with no load source). */
export function sourceTakes(registry: IntegrationRegistry, id: string): boolean {
  const source = sources.get(registry)
  return !source || source.only.has(id)
}

/** The plugin folders a load of this registry takes besides this build's own (external plugins of its source). */
export function sourceCodeDirs(registry: IntegrationRegistry): Array<{ dir: string; isBuiltin: false; bundled?: boolean }> {
  return [...(sources.get(registry)?.dirs?.values() ?? [])].map((dir) => ({ dir, isBuiltin: false }))
}

/** A full load starts from nothing held; a dispose forgets the source too. */
export function forgetBackendLoadState(registry: IntegrationRegistry, o: { source: boolean }): void {
  held.delete(registry)
  if (o.source) sources.delete(registry)
}

/** At the start of a plugin's load: it is held again only if this load holds it. */
export function releaseHeld(registry: IntegrationRegistry, pluginId: string): void {
  held.get(registry)?.delete(pluginId)
}

/** Why this load holds `pluginId` here (its backend runs elsewhere), recording it; null: it runs here. */
export function holdsHere(registry: IntegrationRegistry, pluginId: string, isLocal: boolean): string | null {
  const why = isLocal ? null : pluginBackendElsewhere(pluginId)
  if (why) heldSet(registry).add(pluginId)
  return why
}

/**
 * Whether `pluginId`, standing in `state`, must be loaded again: `hold` (its backend now runs on
 * another machine), `run` (it runs here again), or null (it already stands so). A plugin the person
 * turned off, or one waiting for its settings or a dependency, stays as it is; `local` never moves.
 */
export function settleStep(registry: IntegrationRegistry, pluginId: string, state: string): 'hold' | 'run' | null {
  if (pluginId === 'local') return null
  const away = pluginBackendElsewhere(pluginId) !== null
  if (away === heldSet(registry).has(pluginId)) return null
  if (away) return state === 'active' ? 'hold' : null
  return state === 'disabled' ? 'run' : null
}
