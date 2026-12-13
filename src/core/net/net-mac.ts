/**
 * The host network from the Mac (docs/reference/host-network.md). With a cloud companion
 * paired, the companion keeps the member list and checks every join (core/net/net-store.ts,
 * routes/net-v1.ts); with none, this Mac keeps it (`net.joined`, core/net/net-rows.ts) and
 * its own walnut-net checks each join (core/net/net-local.ts). Either way this Mac:
 *
 *   - says its own network id to the companion (its key lives in its daemon's net state,
 *     never in the synced data dir), so every machine that joins lets it in;
 *   - reads the list and makes each `host` member one of its hosts, `transport: net`
 *     (core/hosts/link.ts), which DaemonConnection reaches through this Mac's walnut-net
 *     (core/hosts/net-link.ts): direct, or through the user's own relay;
 *   - hands its own daemon the list (it dials those machines, lets none of them in), and
 *     each machine it reaches the current list of Macs it should let in;
 *   - makes invites for the Settings page and watches them until the machine joined.
 *
 * Nothing here runs until the user makes the first invite (`net.enabled` in config),
 * so a Walnut with no companion or no use for the network never starts walnut-net.
 */
import os from 'node:os'
import { log } from '../../logging/index.js'
import { NetError } from './net-error.js'
import { accountDoorsGuarded, linkCutDoorHeld, linkCutDoorRefusal } from '../leader/switch/doors.js'
import { joinedOf, localMembers, markRemoving, netRows, reconcileHosts, removalsPending, setJoined, type HostRows } from './net-rows.js'
import { clearLeftovers, leftoverJoins, type Daemon } from './net-local.js'
import { cutOffByNoRelay, relayChoice, relaysOfChoice, type RelayChoice } from './net-relay.js'
import { machineLinks, noteSeen, runningChoice, waitForModes } from './net-seen.js'
import { keepWhere, noteWhere, withWhere } from './net-where.js'
import { needCapability } from '../../providers/daemon-capability-need.js'
import { experimentalEnabled, type ExperimentalFlags } from '../experimental.js'

/** Why a throwaway server (a developer's test server, or the Demo) takes no part in the host network. */
async function notOnThisServer(): Promise<string> {
  const { IS_DEMO } = await import('../../constants.js')
  return `The host network runs only on your own Walnut, not ${IS_DEMO ? 'in the Demo' : 'on a test server'}.`
}

const CALL_TIMEOUT_MS = 15_000
const SYNC_EVERY_MS = 10 * 60_000

export { NetError }
export { netHostname } from './net-rows.js'

export interface NetMember { id: string; name: string; role: 'mac' | 'host'; platform?: string; addedAt?: number; addrs?: string[]; relays?: string[] }

export { relayChoice, type RelayChoice }

export interface NetState {
  enabled: boolean
  macId: string | null
  /** A cloud companion is paired (it keeps the list); else this Mac does. */
  companion: boolean
  /** The relay in use: the user's pick (`net.relay`), else `own` with a companion, `public` without. */
  relay: RelayChoice
  relays: string[]
  relayRoots: string[]
  members: NetMember[]
  syncedAt: number | null
  error: string | null
}

const state: NetState = { enabled: false, macId: null, companion: false, relay: 'public', relays: [], relayRoots: [], members: [], syncedAt: null, error: null }
// The relay this Mac's walnut-net was last configured with: on a change the machines are
// told first, while this Mac still reaches them the old way.
let appliedRelay: RelayChoice | null = null

export async function companionPaired(): Promise<boolean> {
  const { getCloudPairingEndpointAsync } = await import('../pairing-targets.js')
  // Strict: an unreadable pairing fails the sync; read as "none" it would move every
  // machine to another relay than this Mac's.
  try {
    return !!(await getCloudPairingEndpointAsync({ strict: true }))
  } catch (err) {
    throw new NetError(503, 'pairing_unreadable', `This machine could not read its cloud companion pairing just now (${(err as Error).message}); nothing was changed. Try again in a minute.`)
  }
}

/** The relay as config says now (not as of the last sync): what Settings shows. */
export async function relayNow(): Promise<{ companion: boolean; relay: RelayChoice }> {
  const { getConfig } = await import('../config-manager.js')
  const [cfg, companion] = await Promise.all([getConfig() as Promise<{ net?: { relay?: unknown } }>, companionPaired()])
  return { companion, relay: relayChoice(cfg.net?.relay, companion) }
}
let syncing: Promise<NetState> | null = null
let timer: ReturnType<typeof setInterval> | null = null
let retry: ReturnType<typeof setTimeout> | null = null, retries = 0
const BOOT_RETRY_MS = 30_000, BOOT_RETRIES = 10
/** How long a relay change waits for this Mac's walnut-net to say what it runs. */
const MODES_WAIT_MS = 15_000

