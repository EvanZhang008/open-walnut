/**
 * Hosts follow the new leader (docs/reference/leader-switch.md, "Hosts follow the new leader"): the
 * steps the old leader's server takes for its hosts and for its own machine around a switch, each a
 * named hook the switch flow calls. Nothing here runs by itself; the flow decides when.
 *
 * Before the handover record (while this server still leads, its outward doors open), in this order:
 *   prepareOldMachineAsHost   this machine's door credential for the new leader: the record in
 *                             auth.json (leader data, so the final batch carries it to the new
 *                             leader) and the host side on this machine's own disk
 *   pushNewLeaderDoors        every host is told the new leader's doors (leader-boot.ts pushHostDoors)
 *   configureOldMachineHostService
 *                             this machine's own daemon runs this Walnut's host service (a host replica
 *                             spec, replica-run.ts) under the new leader's data dir, the home the switch's
 *                             service role here names (source-job.ts; host-server-other-home-v1): when the
 *                             new leader opens its door (newLeaderOpensItsDoor) its settings say
 *                             `dialLeaderDoor`, and it dials that door with the credential above, let in
 *                             through the row the switch gives it (machine-facts.ts). Its record beside
 *                             the home lets this home's boot as the leader take it back (removeSwitchHostService).
 *   announceSwitchStop        last, right before the handover record (the outward door refuses every
 *                             heartbeat after it): the restart heartbeat says `restartingMs` = the
 *                             commit window (capped at 5 minutes), so the companion's backup lead
 *                             waits; withdrawSwitchStop when the handover does not happen after all
 * After the handover record, before the stop:
 *   retellNetMembers          the host network's member lists again (net-mac.ts retellNet): under a
 *                             running permit they follow its record, which now names the new holder
 *                             handed from this machine, so every host and this machine's own
 *                             walnut-net let the new leader in; each host's answer comes back
 *                             (told, missed) with whether the new leader is let in, so the flow can
 *                             wait or refuse before the stop
 *   dropOwnDaemonDuties       this machine's daemon drops its trigger set and its bridge, so nothing of
 *                             the old leader keeps firing and only the new leader's daemon holds the
 *                             companion's one `__local__` bridge; a rollback's restart pushes both
 *                             again (every boot's link pushes them); a rollback with no restart
 *                             (the handover cancelled before the stop) calls restoreOwnDaemonDuties
 * A handover that did not happen while this server runs on (refused, or cancelled before the stop):
 *   undoHandoverHostSteps     every step above taken back, as the first lead after a restart does
 * The first time this home's server leads (boot.ts onFirstLead: at boot, or later from waiting for
 * the witnesses, so a crash anywhere above converges at the next lead):
 *   takeBackSwitchLeftovers   this machine's console from a handover (console-credential.ts), the
 *                             host service a handover left on this machine's daemon (a rollback) or
 *                             one an earlier leader left there for this Walnut (a switch back:
 *                             removeSwitchHostService), and this machine's own door credential (its
 *                             record in auth.json, the host side): a leader dials no door
 *
 * Every daemon command goes to this machine's own daemon over this server's own link (OwnDaemon,
 * default `link('__local__')`); none is new (`server.configure`, `triggers.configure`,
 * `bridge.configure`).
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { assertOutwardDoor, leaderPermitActive } from './doors.js'
import { cleanDoorUrls, doorKeyId, doorUrlRefusal } from '../../session-channel/door-wire.js'
import type { PermitPair } from '../../session-channel/permit-pair.js'
import { checkHostRoot, HOST_ROOT, walnutDirs, walnutDirsOf, type WalnutHostDirs } from '../../host-server/install.js'
import type { SwitchServiceRun } from '../../host-server/switch-held.js'

/** What a hook sends to this machine's own daemon (a DaemonConnection does). */
export interface OwnDaemon {
  send(cmd: string, payload: Record<string, unknown>, timeoutMs?: number): Promise<Record<string, unknown>>
  /** What its hello said it can do (a DaemonConnection's); without it, nothing new is taken as there. */
  hasCapability?(name: string): boolean
}

/** A daemon that keeps a follower under another home of the socket's Walnut (daemon-capabilities.ts). */
export const OTHER_HOME_CAPABILITY = 'host-server-other-home-v1'

