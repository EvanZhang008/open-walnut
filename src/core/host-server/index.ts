/**
 * The one host-server manager of this (primary) server, wired to the real
 * config, daemon connections, tunnel port and copy targets (manager.ts says
 * what it does). A replica runs none.
 */

import path from 'node:path'
import { IS_DEMO, WALNUT_HOME } from '../../constants.js'
import type { FollowerFact } from '../../providers/one-service-mode.js'
import { log } from '../../logging/index.js'
import { isFollower } from '../server-role.js'
import type { CloudReplicaReply } from '../cloud-ingest.js'
import { HOST_SERVERS_FILE } from './own-follower-dirs.js'
import { createHostServerManager, type HostServerHost, type HostServerManager, type HostServerSettings, type HostServerView } from './manager.js'
import { createHostFileSource, type HostFileSource } from './host-file.js'
import { resolveDaemonSourceVersion } from '../../providers/daemon-version-resolve.js'
import { DEFAULT_UPDATE_MAX_BEHIND_MS, DEFAULT_UPDATE_QUIET_MS, minutesFromEnv } from './update-hold.js'
import { getExposeProvider, onExposeProvidersChanged, type CommandProviderConfig } from '../expose/registry.js'
import { exposePlacement, machineKeyOf, tunnelKey, type PlacementHost } from '../expose/placement.js'
import { daemonTwinsReadAgainWithin, daemonTwinsReadyWithin, onDaemonTwinsChange } from '../hosts/daemon-twins.js'
import { COMMAND_PROVIDER_ID, type ExposeProviderDefinition } from '../expose/types.js'
import { followerOnByDefault } from './follower-default.js'
import { hostsForTunnel, newHostUnsaid, offByRule } from '../hosts/new-host-keep.js'
import type { Config } from '../types.js'
import { onPluginsKeepingTasksChanged } from '../plugins/plugin-task-visibility.js'

let manager: HostServerManager | null = null
let unsubscribe: (() => void) | null = null
let fileSource: HostFileSource | null = null

/** How long a burst of view changes waits before the tunnel handover looks again. */
const TUNNEL_RECHECK_MS = 500
/** A burst of plugin loads changes the set of plugins that keep their tasks once per this wait. */
export const KEEPING_RECONCILE_MS = 2_000
/** And never later than this after the first change, however long the burst goes on. */
export const KEEPING_RECONCILE_MAX_MS = 10_000

/**
 * `fn` once a burst of kicks settles (`waitMs` with no new kick), and at the latest `maxWaitMs`
 * after the burst's first kick, so kicks that never stop cannot hold it back forever.
 */
export function settledCall(fn: () => void, waitMs: number, maxWaitMs: number): { kick(): void; cancel(): void } {
  let timer: ReturnType<typeof setTimeout> | null = null
  let firstAt = 0
  const cancel = () => { if (timer) clearTimeout(timer); timer = null; firstAt = 0 }
  return {
    kick() {
      const now = Date.now()
      if (!timer) firstAt = now
      else clearTimeout(timer)
      timer = setTimeout(() => { cancel(); fn() }, Math.max(0, Math.min(waitMs, firstAt + maxWaitMs - now)))
      timer.unref?.()
    },
    cancel,
  }
}
/** Per host, the tunnel its server last reported, as the handover reads it. */
const tunnelSeen = new Map<string, string>()
let tunnelRecheck: ReturnType<typeof setTimeout> | null = null

/**
 * A host's view changed: when the tunnel its server reports did (its state, address, which
 * one, since when), this computer's tunnel runtime looks at the handover again
 * (web/expose-runtime.ts). Debounced, and the runtime's look changes no view: no loop.
 */