export async function companionCall(p: string, init: { method: 'GET' | 'POST' | 'PUT' | 'DELETE'; body?: unknown }): Promise<{ status: number; body: Record<string, unknown> }> {
  // A test server holds a copy of the real pairing: one call from it would put its key in
  // the Mac's place on the user's companion.
  if (!await netActive()) throw new NetError(409, 'test_server', await notOnThisServer())
  const [{ getCloudPairingEndpointAsync }, { machineProofHeaders }] = await Promise.all([
    import('../pairing-targets.js'), import('../../integrations/cloud-bridge-config.js'),
  ])
  const cloud = await getCloudPairingEndpointAsync({ strict: true })
  if (!cloud) throw new NetError(400, 'no_companion', 'Adding machines goes through your cloud companion; pair one first (Settings > Phones & Cloud).')
  const res = await fetch(`${cloud.origin}/api/v1${p}`, {
    method: init.method,
    headers: { Authorization: `Bearer ${cloud.token}`, ...(init.body ? { 'Content-Type': 'application/json' } : {}), ...await machineProofHeaders() },
    ...(init.body ? { body: JSON.stringify(init.body) } : {}),
    signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
  })
  const body = await res.json().catch(() => ({})) as Record<string, unknown>
  if (res.status === 404 && (body.error as { code?: string } | undefined)?.code !== 'unknown_invite' && (body.error as { code?: string } | undefined)?.code !== 'not_member') {
    throw new NetError(409, 'companion_too_old', 'Your cloud companion is too old for the host network; update it first.')
  }
  return { status: res.status, body }
}

export function errorOf(body: Record<string, unknown>): { code: string; message: string } {
  const e = body.error as { code?: unknown; message?: unknown } | string | undefined
  if (typeof e === 'string') return { code: 'refused', message: e }
  return { code: typeof e?.code === 'string' ? e.code : 'refused', message: typeof e?.message === 'string' ? e.message : 'The cloud companion refused' }
}

export async function localDaemon() {
  const { link } = await import('../hosts/link.js')
  const local = await link('__local__')
  if (!needCapability(local, 'net-v1')) throw new NetError(409, 'daemon_too_old', "This machine's Walnut server has no host network yet; restart Walnut to update it.")
  return local
}

/** The relay part of a walnut-net config: the companion's relay, or a mode with none listed. */
function relayFields(s: NetState): Record<string, unknown> {
  if (s.relay === 'own') return { relays: s.relays, relayRoots: s.relayRoots }
  return { relayMode: s.relay, relays: [], relayRoots: [] }
}

/**
 * Who dials while the leader switch's write permission runs (switchable_leader on and a permit with
 * a record): the machine of this server, which then holds it or is handing it over; and the network
 * ids the others let in: the record's holder and, during a handover, the machine it is handed from,
 * so the new leader can dial every machine (the old leader's included) once its record stands.
 * Absent (null): by role, `mac` dials and `host`s let it in, as before the switch.
 */
export interface NetLead { accept: string[] }

/** The running permit as this file reads it (session-channel/leader-permit.ts runningLeaderPermit). */
export interface PermitView { machine: string; record: { holder: string; kind: string; from?: string } | null }

/**
 * The lead the member lists follow: null by role (no permit, or one with no record yet), 'not-mine'
 * when the record names neither this machine nor a handover from it (this server must not dial), else
 * the network ids to let in. `endpointOf`: a machine id's network id (null: none known).
 */
export function netLeadOf(permit: PermitView | null, selfEndpoint: string | null, endpointOf: (machineId: string) => string | null): NetLead | 'not-mine' | null {
  const record = permit?.record
  if (!permit || !record || !selfEndpoint) return null
  const machines = [record.holder, ...(record.kind === 'handover' && record.from ? [record.from] : [])]
  if (!machines.includes(permit.machine)) return 'not-mine'
  const others = machines.filter((m) => m !== permit.machine).map(endpointOf).filter((e): e is string => !!e && e !== selfEndpoint)
  return { accept: [selfEndpoint, ...new Set(others)] }
}

/** The lead of the last sync (null: by role), and whether the last sync found this machine named by no record ('not-mine'). */
let netLead: NetLead | null = null
let netRefused = false

/**
 * What this Mac's own walnut-net is told: dial every host member, let none in (under a permit: dial
 * every other member, `mac` ones too: the old leader's machine is one, and after the commit it is a
 * host the new leader dials; let in the lead's).
 */
export function macConfig(s: NetState, lead: NetLead | null = null): Record<string, unknown> {
  return {
    ...relayFields(s),
    // Where each one was last seen (net-where.ts): one not on this relay choice yet is found there.
    members: s.members.filter((m) => (lead ? true : m.role === 'host') && m.id !== s.macId).map((m) => ({
      id: m.id, name: m.name, accept: lead ? lead.accept.includes(m.id) : false, ...(m.addrs?.length ? { addrs: m.addrs } : {}), ...(m.relays?.length ? { relays: m.relays } : {}),
    })),
  }
}

/**
 * What each joined machine is told: let in this Mac (every `mac` member; under a permit: the lead's,
 * but never the machine it is told to: `to`, its network id).
 */
export function hostConfig(s: NetState, lead: NetLead | null = null, to: string | null = null): Record<string, unknown> {
  return {
    ...relayFields(s),
    members: s.members.filter((m) => (lead ? lead.accept.includes(m.id) && m.id !== to : m.role === 'mac')).map((m) => ({ id: m.id, name: m.name, accept: true })),
  }
}

/** The lead a sync found, with what the switch asks of it: the new holder's network id, and the machines of the record with none known. */
interface PermitLeadRead { lead: NetLead | 'not-mine' | null; holder: string | null; holderEndpoint: string | null; unknown: string[] }

/**
 * Network ids of machines a caller knows (the switch knows the new leader's, net.identity on its
 * daemon): asked first by permitLead, before the hellos. Set by retellNet for its sync.
 */