export type HookResult<T extends object = object> = ({ ok: true } & T) | { ok: false; why: string }

const why = (err: unknown): string => (err instanceof Error ? err.message : String(err))

/** This machine's own daemon: `d`, else this server's link to it. */
export async function ownDaemon(d?: OwnDaemon): Promise<OwnDaemon> {
  if (d) return d
  const { link } = await import('../../hosts/link.js')
  return link('__local__')
}

// ---- before the handover --------------------------------------------------------------------

export interface OldMachineHostInput {
  walnutId: string
  /** This machine's stable id (machine-id.ts): the credential is for it alone. */
  machineId: string
  /** The new leader's name for this machine in its `hosts` (the record is bound to it). */
  hostKey: string
  /** The new leader's door URLs (wss://, or ws:// to loopback), in the order this machine dials them. */
  doors: readonly string[]
  /** The floor a welcome must not be below (default: this leader's own number, epoch 0). */
  standing?: PermitPair
  /** Tests: this machine's id as the credential file checks it (default readMachineId). */
  thisMachine?: () => Promise<string>
}

/**
 * This machine's door credential for the new leader. Behind the outward door 'host-credential' (a
 * configure of a host: only the holder of the write permission mints one). The record goes into
 * auth.json (leader data: the final batch carries it, so the new leader's door knows this machine),
 * the host side into this machine's state dir (host-credential-file.ts, machine data). A second call
 * mints again (the old key is the record's `previous` for its grace).
 */
export async function prepareOldMachineAsHost(o: OldMachineHostInput): Promise<HookResult<{ keyId: string }>> {
  const doors = cleanDoorUrls(o.doors)
  if (doors.length === 0 || doors.length !== o.doors.length) {
    return { ok: false, why: `the new leader's doors are not doors a host may dial (${o.doors.map((u) => doorUrlRefusal(u) ?? 'a repeat').join('; ') || 'none'})` }
  }
  const [{ readMachineId }, { leaderPermitNumberForHosts }] = await Promise.all([import('../../machine-id.js'), import('../../session-channel/leader-permit.js')])
  const mine = await (o.thisMachine ?? readMachineId)().catch(() => '')
  if (mine !== o.machineId) return { ok: false, why: `the credential is for machine ${o.machineId}, and this is ${mine || 'a machine with no id'}` }
  try {
    if (leaderPermitActive()) assertOutwardDoor('host-credential', `host-credential:${o.machineId}`)
  } catch (err) { return { ok: false, why: why(err) } }
  const [{ mintHostCredential, dropHostCredential }, { writeHostCredentialFile }] = await Promise.all([
    import('../../session-channel/host-credentials.js'), import('../../session-channel/host-credential-file.js'),
  ])
  let minted: { verifyKey: string }
  try {
    minted = await mintHostCredential({ machineId: o.machineId, walnutId: o.walnutId, hostKey: o.hostKey })
  } catch (err) { return { ok: false, why: `the credential was not minted: ${why(err)}` } }
  const standing = o.standing ?? { permitNumber: leaderPermitNumberForHosts(), epoch: 0 }
  const kept = await writeHostCredentialFile(
    { walnutId: o.walnutId, machineId: o.machineId, verifyKey: minted.verifyKey, doors, permitNumber: standing.permitNumber, epoch: standing.epoch },
    o.thisMachine ? { thisMachine: o.thisMachine } : {},
  ).catch((err: unknown) => ({ ok: false as const, error: why(err) }))
  if (!kept.ok) {
    // A record this machine does not hold is no credential: taken back, nothing half made travels.
    await dropHostCredential(o.machineId).catch(() => false)
    return { ok: false, why: `this machine did not keep its credential: ${kept.error}${'why' in kept && kept.why ? ` (${kept.why})` : ''}` }
  }
  return { ok: true, keyId: doorKeyId(minted.verifyKey) }
}

