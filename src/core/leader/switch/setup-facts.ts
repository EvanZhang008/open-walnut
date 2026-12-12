/**
 * The production facts of a setup from Settings (setup-run.ts SetupDeps, setup-follow.ts InitDeps and UndoDeps): what this server knows of each host
 * (its machine id, its Walnut service, its HOME, the free space there, whether it dialed this server's door), the
 * companion's witness door, the size of the home, and the writes (config.yaml, the standby runner). Every read that
 * reaches another machine has its own deadline.
 */
import os from 'node:os'
import path from 'node:path'
import { WALNUT_HOME } from '../../../constants.js'
import { withDeadline } from '../../../lib/with-deadline.js'
import { hostWalnutLauncher, type PlaceFacts, type SetupHostFacts, type SetupSections } from './setup-plan.js'
import type { SetupDeps } from './setup-run.js'
import type { InitDeps, SetupFollowState, UndoDeps } from './setup-follow.js'
import { hostServerUnanswered } from '../../host-server/status-unanswered.js'

/** A host's `--version` through its daemon. */
const WALNUT_PROBE_MS = 20_000
/** A live read of a host's HOME when its profile has none. */
const HOME_PROBE_MS = 10_000
/** The home's size is measured again after this long. */
const HOME_SIZE_MS = 10 * 60_000

/** The witness door's path on the companion (witness-wire.ts WITNESS_DOOR_PATH). */
const DOOR_PATH = '/leader-witness'

async function hostFacts(): Promise<SetupHostFacts[]> {
  const [{ getConfig }, { pickableHosts }, { pooledMachineIdOf }, { getHostServerManager }, { readHostProfile }, { dialedHostCall }] = await Promise.all([
    import('../../config-manager.js'), import('../../hosts/joined-twins.js'), import('../../../providers/daemon-connection.js'),
    import('../../host-server/index.js'), import('../../hosts/host-profile.js'), import('../../session-channel/host-door.js'),
  ])
  const config = await getConfig()
  const rows = pickableHosts(config.hosts ?? {}, config.net, config).filter(([, h]) => !(h as { cloud_box?: unknown }).cloud_box)
  const manager = getHostServerManager()
  return Promise.all(rows.map(async ([alias, h]): Promise<SetupHostFacts> => {
    const profile = await readHostProfile(alias).catch(() => null)
    const machine = pooledMachineIdOf(alias) ?? profile?.probed?.machineId ?? profile?.machine?.id ?? null
    const view = manager?.view(alias) ?? null
    const service = !view?.enabled ? 'off' : view.phase === 'running' ? 'running' : hostServerUnanswered(view) ? 'unanswered'
      : view.phase === 'checking' ? 'checking' : 'not-running'
    const label = (h as { label?: string }).label?.trim() || alias
    return { alias, label, machine, service, dialed: !!dialedHostCall(alias) || (!!machine && !!dialedHostCall(machine)) }
  }))
}

/** How long the page waits for the pairing to name the companion's witness (then it is named by its door's host). */
const COMPANION_HOST_MS = 2_000
/** The page asks every few seconds while a setup is open: the pairing is read again after this long. */
const COMPANION_READ_MS = 30_000
let companionSeen: { at: number; facts: PlaceFacts['companion'] } | null = null

async function companionFacts(): Promise<PlaceFacts['companion']> {
  if (companionSeen && Date.now() - companionSeen.at < COMPANION_READ_MS) return companionSeen.facts
  const { cloudSessionEndpoint } = await import('../../cloud-ingest.js')
  let ep: Awaited<ReturnType<typeof cloudSessionEndpoint>>
  try { ep = await cloudSessionEndpoint() } catch (err) {
    // Unread, not "unpaired" (cloud-ingest.ts CompanionPairingUnreadable): said so, and read again on the next ask.
    return { why: `the pairing with the Cloud companion could not be read: ${err instanceof Error ? err.message : String(err)}` }
  }
  const facts: PlaceFacts['companion'] = ep ? { url: `${new URL(ep.url).origin}${DOOR_PATH}` } : { why: 'this computer is not paired with a Cloud companion (Phones & Cloud)' }
  companionSeen = { at: Date.now(), facts }
  return facts
}