export function noteHostViewForTunnel(view: Pick<HostServerView, 'hostKey' | 'phase' | 'server'>): void {
  const e = view.phase === 'running' ? view.server?.expose : undefined
  const seen = e ? [e.provider, e.state, e.url ?? '', e.tunnelKey ?? '', e.since].join('|') : ''
  if ((tunnelSeen.get(view.hostKey) ?? '') === seen) return
  tunnelSeen.set(view.hostKey, seen)
  if (tunnelRecheck) return
  tunnelRecheck = setTimeout(() => {
    tunnelRecheck = null
    void import('../../web/expose-runtime.js')
      .then(({ getExposeRuntime }) => getExposeRuntime()?.reconcile())
      .catch((err) => log.web.warn('expose: the handover check failed', { error: err instanceof Error ? err.message : String(err) }))
  }, TUNNEL_RECHECK_MS)
  tunnelRecheck.unref?.()
}

/**
 * The settings of one host's server, defaults filled in. `onByDefault` (follower-default.ts
 * followerOnByDefault): what a switch the person never set reads as.
 */
export function hostServerSettingsFrom(raw: unknown, program?: unknown, onByDefault = false): HostServerSettings {
  // `node` and `build_env` of older configs are not read: the host runs the compiled walnut file.
  const s = (raw && typeof raw === 'object' ? raw : {}) as {
    enabled?: unknown
    expose?: { enabled?: unknown; provider?: unknown; options?: unknown }
    copies?: unknown
    ask_bypass?: unknown
  }
  const copies: Record<string, boolean> = {}
  for (const [k, v] of Object.entries(s.copies && typeof s.copies === 'object' ? s.copies : {})) {
    if (typeof v === 'boolean') copies[k] = v
  }
  const options: Record<string, string> = {}
  for (const [k, v] of Object.entries(s.expose?.options && typeof s.expose.options === 'object' ? s.expose.options : {})) {
    if (typeof v === 'string') options[k] = v
  }
  // Only a switch the person never set follows the default; a stored false stays off.
  const byDefault = typeof s.enabled !== 'boolean' && onByDefault
  return {
    enabled: s.enabled === true || byDefault,
    ...(byDefault ? { byDefault: true } : {}),
    ...(s.enabled === false && onByDefault ? { turnedOff: true } : {}),
    expose: {
      enabled: s.expose?.enabled === true,
      provider: typeof s.expose?.provider === 'string' && s.expose.provider ? s.expose.provider : null,
      options,
    },
    // The host's program: 'host-server' keeps the plain host server (the D13 rollback); unset runs the replica where the daemon can.
    ...(program === 'replica' || program === 'host-server' ? { program } : {}),
    // The host's choice of copied kinds (replication/kinds/copy-kind.ts fills the defaults).
    ...(Object.keys(copies).length > 0 ? { copies } : {}),
    // A new ask away may start in bypassPermissions there (WP12; off unless set).
    ...(s.ask_bypass === true ? { askBypass: true } : {}),
  }
}

/** The fields of config.yaml the tunnel placement reads. */
interface TunnelConfig {
  expose?: { enabled?: boolean; provider?: string; options?: Record<string, string>; run_on?: string; command?: CommandProviderConfig }
  hosts?: Record<string, PlacementHost>
  /** The host-network switch: which alias of a machine carries it (expose/placement.ts machineKeyOf). */
  net?: unknown
  /** What says which row is this machine (hosts/this-machine-row.ts): the tunnel is never placed on it. */
  experimental?: Config['experimental']
  leader_switch?: unknown
  hosts_found?: Config['hosts_found']
}

/**
 * Whether `hostKey` may carry this Walnut's tunnel while its provider is not registered (so
 * its always-on pattern is unknown): the host it was placed on, or with no place picked, any
 * host it could be (not hidden, its server not turned off by hand). The built-in command
 * provider always runs here.
 */
function mayCarryUnknownTunnel(hostKey: string, e: NonNullable<TunnelConfig['expose']>, hosts: TunnelConfig['hosts'], net: unknown): boolean {
  if (e.provider === COMMAND_PROVIDER_ID) return false
  const chosen = typeof e.run_on === 'string' ? e.run_on.trim() : ''
  const machineOf = machineKeyOf(hosts, net)
  if (chosen) return machineOf(chosen) === hostKey
  // Another name of a machine carries nothing itself: the machine's own name does.
  if (machineOf(hostKey) !== hostKey) return false
  const host = hosts && Object.hasOwn(hosts, hostKey) ? hosts[hostKey] : undefined
  return !!host && !host.cloud_box && host.enabled !== false && host.server?.enabled !== false
}