/** Every host hears the new leader's doors now, under this leader's standing (each keeps them only from one not below what it holds). */
export async function pushNewLeaderDoors(doors: readonly string[]): Promise<HookResult<{ dialed: string[]; routed: string[]; failed: string[] }>> {
  const clean = cleanDoorUrls(doors)
  if (clean.length === 0) return { ok: false, why: 'no door a host may dial' }
  const { pushHostDoors } = await import('../../session-channel/leader-boot.js')
  const r = await pushHostDoors(clean)
  return { ok: true, dialed: r.dialed, routed: r.routed, failed: r.failed }
}

/**
 * The host network's member lists, told again now and every host's answer waited for (net-mac.ts
 * retellNet), so the flow can wait or refuse before the stop: a net host that missed this push
 * still lets in only this leader, and once this leader stops nobody tells it again.
 *   told             the net hosts that took the list
 *   missed           those that did not (not connected, refused, too old), each with why
 *   newLeaderLetIn   the record's new holder is on the lists this sync handed out: false when its
 *                    network id is not known here (pass it in `endpoints`: machine id to network
 *                    id); null with the network off or no record naming another holder. It says
 *                    nothing of whether the hosts took those lists: that is `missed`. The flow
 *                    goes on to the stop only with both: `missed` empty and `newLeaderLetIn` not false
 * `ok: false` only when the sync itself failed (this machine's walnut-net, the companion's list).
 */
export async function retellNetMembers(o: { endpoints?: Record<string, string> } = {}): Promise<HookResult<{ told: string[]; missed: Array<{ host: string; why: string }>; newLeaderLetIn: boolean | null }>> {
  const { getConfig } = await import('../../config-manager.js')
  if ((await getConfig() as { net?: { enabled?: boolean } }).net?.enabled !== true) return { ok: true, told: [], missed: [], newLeaderLetIn: null }
  const { retellNet } = await import('../../net/net-mac.js')
  const r = await retellNet(o.endpoints ? { endpoints: o.endpoints } : {})
  if (r.state.error) return { ok: false, why: r.state.error }
  return { ok: true, told: r.told, missed: r.missed, newLeaderLetIn: r.newLeaderLetIn }
}

/** Beside the home (machine data, `local/leader-switch/`): the host service a handover set up on this machine's daemon. */
export function hostServiceRecordFile(home: string): string {
  return path.join(home, 'local', 'leader-switch', 'host-service.json')
}

export interface OldMachineHostServiceInput {
  daemon?: OwnDaemon
  /** This home: the record beside it (hostServiceRecordFile) says what this handover set up. */
  home: string
  /**
   * The new leader's data dir (the switch's target home), the same string everywhere and never resolved
   * again (the new leader runs on it, side.ts): the home the service follows, the one this machine's
   * daemon keeps its spec under and the switch's service role here names (source-job.ts). Absent: this home.
   */
  leaderHome?: string
  walnutId: string
  /** The new leader's name for this machine (the replica's WALNUT_HOST_KEY). */
  hostKey: string
  /** The row of the new leader's config its manager acts through for this machine (old-machine-rows.ts); default hostKey. */
  rowKey?: string
  /** The loopback port the service listens on (never this server's own port). */
  port: number
  /** The row's label the new leader's manager gives it (manager deps.label: the row's label, else its key); default this machine's name. */
  label?: string
  /** The service's dirs (default: the ones the host-server manager would pick on this machine, oldMachineHostDirs). */
  dirs?: WalnutHostDirs
  /** The program and its leading args (default: this CLI, as the switch starts its servers). */
  program?: { command: string; prefix: string[] }
  /** The daemon hands the service this host's own `walnut` calls (follower-gateway-v1); default: as its daemon says. */
  gateway?: boolean
  switchId?: string
  /** The new leader's doors, as prepareOldMachineAsHost wrote them into this machine's credential. */
  doors?: readonly string[]
  /** Its settings tell it to dial the new leader's door (default: newLeaderOpensItsDoor). */
  dialLeaderDoor?: boolean
}

/** The home the old machine's service follows and is kept under (leaderHome, else this home). */
const followedHome = (o: Pick<OldMachineHostServiceInput, 'home' | 'leaderHome'>): string => o.leaderHome || path.resolve(o.home)

