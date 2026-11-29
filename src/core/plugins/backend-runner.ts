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
 * slow clock look again; a look that changes nothing does nothing.
 */
import { experimentalEnabled, type ExperimentalFlags } from '../experimental.js'
import { formerLeaderHost } from './plugins-on-hosts.js'
import { backendsPlacedOn, leaderRunsBackend, type BackendHostView } from './backend-placement.js'

/** The parts of the config the placement reads. */
export interface BackendPlacementConfig {
  experimental?: ExperimentalFlags
  plugin_jobs?: Record<string, { run_on?: unknown } | undefined>
}

export function backendExperimentOn(config: BackendPlacementConfig): boolean {
  return experimentalEnabled(config.experimental, 'plugin_backend_on_host')
}

/**
 * Every placed plugin and the host it is placed on (only the machine that led before can be one).
 * Empty with the experiment off: then nothing is read from disk.
 */
export function placedBackends(config: BackendPlacementConfig, o: { builtin: (pluginId: string) => boolean; formerLeader?: () => string | null }): Map<string, string> {
  if (!backendExperimentOn(config)) return new Map()
  const former = (o.formerLeader ?? (() => formerLeaderHost()))()
  if (!former) return new Map()
  const ids = backendsPlacedOn(former, { experimentOn: true, formerLeader: former, runOn: config.plugin_jobs, builtin: o.builtin })
  return new Map(ids.map((id) => [id, former]))
}

/** The built-in plugins `hostKey`'s replica is told to run (its spec's settings.pluginBackends); [] for none. */
export async function pluginBackendsForHost(hostKey: string, config: BackendPlacementConfig): Promise<string[]> {
  if (!backendExperimentOn(config)) return []
  const [{ registry }, { pluginIsBuiltin }] = await Promise.all([import('../integration-registry.js'), import('../integration-loader.js')])
  const placed = placedBackends(config, { builtin: (id) => pluginIsBuiltin(registry, id) === true })
  return [...placed].filter(([, host]) => host === hostKey).map(([id]) => id).sort()
}

export interface LeaderBackendRunnerDeps {
  /** Every placed plugin and its host, now. */
  placed(): Promise<Map<string, string>>
  /** That host's view as the host-server manager keeps it (its last fresh report). */
  view(hostKey: string): BackendHostView | undefined
  /** Load the plugin again by where it runs now (integration-loader.ts settlePluginBackend). */
  settle(pluginId: string): Promise<void>
  log(level: 'info' | 'warn', msg: string, data?: Record<string, unknown>): void
}

export interface LeaderBackendRunner {
  /** Why `pluginId`'s backend runs on another machine now, or null: the loader's question. */
  elsewhere(pluginId: string): string | null
  /** Look again now (serialized: a look while one runs makes it run once more). */
  look(): Promise<void>
}

export function createLeaderBackendRunner(deps: LeaderBackendRunnerDeps): LeaderBackendRunner {
  const away = new Map<string, string>()
  let busy: Promise<void> | null = null
  let again = false

  async function lookOnce(): Promise<void> {
    const placed = await deps.placed()
    const changed: Array<{ id: string; was: string | undefined }> = []
    for (const id of new Set([...placed.keys(), ...away.keys()])) {
      const host = placed.get(id) ?? null
      const d = leaderRunsBackend(id, host, host ? deps.view(host) : undefined)
      const was = away.get(id)
      if (!d.runs && was === undefined) { away.set(id, d.why); changed.push({ id, was }) }
      else if (d.runs && was !== undefined) { away.delete(id); changed.push({ id, was }) }
    }
    for (const { id, was } of changed) {
      const nowAway = away.has(id)
      deps.log('info', nowAway ? 'plugin backend: runs on another machine now, held here' : 'plugin backend: runs here again', { pluginId: id, host: placed.get(id) ?? null })
      try {
        await deps.settle(id)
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

  return { elsewhere: (id) => away.get(id) ?? null, look }
}

/**
 * The leader's runner, wired: the placement from the config (read again on every config change and
 * every minute), each host's view from the host-server manager, and the loader's question
 * (backend-elsewhere.ts). `settle` is the server's own lane around the loader's
 * settlePluginBackend (its sync polling stops and starts around it). Returns the stop.
 */
export async function startLeaderBackendRunner(o: { settle(pluginId: string): Promise<void>; log: LeaderBackendRunnerDeps['log'] }): Promise<() => void> {
  const [{ registry }, { pluginIsBuiltin }, { getConfig }, hosts, { bus, EventNames }, { setPluginBackendElsewhere }] = await Promise.all([
    import('../integration-registry.js'), import('../integration-loader.js'), import('../config-manager.js'),
    import('../host-server/index.js'), import('../event-bus.js'), import('./backend-elsewhere.js'),
  ])
  let placed: Promise<Map<string, string>> | null = null
  const runner = createLeaderBackendRunner({
    placed: () => (placed ??= getConfig().then((c) => placedBackends(c, { builtin: (id) => pluginIsBuiltin(registry, id) === true }))
      .catch((err) => { placed = null; throw err })),
    view: (hostKey) => hosts.peekHostServerViews().find((v) => v.hostKey === hostKey),
    settle: o.settle,
    log: o.log,
  })
  setPluginBackendElsewhere(runner.elsewhere)
  const fresh = () => { placed = null; void runner.look() }
  const offView = hosts.onHostServerView(() => { void runner.look() })
  const name = 'plugin-backend-runner'
  bus.subscribe(name, fresh, { global: true, interest: [EventNames.CONFIG_CHANGED] })
  const timer = setInterval(fresh, 60_000)
  timer.unref?.()
  void runner.look()
  return () => {
    offView()
    bus.unsubscribe(name)
    clearInterval(timer)
    setPluginBackendElsewhere(null)
  }
}