let knownEndpoints: Readonly<Record<string, string>> = {}

/** The lead from the running permit now (null: none runs, the member lists go by role). */
async function permitLead(s: NetState): Promise<PermitLeadRead> {
  const { runningLeaderPermit } = await import('../session-channel/leader-permit.js')
  const permit = runningLeaderPermit()
  if (!permit) return { lead: null, holder: null, holderEndpoint: null, unknown: [] }
  const record = permit.runtime.status().record
  // A machine id to its network id: one the caller named, else the net host row whose daemon said
  // that id in its hello (on the host server's link, else on the pooled one).
  const rows = await pushTargets()
  const [{ pooledMachineIdOf }, { hostServerLink }] = await Promise.all([import('../../providers/daemon-connection.js'), import('../host-server/index.js')])
  const unknown: string[] = []
  const endpointOf = (machineId: string): string | null => {
    const named = knownEndpoints[machineId]
    if (named) return named
    const row = rows.find(([name]) => (hostServerLink(name)?.helloMachineId ?? pooledMachineIdOf(name)) === machineId)
    if (!row) {
      unknown.push(machineId)
      log.session.warn('net: the machine of a handover is no host linked over the network here; it is not let in', { machine: machineId })
    }
    return row?.[1] ?? null
  }
  const lead = netLeadOf({ machine: permit.machine, record: record ?? null }, s.macId, endpointOf)
  const holder = record && record.holder !== permit.machine ? record.holder : null
  return { lead, holder, holderEndpoint: holder && lead && lead !== 'not-mine' ? lead.accept.find((e) => e !== s.macId) ?? null : null, unknown }
}

/** Endpoints Remove is taking out right now (this process): never put back on the list. */
const removing = new Set<string>()

/** Finish removals a restart cut short: the companion (if any) forgets the machine, its row goes. */
async function finishRemovals(companion: boolean): Promise<void> {
  for (const endpoint of await removalsPending()) {
    if (removing.has(endpoint)) continue
    if (companion) {
      // Not before a leader switch's commit stands (doors.ts cutsLinks): a machine off the list loses its walnut-net
      // link, which a witness may be reached over (way c). The next sync finishes it.
      if (accountDoorsGuarded() && linkCutDoorRefusal('companion-upload', `net-member-remove:${endpoint}`)) continue
      const r = await companionCall(`/net/members/${endpoint}`, { method: 'DELETE' })
      if (r.status !== 200 && r.status !== 404) continue
    }
    await reconcileHosts([], { drop: endpoint })
    await setJoined(endpoint, null)
    await markRemoving(endpoint, false)
    log.session.info('net: finished a removal cut short', { endpoint })
  }
}

/**
 * Machines this Mac has that the companion's list lacks (a companion rebuilt without its
 * state forgets the list): put back, under the name this Mac shows. True when one was.
 */
async function restoreMissing(members: NetMember[]): Promise<boolean> {
  const { getConfig } = await import('../config-manager.js')
  const listed = new Set(members.map((m) => m.id))
  const pending = new Set(await removalsPending())
  const missing = netRows(((await getConfig()).hosts ?? {}) as HostRows).filter(([, h]) => !listed.has(h.endpoint) && !removing.has(h.endpoint) && !pending.has(h.endpoint))
  let any = false
  for (const [alias, h] of missing) {
    const name = typeof h.label === 'string' && h.label ? h.label : alias
    const r = await companionCall(`/net/members/${h.endpoint}`, { method: 'PUT', body: { name } })
    if (r.status === 200) {
      any = true
      log.session.warn('net: the companion had lost a machine; put it back', { host: alias })
    } else {
      log.session.warn('net: could not put a machine back on the list', { host: alias, status: r.status, error: errorOf(r.body).message })
    }
  }
  return any
}

/**
 * Hand one machine the current list, when it is connected (nothing is dialled for this).
 * Never one Remove is taking out: its `enabled: false` would be undone. The check sits
 * right before the send, so a push that passed it went out before Remove's message.
 */