/**
 * Will the new leader open the door this machine's service would dial? Its door (`/host-door`,
 * session-channel/leader-boot.ts syncDoor) is open while the host-runs-sessions switch is on for any
 * host, read on its config, which is this config as the switch copies it; and the service has a door
 * to dial only when the new leader names one. Off: the service is not told to dial (no session side,
 * no dialer knocking on a closed door every minute).
 */
export async function newLeaderOpensItsDoor(doors: readonly string[] | undefined): Promise<boolean> {
  if (!doors || doors.length === 0) return false
  return (await import('../../session-channel/switch.js')).hostRunsSessionsAnyNow().catch(() => false)
}

/**
 * The dirs this Walnut's host service uses on this machine, as the host-server manager picks them on
 * any host (install.ts walnutDirsOf): under its root (WALNUT_HOST_SERVER_ROOT, else HOST_ROOT), the
 * shared dirs from before the split when this Walnut marked them its own, else its own dirs.
 * The manager also asks its record of that host; this machine was never this leader's host, so the
 * mark alone says it (read only: nothing is marked here).
 */
export async function oldMachineHostDirs(walnutId: string): Promise<WalnutHostDirs> {
  const { hostServerRootSpec } = await import('../../host-server/index.js')
  const spec = checkHostRoot(hostServerRootSpec() ?? HOST_ROOT)
  const root = spec.replace('$HOME', () => os.homedir())
  let mark = ''
  // Trimmed as the manager's shell check reads it ($(cat) drops a trailing newline).
  try { mark = fs.readFileSync(path.join(walnutDirs(root, null).dataDir, '.walnut-id'), 'utf8').trim() } catch { /* none */ }
  return walnutDirsOf(root, walnutId, mark === walnutId)
}

/** The spec `server.configure` takes: the ordinary host replica (replica-run.ts), as the host-server manager sends it. */
export async function oldMachineHostServiceSpec(o: OldMachineHostServiceInput): Promise<Record<string, unknown> & { cwd: string; log: string }> {
  const [{ hostProgramRun, hostServerEnvOf, withMachineWitnessDoor }, { serverCommand }, { pluginsKeepingTasks }, { hasCapability }] = await Promise.all([
    import('../../host-server/replica-run.js'), import('../../trial-start/process.js'),
    import('../../plugins/plugin-task-visibility.js'), import('../../capabilities.js'),
  ])
  const dirs = o.dirs ?? await oldMachineHostDirs(o.walnutId)
  const [command, ...prefix] = o.program ? [o.program.command, ...o.program.prefix] : serverCommand([])
  const leaderHome = followedHome(o)
  const env = hostServerEnvOf({ dataDir: dirs.dataDir, runDir: dirs.runDir, port: o.port, leaderHome, walnutId: o.walnutId, label: o.label ?? (os.hostname().split('.')[0] || 'host') })
  const run = hostProgramRun({ prefix, env, replica: true, hostKey: o.hostKey, gateway: o.gateway === true })
  // This machine's witness door goes on in it once the console takes this server's port (replica-run.ts).
  const runEnv = withMachineWitnessDoor(run.env, { door: hasCapability('witness-door'), idFile: process.env.WALNUT_MACHINE_ID_FILE })
  return { v: 1, home: leaderHome, walnutId: o.walnutId, command: command!, args: run.args, cwd: dirs.dataDir, env: runEnv, ...(run.fallback ? { fallback: run.fallback } : {}), log: dirs.logFile, port: o.port,
    // The manager's settings for a host with no tunnel placed there (manager.ts specOf), and the switch's own words
    // (replica/leader-switch-settings.ts): this service gets no config copy, so it serves the leader relay
    // (replica/leader-relay-entry.ts) for this machine, and, when the new leader opens its door, runs its session
    // side and dials it with the credential above (session-channel/switch.ts DIAL_LEADER_DOOR_SETTING), on no
    // environment variable.
    settings: { expose: null, exposeRetry: 0, pluginsKeepTasks: pluginsKeepingTasks(), leaderRelay: true, ...(o.dialLeaderDoor === true ? { dialLeaderDoor: true } : {}) } }
}