/** The host name of the paired Cloud companion's witness door (for the page's witness names), or null when not paired. */
export async function companionDoorHost(): Promise<string | null> {
  const c = await withDeadline(companionFacts().catch(() => null), COMPANION_HOST_MS, () => null)
  try { return c && 'url' in c && c.url ? new URL(c.url).hostname : null } catch { return null }
}

let homeSize: { bytes: number; at: number } | null = null
let measuring: Promise<void> | null = null

/** What a batch takes from the home (the standby scan's own list of files), measured beside the page's answers. */
async function measuredHomeBytes(now: number, waitMs = 5_000): Promise<number | null> {
  if (!homeSize || now - homeSize.at > HOME_SIZE_MS) {
    measuring ??= (async () => {
      try {
        const { scanHome } = await import('../../standby/scan.js')
        const r = await scanHome(WALNUT_HOME)
        let bytes = 0
        for (const e of r.files.values()) bytes += e.st.s
        homeSize = { bytes, at: Date.now() }
      } catch { /* measured again at the next ask */ } finally { measuring = null }
    })()
    // A first answer waits a little for the walk; a long one goes on beside the page.
    if (!homeSize && waitMs > 0) await withDeadline(measuring, waitMs, () => undefined)
  }
  return homeSize?.bytes ?? null
}

async function hostHome(alias: string): Promise<string | null> {
  const { readHostProfile } = await import('../../hosts/host-profile.js')
  const p = await readHostProfile(alias).catch(() => null)
  const home = (p?.probed as { home?: unknown } | undefined)?.home
  if (typeof home === 'string' && home.startsWith('/')) return home
  const { probeHostFacts } = await import('../../transfer/daemon-transfer-client.js')
  const live = await withDeadline(probeHostFacts(alias, { network: false }).catch(() => null), HOME_PROBE_MS, () => null)
  const h = (live as { home?: unknown } | null)?.home
  return typeof h === 'string' && h.startsWith('/') ? h : null
}

function hostFree(alias: string): { freeBytes: number; at: number } | null {
  // fleet-cache.ts is loaded by the fleet's own reads; its entry is what the host last reported.
  const cache = fleetCache
  const e = cache?.fleetCacheEntry(alias)
  const disk = e?.vitals?.value.stats.disk
  return disk && Number.isFinite(disk.freeBytes) ? { freeBytes: disk.freeBytes, at: e!.vitals!.at } : null
}

let fleetCache: typeof import('../../hosts/fleet-cache.js') | null = null

async function hostWalnut(alias: string, argv: string[]): Promise<{ version: string } | { why: string }> {
  const { runScriptOnHost } = await import('../../hosts/host-script.js')
  const r = await withDeadline(
    runScriptOnHost(alias, { script: 'exec "$@"\n', args: argv, timeoutMs: WALNUT_PROBE_MS, maxOutputBytes: 4096 }).catch((err: unknown) => ({ why: err instanceof Error ? err.message : String(err) })),
    WALNUT_PROBE_MS + 5_000, () => ({ why: `no answer within ${WALNUT_PROBE_MS / 1000} s` }),
  )
  if ('why' in r) return r
  if (r.timedOut) return { why: `no answer within ${WALNUT_PROBE_MS / 1000} s` }
  const first = r.stdout.split('\n')[0]?.trim().split(/\s+/)[0] ?? ''
  if (r.code !== 0 || !first) return { why: (r.stderr.trim().split('\n').pop() || `it ended with code ${r.code}`).slice(0, 300) }
  return { version: first }
}

function selfPort(): number {
  // getSelfApiRoot is set once the server listens: http://127.0.0.1:<port>.
  const root = selfApiRoot?.()
  const port = root ? Number(new URL(root).port) : NaN
  return Number.isInteger(port) && port > 0 ? port : 3456
}