async function pushToHost(name: string, endpoint: string, s: NetState, relayMoved: boolean, view: SyncLead = { lead: netLead, refused: netRefused }): Promise<NetPushOutcome> {
  const { peekDaemonConnection } = await daemonConnections()
  // Under a permit: never while no record names this machine, and never this machine's own row
  // (a leader a switch moved to a machine on the list keeps that machine's host row).
  if (view.refused) return { host: name, endpoint, told: false, why: 'this machine does not hold the write permission' }
  if (view.lead && endpoint === s.macId) return { host: name, endpoint, told: false, skipped: true, why: 'this machine' }
  if (removing.has(endpoint)) return { host: name, endpoint, told: false, skipped: true, why: 'being removed' }
  const conn = peekDaemonConnection(name)
  if (!conn?.connected) return { host: name, endpoint, told: false, why: 'not connected' }
  if (!conn.hasCapability('net-v1')) return { host: name, endpoint, told: false, why: 'its Walnut server has no host network' }
  // An older daemon drops the relay mode and would run with no relay at all: it keeps the
  // companion's relay it has until it is updated.
  const { walnutNetOfAnother } = await import('./net-shared-host.js')
  let out: NetPushOutcome
  if (s.relay !== 'own' && !needCapability(conn, 'net-join-v1')) {
    log.session.warn('net: a machine is too old for this relay choice; it keeps the one it has', { host: name, relay: s.relay })
    out = { host: name, endpoint, told: false, why: 'too old for this relay choice' }
  } else if (await walnutNetOfAnother(name, conn, { relayMoved })) {
    // Its walnut-net is another Walnut's: a list from here would replace that Walnut's (net-shared-host.ts).
    log.session.debug('net: a machine whose walnut-net another Walnut runs is handed no list from here', { host: name })
    out = { host: name, endpoint, told: false, skipped: true, why: "another Walnut runs its walnut-net" }
  } else {
    try {
      // The experiment net_survives_restart rides the list to a daemon that knows it (net-adopt-v1, asked
      // without noting a need: an older daemon only keeps today's behaviour);
      // that daemon keeps it for its own restarts (providers/net-adopt.ts).
      let survives = {}
      if (conn.hasCapability('net-adopt-v1')) {
        // A config that cannot be read sends off (today's behaviour), never fails the list's push.
        const { getConfig } = await import('../config-manager.js')
        const flags = await getConfig().then((c) => (c as { experimental?: ExperimentalFlags }).experimental, () => undefined)
        survives = { survivesRestart: experimentalEnabled(flags, 'net_survives_restart') }
      }
      const r = await conn.send('net.configure', { ...hostConfig(s, view.lead, endpoint), ...survives }, 20_000) as { ok?: boolean; error?: string } | undefined
      out = r && r.ok === false ? { host: name, endpoint, told: false, why: r.error ?? 'refused' } : { host: name, endpoint, told: true }
    } catch (err) {
      log.session.warn('net: could not hand a machine its member list', { host: name, error: (err as Error).message })
      out = { host: name, endpoint, told: false, why: (err as Error).message }
    }
  }
  const local = await localDaemon().catch(() => null)
  // Noted under the endpoint the link dials now: its own service set's once moved (net-service-sets.ts).
  const dialled = (await Promise.resolve(conn.netEndpointNow?.()).catch(() => null)) ?? endpoint
  if (local) await noteSeen(local, conn, name, dialled, relaysOfChoice(s.relay, s.relays), dialled === endpoint ? {} : { via: name })
  return out
}

/** The daemon links' module, imported once for every push (all of them at once, pushToHosts). */
let daemonConnectionsModule: Promise<typeof import('../../providers/daemon-connection.js')> | null = null
const daemonConnections = () => (daemonConnectionsModule ??= import('../../providers/daemon-connection.js'))

/** What one machine's push came to: told, missed (with why), or skipped (this machine, one being removed, or one whose walnut-net another Walnut runs). */
export interface NetPushOutcome { host: string; endpoint: string; told: boolean; skipped?: true; why?: string }

/** The machines to hand the list to: every net host row but those a Remove is taking out. */
async function pushTargets(): Promise<Array<[string, string]>> {
  const { getConfig } = await import('../config-manager.js')
  const pending = new Set(await removalsPending())
  return Object.entries((await getConfig()).hosts ?? {})
    .filter(([, h]) => h.transport === 'net' && typeof h.endpoint === 'string' && !pending.has(h.endpoint))
    .map(([name, h]) => [name, h.endpoint as string])
}

/** The lead a push hands out: its sync's (a newer sync that starts meanwhile changes none of it). */
interface SyncLead { lead: NetLead | null; refused: boolean }

/** Every connected machine at once; a slow one holds up nothing (an invite never waits on it). */
async function pushToHosts(s: NetState, view: SyncLead, relayMoved = false): Promise<NetPushOutcome[]> {
  const targets = await pushTargets()
  const all = await Promise.allSettled(targets.map(([name, endpoint]) => pushToHost(name, endpoint, s, relayMoved, view)))
  return all.map((r, i) => (r.status === 'fulfilled' ? r.value : { host: targets[i]![0], endpoint: targets[i]![1], told: false, why: String(r.reason) }))
}

/**
 * Read the list (the companion's, or this Mac's own) and apply it here (single flight).
 * `enable` turns the network on first; a sync already running without it is waited for,
 * then one runs.
 */
export async function syncNet(opts: { enable?: boolean; adopt?: string[]; fresh?: boolean } = {}): Promise<NetState> {
  if (opts.enable) {
    if (syncing) await syncing.catch(() => {})
    await setEnabled(true)
  }
  // Each explicit adoption owns a pass. Several callers waking from the same
  // previous sync must not report another caller's adoption as their own.
  // `fresh`: a pass that starts after any running one, so it reads the state as it is now
  // (a revoked phone must not ride the list a sync read before the revoke).
  if (opts.adopt?.length || opts.fresh) while (syncing) await syncing.catch(() => {})
  syncing ??= runSync(opts)
  return syncing
}

/** What retellNet found: every net host's push, and whether the new holder of a handover is let in. */
export interface NetRetell {
  state: NetState
  /** The hosts that took the list now, and those that did not (not connected, refused, too old). */
  told: string[]
  missed: Array<{ host: string; why: string }>
  /**
   * The new holder of the permit's record (another machine than this one) is on the lists this
   * sync handed out: true; false when its network id is not known here (`unknownMachines`);
   * null when no record names another holder (no permit, or this machine holds it).
   */
  newLeaderLetIn: boolean | null
  unknownMachines: string[]
}

