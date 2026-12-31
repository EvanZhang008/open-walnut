/**
 * Daemon commands over a host's door (docs/reference/leader-switch.md, "What does not work on a host
 * reached only through a door"), behind the experiment `door_daemon_calls`. A door host dialed its
 * leader (host-dialer.ts) and the leader has no daemon link to it, so the four features that are one
 * daemon command each (host_exec, host_http, host_mcp, the host facts probe) ride the dialed socket's
 * call frames instead: the leader (core/hosts/door-daemon-link.ts) calls `/host-api/daemon/<command>`,
 * and the host's Walnut service answers it here by sending that ONE command to its own daemon.
 *
 *   POST /host-api/daemon/<command>     {params, timeoutMs, standing, enabled}  -> 200 the daemon's reply as it came
 *   POST /host-api/daemon/capabilities  {standing, enabled}                     -> 200 {ok: true, capabilities, taskDirRoot}
 *
 * This file is the one allowlist both sides read (DOOR_DAEMON_COMMANDS). Every call is refused unless
 * all of these hold, in this order:
 *   - the experiment is on for this host (hostDoorDaemonFlag), which the leader's switch decides: a
 *     host replica program reads its config copy (a copy of the leader's own config); a service that
 *     keeps no copy (the plain host server keeps none of the copies, and the service a leader switch
 *     leaves on the old machine gets none) follows the leader's word in the call (`enabled: true`,
 *     which the leader sends only with the experiment on there); a host whose copy says off still
 *     refuses. Off, or no word, the answer is the one a prefix nobody allowed gets (403 not_callable,
 *     door-calls.ts), so the leader falls back to its daemon link as before;
 *   - POST, a command on the allowlist (else 403 not_callable) and a well formed body (400);
 *   - the caller's standing passes this host's check (standingRefusal, else 403 not_permit_holder): it
 *     is not below the highest permit this host has seen nor below the one the socket's welcome
 *     proved, and the caller does not itself report that it is not the holder (its own machine and
 *     the holder its record names, both from the call's body: during a handover the machine handing
 *     over reports the new holder, so it is refused). The host keeps no record of its own to compare
 *     them with, and the machine is not bound to the handshake, so two machines holding the door key
 *     at the same permit are not told apart here;
 *   - a command the allowlist carries only in one shape (`only`: fs.readRange, keep's read of one
 *     task's pointer under this daemon's task directory root) has that shape, else 403 not_callable
 *     (before any look at the disk);
 *   - a working folder or path the command takes (`paths` in the allowlist; an absent cwd is the
 *     daemon's home) is not inside a Walnut data home that was or is being handed over (its
 *     local/leader-switch/handed-over.json, lib/leader-home-gate.ts handedOverHomeAt): 409 HOME_HANDED_OVER.
 * The user's grant, the host's hard stop, the caps and the sound and dialog guards stay on the leader,
 * before anything is sent (host-exec.ts and the rest go through their own gate, then their dial).
 *
 * Every call has a deadline: the daemon's reply by `timeoutMs` (at most MAX_TIMEOUT_MS) plus a short
 * grace, else 504 with what did not answer. No link to the daemon now: 503 no_daemon_link.
 */
import os from 'node:os'
import path from 'node:path'
import { comparePermit, isPermitPair, type PermitPair } from './permit-pair.js'
import { allowDoorCallPrefix, type DoorPeer } from './door-calls.js'
import type { HandedOverHome } from '../../lib/leader-home-gate.js'
import { isKeepPointerRead } from '../hosts/host-exec-keep.js'
import type { ExperimentalFlags } from '../experimental.js'

export const DOOR_DAEMON_PREFIX = '/host-api/daemon/'
/** The route that answers the host daemon's capabilities (no daemon command of that name exists). */
export const DOOR_DAEMON_CAPABILITIES = 'capabilities'
export const DOOR_DAEMON_EXPERIMENT = 'door_daemon_calls'

/** One allowlisted command: its folder parameters, and the only requests of it the door carries. */
export interface DoorCommand {
  /** Parameters that name a folder or file on the host (checked against handed-over homes). */
  readonly paths: readonly string[]
  /** When set, the door carries only the requests it accepts (`taskDirRoot`: the host daemon's). */
  readonly only?: (params: Record<string, unknown>, taskDirRoot: string | null) => boolean
}