let selfApiRoot: (() => string | null) | null = null

/** The setup's facts and writes on this server. */
export async function productionSetupDeps(): Promise<SetupDeps> {
  const [{ permitHolderId }, { getVersion }, { getSelfApiRoot }, fc, { hostServerRootSpec }, { HOST_ROOT }, { getConnectedDaemonConnection }, { readHomeConfigRaw, readHomeSwitchConfig }, { isFollower }, { currentLeaderPermit }] = await Promise.all([
    import('../../machine-id.js'), import('../../version.js'), import('../../../lib/self-api-root.js'), import('../../hosts/fleet-cache.js'),
    import('../../host-server/index.js'), import('../../host-server/install.js'), import('../../../providers/daemon-connection.js'), import('./settings.js'), import('../../server-role.js'),
    import('./boot.js'),
  ])
  selfApiRoot = getSelfApiRoot
  if (!fleetCache) { fleetCache = fc; await fc.loadFleetCache().catch(() => {}) }
  const ours = getVersion().split(/\s+/)[0] ?? ''
  return {
    home: WALNUT_HOME,
    now: () => Date.now(),
    me: () => permitHolderId(),
    port: selfPort,
    hereStandbyDir: () => path.join(os.homedir(), '.open-walnut-standby'),
    placeFacts: async () => ({ me: permitHolderId(), hosts: await hostFacts(), companion: await companionFacts() }),
    hostHome,
    hostFree,
    homeBytes: () => measuredHomeBytes(Date.now()),
    hostWalnut,
    ourVersion: () => ours,
    launcher: () => hostWalnutLauncher(hostServerRootSpec() ?? HOST_ROOT),
    linkUp: (alias) => !!getConnectedDaemonConnection(alias),
    readWitnesses: async (entries) => (await import('./setup-read.js')).readPickedWitnesses(entries),
    configState: () => {
      const raw = readHomeConfigRaw(WALNUT_HOME)
      const cfg = readHomeSwitchConfig(WALNUT_HOME)
      const p = currentLeaderPermit()
      return { flag: cfg.flag, hasSwitch: raw.leader_switch !== undefined && raw.leader_switch !== null, hasStandby: raw.standby !== undefined && raw.standby !== null, permitLoaded: !!p && !p.trial }
    },
    writeSections: writeSetupSections,
    startCopy: async () => { await (await import('../../standby/runner.js')).standbyRunner()?.reconcile() },
    leads: () => !isFollower(),
  }
}

/** Tell every open window the config changed (Settings reads it again). */
export async function toldWindows(): Promise<void> {
  const [{ getConfig }, { emitSettingsConfigChanged }] = await Promise.all([import('../../config-manager.js'), import('../../config-broadcast.js')])
  emitSettingsConfigChanged(await getConfig())
}

/**
 * Both sections at once, only from nothing: judged on config.yaml as it is under its write lock, so a PUT /api/config
 * meanwhile is never merged into. False: either section is there.
 */
export async function writeSetupSections(s: SetupSections): Promise<boolean> {
  const { modifyConfigDoc } = await import('../../config-store.js')
  const wrote = await modifyConfigDoc((doc) => {
    if (doc.standby != null || doc.leader_switch != null) return { write: false, result: false }
    doc.standby = JSON.parse(JSON.stringify(s.standby))
    doc.leader_switch = JSON.parse(JSON.stringify(s.leader_switch))
    return { write: true, result: true }
  })
  if (wrote) await toldWindows()
  return wrote
}

/** An undo's write: both sections gone (under the lock), the windows told, and the standby runner stops the copy. */
export async function removeSetupSections(): Promise<void> {
  const { modifyConfigDoc } = await import('../../config-store.js')
  const wrote = await modifyConfigDoc((doc) => {
    if (doc.standby == null && doc.leader_switch == null) return { write: false, result: false }
    delete doc.standby
    delete doc.leader_switch
    return { write: true, result: true }
  })
  if (wrote) await toldWindows()
  await (await import('../../standby/runner.js')).standbyRunner()?.reconcile().catch(() => {})
}