/**
 * The member lists told again now, in a sync of its own (as an adoption owns one), and every host's
 * answer waited for: the leader switch asks it after the handover record and before the old
 * leader's stop, so it can wait or refuse while a net host would still let in only the old leader
 * (host-follow.ts retellNetMembers). `endpoints`: network ids of machines the caller knows
 * (machine id to id), asked before the hellos.
 */
export async function retellNet(o: { endpoints?: Record<string, string> } = {}): Promise<NetRetell> {
  while (syncing) await syncing.catch(() => {})
  const report: SyncReport = {}
  knownEndpoints = { ...(o.endpoints ?? {}) }
  let st: NetState
  try {
    syncing = runSync({}, report)
    st = await syncing
  } finally { knownEndpoints = {} }
  const pushed = (await report.pushed?.catch(() => [] as NetPushOutcome[])) ?? []
  const read = report.read
  return {
    state: st,
    told: pushed.filter((p) => p.told).map((p) => p.host),
    missed: pushed.filter((p) => !p.told && !p.skipped).map((p) => ({ host: p.host, why: p.why ?? 'not told' })),
    newLeaderLetIn: read?.holder ? read.holderEndpoint !== null : null,
    unknownMachines: read?.unknown ?? [],
  }
}

/** What a sync tells its caller beyond the state (retellNet): the lead it found and every machine's push. */
interface SyncReport { read?: PermitLeadRead; pushed?: Promise<NetPushOutcome[]> }

function runSync(opts: { enable?: boolean; adopt?: string[] }, report: SyncReport = {}): Promise<NetState> {
  return (async () => {
    try {
      const { getConfig } = await import('../config-manager.js')
      const cfg = await getConfig() as { net?: { enabled?: boolean; relay?: unknown }; hosts?: Record<string, unknown> }
      state.enabled = cfg.net?.enabled === true
      // Read even while the network is off: a pick made before the first machine is kept.
      // A read that fails while the network is off changes nothing and is no error.
      try {
        state.companion = await companionPaired()
      } catch (err) {
        if (!state.enabled) return { ...state }
        throw err
      }
      state.relay = relayChoice(cfg.net?.relay, state.companion)
      // A pick made before a companion was paired is void: unpaired later, the machines that
      // joined through it are on its relay, and an old No relay would cut them off unchecked.
      if (state.companion && cfg.net?.relay !== undefined) await clearPick()
      if (!state.enabled) return { ...state }
      // A test server holds a copy of the real config and pairing.
      if (!await netActive()) throw new NetError(409, 'test_server', await notOnThisServer())
      const local = await localDaemon()
      // An older daemon drops the relay mode, so its walnut-net would run with no relay at all.
      if (state.relay !== 'own' && !needCapability(local, 'net-join-v1')) throw new NetError(409, 'daemon_too_old', "This machine's Walnut server is too old for public relays or no relay; restart Walnut to update it.")
      const ident = await local.send('net.identity', {}, 20_000) as { ok?: boolean; endpointId?: string; error?: string }
      if (!ident.ok || !ident.endpointId) throw new NetError(500, 'no_identity', `This machine's network key: ${ident.error ?? 'none'}`)
      state.macId = ident.endpointId
      // Under a running permit the lists follow its record, not the roles (netLeadOf).
      const read = await permitLead(state)
      report.read = read
      const lead = read.lead
      // Until a sync finds it named again, no machine is handed a list from here (pushToHost too).
      netRefused = lead === 'not-mine'
      if (lead === 'not-mine') throw new NetError(409, 'not_permit_holder', 'This machine does not hold the leader\'s write permission; it gives no machine its member list.')
      netLead = lead
      // After a restart: the choice this Mac's walnut-net still runs on (it outlives the server).
      if (appliedRelay === null) appliedRelay = await runningChoice(local)
      await finishRemovals(state.companion)
      if (state.companion) await readCompanionList(lead)
      else {
        if (!leftoversTaken) await takeLeftovers(local)
        // No companion: the list is this Mac's own.
        const skip = new Set([...removing, ...await removalsPending()])
        const now = await getConfig() as { net?: unknown; hosts?: Record<string, unknown> }
        state.members = localMembers((now.hosts ?? {}) as HostRows, now.net, state.macId, os.hostname().split('.')[0] || 'Mac', skip)
        state.relays = []
        state.relayRoots = []
      }
      // A service set's own endpoint is no machine of its own (no host row): its host dials it (net-service-sets.ts).
      // A store that does not read throws here, before reconcileHosts could take one for a machine.
      const { serviceSetMembersNow, setEndpointIds, withServiceSetMembers, withSetWhere } = await import('./net-service-sets.js')
      const setRecords = await serviceSetMembersNow()
      const setIds = setEndpointIds(setRecords)
      state.members = state.members.filter((m) => !setIds.has(m.id))
      // Each machine, and each set endpoint, is dialled where it was last seen too.
      const where = ((await getConfig()) as { net?: unknown }).net
      state.members = withWhere(state.members, where, relaysOfChoice(state.relay, state.relays))
      const sets = withSetWhere(setRecords, where, relaysOfChoice(state.relay, state.relays))
      // A new relay: the machines first, while this Mac still reaches them the old way.
      const relayMoved = appliedRelay !== null && appliedRelay !== state.relay
      // The machines go first, so this Mac must be able to follow: an older walnut-net here
      // (no relay mode in its status) would leave them on a relay it never comes to.
      if (relayMoved && state.relay !== 'own') {
        // Starting, or restarting for a change a moment ago: wait for it to say (bounded).
        const modes = await waitForModes(local, MODES_WAIT_MS)
        if (modes === null) throw new NetError(409, 'net_starting', "This machine's walnut-net is still starting; try again in a minute.")
        if (!modes) throw new NetError(409, 'net_too_old', "This machine's walnut-net is older than this Walnut; the relay changes once the new version is downloaded.")
      }
      if (relayMoved) { report.pushed = pushToHosts({ ...state }, { lead, refused: false }, true); await report.pushed }
      // Walnut Connect's phones and door ride the same config (core/connect/connect-net.ts).
      const { connectNetFields } = await import('../connect/connect-net.js')
      const reserved = [...(state.macId ? [state.macId] : []), ...state.members.map((m) => m.id)]
      const conf = await local.send('net.configure', { ...withServiceSetMembers(macConfig(state, lead), sets), ...await connectNetFields(local, reserved) }, 30_000) as { ok?: boolean; error?: string }
      if (!conf.ok) throw new NetError(500, 'net_start_failed', `This machine's walnut-net: ${conf.error ?? 'did not start'}`)
      appliedRelay = state.relay
      const { verifiedAdoptions } = await import('./net-adopt.js')
      const adopt = opts.adopt?.length ? await verifiedAdoptions(((await getConfig()).hosts ?? {}) as HostRows, state.members, opts.adopt) : []
      if (opts.adopt?.some((name) => !adopt.some((entry) => entry.host === name))) throw new NetError(409, 'identity_not_verified', 'Every adopted host must be connected and prove the joined machine is the same host; nothing was changed.')
      const changed = await reconcileHosts(state.members, { adopt })
      if (adopt.length) {
        const { connectHostNow } = await import('../hosts/host-connect-action.js')
        await Promise.all(adopt.map((entry) => connectHostNow(entry.host)))
      }
      if (changed.added.length || changed.removed.length) log.session.info('net: hosts updated from the member list', changed)
      await keepWhere(new Set([...state.members.map((m) => m.id), ...sets.add.map((a) => a.id)]))
      if (!relayMoved) { report.pushed = pushToHosts({ ...state }, { lead, refused: false }); void report.pushed.catch(() => {}) }
      state.syncedAt = Date.now()
      state.error = null
    } catch (err) {
      state.error = err instanceof Error ? err.message : String(err)
      log.session.warn('net: sync failed', { error: state.error })
      // Never synced since boot (walnut-net still starting, say): try again soon, not in 10 minutes.
      if (!state.syncedAt && timer && !retry && retries < BOOT_RETRIES) {
        retries++
        retry = setTimeout(() => { retry = null; if (state.enabled) void syncNet() }, BOOT_RETRY_MS)
        retry.unref?.()
      }
      if (err instanceof NetError && (opts.enable || opts.adopt?.length)) throw err
    } finally {
      syncing = null
    }
    return { ...state }
  })()
}

