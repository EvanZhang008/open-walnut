/**
 * How DaemonConnection reaches a `transport: net` host (docs/reference/host-network.md):
 * this Mac's own walnut-net (supervised by its local daemon, providers/net-core.ts)
 * opens a loopback port that carries one connection to that machine's daemon, direct
 * or through the user's relay. The daemon on the far side only lets in members, so the
 * port is the whole route: no SSH, no tunnel of ours.
 */
import { log } from '../../logging/index.js'
import { link } from './link.js'
import { needCapability } from '../../providers/daemon-capability-need.js'
import { netLinkHasPath, netLinkUp } from '../net/net-link-up.js'
import { NO_RELAY_WORDS } from '../net/net-relay.js'

const FORWARD_TIMEOUT_MS = 30_000

/** A loopback port on this machine that reaches `endpoint`'s daemon. */
export async function netForwardPort(endpoint: string, host: string): Promise<number> {
  const local = await link('__local__')
  if (!needCapability(local, 'net-v1')) {
    throw new Error(`${host} is on the host network, and this machine's Walnut server has no host network yet; restart Walnut to update it`)
  }
  const r = await local.send('net.forward', { to: endpoint }, FORWARD_TIMEOUT_MS) as { ok?: boolean; port?: number; error?: string }
  if (!r.ok || !Number.isInteger(r.port) || (r.port ?? 0) <= 0) {
    throw new Error(`Host network: ${host} did not answer (${r.error ?? 'no route'})`)
  }
  return r.port as number
}

const STATUS_TIMEOUT_MS = 5_000
/**
 * How long the server waits for `net.recheck`: the process manager's worst case is its first look
 * (the cue, 3 s, or a wake's hello, 5 s), the hellos after it (30 s without an answer, NET_SILENT_END_MS,
 * and the one under way then, 5 s) and the wait for the next walnut-net (15 s, net-core-commands.ts),
 * 50 s; with room over it, so the answer that lets links redial early is
 * never cut off just before it comes (tests/core/hosts/net-link.test.ts pins the relation).
 */
export const RECHECK_TIMEOUT_MS = 60_000
/**
 * A wake's look runs one at a time and at most once in this long: a loop stall read as a wake never
 * asks walnut-net more often. A network change's cue is never dropped (a wake's address often comes
 * in two steps, 10 s apart, and the second is the one that matters): one sent while another is in
 * flight goes once that one answers. Whether walnut-net is judged hung is the process manager's, one
 * judgment at a time and never of one 30 s young.
 */
export const NET_SIGNAL_LOOK_MIN_MS = 15_000
const lastLook = new Map<string, { at: number; inFlight: boolean; slept: boolean; pending: (() => void) | null }>()

/** Tests: forget the last looks. */
export function _resetNetSignalLooksForTest(): void { lastLook.clear() }

/**
 * What a signal's look found: `sent` the network-change cue went; `restarted` walnut-net was hung and
 * ended; `ready` the next one is up (only then do links redial on it).
 */
export interface NetSignalLook { sent: boolean; restarted: boolean; ready: boolean }

/**
 * This machine's network changed (host-wake-signal.ts): its walnut-net is told, so it looks at
 * the network again and dials every member fresh at once (`net.recheck`, capability
 * net-recheck-v1). Without this cue a link whose path has died reads as linked until
 * QUIC's 30 s idle timeout. False when this machine's server or walnut-net cannot take it.
 * `onRestarted`: the cue found walnut-net hung, so it was started again (net-wake-check-v1).
 */
export async function netNetworkChanged(opts: { onRestarted?: () => void } = {}): Promise<boolean> {
  const r = await netSignalLook('network', 'net-recheck-v1', {}, opts.onRestarted)
  return r?.sent === true
}

/**
 * This machine woke (host-wake-signal.ts): its walnut-net is looked at once (`net.recheck {wake:
 * true}`, capability net-wake-check-v1), not told of a network change (it sees its own sleep). One
 * that does not answer two looks is ended and started again by this machine's process manager, and
 * `onRestarted` runs once the next is up. walnut-net can hang through a sleep's dark wakes, and
 * without this look only the hold (net-adopt.ts) would end it, well after the wake.
 */