export async function productionUndoDeps(): Promise<UndoDeps> {
  const { currentLeaderPermit } = await import('./boot.js')
  return {
    home: WALNUT_HOME,
    leads: () => { const p = currentLeaderPermit(); return !!p && !p.trial && p.runtime.status().state === 'leading' },
    readWitnesses: async () => {
      const [{ readHomeSwitchConfig, isRemoteWitness }, { readWitnessPlaces }] = await Promise.all([import('./settings.js'), import('./setup-read.js')])
      const cfg = readHomeSwitchConfig(WALNUT_HOME)
      if (!cfg.settings) throw new Error(`the leader switch settings could not be read: ${cfg.problem ?? 'no leader_switch section'}`)
      return readWitnessPlaces(cfg.settings.witnesses.filter(isRemoteWitness))
    },
    removeSections: removeSetupSections,
  }
}

export async function productionInitDeps(log?: InitDeps['log']): Promise<InitDeps> {
  const [{ currentLeaderPermit }, { initAllWitnesses }] = await Promise.all([import('./boot.js'), import('./witness-init.js')])
  return {
    home: WALNUT_HOME,
    now: () => Date.now(),
    permitState: () => { const p = currentLeaderPermit(); return p && !p.trial ? p.runtime.status().state : null },
    init: () => initAllWitnesses(WALNUT_HOME),
    ...(log ? { log } : {}),
  }
}

export interface SetupView {
  /** The setup saved from Settings, with how its witnesses' setup goes now. Only while its sections are there. */
  record: (import('./setup-record.js').SetupRecord & { initRunning: boolean; follow: SetupFollowState }) | null
  /** The permission runs here (a restart after the save loaded it). */
  permitLoaded: boolean
  /** This server can restart itself (a supervised start: live-update.ts). */
  canRestart: boolean
  /** When this server started (its clock): the restart that loaded the permission. */
  startedAt: number
  /** Before any setup, for a window that may act: where a witness may be kept, and the home's size. */
  places?: import('./setup-plan.js').SetupPlace[]
  homeBytes?: number | null
}

let startedAt: number | null = null
/** When this server's process started, taken once (each new reading of the uptime would move it by a millisecond). */
function serverStartedAt(): number {
  return (startedAt ??= Math.round(Date.now() - process.uptime() * 1000))
}

/** The setup's part of GET /api/leader-hosts. */
export async function setupView(o: { canAct: boolean; hasSections: boolean }): Promise<SetupView> {
  const [{ readSetupRecord }, { setupInitRunning, setupFollowState }, { currentLeaderPermit }, { hasRestartHandler }, { placesFor }] = await Promise.all([
    import('./setup-record.js'), import('./setup-follow.js'), import('./boot.js'), import('../../self-update/live-update.js'), import('./setup-plan.js'),
  ])
  // A record with no sections is a save that never wrote them (or an undo cut short): the next save replaces it.
  const rec = o.hasSections ? readSetupRecord(WALNUT_HOME) : null
  const p = currentLeaderPermit()
  const view: SetupView = {
    record: rec ? { ...rec, initRunning: setupInitRunning(), follow: setupFollowState() } : null, permitLoaded: !!p && !p.trial, canRestart: hasRestartHandler(),
    startedAt: serverStartedAt(),
  }
  // Not while a permission loaded before an undo still runs: a new setup waits for the restart that drops it.
  if (o.canAct && !o.hasSections && !view.permitLoaded) {
    const { permitHolderId } = await import('../../machine-id.js')
    view.places = placesFor({ me: permitHolderId(), hosts: await hostFacts(), companion: await companionFacts() })
  }
  // Never waited for here: the page's read answers at once, and the setup's check waits for the walk. The first copy's
  // progress is counted against it too.
  if (o.canAct && (view.places || rec)) view.homeBytes = await measuredHomeBytes(Date.now(), 0)
  return view
}