/** The companion's list (it is told this Mac's id, and given back machines it lost). */
async function readCompanionList(lead: NetLead | null): Promise<void> {
  let info = await companionCall('/net/info', { method: 'GET' })
  if (info.status !== 200) { const e = errorOf(info.body); throw new NetError(info.status, e.code, e.message) }
  const listed = (info.body.members as NetMember[] | undefined) ?? []
  // A leader a switch moved to a machine on the list leads from there: it never takes the Mac's
  // place on the companion's list (that would drop the old leader's machine from it).
  if (!listed.some((m) => m.role === 'mac' && m.id === state.macId) && !(lead && listed.some((m) => m.id === state.macId))) {
    const put = await companionCall('/net/self', { method: 'PUT', body: { endpointId: state.macId, name: os.hostname().split('.')[0] || 'Mac' } })
    if (put.status !== 200) { const e = errorOf(put.body); throw new NetError(put.status, e.code, e.message) }
    info = await companionCall('/net/info', { method: 'GET' })
    if (info.status !== 200) { const e = errorOf(info.body); throw new NetError(info.status, e.code, e.message) }
  }
  if (await restoreMissing((info.body.members as NetMember[] | undefined) ?? [])) info = await companionCall('/net/info', { method: 'GET' })
  if (info.status !== 200) { const e = errorOf(info.body); throw new NetError(info.status, e.code, e.message) }
  state.relays = (info.body.relays as string[] | undefined) ?? []
  state.relayRoots = (info.body.relayRoots as string[] | undefined) ?? []
  state.members = (info.body.members as NetMember[] | undefined) ?? []
}

let leftoversTaken = false

/** Joins a stopped run never read: kept first, then walnut-net forgets that run's invites. */
async function takeLeftovers(local: Daemon): Promise<void> {
  const joins = await leftoverJoins(local)
  // walnut-net did not answer: the next sync looks again.
  if (!joins) return
  const { getConfig } = await import('../config-manager.js')
  for (const j of joins) {
    if (!joinedOf(((await getConfig()) as { net?: unknown }).net)[j.memberId]) {
      await setJoined(j.memberId, { name: j.name, ...(j.platform ? { platform: j.platform } : {}), addedAt: j.at })
      log.session.info('net: kept a machine that joined while Walnut restarted', { name: j.name })
    }
    await noteWhere(j.memberId, { addrs: Array.isArray(j.addrs) ? j.addrs : [] })
  }
  await clearLeftovers(local)
  leftoversTaken = true
}