/**
 * This machine's daemon runs this Walnut's host service (B3's console replica is this service plus its
 * console door), kept under the new leader's home (`leaderHome`), the home the switch's service role
 * for this machine names, so this machine's one Walnut service starts from that spec alone. A daemon
 * older than OTHER_HOME_CAPABILITY keeps a follower only under its socket's own home: it gets the spec
 * under this home, as before (it runs as the daemon's child), and the service role then says the daemon
 * is too old (service-mode.ts). The record beside the home is written first and names the home the spec
 * is kept under (`specHome`), so a crash after the configure still leaves this home's next lead boot
 * what to take back, and where.
 */
export async function configureOldMachineHostService(o: OldMachineHostServiceInput): Promise<HookResult<{ status: unknown; specHome: string; service?: SwitchServiceRun }>> {
  if (!Number.isInteger(o.port) || o.port <= 0 || o.port > 65_535) return { ok: false, why: `not a port: ${o.port}` }
  try {
    const daemon = await ownDaemon(o.daemon)
    // A daemon that cannot say what it takes (no hasCapability) is taken for an older one.
    const older = !!o.leaderHome && !(typeof daemon.hasCapability === 'function' && daemon.hasCapability(OTHER_HOME_CAPABILITY))
    // This machine's own `walnut` calls go to the service while the leader is away when its daemon can hand them over,
    // as the new leader's manager sends it (manager.ts: the same capability), so taking it over changes nothing.
    const { FOLLOWER_GATEWAY_CAPABILITY } = await import('../../../providers/follower-gateway-core.js')
    const gateway = o.gateway ?? (typeof daemon.hasCapability === 'function' && daemon.hasCapability(FOLLOWER_GATEWAY_CAPABILITY))
    const spec = await oldMachineHostServiceSpec({ ...o, gateway, ...(older ? { leaderHome: undefined } : {}), dialLeaderDoor: o.dialLeaderDoor ?? await newLeaderOpensItsDoor(o.doors) })
    const specHome = String(spec.home)
    for (const d of [spec.cwd, path.dirname(spec.log), String((spec.env as Record<string, string>).WALNUT_DAEMON_DIR)]) fs.mkdirSync(d, { recursive: true, mode: 0o700 })
    const file = hostServiceRecordFile(o.home)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, JSON.stringify({ v: 1, home: path.resolve(o.home), specHome, walnutId: o.walnutId, hostKey: o.hostKey, port: o.port, ...(older ? { olderDaemon: OTHER_HOME_CAPABILITY } : {}), ...(o.switchId ? { switchId: o.switchId } : {}), at: new Date().toISOString() }))
    const reply = await daemon.send('server.configure', { home: specHome, spec }, 15_000)
    if (reply.ok !== true) return { ok: false, why: `this machine's Walnut server refused the host service: ${String(reply.error ?? 'refused')}` }
    // What the new leader's manager takes over as it runs (host-server/switch-held.ts): only a spec kept under its home.
    return { ok: true, status: reply.status, specHome, ...(older ? {} : { service: await serviceRunOf(spec, o.port, o.rowKey ?? o.hostKey) }) }
  } catch (err) { return { ok: false, why: why(err) } }
}

/** The program of `spec` as the new leader's manager keeps it (switch-held.ts), named by this server's own build. */
async function serviceRunOf(spec: Record<string, unknown>, port: number, rowKey: string): Promise<SwitchServiceRun> {
  const [{ buildIdOf }, { getBuildInfo }] = await Promise.all([import('../../companion-build/wire.js'), import('../../../lib/build-info.js')])
  const fallback = spec.fallback as SwitchServiceRun['fallback'] | undefined
  return {
    id: buildIdOf(getBuildInfo()), command: String(spec.command), args: spec.args as string[], env: spec.env as Record<string, string>,
    ...(fallback ? { fallback } : {}), cwd: String(spec.cwd), log: String(spec.log), port, settings: spec.settings as Record<string, unknown>, rowKey,
  }
}

/**
 * The home the record beside `home` says its host service is kept under (`specHome`; no record, or one
 * from before the field: `home`). A record that cannot be read throws: the spec it names is never
 * taken back by this home instead, without a word, while the one under the record's home runs on.
 */