/**
 * One host's server settings with this Walnut's tunnel placed (expose/placement.ts):
 * the host that carries it runs a server (whatever its own switch says) and that
 * tunnel, with this computer's provider and options. Any other host's own tunnel
 * that would hold the same address is held back, wherever this one runs: the
 * service gives a name to whoever connected last, so the two would take it from
 * each other.
 */
export function withThisWalnutTunnel(
  hostKey: string,
  settings: HostServerSettings,
  config: TunnelConfig,
  lookup: (id: string, command?: CommandProviderConfig) => ExposeProviderDefinition | null = getExposeProvider,
): HostServerSettings {
  const e = config.expose
  if (e?.enabled !== true || !e.provider) return settings
  const def = lookup(e.provider, e.command)
  if (!def) {
    // Not registered now (a plugin still loading, or one that failed): where it runs is not
    // known, so a host that may carry it is left as it was, its tunnel with it.
    return mayCarryUnknownTunnel(hostKey, e, hostsForTunnel(config), config.net) ? { ...settings, keepAsConfigured: `the tunnel provider "${e.provider}" is not registered` } : settings
  }
  const placed = exposePlacement(e.run_on, def, hostsForTunnel(config), config.net)
  if (placed.where === 'host' && placed.hostKey === hostKey) {
    // The tunnel puts it there, not the default: no gate keeps it off (manager.ts firstOnByDefault).
    const { byDefault: _byDefault, ...own } = settings
    return { ...own, enabled: true, carriesTunnel: true, expose: { enabled: true, provider: e.provider, options: { ...(e.options ?? {}) } } }
  }
  // Wherever this Walnut's tunnel runs (here, or on another host), this host's own must not take its address.
  const own = settings.expose
  if (settings.enabled && own.enabled && own.provider === def.id && tunnelKey(def, own.options) === tunnelKey(def, e.options ?? {})) {
    return { ...settings, expose: { ...own, enabled: false, blocked: 'It would use the same address as this computer\'s tunnel; give it another name.' } }
  }
  return settings
}

/**
 * One host's server settings as the manager reads them from `config` (its own switch or the default, and this
 * Walnut's tunnel placed), the plugin backends aside; null: no such row. A leader switch's preflight reads the old
 * machine's row the same way (leader/switch/old-machine-service.ts).
 */
export function hostServerSettingsOf(
  hostKey: string,
  config: Pick<Config, 'hosts' | 'hosts_found' | 'expose' | 'net' | 'experimental' | 'leader_switch'>,
  lookup: (id: string, command?: CommandProviderConfig) => ExposeProviderDefinition | null = getExposeProvider,
): HostServerSettings | null {
  const host = config.hosts && Object.hasOwn(config.hosts, hostKey) ? config.hosts[hostKey] : undefined
  if (!host) return null
  return withThisWalnutTunnel(hostKey, hostServerSettingsFrom(host.server, host.server_program, followerOnByDefault(host, newHostUnsaid(config, hostKey, 'server') === false)), config, lookup)
}

/**
 * Whether this host is dialled for its server: the person's own switch turned on, or this
 * computer's tunnel placed there. The server starts only on a connect to the host, so such a
 * host is dialled at startup even when it is known only from ~/.ssh/config (hosts/host-warmup.ts
 * `standing`). A follower that is on only by default (follower-default.ts) dials nothing: it
 * starts on the connect the host gets anyway.
 */
export function hostRunsServer(
  hostKey: string,
  config: TunnelConfig,
  lookup: (id: string, command?: CommandProviderConfig) => ExposeProviderDefinition | null = getExposeProvider,
): boolean {
  const host = config.hosts && Object.hasOwn(config.hosts, hostKey) ? config.hosts[hostKey] : undefined
  if (!host || host.enabled === false) return false
  return withThisWalnutTunnel(hostKey, hostServerSettingsFrom(host.server), config, lookup).enabled === true
}