export function netWakeLook(opts: { onRestarted?: () => void; confirmed?: boolean; slept?: boolean } = {}): Promise<NetSignalLook | null> {
  return netSignalLook('wake', 'net-wake-check-v1', { wake: true, ...(opts.slept || opts.confirmed ? { slept: true } : {}) }, opts.onRestarted, opts.confirmed === true)
}

/**
 * `slept` (in params): a sleep was seen behind the wake, so its links are gone and two misses end a hung
 * walnut-net; with none seen it may be a loop stall on a starved machine (net-core-commands.ts).
 * `confirmed`: a wake the clocks or macOS confirm (host-wake-signal.ts HostSignalDetail), never a loop
 * stall: NET_SIGNAL_LOOK_MIN_MS does not hold it back (a lid can open within that time of a dark
 * wake's look, and a walnut-net that stopped answering in between must be looked at again at once).
 */
async function netSignalLook(signal: 'wake' | 'network', cap: string, params: Record<string, unknown>, onRestarted?: () => void, confirmed = false): Promise<NetSignalLook | null> {
  try {
    const local = await link('__local__')
    if (!local.hasCapability(cap)) return null
    const last = lastLook.get(signal)
    const now = Date.now()
    // A wake from a sleep never waits on the look of one with none seen, which may go on for 30 s: it hurries that one.
    const slept = params.slept === true
    if (last?.inFlight && !(slept && !last.slept)) {
      // A network change, or a confirmed wake (a lid opened while the dark wake's look still waits on a
      // walnut-net that stopped answering), goes once the look in flight answers (one, however many came).
      if (signal === 'network' || confirmed) last.pending = () => { void netSignalLook(signal, cap, params, onRestarted, confirmed) }
      return null
    }
    if (signal === 'wake' && !confirmed && !last?.inFlight && last && now - last.at < NET_SIGNAL_LOOK_MIN_MS) return null
    const entry: { at: number; inFlight: boolean; slept: boolean; pending: (() => void) | null } = { at: now, inFlight: true, slept, pending: null }
    lastLook.set(signal, entry)
    let r: { sent?: boolean; refreshed?: number; why?: string; restarted?: boolean; ready?: boolean }
    try {
      r = await local.send('net.recheck', params, RECHECK_TIMEOUT_MS) as typeof r
    } finally {
      entry.inFlight = false
      const again = entry.pending
      entry.pending = null
      again?.()
    }
    if (r.sent) log.session.info('net: walnut-net told the network changed', { refreshed: r.refreshed ?? 0 })
    if (r.restarted) log.session.warn('net: walnut-net did not answer two looks after a signal; it was ended', { signal, nextUp: r.ready === true })
    if (r.restarted && r.ready) onRestarted?.()
    return { sent: r.sent === true, restarted: r.restarted === true, ready: r.ready === true }
  } catch (err) {
    log.session.warn(signal === 'network' ? 'net: could not tell walnut-net the network changed' : 'net: could not look at walnut-net after a wake', { error: err instanceof Error ? err.message : String(err) })
    return null
  }
}

/**
 * Whether this machine's walnut-net holds a live link to `endpoint` now (net-link-up.ts), or
 * null when it cannot say. The forward port opens before any dial: walnut-net dials
 * the machine when a connection comes in and drops that connection when the dial fails, so a
 * failed dial leaves no link behind.
 */
export async function netPeerLinked(endpoint: string): Promise<boolean | null> {
  const l = await netPeerLink(endpoint, STATUS_TIMEOUT_MS)
  return l === undefined ? null : netLinkUp(l)
}

/**
 * The id of the live connection walnut-net holds to `endpoint` now (its `link.conn`), null when it
 * holds none, undefined when it cannot say (no walnut-net, the daemon slow, an older walnut-net with
 * no connection id). What a silent link is held on (providers/net-link-hold.ts). A connection walnut-net
 * calls quiet (`live: false`, 0.3.3) still counts: it is not closed, and the hold is about whether a
 * redial would ride that same connection, so only another id, none, or 45 s of silence ends it.
 */
export async function netPeerConnection(endpoint: string, timeoutMs = 1_500): Promise<number | null | undefined> {
  const l = await netPeerLink(endpoint, timeoutMs)
  if (l === undefined || l === null) return l
  return typeof l.conn === 'number' ? l.conn : undefined
}

