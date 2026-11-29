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
 *   - Its settings come from the leader (the spec's `settings.pluginBackendSettings`: the leader's
 *     own settings of it, no credential among them), and the handed-over home gives only its
 *     credentials and its own state: a plugin the leader turned off is placed nowhere, and a change
 *     the leader makes (the person's, or the plugin's own config.patch, which goes to the leader)
 *     reaches it here live and fires its config.onChange, with nothing loaded again. The host
 *     daemon keeps the spec in its own dir, so a restart of this server reads them back even while
 *     the leader is away. An older leader that sends none: the handed-over home's, as before.
 *   - A plugin the home holds nothing of, or one whose code is neither built in nor in the home's
 *     plugins folder, is not loaded, and the report says why. A plugin the person installed runs
 *     from that folder in place: its bundle or snapshot goes to this server's own cache, nothing
 *     into the folder.
 *   - A credential the plugin wrote here (in this server's own dir) is in its report whatever its
 *     state, every look, after any restart: the leader then never runs it itself (backend-record.ts).
 *   - What a plugin writes for itself (its storage, a credential it refreshes) goes to this
 *     server's own data dir (plugin-storage.ts): the handed-over home is never written. Its own
 *     state there (`plugin-data/<id>`) is carried over once, by plain reads, before its first load
 *     here (handed-over-plugin-read.ts carryPluginData).
 *   - The same list and home look after look (every 30 s, every view the follower link brings,
 *     about every 3 s) load nothing again: the list is compared by value.
 *   - Nothing here may stop the server or end it: every failure is caught, logged and reported.
 *     A plugin that takes the process down while it starts is held back by the loader's boot
 *     sentinel (two in a row: quarantined), in this server's own data dir.
 */
import fs from 'node:fs'
import path from 'node:path'
import { backendIdList, type PluginBackendReport } from '../core/plugins/backend-placement.js'
import { carryPluginData, handedOverHomeOf, readHandedOverPlugin, type HandedOverHome, type HandedOverPlugin } from './handed-over-plugin-read.js'
import type { HandedOverCredentials } from '../core/plugins/credential-overlay.js'
import { onlyConfigKeys, withoutConfigKeys } from '../core/plugins/credential-places.js'
import { deepMerge } from '../core/hooks/settings.js'

export interface PluginLoadRequest {
  configs: Record<string, Record<string, unknown>>
  only: ReadonlySet<string>
  /** A plugin that is not built in: its code folder in the handed-over home, loaded in place. */
  dirs?: ReadonlyMap<string, string>
}

export interface HostPluginBackendsDeps {
  walnutId: string
  /** The spec's `settings.pluginBackends` as this server's follower view has it now. */
  named(): unknown
  /** The spec's `settings.pluginBackendSettings`: the leader's settings of each, by id (none from an older leader). */
  settings?(): unknown
  /** The settings of a loaded plugin changed on the leader: its load source takes them, and its config.onChange fires. */
  applySettings?(pluginId: string, config: Record<string, unknown>): void
  /** The keys of a plugin's settings that hold a credential (dot paths): those come from the handed-over home only. */
  credentialKeys?(pluginId: string): readonly string[]
  /** The home the plugins are read from: a placed plugin's code may not write into it (placed-home-guard.ts). */
  protectHome?(home: string): void
  /** A full load of exactly these built-in plugins with these settings (integration-loader.ts loadPluginsFrom). */
  load(request: PluginLoadRequest): Promise<void>
  /** Every plugin this module loaded goes (disposeLoadedPlugins). */
  unload(): Promise<void>
  /** The loaded plugins' lifecycle records now. */
  records(): ReadonlyArray<{ id: string; state: string; reason?: string; error?: string }>
  /** Hold (or with null, forget) every credential of a plugin in memory (credential-overlay.ts seedPluginCredentials). */
  seed(pluginId: string, credentials: HandedOverCredentials | null): void
  /** Whether the plugin wrote a credential of its own here (plugin-storage.ts pluginWroteSecret). */
  wroteSecret(pluginId: string): Promise<boolean>
  log(level: 'info' | 'warn', msg: string, data?: Record<string, unknown>): void
  /** Whether this build ships a plugin of that id (integration-loader.ts isBuiltinPluginId). */
  builtin?(pluginId: string): Promise<boolean>
  /** Where the plugin's own state goes here (`<this server's data dir>/plugin-data/<id>`). */
  dataDir?(pluginId: string): string
  /** Tests: where the home is found and read. */
  findHome?(walnutId: string): Promise<HandedOverHome>
  readPlugin?(home: string, pluginId: string): Promise<HandedOverPlugin>
  /** How often the home is looked at again (a switch back moves it aside). */
  tickMs?: number
}

export interface HostPluginBackends {
  /** Look at the named list and the home now: load or unload when either changed. */
  look(): Promise<void>
  /** What the leader reads, per named plugin; null when none is named. */
  report(): Record<string, PluginBackendReport> | null
  /** Whether `pluginId` runs here now for the leader (its report says live): the leader door's check. */
  runs(pluginId: string): boolean
  stop(): Promise<void>
}

const NOT_FOUND = 'its code is neither a built-in plugin of this build nor in the handed-over home\'s plugins folder'

/** `<home>/plugins/<id>` when it is a folder with a manifest.json (never a link out of the home), or null. */
async function externalCodeDir(home: string, id: string): Promise<string | null> {
  const dir = path.join(home, 'plugins', id)
  const st = await fs.promises.lstat(dir).catch(() => null)
  if (!st?.isDirectory()) return null
  return (await fs.promises.lstat(path.join(dir, 'manifest.json')).catch(() => null))?.isFile() ? dir : null
}

export function startHostPluginBackends(deps: HostPluginBackendsDeps): HostPluginBackends {
  const findHome = deps.findHome ?? ((id: string) => handedOverHomeOf(id))
  const readPlugin = deps.readPlugin ?? readHandedOverPlugin
  /** The ids and the home the plugins were last loaded for. */
  let lastKey: string | null = null
  let wanted: string[] = []
  let refused: Record<string, string> = {}
  const seeded = new Set<string>()
  const wrote = new Set<string>()
  /** The handed-over home's settings of each loaded plugin, and what it runs with now. */
  const homeConfig = new Map<string, Record<string, unknown>>()
  const runsWith = new Map<string, string>()
  /** When each plugin's backend was loaded here: the leader forwards its tools again after a new load. */
  let loadedAt: string | null = null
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
    homeConfig.clear()
    runsWith.clear()
    loadedAt = null
  }

  /** The leader's settings of each plugin now, by id (null: an older leader that sends none). */
  function leaderSettings(): Record<string, Record<string, unknown>> | null {
    const s = deps.settings?.()
    if (!s || typeof s !== 'object' || Array.isArray(s)) return null
    const out: Record<string, Record<string, unknown>> = {}
    for (const [id, v] of Object.entries(s as Record<string, unknown>)) if (v && typeof v === 'object' && !Array.isArray(v)) out[id] = v as Record<string, unknown>
    return out
  }

  /** What `id` runs with: the leader's settings and the home's credential keys, else the home's settings. */
  function settingsOf(id: string, fromHome: Record<string, unknown>, leader: Record<string, Record<string, unknown>> | null): Record<string, unknown> {
    if (!leader) return fromHome
    const keys = deps.credentialKeys?.(id) ?? []
    const { enabled: _on, ...given } = leader[id] ?? {}
    return deepMerge(withoutConfigKeys(given, keys), onlyConfigKeys(fromHome, keys)) as Record<string, unknown>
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
    deps.protectHome?.(found.home)
    const configs: Record<string, Record<string, unknown>> = {}
    const dirs = new Map<string, string>()
    const ok: string[] = []
    for (const id of ids) {
      const r = await readPlugin(found.home, id)
      if ('why' in r) { refused[id] = r.why; continue }
      if (deps.dataDir) {
        try {
          const carried = await carryPluginData(found.home, id, deps.dataDir(id))
          deps.log('info', 'plugin backends: its state', { pluginId: id, ...carried })
        } catch (err) {
          // It starts with no state of its own here rather than not at all.
          deps.log('warn', 'plugin backends: its state was not carried', { pluginId: id, error: err instanceof Error ? err.message : String(err) })
        }
      }
      // A plugin the person installed runs from its folder in the handed-over home, read in place.
      if (deps.builtin && !(await deps.builtin(id).catch(() => false))) {
        const dir = await externalCodeDir(found.home, id)
        if (dir) dirs.set(id, dir)
      }
      homeConfig.set(id, r.config)
      configs[id] = settingsOf(id, r.config, leaderSettings())
      runsWith.set(id, JSON.stringify(configs[id]))
      deps.seed(id, { secrets: r.secrets, files: r.files, coreConfig: r.coreConfig })
      seeded.add(id)
      ok.push(id)
    }
    if (ok.length > 0) {
      loaded = true
      try {
        await deps.load({ configs, only: new Set(ok), ...(dirs.size ? { dirs } : {}) })
        loadedAt = new Date().toISOString()
      } catch (err) {
        for (const id of ok) refused[id] = `its backend did not load (${err instanceof Error ? err.message : String(err)})`
      }
      const known = new Set(deps.records().map((r) => r.id))
      for (const id of ok) if (!known.has(id) && !refused[id]) refused[id] = NOT_FOUND
    }
    deps.log('info', 'plugin backends: loaded', { ids, refused })
  }

  async function lookOnce(): Promise<void> {
    const named = deps.named()
    const ids = backendIdList(Array.isArray(named) ? named : [])
    const found: HandedOverHome = ids.length ? await findHome(deps.walnutId) : { why: 'none is named' }
    const key = JSON.stringify({ ids, home: 'home' in found ? found.home : null })
    if (key !== lastKey) {
      lastKey = key
      await apply(ids, found)
    } else {
      // The same plugins and home: a settings change on the leader reaches the loaded ones live.
      const leader = leaderSettings()
      for (const [id, fromHome] of homeConfig) {
        if (refused[id]) continue
        const next = settingsOf(id, fromHome, leader)
        const text = JSON.stringify(next)
        if (runsWith.get(id) === text) continue
        runsWith.set(id, text)
        try { deps.applySettings?.(id, next) } catch (err) { deps.log('warn', 'plugin backends: new settings not applied', { pluginId: id, error: String(err) }) }
      }
    }
    // Any state: a credential written here stays in the report (the leader keeps it for good).
    for (const id of wanted) {
      if (wrote.has(id)) continue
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

  function report(): Record<string, PluginBackendReport> | null {
      if (wanted.length === 0) return null
      const records = new Map(deps.records().map((r) => [r.id, r]))
      const out: Record<string, PluginBackendReport> = {}
      for (const id of wanted) {
        const why = refused[id]
        const r = records.get(id)
        const secret = wrote.has(id) ? { wroteSecret: true as const } : {}
        if (!why && r?.state === 'active') out[id] = { state: 'live', ...secret, ...(loadedAt ? { loadedAt } : {}) }
        else out[id] = { state: 'not-loaded', why: why ?? r?.error ?? r?.reason ?? `its backend is ${r?.state ?? 'loading'}`, ...secret }
      }
      return out
  }

  return {
    look,
    report,
    runs: (pluginId) => report()?.[pluginId]?.state === 'live',
    async stop() {
      stopped = true
      clearInterval(timer)
      await busy?.catch(() => {})
      await unloadAll()
    },
  }
}