/**
 * The one source of this server's walnut file for a host's target (host-file.ts):
 * the host servers, the session daemon a compiled Mac deploys to a host
 * (providers/daemon-connection.ts), and the companion share its cache and batching.
 */
export function sharedHostFileSource(): HostFileSource {
  return (fileSource ??= createHostFileSource({
    cacheDir: path.join(WALNUT_HOME, 'cache', 'host-server'),
    // The daemon a host gets must be the one this server expects of it, or the host refuses the upload.
    daemonVersion: () => resolveDaemonSourceVersion(),
  }))
}

/**
 * Tests only: a local tree run on the host in place of an installed build (WALNUT_HOST_SERVER_APP_DIR), and with it the
 * program that runs it there (WALNUT_HOST_SERVER_APP_COMMAND: this process's own bun when the host is this computer; a
 * host that is another computer names its own bun, an absolute path there).
 */
export function hostServerAppFromEnv(env: NodeJS.ProcessEnv): { appDir?: string; appCommand?: string } {
  const appDir = env.WALNUT_HOST_SERVER_APP_DIR?.trim()
  if (!appDir) return {}
  const appCommand = env.WALNUT_HOST_SERVER_APP_COMMAND?.trim()
  return { appDir, ...(appCommand ? { appCommand } : {}) }
}

/** The root of a host's Walnut server install on the host (install.ts HOST_ROOT, or the WALNUT_HOST_SERVER_ROOT knob). */
export function hostServerRootSpec(): string | undefined {
  return process.env.WALNUT_HOST_SERVER_ROOT?.trim() || undefined
}

const viewListeners = new Set<(view: HostServerView) => void>()

/** Every change of a host server's view (its phase, its last report). Returns the stop. */
export function onHostServerView(fn: (view: HostServerView) => void): () => void {
  viewListeners.add(fn)
  return () => { viewListeners.delete(fn) }
}

/** The connected link to `hostKey`'s daemon, through which its server's streams open; null when not connected. */
export function hostServerLink(hostKey: string): HostServerHost | null {
  return manager?.hostLink(hostKey) ?? null
}