async function recordedSpecHome(home: string): Promise<string> {
  const file = hostServiceRecordFile(home)
  const text = await fs.promises.readFile(file, 'utf8').catch((err: NodeJS.ErrnoException) => (err.code === 'ENOENT' ? null : Promise.reject(err)))
  if (text === null) return home
  let r: unknown
  try { r = JSON.parse(text) } catch { r = null }
  if (!r || typeof r !== 'object') throw new Error(`the switch's record of the host service (${file}) cannot be read: it and the spec it names are left as they are`)
  const at = (r as { specHome?: unknown }).specHome
  return typeof at === 'string' && at ? at : home
}

// ---- before the stop ------------------------------------------------------------------------

/**
 * This machine's daemon drops this Walnut's trigger set and its bridge (the switch's part of the
 * leaving duties, providers/daemon-leave.ts SWITCH_DROPS; and this server pushes neither again until
 * it exits: own-bridge-hold.ts; a trigger push past the handover is refused by the outward door
 * 'trigger-arm'). Both answers are returned; one that failed says so.
 */
export async function dropOwnDaemonDuties(o: { daemon?: OwnDaemon; home: string }): Promise<HookResult<{ triggers: boolean; bridge: boolean }>> {
  const [{ holdOwnBridge }, { sendOff, SWITCH_DROPS }] = await Promise.all([import('../own-bridge-hold.js'), import('../../../providers/daemon-leave.js')])
  holdOwnBridge(true)
  const d = await ownDaemon(o.daemon)
  const home = path.resolve(o.home)
  const replies = await Promise.all(SWITCH_DROPS.map((id) => sendOff(d, id, home, { timeoutMs: 20_000 })))
  const failed = SWITCH_DROPS.flatMap((id, i) => (replies[i]!.ok === true ? [] : [`${SWITCH_WORDS[id]}: ${String(replies[i]!.error ?? 'refused')}`]))
  if (!failed.length) return { ok: true, triggers: true, bridge: true }
  return { ok: false, why: failed.join('; ') }
}

/** How the switch names each duty it drops in its answer. */
const SWITCH_WORDS: Readonly<Record<string, string>> = { triggers: 'the trigger set', bridge: 'the bridge' }

/**
 * The switch rolled back while this server runs on (its handover cancelled before the stop): the
 * bridge hold ends and its own daemon gets this Walnut's trigger set and bridge again, as a boot's
 * link pushes them (the trigger push asks the daemon first, so the set crosses again only when the
 * drop took it). A rollback through a restart needs none of this.
 */
export async function restoreOwnDaemonDuties(o: { daemon?: { recheckTriggers(): void; pushBridgeConfig(): void } } = {}): Promise<HookResult> {
  const { holdOwnBridge } = await import('../own-bridge-hold.js')
  holdOwnBridge(false)
  try {
    const d = o.daemon ?? await (await import('../../hosts/link.js')).link('__local__')
    d.recheckTriggers()
    d.pushBridgeConfig()
    return { ok: true }
  } catch (err) { return { ok: false, why: why(err) } }
}

/**
 * The companion hears now that this leader goes down for the commit window (capped at 5 minutes):
 * the restart heartbeat with `restartingMs`, sent at once, and the regular heartbeats stop, so no
 * later beat clears it. Call it BEFORE the handover record: from that record on this machine may not
 * act, and the outward door `companion-upload` refuses every heartbeat (events-v1.ts), so a notice
 * sent at the stop never leaves (measured, tests/helpers/leader-switch-companion-follow.ts).
 * Returns what the notice said (null: nothing sent). A handover refused or cancelled after it:
 * withdrawSwitchStop.
 */
export async function announceSwitchStop(commitWindowMs: number, o: { maxWaitMs?: number } = {}): Promise<number | null> {
  const { setRestartNotice, announceLeaderRestart, leaderHeartbeatRunning } = await import('../primary-leader.js')
  const ms = setRestartNotice(commitWindowMs)
  if (ms === null) return null
  // The notice stops the regular heartbeats: withdrawSwitchStop starts them again only if they ran.
  if (leaderHeartbeatRunning()) heartbeatStoppedBySwitch = true
  await announceLeaderRestart(o.maxWaitMs ?? 1_500)
  return ms
}

/** announceSwitchStop stopped this process's regular heartbeats (they ran when it was called). */
let heartbeatStoppedBySwitch = false

