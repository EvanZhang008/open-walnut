/**
 * A host replica's plugin backends (capabilities/plugin-backends.ts): the built-in plugins its
 * leader placed on this machine, the one that led before the switch. The leader names them in
 * this server's spec (`settings.pluginBackends`, read live from the follower view); this module
 * loads exactly those, with the settings and credentials read from this machine's handed-over
 * home (handed-over-plugin-read.ts, plain reads, nothing copied out of it but into memory), and
 * says per plugin whether it runs (the report the leader reads, `pluginBackends`).
 *
 *   - The list or the home changed (the leader named another set, the home stopped standing):
 *     everything loaded goes, and the named plugins load again from the home as it reads now.
 *   - A plugin the home holds no settings for, one turned off there, or one that is not built in
 *     is not loaded, and the report says why. The leader then runs it itself.
 *   - What a plugin writes for itself (its storage, a credential it refreshes) goes to this
 *     server's own data dir (plugin-storage.ts): the handed-over home is never written.
 *   - Nothing here may stop the server or end it: every failure is caught, logged and reported.
 *     A plugin that takes the process down while it starts is held back by the loader's boot
 *     sentinel (two in a row: quarantined), in this server's own data dir.
 */
import { backendIdList, type PluginBackendReport } from '../core/plugins/backend-placement.js'
import { handedOverHomeOf, readHandedOverPlugin, type HandedOverHome, type HandedOverPlugin } from './handed-over-plugin-read.js'

export interface PluginLoadRequest {
  configs: Record<string, Record<string, unknown>>
  only: ReadonlySet<string>
}

export interface HostPluginBackendsDeps {
  walnutId: string
  /** The spec's `settings.pluginBackends` as this server's follower view has it now. */
  named(): unknown
  /** A full load of exactly these built-in plugins with these settings (integration-loader.ts loadPluginsFrom). */
  load(request: PluginLoadRequest): Promise<void>
  /** Every plugin this module loaded goes (disposeLoadedPlugins). */
  unload(): Promise<void>
  /** The loaded plugins' lifecycle records now. */
  records(): ReadonlyArray<{ id: string; state: string; reason?: string; error?: string }>
  /** Hold (or with null, forget) a plugin's credentials in memory (plugin-storage.ts seedPluginSecrets). */
  seed(pluginId: string, secrets: Record<string, string> | null): void
  /** Whether the plugin wrote a credential of its own here (plugin-storage.ts pluginWroteSecret). */
  wroteSecret(pluginId: string): Promise<boolean>
  log(level: 'info' | 'warn', msg: string, data?: Record<string, unknown>): void
  /** Tests: where the home is found and read. */
  findHome?(walnutId: string): HandedOverHome
  readPlugin?(home: string, pluginId: string): HandedOverPlugin
  /** How often the home is looked at again (a switch back moves it aside). */
  tickMs?: number
}

export interface HostPluginBackends {
  /** Look at the named list and the home now: load or unload when either changed. */
  look(): Promise<void>
  /** What the leader reads, per named plugin; null when none is named. */
  report(): Record<string, PluginBackendReport> | null
  stop(): Promise<void>
}

const NOT_BUILT_IN = 'it is not a built-in plugin of this build (only built-in plugins run on another machine for now)'

export function startHostPluginBackends(deps: HostPluginBackendsDeps): HostPluginBackends {
  const findHome = deps.findHome ?? ((id: string) => handedOverHomeOf(id))
  const readPlugin = deps.readPlugin ?? readHandedOverPlugin
  /** The ids and the home the plugins were last loaded for. */
  let lastKey: string | null = null
  let wanted: string[] = []
  let refused: Record<string, string> = {}
  const seeded = new Set<string>()
  const wrote = new Set<string>()
  let loaded = false
  let busy: Promise<void> | null = null
  let again = false
  let stopped = false

  async function unloadAll(): Promise<void> {
    if (loaded) {
      loaded = false
      try { await deps.unload() } catch (err) { deps.log('warn', 'plugin backends: unloading failed', { error: String(err) }) }
    }
    for (const id of seeded) deps.seed(id, null)
    seeded.clear()
    wrote.clear()
  }

  async function apply(ids: string[], found: HandedOverHome): Promise<void> {
    await unloadAll()
    wanted = ids
    refused = {}
    if (ids.length === 0) return
    if ('why' in found) {
      for (const id of ids) refused[id] = found.why
      deps.log('info', 'plugin backends: none runs here', { ids, why: found.why })
      return
    }
    const configs: Record<string, Record<string, unknown>> = {}
    const ok: string[] = []
    for (const id of ids) {
      const r = readPlugin(found.home, id)
      if ('why' in r) { refused[id] = r.why; continue }
      configs[id] = r.config
      deps.seed(id, r.secrets)
      seeded.add(id)
      ok.push(id)
    }
    if (ok.length > 0) {
      loaded = true
      try {
        await deps.load({ configs, only: new Set(ok) })
      } catch (err) {
        for (const id of ok) refused[id] = `its backend did not load (${err instanceof Error ? err.message : String(err)})`
      }
      const known = new Set(deps.records().map((r) => r.id))
      for (const id of ok) if (!known.has(id) && !refused[id]) refused[id] = NOT_BUILT_IN
    }
    deps.log('info', 'plugin backends: loaded', { ids, refused })
  }

  async function lookOnce(): Promise<void> {
    const named = deps.named()
    const ids = backendIdList(Array.isArray(named) ? named : [])
    const found: HandedOverHome = ids.length ? findHome(deps.walnutId) : { why: 'none is named' }
    const key = JSON.stringify({ ids, home: 'home' in found ? found.home : null })
    if (key !== lastKey) {
      lastKey = key
      await apply(ids, found)
    }
    for (const id of wanted) {
      if (refused[id] || wrote.has(id)) continue
      if (await deps.wroteSecret(id).catch(() => false)) wrote.add(id)
    }
  }

  function look(): Promise<void> {
    if (stopped) return Promise.resolve()
    if (busy) { again = true; return busy }
    busy = (async () => {
      do {
        again = false
        try { await lookOnce() } catch (err) { deps.log('warn', 'plugin backends: a look failed', { error: err instanceof Error ? err.message : String(err) }) }
      } while (again && !stopped)
    })().finally(() => { busy = null })
    return busy
  }

  const timer = setInterval(() => { void look() }, deps.tickMs ?? 30_000)
  timer.unref?.()

  return {
    look,
    report() {
      if (wanted.length === 0) return null
      const records = new Map(deps.records().map((r) => [r.id, r]))
      const out: Record<string, PluginBackendReport> = {}
      for (const id of wanted) {
        const why = refused[id]
        const r = records.get(id)
        if (!why && r?.state === 'active') out[id] = { state: 'live', ...(wrote.has(id) ? { wroteSecret: true as const } : {}) }
        else out[id] = { state: 'not-loaded', why: why ?? r?.error ?? r?.reason ?? `its backend is ${r?.state ?? 'loading'}` }
      }
      return out
    },
    async stop() {
      stopped = true
      clearInterval(timer)
      await busy?.catch(() => {})
      await unloadAll()
    },
  }
}