export function getHostServerManager(): HostServerManager | null {
  // Only the leader manages hosts' servers: a replica (the companion, a host's own server) never does.
  // The Demo never installs a server on a remote host (demo-remote-host.ts): its host daemon is all it runs there.
  if (isFollower() || IS_DEMO) return null
  if (manager) return manager
  manager = createHostServerManager({
    settingsOf: async (hostKey) => {
      // A host can connect before the plugins load (or while one reloads): a tunnel provider
      // that is seconds away would read as gone, and the host's server would drop the tunnel it
      // carries, then start it again. Its settings wait for the plugin set to settle.
      const { registry } = await import('../integration-registry.js')
      await registry.waitForPlugins(60_000)
      const { getConfig } = await import('../config-manager.js')
      // The tunnel is placed by machine (expose/placement.ts machineKeyOf): the first read of the pairs comes first.
      await daemonTwinsReadyWithin()
      const config = await getConfig({ view: true })
      let settings = hostServerSettingsOf(hostKey, config)
      if (!settings) return null
      // Off only because it reads as a new machine: a host from before that just joined under a new name reads so
      // until the pair is read, and its Walnut would be taken down. The pairs are read again before that is said.
      if (offByRule(config, hostKey)) {
        await daemonTwinsReadAgainWithin()
        settings = hostServerSettingsOf(hostKey, config) ?? settings
      }
      // The built-in plugins whose backend runs there (experiment plugin_backend_on_host): none, no field.
      const runner = await import('../plugins/backend-places.js')
      const { home: backends, own } = await runner.pluginBackendsOnHost(hostKey, config)
      // With the experiment on, a host's replica says which installed plugins' code it holds (a live setting: restarts nothing).
      const asks = (await import('../plugins/backend-places.js')).backendExperimentOn(config) ? { reportInstalledPlugins: true as const } : {}
      if (!backends.length && !own.length) return { ...settings, ...asks }
      // Their settings come from here, with no credential among them (the old home gives those of the
      // machine that led before; any other machine signs in on its own).
      const { credentialConfigKeys } = await import('../plugins/credential-places.js')
      const { installedPluginSettingsSchema, pluginBackendHandoverStrict } = await import('../integration-loader.js')
      const leased = [...backends, ...own].filter((id) => pluginBackendHandoverStrict(registry, id)).sort()
      return {
        ...settings,
        ...asks,
        ...(backends.length ? { pluginBackends: backends } : {}),
        ...(own.length ? { pluginBackendsOwn: own } : {}),
        ...(leased.length ? { pluginBackendsLeased: leased } : {}),
        pluginBackendSettings: runner.pluginBackendSettingsFor([...backends, ...own], config, credentialConfigKeys, (id) => installedPluginSettingsSchema(registry, id)),
      }
    },
    label: async (hostKey) => {
      const [{ getConfig }, { rowLabel }] = await Promise.all([import('../config-manager.js'), import('../hosts/daemon-twins.js')])
      return rowLabel(((await getConfig({ view: true })).hosts ?? {}) as never, hostKey)
    },
    walnutId: async () => (await import('../device-auth.js')).getInstanceId(),
    home: WALNUT_HOME,
    holdTunnelPort: async (holder) => {
      const { getExposeRuntime } = await import('../../web/expose-runtime.js')
      const runtime = getExposeRuntime()
      if (!runtime) throw new Error('this server has no tunnel port (it is still starting)')
      return runtime.holdTunnelPort(holder)
    },
    releaseTunnelPort: async (holder) => {
      const { getExposeRuntime } = await import('../../web/expose-runtime.js')
      await getExposeRuntime()?.releaseTunnelPort(holder)
    },
    hostFile: sharedHostFileSource(),
    stateFile: path.join(WALNUT_HOME, HOST_SERVERS_FILE),
    // Machine-local: local/ is never synced (another machine's counts would restart the hosts' tunnels).
    retryFile: path.join(WALNUT_HOME, 'local', 'host-server-tunnel-retries.json'),
    now: Date.now,
    // The tunnel handover follows what the host's server reports (expose-runtime.ts).
    changed: (view) => {
      noteHostViewForTunnel(view)
      for (const fn of viewListeners) {
        try { fn({ ...view }) } catch (err) { log.session.warn('host server: a view listener failed', { host: view.hostKey, error: err instanceof Error ? err.message : String(err) }) }
      }
    },
    // Stopping: the plugins are disposed before the hosts' links close, and a host must keep its tunnel.
    frozen: async () => (await import('../integration-registry.js')).registry.isClosing(),
    // A newer build waits for a quiet window before it goes to a host that works (update-hold.ts).
    // A newer deploy replaces this process, so the window counts from when it started.
    servingSince: Date.now() - Math.round(process.uptime() * 1000),
    updateQuietMs: minutesFromEnv(process.env.WALNUT_HOST_SERVER_UPDATE_QUIET_MIN, DEFAULT_UPDATE_QUIET_MS),
    updateMaxBehindMs: minutesFromEnv(process.env.WALNUT_HOST_SERVER_UPDATE_MAX_BEHIND_MIN, DEFAULT_UPDATE_MAX_BEHIND_MS),
    copiesNeedNewer: async (hostKey) => (await import('../replication/replica-status.js')).restedAsOlder(`host:${hostKey}`),
    // A row whose daemon names this machine's id is this computer (manager.ts onThisMachine).
    ownMachineId: async () => (await import('../machine-id.js')).readMachineId().catch(() => null),
    ownRows: async () => (await import('../hosts/this-machine-row.js')).ownRowsNow(),
    health: {
      failed: (hostKey, message, retries, unanswered) => {
        void quietly(import('./health-item.js').then((m) => m.noteHostServerFailed(hostKey, message, retries, unanswered)), 'raising the Walnut Health item', hostKey)
      },
      settled: (hostKey) => { void quietly(import('./health-item.js').then((m) => m.noteHostServerSettled(hostKey)), 'recovering the Walnut Health item', hostKey) },
    },
    // Test and safety knobs (docs/plan/walnut-replica-servers-impl.md, WP2): another root
    // on the host, and (tests only) a local tree run in place of an installed build.
    ...(hostServerRootSpec() ? { hostRoot: hostServerRootSpec() } : {}),
    ...hostServerAppFromEnv(process.env),
    registerTarget: (hostKey, post, copies) => {
      // One id for the target and its ready: a ready under another name reaches no target.
      const id = `host:${hostKey}`
      const targets = import('../replication/replica-targets.js')
      let unregister: () => void = () => {}
      void quietly(targets.then(({ registerReplicaTarget }) => {
        unregister = registerReplicaTarget({
          id,
          kind: 'host',
          label: hostKey,
          available: async () => manager?.view(hostKey).phase === 'running',
          ...(copies ? { copies } : {}),
          // Read at each round: a rollback to the host server, or the daemon's fallback, stops the copies.
          program: () => manager?.view(hostKey).program,
          post: async (payload, opts): Promise<CloudReplicaReply> => {
            try {
              const res = await post(payload, opts)
              const json = await res.json().catch(() => null) as Record<string, unknown> | null
              if (res.ok && json) return { ok: true, reply: json }
              if (res.status === 404 || res.status === 405) {
                return { ok: false, outcome: 'unsupported', status: res.status, ...(typeof json?.error === 'string' ? { error: json.error } : {}) }
              }
              return { ok: false, outcome: 'failed', status: res.status, error: typeof json?.error === 'string' ? json.error : undefined, ...(json ? { body: json } : {}) }
            } catch (err) {
              return { ok: false, outcome: 'failed', error: err instanceof Error ? err.message : String(err) }
            }
          },
        })
      }), 'registering the copy target', hostKey)
      return {
        unregister: () => unregister(),
        // Registered first (the same promise, its callbacks in order), so the ready finds it.
        ready: (restarted) => { void quietly(targets.then(({ replicaTargetAvailable }) => replicaTargetAvailable(id, { restarted })), 'marking the copy target ready', hostKey) },
      }
    },
  })
  // A provider that arrives (a plugin loading after the hosts connected) may place the tunnel on a host.
  const offProviders = onExposeProvidersChanged(() => { void quietly(reconcileAllHostServers(), 'reconciling the hosts') })
  // The plugins that keep their tasks ride each follower's spec (manager.ts pluginsKeepTasks): a
  // change sends the new word, once for a burst of plugin loads.
  const keeping = settledCall(() => { void quietly(reconcileAllHostServers(), 'reconciling the hosts') }, KEEPING_RECONCILE_MS, KEEPING_RECONCILE_MAX_MS)
  const offKeeping = onPluginsKeepingTasksChanged(() => keeping.kick())
  // Two aliases found to be one machine (or no longer): the tunnel and each server go by the machine's name.
  // Settled like `keeping`: a pair that splits and joins again in a moment moves nothing.
  const twinsMoved = settledCall(() => { void quietly(reconcileAllHostServers(), 'reconciling the hosts') }, KEEPING_RECONCILE_MS, KEEPING_RECONCILE_MAX_MS)
  const offTwins = onDaemonTwinsChange(() => twinsMoved.kick())
  const name = 'host-server-settings'
  let offBus: (() => void) | null = null
  let stopped = false
  void quietly(import('../event-bus.js').then(({ bus, EventNames }) => {
    if (stopped) return
    bus.subscribe(name, () => { void quietly(reconcileChangedHostServers(), 'reconciling the hosts') }, { global: true, interest: [EventNames.CONFIG_CHANGED] })
    offBus = () => bus.unsubscribe(name)
  }), 'watching the config')
  unsubscribe = () => { stopped = true; offProviders(); offKeeping(); offTwins(); twinsMoved.cancel(); keeping.cancel(); offBus?.() }
  return manager
}