async function clearPick(): Promise<void> {
  const { modifyConfigDoc } = await import('../config-store.js')
  await modifyConfigDoc((doc) => {
    const net = doc.net && typeof doc.net === 'object' && !Array.isArray(doc.net) ? { ...(doc.net as Record<string, unknown>) } : null
    if (!net || !('relay' in net)) return { write: false, result: undefined }
    delete net.relay
    doc.net = net
    return { write: true, result: undefined }
  })
}

async function setEnabled(on: boolean): Promise<void> {
  const { modifyConfigDoc } = await import('../config-store.js')
  await modifyConfigDoc((doc) => {
    const net = doc.net && typeof doc.net === 'object' && !Array.isArray(doc.net) ? { ...(doc.net as Record<string, unknown>) } : {}
    if (net.enabled === on) return { write: false, result: undefined }
    net.enabled = on
    doc.net = net
    return { write: true, result: undefined }
  })
}

let offConnected: (() => void) | null = null

/**
 * Only the user's real Walnut runs the network: a test or throwaway server (the test
 * runner, an ephemeral child, a data home in a temp or task dir, a fake HOME) has a copied
 * config, and would put its own key in the Mac's place on the companion.
 * WALNUT_NET_ACTIVE=1 / 0 decides instead.
 */
export async function netActive(): Promise<boolean> {
  const flag = process.env.WALNUT_NET_ACTIVE
  if (flag === '1') return true
  if (flag === '0') return false
  const [{ semanticLaneDecision }, { IS_EPHEMERAL, WALNUT_HOME }] = await Promise.all([
    import('../search/semantic-default.js'), import('../../constants.js'),
  ])
  return semanticLaneDecision({ env: { ...process.env, WALNUT_SEARCH_V2_SEMANTIC: undefined }, isEphemeral: IS_EPHEMERAL, walnutHome: WALNUT_HOME }).on
}

/**
 * At boot (the leader only): sync now and every 10 minutes while the network is on,
 * and hand a machine the list each time this Mac reaches it (it may have been away
 * when the list changed).
 */
export async function startNet(): Promise<void> {
  if (timer) return
  timer = setInterval(() => { if (state.enabled) void syncNet() }, SYNC_EVERY_MS)
  timer.unref?.()
  const { addOnDaemonHostConnected } = await import('../../providers/daemon-connection.js')
  offConnected = addOnDaemonHostConnected((host) => {
    if (!state.syncedAt) return
    void pushTargets().then((rows) => { const row = rows.find(([name]) => name === host); if (row) void pushToHost(host, row[1], state, false) }).catch(() => {})
  })
  void syncNet()
}

export function stopNet(): void {
  if (timer) clearInterval(timer)
  timer = null
  if (retry) clearTimeout(retry)
  retry = null
  retries = 0
  offConnected?.()
  offConnected = null
}

/**
 * How long Remove gives this Walnut's own service set on the machine to leave (the route's deadline is
 * 60 s). Its turn wait is a quarter of it (service-set-move-link.ts leave), so the uninstall has the
 * rest (review round 3, L-N2); what came of it is in Remove's answer.
 */
const SET_LEAVE_BOUND_MS = 45_000

