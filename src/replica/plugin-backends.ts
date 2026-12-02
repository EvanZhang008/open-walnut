/**
 * A host replica's plugin backends (capabilities/plugin-backends.ts): the plugins its leader placed
 * on this machine. The leader names them in this server's spec, read live from the follower view:
 *   - `settings.pluginBackends`: on the machine that led before the switch (`home` mode). This module
 *     loads exactly those, with the credentials read from this machine's handed-over home
 *     (handed-over-plugin-read.ts, plain reads, nothing copied out of it but into memory);
 *   - `settings.pluginBackendsOwn`: on any other machine (`own` mode). No handed-over home is read and
 *     nothing is seeded: the plugin signs in on this machine, with the leader's non-secret settings and
 *     this machine's own secret store and sign-in files in this server's own data dir, which start
 *     empty. Whatever it stores there stays there; the leader never has it, and moving the plugin
 *     back runs it with the leader's own sign-in. A plugin the person installed runs from this
 *     server's own `plugins/<id>` folder (its code is not a credential, and is not read from anywhere else).
 * Each plugin's report (`pluginBackends`) says whether it runs, and `applied` lists what the last
 * apply named, so the leader can tell when a plugin it moved away has stopped here; a plugin the lease holds stopped
 * while the spec still names it is listed too, since the leader's yes may start it again (review round 1, finding 4).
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
import { WALNUT_HOME } from '../constants.js'
import { BACKEND_STEP_MS, LEASE_CHECK_TICK_MS } from '../lib/plugin-backend-names.js'
import { createPluginLease } from './plugin-lease.js'
import { withDeadline } from '../lib/with-deadline.js'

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
  /** The spec's `settings.pluginBackendsOwn`: plugins that run here with this machine's own sign-in. */
  ownNamed?(): unknown
  /** The spec's `settings.pluginBackendsLeased`: the plugins that stop here by themselves at the lease (the leader's handover never overlaps for them), built in or not. */
  leased?(): unknown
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
  /** Where an installed plugin's code is on this machine, for a plugin that runs with its own sign-in (`<data dir>/plugins/<id>`). */
  ownCodeDir?(pluginId: string): Promise<string | null>
  /** This server's own data dir (tests name another). */
  ownHome?(): string
  /**
   * Whether the LEADER was heard lately (replica/leader-lease.ts: the daemon's view of its tunnel to the
   * leader, never this server's link to its own daemon). A plugin the person installed is stopped here by
   * itself once the leader has not been heard for the lease (plugin-backend-names.ts INSTALLED_PLUGIN_LEASE_MS):
   * the leader runs it elsewhere after that, and a machine that comes back starts it again only on the leader's word
   * (plugin-lease.ts). Absent: always heard.
   */
  linked?(): boolean
  /**
   * The wall time (ms) the leader last spoke (replica/leader-lease.ts heardAt). While it is heard, the lease counts from
   * that time, not from the look: the daemon calls a silent tunnel connected for the whole quiet window. Absent: the look's time.
   */
  heardAt?(): number | null
  /**
   * Whether the leader places `pluginId` on this machine now (its placement ask, backend-leader-client.ts askLeaderPlaces):
   * true or false, null from a leader that has no such ask (an older build); throws when the leader does not answer. A
   * plugin the lease stopped starts again only on a yes asked after the leader was heard again, never from the spec the
   * daemon kept from before the cut (the leader may run it itself since), and never on a timer.
   */
  askPlaced?(pluginId: string): Promise<boolean | null>
  /**
   * How many views of the leader's state this machine took while the leader was heard, ever. With a leader that cannot be
   * asked (no `askPlaced`, or one that says it has no such ask): a plugin the lease stopped starts again from a view taken
   * after the leader was heard again, RELINK_SETTLE_MS after the first. Absent: any look with the leader heard counts.
   */
  viewSeq?(): number
  /** Monotonic and wall clocks in ms (tests name their own). */
  clock?(): number
  wall?(): number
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
  /** The plugins the last apply named (both lists), once it finished; null before the first apply. */
  applied(): string[] | null
  stop(): Promise<void>
}