/** A promise nothing awaits: its failure is logged, never an unhandled rejection. */
function quietly(p: Promise<unknown>, what: string, host?: string): Promise<void> {
  return p.then(() => undefined, (err: unknown) => {
    log.session.warn(`host server: ${what} failed`, { ...(host ? { host } : {}), error: err instanceof Error ? err.message : String(err) })
  })
}

/**
 * Every host config.yaml names, and every one the manager has seen: a host
 * turned off, or removed from config.yaml, is torn down if it ran.
 */
export async function reconcileAllHostServers(): Promise<void> {
  const m = getHostServerManager()
  if (!m) return
  const { getConfig } = await import('../config-manager.js')
  await reconcileEach(m, new Set([...Object.keys((await getConfig({ view: true })).hosts ?? {}), ...m.views().map((v) => v.hostKey)]))
}

/** The config the last round after a config write went by. */
let roundConfig: object | null = null

/**
 * After a config write: every host, or only the pods whose own rows changed when nothing else did
 * (pods/config-change.ts): a pod's row says nothing about another host's server.
 */
export async function reconcileChangedHostServers(): Promise<void> {
  const m = getHostServerManager()
  if (!m) return
  const { getConfig } = await import('../config-manager.js')
  const config = await getConfig({ view: true })
  const { podsAloneChanged } = await import('../pods/config-change.js')
  const pods = roundConfig && podsAloneChanged(roundConfig, config)
  roundConfig = config
  // The tunnel picked onto a pod (nobody is offered one): its going moves the tunnel, so every host hears.
  if (!pods || pods.includes(config.expose?.run_on ?? '')) return reconcileAllHostServers()
  await reconcileEach(m, pods)
}