/**
 * THE allowlist: the daemon commands a leader may send through a host's door, and the parameters of
 * each that name a folder on the host (checked against handed-over homes). Exactly the commands
 * host-exec.ts, host-exec-jobs.ts, host-exec-wait.ts, host-exec-keep.ts, host-http.ts, host-mcp.ts and
 * the facts probe (transfer/daemon-transfer-client.ts probeHostFacts) send;
 * tests/core/session-channel/door-daemon.test.ts reads those files and fails on one this list does not name.
 */
export const DOOR_DAEMON_COMMANDS: Readonly<Record<string, DoorCommand>> = Object.freeze({
  'exec.run': { paths: ['cwd'] },
  'exec.read': { paths: [] },
  'exec.kill': { paths: [] },
  'exec.list': { paths: [] },
  'http.request': { paths: [] },
  'mcp.list': { paths: ['cwd'] },
  'mcp.tools': { paths: ['cwd'] },
  'mcp.call': { paths: ['cwd'] },
  'mcp.result': { paths: [] },
  'host.facts': { paths: [] },
  // keep's pointer (a generation and a folder), so a keep run starts where the last one ended, as on a daemon link.
  'fs.readRange': { paths: ['path'], only: isKeepPointerRead },
})

export function isDoorDaemonCommand(cmd: unknown): cmd is string {
  return typeof cmd === 'string' && Object.hasOwn(DOOR_DAEMON_COMMANDS, cmd)
}

/** Does the door carry this request (the allowlist and its `only`)? The leader asks before it sends, the host again. */
export function doorCarries(cmd: string, params: Record<string, unknown>, taskDirRoot: string | null): boolean {
  if (!isDoorDaemonCommand(cmd)) return false
  const only = DOOR_DAEMON_COMMANDS[cmd]!.only
  return !only || only(params, taskDirRoot)
}

/** A daemon's task directory root as the door tells it (an absolute path), or null. */
export function taskDirRootOf(conn: { taskDirRoot?: unknown } | null | undefined): string | null {
  const root = conn?.taskDirRoot
  return typeof root === 'string' && root.startsWith('/') ? root : null
}

/** The route of one allowlisted command (or the capabilities route). */
export function doorDaemonPath(cmd: string): string {
  return DOOR_DAEMON_PREFIX + cmd
}

/** One call's deadline when none is given, and the longest any may ask (an MCP call holds up to 10 minutes). */
export const DEFAULT_TIMEOUT_MS = 60_000
export const MAX_TIMEOUT_MS = 15 * 60_000
/** What the host waits past a call's own deadline for the daemon's reply before it answers 504. */
export const HOST_GRACE_MS = 2_000

/**
 * The caller's standing as it sends it with every call: its own machine, the holder its current
 * permit record names, and its pair (channel.ts PermitPair). With no permit running, the holder is
 * its own machine (leader-boot.ts standingNow).
 */
export interface DoorStanding { machine: string; holder: string; permitNumber: number; epoch: number }

const MACHINE_RE = /^[A-Za-z0-9._:-]{1,128}$/

/**
 * Why a call with `standing` is not from the write permission's current holder, or null when it is.
 * `floor`: the highest standing this host has seen and the one the socket's welcome proved.
 */
export function standingRefusal(standing: unknown, floor: readonly PermitPair[]): string | null {
  const s = standing as Partial<DoorStanding> | null
  if (!s || typeof s !== 'object') return 'no standing'
  if (typeof s.machine !== 'string' || !MACHINE_RE.test(s.machine) || typeof s.holder !== 'string' || !MACHINE_RE.test(s.holder)) return 'no standing'
  const pair = { permitNumber: s.permitNumber, epoch: s.epoch }
  if (!isPermitPair(pair)) return 'no standing'
  if (s.machine !== s.holder) return `machine ${s.machine} does not hold the write permission (its record names ${s.holder})`
  for (const f of floor) if (comparePermit(pair, f) < 0) return 'a newer leader stands here (stale permit)'
  return null
}