type PeerLink = { path?: string; conn?: number; live?: boolean }

/** walnut-net's link to `endpoint` with a path (null: none), quiet or not; undefined when it cannot say. */
async function netPeerLink(endpoint: string, timeoutMs: number): Promise<PeerLink | null | undefined> {
  try {
    const local = await link('__local__')
    const s = await local.send('net.status', {}, timeoutMs) as { node?: { peers?: Array<{ id?: string; link?: PeerLink }> } | null }
    if (!s.node) return undefined
    const l = s.node.peers?.find((p) => p.id === endpoint)?.link
    return netLinkHasPath(l) ? l! : null
  } catch { return undefined }
}

async function netHasNoRelay(): Promise<boolean> {
  try {
    const s = (await import('../net/net-mac.js')).netState()
    return s.enabled && s.relay === 'none'
  } catch { return false }
}

/**
 * The words for a socket through the forward port that failed before the daemon's hello. All
 * the socket says is a reset on a 127.0.0.1 port (for an offline machine too: "WebSocket
 * connection failed: ECONNRESET", which must not read as "the session daemon did
 * not start"), so walnut-net is asked whether it reached the machine at all, and which connection
 * it holds now. `before`: that connection's id read before the dial (netPeerConnection; undefined
 * when not read). Only what is shown is said: never whether Walnut runs there.
 */
export async function explainNetDialFailure(
  err: unknown, endpoint: string, host: string, linked = netPeerLinked,
  o: { before?: number | null; connNow?: (endpoint: string) => Promise<number | null | undefined>; noRelay?: () => Promise<boolean> } = {},
): Promise<Error> {
  const raw = err instanceof Error ? err : new Error(String(err))
  const up = await linked(endpoint)
  // The socket's own words go to the log; the sentence is what every surface shows.
  if (up !== null) log.session.info('net: a dial through the forward port failed', { host, linked: up, error: raw.message })
  if (up === false) return new Error(`${host} is not online on the host network: this machine could not reach it${await (o.noRelay ?? netHasNoRelay)() ? `, and ${NO_RELAY_WORDS}` : ''}`)
  if (up !== true) return raw
  // A socket that ran out of time says only that nothing came back in time, never that no server
  // runs there (a dial over a walnut-net connection that died out of sight waits its full 30 s
  // while the server runs all along, so "did not start" would be wrong).
  if (isTimeoutWords(raw.message)) return new Error(netNoAnswerInTime(host))
  // Refused on 127.0.0.1: this machine's own forward port was gone, nothing about that machine.
  if (/ECONNREFUSED|connection refused/i.test(raw.message)) return new Error(`Host network: ${host} is reachable, but this machine's port to it was closed before the dial`)
  // Something on that machine answered in HTTP: something runs there, just not a link Walnut takes.
  const http = /Unexpected server response: (\d+)/i.exec(raw.message)
  if (http) return new Error(`Host network: ${host} is reachable, but what answered there was not its Walnut server (HTTP ${http[1]})`)
  // A reset or a close while walnut-net moved to another connection (QUIC's idle timeout ending a
  // dead one while a fresh one is up): the link's fault, not the server's.
  if (typeof o.before === 'number') {
    const after = await (o.connNow ?? netPeerConnection)(endpoint).catch(() => undefined)
    if (after !== undefined && after !== o.before) return new Error(`Host network: ${host} is reachable, but its connection changed while Walnut dialed; Walnut dials again`)
  }
  // The far walnut-net dropped the stream: no server took it there now (its port file unreadable,
  // or nothing listening yet: a Walnut server still starting reads the same).
  return new Error(`Host network: ${host} is reachable, but its Walnut server did not take the connection (it may still be starting)`)
}

/** A host network machine that walnut-net reached, whose Walnut server sent nothing back in time. */
export function netNoAnswerInTime(host: string): string {
  return `Host network: ${host} is reachable, but its Walnut server did not answer in time`
}

/** The socket's own words for running out of time (ws: "Opening handshake has timed out"; ours: "WebSocket connection timeout"; ETIMEDOUT). */
function isTimeoutWords(message: string): boolean {
  return /timed out|timeout|etimedout/i.test(message)
}