/** Take a machine out: it stops its walnut-net, the companion forgets it, this Mac drops its host row. */
export async function removeMachine(host: string): Promise<{ removed: string; serviceSet?: string }> {
  const { getConfig } = await import('../config-manager.js')
  const def = (await getConfig()).hosts?.[host] as { transport?: string; endpoint?: string } | undefined
  if (!def || def.transport !== 'net' || !def.endpoint) throw new NetError(404, 'not_net_host', `${host} is not a machine on the host network`)
  const endpoint = def.endpoint
  /** What became of this Walnut's own service set there, for the answer (review round 3, L-N2). */
  let setWhy: string | undefined
  removing.add(endpoint)
  try {
    // Read before anything is marked: a pairing that cannot be read fails Remove with nothing
    // changed (marked first, the next sync would finish half of it, never telling the machine).
    const paired = await companionPaired()
    // Nor before a leader switch's commit stands (doors.ts cutsLinks): nothing is marked, the person tries again.
    const held = paired && accountDoorsGuarded() ? linkCutDoorHeld('companion-upload', `net-member-remove:${endpoint}`) : null
    if (held) throw new NetError(503, held.code, held.message)
    // Kept in config first, so a restart halfway finishes the removal, never undoes it.
    await markRemoving(endpoint, true)
    // The companion forgets it first: if that fails, nothing else has changed, and the
    // machine keeps running (a machine told first would be cut off with its row still here).
    if (paired) {
      let res: Awaited<ReturnType<typeof companionCall>>
      try {
        res = await companionCall(`/net/members/${endpoint}`, { method: 'DELETE' })
      } catch (err) {
        // Not reached (or no answer): Remove failed, so nothing changes. Had the companion
        // dropped it after all, the next sync puts the machine back on its list.
        await markRemoving(endpoint, false)
        throw err
      }
      if (res.status !== 200 && res.status !== 404) {
        await markRemoving(endpoint, false)
        const e = errorOf(res.body)
        throw new NetError(res.status, e.code, e.message)
      }
    }
    // This Walnut's own service set there leaves next, while the link still reaches it (bounded, best
    // effort), and its endpoint goes from the companion's list and from here (core/hosts/host-set-leave.ts).
    // The machine's walnut-net is then another Walnut's: it is never turned off from here.
    const { leaveHostServiceSet } = await import('../hosts/host-set-leave.js')
    // Read before the leave forgets the host's set record (review round 3, L-N1): a walnut-net another
    // Walnut runs there is never turned off from here, own set record or not.
    const ofAnother = await (async () => {
      const { peekDaemonConnection } = await import('../../providers/daemon-connection.js')
      const c = peekDaemonConnection(host)
      return c?.connected ? (await import('./net-shared-host.js')).walnutNetOfAnother(host, c) : false
    })().catch(() => false)
    const set = await leaveHostServiceSet(host, SET_LEAVE_BOUND_MS)
    if (set.own) setWhy = set.why
    // Then the machine, while this Mac still reaches it (its own walnut-net still lists it):
    // it stops its walnut-net, which ends the link this very command rides, so the reply
    // may never come. Away, it is not told; it reaches nobody anyway (the relay refuses it,
    // and this Mac stops dialling it below).
    try {
      const { peekDaemonConnection } = await import('../../providers/daemon-connection.js')
      const conn = peekDaemonConnection(host)
      if (set.own || ofAnother) {
        log.session.info('net: a machine with this Walnut\'s own service set is taken out; its own walnut-net stays', { host, left: set.ok, why: set.why, ofAnother })
      } else if (conn?.connected && conn.hasCapability('net-v1')) {
        const told = await conn.send('net.configure', { enabled: false }, 10_000).catch((err: Error) => ({ ok: false, error: err.message }))
        log.session.info('net: told a machine it is out', { host, ok: (told as { ok?: boolean }).ok, error: (told as { error?: string }).error })
      } else {
        log.session.info('net: a machine is taken out while away; it is not told', { host })
      }
    } catch (err) {
      log.session.warn('net: could not tell a machine it is out', { host, error: (err as Error).message })
    }
    if (syncing) await syncing.catch(() => {})
    await reconcileHosts([], { drop: endpoint })
    // Its row is gone: so is its connection, or its reconnect loop dials a machine that is out.
    try {
      const { dropDaemonConnection } = await import('../../providers/daemon-connection.js')
      dropDaemonConnection(host)
    } catch (err) {
      log.session.warn('net: could not drop a removed machine\'s connection', { host, error: (err as Error).message })
    }
    await setJoined(endpoint, null)
    await markRemoving(endpoint, false)
  } finally {
    removing.delete(endpoint)
  }
  await syncNet()
  return { removed: host, ...(setWhy ? { serviceSet: setWhy } : {}) }
}

/** The user's relay pick: every machine, then this Mac, moves to it (one away moves when it is back). */
export async function setRelay(pick: unknown): Promise<NetState> {
  if (pick !== 'own' && pick !== 'public' && pick !== 'none') throw new NetError(400, 'bad_relay', 'The relay is own, public or none.')
  const companion = await companionPaired()
  if (pick === 'own' && !companion) throw new NetError(400, 'no_companion', 'Your relay runs on your cloud companion; pair one first (Settings > Phones & Cloud).')
  if (pick !== 'own' && companion) throw new NetError(400, 'companion_relay', "While a cloud companion is paired, your machines use its relay.")
  if (pick === 'none' && state.enabled) {
    const cut = cutOffByNoRelay(await machineLinks(await localDaemon()))
    if (cut.length) {
      const names = cut.length === 1 ? cut[0] : `${cut.slice(0, -1).join(', ')} and ${cut.at(-1)}`
      throw new NetError(409, 'needs_relay', `No relay would cut off ${names}: ${cut.length === 1 ? 'it reaches' : 'they reach'} this machine only through a relay or a router. Keep Public relays, or put ${cut.length === 1 ? 'it' : 'them'} on the same network as this machine first.`)
    }
  }
  const { modifyConfigDoc } = await import('../config-store.js')
  await modifyConfigDoc((doc) => {
    const net = doc.net && typeof doc.net === 'object' && !Array.isArray(doc.net) ? { ...(doc.net as Record<string, unknown>) } : {}
    if (net.relay === pick) return { write: false, result: undefined }
    net.relay = pick
    doc.net = net
    return { write: true, result: undefined }
  })
  if (syncing) await syncing.catch(() => {})
  const s = await syncNet()
  if (s.error) throw new NetError(502, 'not_applied', `Saved; it applies once the host network answers: ${s.error}`)
  return s
}

export function netState(): NetState {
  return { ...state }
}

/** The list a joined machine is handed now (what a service set's walnut-net lets in; under a permit, the holder's accept list), or null before a sync. */
export function hostListNow(): Record<string, unknown> | null {
  return state.enabled && state.syncedAt && state.macId ? hostConfig({ ...state }, netLead) : null
}

/** Tests. */
export function resetNetForTest(): void {
  stopNet()
  Object.assign(state, { enabled: false, macId: null, companion: false, relay: 'public', relays: [], relayRoots: [], members: [], syncedAt: null, error: null })
  appliedRelay = null
  syncing = null
  leftoversTaken = false
}