/**
 * The switch did not stop this leader after all (a refused or cancelled handover): the notice is
 * withdrawn, and the heartbeats beat again if announceSwitchStop stopped them (never where they did
 * not run: no notice sent, or a boot policy with no heartbeat).
 */
export async function withdrawSwitchStop(): Promise<{ restarted: boolean; stop: () => void }> {
  const { setRestartNotice, startLeaderHeartbeat } = await import('../primary-leader.js')
  setRestartNotice(null)
  if (!heartbeatStoppedBySwitch) return { restarted: false, stop: () => {} }
  heartbeatStoppedBySwitch = false
  return { restarted: true, stop: startLeaderHeartbeat().stop }
}

// ---- the first time this home's server leads -----------------------------------------------

/**
 * This machine's own door credential goes: its record in auth.json (a leader verifies no door of
 * its own machine) and the host side this machine dials with (a leader dials no door). Each part
 * tried; `failed` says which did not go.
 */
async function dropOwnCredential(machineId: string, walnutId: string): Promise<{ record: boolean; file: boolean; failed: string[] }> {
  const [{ dropHostCredential }, { hostCredentialFile }] = await Promise.all([
    import('../../session-channel/host-credentials.js'), import('../../session-channel/host-credential-file.js'),
  ])
  const failed: string[] = []
  const record = await dropHostCredential(machineId).catch((err: unknown) => { failed.push(`the credential: ${why(err)}`); return false })
  let file = false
  try {
    const f = hostCredentialFile(walnutId)
    file = fs.existsSync(f)
    fs.rmSync(f, { force: true })
  } catch (err) { failed.push(`the host side of the credential: ${why(err)}`); file = false }
  return { record, file, failed }
}

export interface SwitchLeftovers { console: boolean; hostService: boolean; credential: boolean; credentialFile: boolean }

/**
 * What a switch left on this machine, taken back the first time this home's server leads (boot.ts
 * onFirstLead), whichever way it came to lead: at boot, or later from waiting for the witnesses (a
 * restart after a cut that lost them too, in the B2b design). A crash after any step before the
 * handover record, or a rollback after it, so converges at the next lead. Each part looks for what
 * it takes back itself, so no other record has to be written first:
 *   - this machine's console from a handover (console-credential.ts withdrawConsole);
 *   - the host service on this machine's daemon (removeSwitchHostService: its record beside the
 *     home, or a home a switch promoted);
 *   - this machine's own door credential, its record in auth.json and the host side, wherever
 *     either is (a leader verifies no door of its own machine and dials none).
 * Each part tried; the answer says what went and what failed.
 */
export async function takeBackSwitchLeftovers(o: {
  home: string
  /** This machine's id in the permit (the console's device is named for it). */
  machine: string
  daemon?: OwnDaemon
  /** Tests: this machine's id as its credential names it (default machine-id.ts readMachineId) and this Walnut's id (default getInstanceId). */
  machineId?: () => Promise<string>
  walnutId?: () => Promise<string>
}): Promise<HookResult<SwitchLeftovers>> {
  const home = path.resolve(o.home)
  const failed: string[] = []
  const out: SwitchLeftovers = { console: false, hostService: false, credential: false, credentialFile: false }
  try {
    const { withdrawConsole } = await import('./console-credential.js')
    const w = await withdrawConsole({ home, machine: o.machine })
    out.console = w.device || w.files.length > 0
  } catch (err) { failed.push(`the console: ${why(err)}`) }
  const hs = await removeSwitchHostService({ home, ...(o.daemon ? { daemon: o.daemon } : {}) })
  if (hs.ok) out.hostService = hs.removed
  else failed.push(`the host service: ${hs.why}`)
  try {
    const [machineId, walnutId] = await Promise.all([
      (o.machineId ?? (async () => (await import('../../machine-id.js')).readMachineId()))(),
      (o.walnutId ?? (async () => (await import('../../device-store.js')).getInstanceId()))(),
    ])
    const own = await dropOwnCredential(machineId, walnutId)
    out.credential = own.record
    out.credentialFile = own.file
    failed.push(...own.failed)
  } catch (err) { failed.push(`this machine's credential: ${why(err)}`) }
  return failed.length ? { ok: false, why: failed.join('; ') } : { ok: true, ...out }
}