/** The start of the reason a load that threw reports (it is blocked: it will not load by itself). */
const LOAD_FAILED = 'its backend did not load'
const OWN_CODE_MISSING = 'its code is not installed on this machine'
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
  /** The ones of `wanted` that sign in on this machine alone (`own` mode). */
  let ownWanted = new Set<string>()
  /** What the last finished apply named (both lists); null before the first. */
  let appliedList: string[] | null = null
  /** What the spec named at the last look that the lease holds stopped: named still, so not a stop the leader may count. */
  let heldNamed: string[] = []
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
  /** The plugins the person installed that the last apply loaded (their code was in a folder): the lease stops these. */
  let installedIds = new Set<string>()
  const lease = createPluginLease({
    linked: deps.linked, heardAt: deps.heardAt, askPlaced: deps.askPlaced, viewSeq: deps.viewSeq, log: deps.log, look: () => { void look() },
    clock: deps.clock ?? (() => performance.now()), wall: deps.wall ?? (() => Date.now()),
  })

  /**
   * Unload every plugin this module loaded; false when that failed or took too long (BACKEND_STEP_MS): then
   * they may still run, so nothing here says they stopped (the applied list keeps naming them) and the next
   * look tries again.
   */
  async function unloadAll(): Promise<boolean> {
    if (loaded) {
      try {
        await withDeadline(deps.unload(), BACKEND_STEP_MS, () => { throw new Error(`it did not finish in ${BACKEND_STEP_MS / 1000} s`) })
        loaded = false
      } catch (err) {
        deps.log('warn', 'plugin backends: unloading failed; they may still run, so it is tried again', { error: String(err) })
        return false
      }
    }
    for (const id of seeded) deps.seed(id, null)
    seeded.clear()
    wrote.clear()
    homeConfig.clear()
    runsWith.clear()
    loadedAt = null
    ownWanted = new Set()
    return true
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

  async function apply(ids: string[], own: string[], found: HandedOverHome): Promise<void> {
    if (!await unloadAll()) { lastKey = null; return }
    wanted = [...ids, ...own]
    ownWanted = new Set(own)
    refused = {}
    const configs: Record<string, Record<string, unknown>> = {}
    const dirs = new Map<string, string>()
    installedIds = new Set()
    const ok: string[] = []
    if (ids.length > 0 && 'why' in found) {
      for (const id of ids) refused[id] = found.why
      deps.log('info', 'plugin backends: none runs here from a handed-over home', { ids, why: found.why })
    } else if (ids.length > 0 && 'home' in found) {
      deps.protectHome?.(found.home)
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
    }
    // Plugins that sign in on this machine: no home is read and nothing is seeded, so each credential
    // reader finds only this server's own files, which start empty.
    for (const id of own) {
      if (deps.builtin && !(await deps.builtin(id).catch(() => false))) {
        const dir = await (deps.ownCodeDir ?? ((pid: string) => externalCodeDir(ownHome(), pid)))(id).catch(() => null)
        if (!dir) { refused[id] = OWN_CODE_MISSING; continue }
        dirs.set(id, dir)
      }
      configs[id] = ownSettingsOf(id)
      runsWith.set(id, JSON.stringify(configs[id]))
      ok.push(id)
    }
    installedIds = new Set(dirs.keys())
    if (ok.length > 0) {
      loaded = true
      const loading = deps.load({ configs, only: new Set(ok), ...(dirs.size ? { dirs } : {}) })
      let gaveUp = false
      try {
        await withDeadline(loading, BACKEND_STEP_MS, () => { gaveUp = true; throw new Error(`it did not finish in ${BACKEND_STEP_MS / 1000} s`) })
        loadedAt = new Date().toISOString()
      } catch (err) {
        for (const id of ok) refused[id] = `${LOAD_FAILED} (${err instanceof Error ? err.message : String(err)})`
      }
      // A load given up keeps going. Finishing later it would leave plugins running that the report says do not run
      // (and the leader runs them too): so when it ends, it is unloaded at once (review round 3, N7).
      if (gaveUp) void loading.then(() => lateLoadEnded(), () => {})
      const known = new Set(deps.records().map((r) => r.id))
      for (const id of ok) if (!known.has(id) && !refused[id]) refused[id] = NOT_FOUND
    }
    appliedList = [...wanted].sort()
    deps.log('info', 'plugin backends: loaded', { ids, own, refused })
  }

  /**
   * A load that was given up has ended: the plugins are running now, though the report says they do not (and the leader
   * runs them too). Unload them at this moment, never at the next look. While an apply is in progress it unloads first
   * by itself (its unload queues behind this load, its load after it), so nothing is done here then. What is wanted
   * is loaded again by the next look.
   */
  function lateLoadEnded(): void {
    loaded = true
    lastKey = null
    if (busy && !stopped) return
    deps.log('warn', 'plugin backends: a load given up has finished: unloading it at once', {})
    void unloadAll().then((ok) => { if (!ok && !stopped) deps.log('warn', 'plugin backends: a late load could not be unloaded', {}) })
  }

  /** What a plugin that signs in here runs with: the leader's settings only (none from an older leader: none). */
  function ownSettingsOf(id: string): Record<string, unknown> {
    const { enabled: _on, ...given } = leaderSettings()?.[id] ?? {}
    return withoutConfigKeys(given, deps.credentialKeys?.(id) ?? [])
  }

  /** This server's own data dir (where its own `plugins/<id>` folders are). */
  function ownHome(): string {
    return deps.ownHome?.() ?? WALNUT_HOME
  }

  async function lookOnce(): Promise<void> {
    const namedList = deps.named()
    const ownNamed = deps.ownNamed?.()
    // Out of the leader's reach for the lease: what the person installed, and what the spec names leased, stops here (the
    // leader runs it elsewhere); heard again, only the leader's word starts one again (plugin-lease.ts).
    const named = new Set([...backendIdList(Array.isArray(namedList) ? namedList : []), ...backendIdList(Array.isArray(ownNamed) ? ownNamed : [])])
    await lease.check({
      named,
      // Before the first apply (a start while the leader is away) nothing is known loaded: a named plugin that is not built in is one the person installed.
      stops: async () => {
        const leasedNamed = deps.leased?.()
        const out = new Set([...installedIds, ...(Array.isArray(leasedNamed) ? backendIdList(leasedNamed) : [])])
        if (deps.builtin) for (const id of named) if (!(await deps.builtin(id).catch(() => false))) out.add(id)
        return out
      },
    })
    const keep = (id: string) => lease.allows(id)
    heldNamed = [...named].filter((id) => !keep(id))
    // A plugin named in both lists signs in here on its own: the home is never read for it (the safer one).
    const own = backendIdList(Array.isArray(ownNamed) ? ownNamed : []).filter(keep)
    const ids = backendIdList(Array.isArray(namedList) ? namedList : []).filter((id) => !own.includes(id)).filter(keep)
    const found: HandedOverHome = ids.length ? await findHome(deps.walnutId) : { why: 'none is named' }
    const key = JSON.stringify({ ids, own, home: 'home' in found ? found.home : null })
    if (key !== lastKey) {
      lastKey = key
      await apply(ids, own, found)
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
      for (const id of ownWanted) {
        if (refused[id]) continue
        const next = ownSettingsOf(id)
        const text = JSON.stringify(next)
        if (runsWith.get(id) === text) continue
        runsWith.set(id, text)
        try { deps.applySettings?.(id, next) } catch (err) { deps.log('warn', 'plugin backends: new settings not applied', { pluginId: id, error: String(err) }) }
      }
    }
    // Any state: a credential written here stays in the report (the leader keeps it for good). A plugin
    // that signs in here has no older copy anywhere, so nothing it writes makes the leader's the older one.
    for (const id of wanted) {
      if (ownWanted.has(id) || wrote.has(id)) continue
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

  const timer = setInterval(() => { void look() }, deps.tickMs ?? LEASE_CHECK_TICK_MS)
  timer.unref?.()

  function report(): Record<string, PluginBackendReport> | null {
      if (wanted.length === 0) return null
      const records = new Map(deps.records().map((r) => [r.id, r]))
      const out: Record<string, PluginBackendReport> = {}
      for (const id of wanted) {
        const why = refused[id]
        const r = records.get(id)
        const secret = wrote.has(id) ? { wroteSecret: true as const } : {}
        const mode = ownWanted.has(id) ? { own: true as const } : {}
        if (!why && r?.state === 'active') out[id] = { state: 'live', ...mode, ...secret, ...(loadedAt ? { loadedAt } : {}) }
        else {
          // Blocked: it will not load by itself (its code is not here, it did not load, it failed); a handed-over home that has not arrived yet passes by itself, so it is not.
          const blocked = why === OWN_CODE_MISSING || !!why?.startsWith(LOAD_FAILED) || !!r?.error || r?.state === 'failed' || r?.state === 'quarantined'
          out[id] = { state: 'not-loaded', why: why ?? r?.error ?? r?.reason ?? `its backend is ${r?.state ?? 'loading'}`, ...(blocked ? { blocked: true as const } : {}), ...mode, ...secret }
        }
      }
      return out
  }

  return {
    look,
    report,
    runs: (pluginId) => report()?.[pluginId]?.state === 'live',
    applied: () => (appliedList ? [...new Set([...appliedList, ...heldNamed])].sort() : null),
    async stop() {
      stopped = true
      lease.stop()
      clearInterval(timer)
      await busy?.catch(() => {})
      await unloadAll()
    },
  }
}