/** Soft: a setup that waits to try again keeps its pace unless this host's own settings changed. */
async function reconcileEach(m: HostServerManager, hosts: Iterable<string>): Promise<void> {
  await Promise.all([...hosts].map((key) => m.reconcile(key, { soft: true }).catch((err) => {
    log.session.warn('host server: reconcile failed', { host: key, error: err instanceof Error ? err.message : String(err) })
  })))
}

/**
 * Build `hostKey`'s settings again and send them if they changed (a soft reconcile, as a config change
 * does): the plugin backend runner asks it when what it places there changes with no config change
 * (plugins/backend-runner.ts respec). Nothing while no manager runs (a replica, a server with no hosts yet).
 */
export function reconcileHostServer(hostKey: string): Promise<void> {
  return manager?.reconcile(hostKey, { soft: true }) ?? Promise.resolve()
}

/**
 * The plugin backends the spec `hostKey`'s daemon last took named, and when (manager.ts `backendsTaken`): a reconcile that
 * resolved does not say a spec reached the host (one not connected, or a setup that failed, resolves too). Null while no
 * manager runs or before any configure there.
 */
export function hostServerBackendsTaken(hostKey: string): { at: number; asOf: number; named: string[] } | null {
  return manager?.backendsTaken(hostKey) ?? null
}

export function hostServerConnected(host: HostServerHost): Promise<void> {
  return getHostServerManager()?.connected(host) ?? Promise.resolve()
}

export function hostServerDisconnected(hostKey: string): void {
  manager?.disconnected(hostKey)
}

export function _resetHostServerManagerForTesting(): void {
  manager?.stop()
  unsubscribe?.()
  manager = null
  unsubscribe = null
  roundConfig = null
  fileSource = null
  tunnelSeen.clear()
  if (tunnelRecheck) clearTimeout(tunnelRecheck)
  tunnelRecheck = null
}

/** This Walnut's follower on a host, as the one Walnut service needs it (manager.ts followerFact); unknown before the manager runs. */
export function hostFollowerFact(hostKey: string): FollowerFact {
  return manager ? manager.followerFact(hostKey) : { kind: 'unknown' }
}

/** The host servers' views without making the manager (GET /api/replicas/status, WP14). */
export function peekHostServerViews(): ReturnType<HostServerManager['views']> {
  return manager ? manager.views() : []
}