/** The host's own daemon as this answer uses it: one command, and the capabilities and task directory root its hello named. */
export interface DoorDaemonConn {
  send(cmd: string, params: Record<string, unknown>, timeoutMs?: number): Promise<unknown>
  capabilityList?(): readonly string[]
  readonly taskDirRoot?: string | null
}

export interface DoorDaemonDeps {
  /** Whether the experiment `door_daemon_calls` is on here, or null with no config copy here (the leader's word decides). */
  enabled(): Promise<boolean | null>
  /** The highest leader standing this host has seen (its fact log's permitPair). */
  seenPermit(): PermitPair
  /** This host's own daemon now, or null when it is not linked. */
  daemon(): Promise<DoorDaemonConn | null>
  /** The handed-over home at `cwd` or above it (default: lib/leader-home-gate.ts handedOverHomeAt). */
  homeMark?(cwd: string): Promise<HandedOverHome | null>
  /** Where `~` and an absent cwd point (default: this process's home). */
  homeDir?(): string
  /** Past a call's deadline (default HOST_GRACE_MS). */
  graceMs?: number
  log?: (level: 'info' | 'warn', msg: string, data?: Record<string, unknown>) => void
}

type Answer = { status: number; body: unknown }
const refuse = (status: number, error: string, more: Record<string, unknown> = {}): Answer => ({ status, body: { ok: false, error, ...more } })
const NOT_CALLABLE = (): Answer => refuse(403, 'not_callable')

/** The folder a path parameter names on this host, with `~` expanded; null when it is not one this check can read (the daemon refuses it). */
function folderOf(raw: unknown, home: string): string | null {
  const v = typeof raw === 'string' && raw.trim() ? raw.trim() : home
  const abs = v === '~' ? home : v.startsWith('~/') ? path.join(home, v.slice(2)) : v
  return path.isAbsolute(abs) ? abs : null
}

/** Settles within `ms`, or null when it did not. */
export async function within<T>(p: Promise<T>, ms: number): Promise<{ value: T } | null> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([p.then((value) => ({ value })), new Promise<null>((r) => { timer = setTimeout(() => r(null), ms); timer.unref?.() })])
  } finally {
    clearTimeout(timer)
  }
}