/**
 * Take back a host service of this Walnut on this machine's own daemon that a switch left: the one a
 * handover set up (its record beside the home: a rollback), or, in a home a switch promoted, one an
 * earlier leader set up here when this machine was its host (a switch back; the declared move made
 * that leader's home this one on the daemon). Nothing in a home that took no part in a switch.
 */
export async function removeSwitchHostService(o: { daemon?: OwnDaemon; home: string }): Promise<HookResult<{ removed: boolean }>> {
  const home = path.resolve(o.home)
  const { promotedFile } = await import('./records.js')
  const ours = fs.existsSync(hostServiceRecordFile(home))
  if (!ours && !fs.existsSync(promotedFile(home))) { void healthOf().then((h) => h.noteHostServiceRecord(null)); return { ok: true, removed: false } }
  return takeBackHostService(o.daemon, home)
}
const healthOf = () => import('../home-busy-health.js')

/** The host service of `home` on this machine's daemon goes (under the home its record names), and the record beside the home with it. */
async function takeBackHostService(daemon: OwnDaemon | undefined, home: string): Promise<HookResult<{ removed: boolean }>> {
  try {
    const d = await ownDaemon(daemon)
    // A record that cannot be read is said on Walnut Health too; the next take-back that goes through clears it.
    const at = await recordedSpecHome(home).catch(async (err: unknown) => { (await healthOf()).noteHostServiceRecord({ file: hostServiceRecordFile(home), why: why(err) }); throw err })
    const st = await d.send('server.status', { home: at }, 10_000)
    if (st.ok !== true) return { ok: false, why: `this machine's Walnut server did not say what runs for this home: ${String(st.error ?? 'no answer')}` }
    // Sent whatever the state says: a spec adopted and not started yet reads 'off' (host-server-core.ts statusOf).
    const r = await d.send('server.configure', { home: at, spec: null }, 15_000)
    if (r.ok !== true) return { ok: false, why: `this machine's Walnut server kept the host service: ${String(r.error ?? 'refused')}` }
    fs.rmSync(hostServiceRecordFile(home), { force: true })
    void healthOf().then((h) => h.noteHostServiceRecord(null))
    return { ok: true, removed: ((st.status as { state?: string } | undefined)?.state ?? 'off') !== 'off' }
  } catch (err) { return { ok: false, why: why(err) } }
}

// ---- a handover that did not happen, while this server runs on ------------------------------

/**
 * The switch rolled back and this server leads on with no restart (its handover refused, or cancelled
 * before the stop): every step above is taken back here, as the first lead after a restart does
 * (takeBackSwitchLeftovers), and what only a running server holds with them. The host service
 * a handover set up (its record), this machine's credential for the new leader (the record in
 * auth.json, and the host side), the bridge hold with the trigger set and bridge pushed again, and the
 * restart notice withdrawn. Each step is tried; the answer lists what failed.
 */
export async function undoHandoverHostSteps(o: {
  home: string
  walnutId: string
  machineId: string
  daemon?: OwnDaemon & { recheckTriggers(): void; pushBridgeConfig(): void }
}): Promise<HookResult<{ hostService: boolean; credential: boolean }>> {
  const home = path.resolve(o.home)
  const failed: string[] = []
  let hostService = false
  if (fs.existsSync(hostServiceRecordFile(home))) {
    const r = await takeBackHostService(o.daemon, home)
    if (r.ok) hostService = r.removed
    else failed.push(`the host service: ${r.why}`)
  }
  const own = await dropOwnCredential(o.machineId, o.walnutId)
  failed.push(...own.failed)
  const credential = own.record
  const duties = await restoreOwnDaemonDuties(o.daemon ? { daemon: o.daemon } : {})
  if (!duties.ok) failed.push(`the trigger set and bridge: ${duties.why}`)
  try { await withdrawSwitchStop() } catch (err) { failed.push(`the heartbeat: ${why(err)}`) }
  return failed.length ? { ok: false, why: failed.join('; ') } : { ok: true, hostService, credential }
}