/** The answer of one call frame on `/host-api/daemon/*` (see the header for every check). */
export async function answerDoorDaemonCall(method: string, pathname: string, body: unknown, from: DoorPeer, d: DoorDaemonDeps): Promise<Answer> {
  const b = body as { params?: unknown; timeoutMs?: unknown; standing?: unknown; enabled?: unknown } | null
  const shaped = !!b && typeof b === 'object' && !Array.isArray(b)
  // A config copy that cannot be read counts as off: the answer it always had. No copy: the leader's word.
  const own = await d.enabled().catch(() => false)
  if (!(own ?? (shaped && b.enabled === true))) return NOT_CALLABLE()
  if (method !== 'POST') return refuse(404, 'not_found')
  const name = pathname.slice(DOOR_DAEMON_PREFIX.length)
  const caps = name === DOOR_DAEMON_CAPABILITIES
  if (!caps && !isDoorDaemonCommand(name)) return NOT_CALLABLE()
  if (!shaped) return refuse(400, 'bad_request')
  const why = standingRefusal(b.standing, [d.seenPermit(), ...(from.permit ? [from.permit] : [])])
  if (why) {
    d.log?.('warn', 'door daemon calls: refused a caller that does not hold the write permission now', { command: name, why })
    return refuse(403, 'not_permit_holder', { why })
  }
  const timeoutMs = typeof b.timeoutMs === 'number' && Number.isFinite(b.timeoutMs) && b.timeoutMs > 0 ? Math.min(Math.round(b.timeoutMs), MAX_TIMEOUT_MS) : DEFAULT_TIMEOUT_MS
  const params = b.params === undefined ? {} : b.params
  if (!caps && (!params || typeof params !== 'object' || Array.isArray(params))) return refuse(400, 'bad_request')
  // The host's daemon, asked once (a command carried only in one shape needs its task directory root first).
  let linked: { conn: DoorDaemonConn | null } | undefined
  const daemonNow = async () => (linked ??= { conn: (await within(d.daemon().catch(() => null), Math.min(timeoutMs, 5_000)))?.value ?? null }).conn
  const NO_DAEMON = (): Answer => refuse(503, 'no_daemon_link', { code: 'no_daemon_link', message: 'this host\'s Walnut server has no link to its process manager now' })
  // The shape first: a request the door does not carry costs no look at the disk, and its answer says
  // nothing of where a handed-over home is.
  if (!caps && DOOR_DAEMON_COMMANDS[name]!.only) {
    const conn = await daemonNow()
    if (!conn) return NO_DAEMON()
    if (!doorCarries(name, params as Record<string, unknown>, taskDirRootOf(conn))) return NOT_CALLABLE()
  }
  if (!caps) {
    const home = (d.homeDir ?? os.homedir)()
    const mark = d.homeMark ?? (await import('../../lib/leader-home-gate.js')).handedOverHomeAt
    for (const key of DOOR_DAEMON_COMMANDS[name]!.paths) {
      const folder = folderOf((params as Record<string, unknown>)[key], home)
      if (folder === null) continue
      const marked = await mark(folder)
      if (marked) {
        const { homeHandedOverRefusal } = await import('../../lib/leader-home-gate.js')
        d.log?.('warn', 'door daemon calls: refused a command in a handed-over data home', { command: name, home: marked.home, state: marked.state })
        return { status: 409, body: { ok: false, ...homeHandedOverRefusal(name, marked) } }
      }
    }
  }
  const grace = d.graceMs ?? HOST_GRACE_MS
  const conn = await daemonNow()
  if (!conn) return NO_DAEMON()
  if (caps) return { status: 200, body: { ok: true, capabilities: [...(conn.capabilityList?.() ?? [])], taskDirRoot: taskDirRootOf(conn) } }
  try {
    const reply = await within(conn.send(name, params as Record<string, unknown>, timeoutMs), timeoutMs + grace)
    if (!reply) return refuse(504, `this host's Walnut server did not answer ${name} in ${timeoutMs} ms`, { code: 'daemon_timeout' })
    return { status: 200, body: reply.value }
  } catch (err) {
    return refuse(502, err instanceof Error ? err.message : String(err), { code: 'daemon_failed' })
  }
}

/**
 * Let the leader's call frames reach `/host-api/daemon/*` on the socket this host dialed (host-boot.ts,
 * beside the dialer). The prefix is allowed for the life of the dialer; each call reads the experiment
 * again, so off answers as an unallowed prefix. Returns the undo.
 */
export function serveDoorDaemonCalls(d: DoorDaemonDeps): () => void {
  return allowDoorCallPrefix(DOOR_DAEMON_PREFIX, (method, pathname, body, from) => answerDoorDaemonCall(method, pathname, body, from, d))
}

/** Is `door_daemon_calls` on in this process's config (the leader's, or a host's copy of it)? */
export async function doorDaemonCallsOn(): Promise<boolean> {
  try {
    const [{ getConfig }, { experimentalEnabled }] = await Promise.all([import('../config-manager.js'), import('../experimental.js')])
    return experimentalEnabled((await getConfig({ view: true })).experimental, DOOR_DAEMON_EXPERIMENT)
  } catch {
    return false
  }
}

/**
 * The experiment as a host's service reads it (host-boot.ts): a host replica program's config copy's
 * word, or null when it keeps no copy (then the leader's word in each call decides:
 * answerDoorDaemonCall). The plain host server keeps none of the copies (server-role.ts
 * isHostReplicaProgram), and its own config.yaml is not its leader's: null too. A copy that cannot be
 * read is off.
 */
export async function hostDoorDaemonFlag(): Promise<boolean | null> {
  try {
    const { isHostReplicaProgram } = await import('../server-role.js')
    if (!isHostReplicaProgram()) return null
    const [{ readConfigCopy }, { experimentalEnabled }] = await Promise.all([import('../replication/kinds/config.js'), import('../experimental.js')])
    const copy = await readConfigCopy()
    if (copy === null) return null
    return experimentalEnabled(copy.experimental as ExperimentalFlags | undefined, DOOR_DAEMON_EXPERIMENT)
  } catch {
    return false
  }
}
