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
import { netLinkUp } from '../net/net-link-up.js'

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
const RECHECK_TIMEOUT_MS = 8_000

/**
 * This machine's network changed (host-wake-signal.ts): its walnut-net is told, so it looks at
 * the network again and dials every member fresh at once (`net.recheck`, capability
 * net-recheck-v1). Before this the cue never reached walnut-net (2026-12-11: no walnut-net line at
 * a network change on a shuttle's Wi-Fi), and a link whose path had died read as linked until
 * QUIC's 30 s idle timeout. False when this machine's server or walnut-net cannot take it.
 */
export async function netNetworkChanged(): Promise<boolean> {
  try {
    const local = await link('__local__')
    if (!local.hasCapability('net-recheck-v1')) return false
    const r = await local.send('net.recheck', {}, RECHECK_TIMEOUT_MS) as { sent?: boolean; refreshed?: number; why?: string }
    if (r.sent) log.session.info('net: walnut-net told the network changed', { refreshed: r.refreshed ?? 0 })
    return r.sent === true
  } catch (err) {
    log.session.warn('net: could not tell walnut-net the network changed', { error: err instanceof Error ? err.message : String(err) })
    return false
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
    return l && l.path !== undefined && l.path !== 'none' ? l : null
  } catch { return undefined }
}

/**
 * The words for a socket through the forward port that failed before the daemon's hello. All
 * the socket says is a reset on a 127.0.0.1 port (2026-11-04: an offline PC read "WebSocket
 * connection failed: ECONNRESET (url=ws://127.0.0.1:59788)", filed as "the session daemon did
 * not start"), so walnut-net is asked whether it reached the machine at all.
 */
export async function explainNetDialFailure(err: unknown, endpoint: string, host: string, linked = netPeerLinked): Promise<Error> {
  const raw = err instanceof Error ? err : new Error(String(err))
  const up = await linked(endpoint)
  // The socket's own words go to the log; the sentence is what every surface shows.
  if (up !== null) log.session.info('net: a dial through the forward port failed', { host, linked: up, error: raw.message })
  if (up === false) return new Error(`${host} is not online on the host network: this machine could not reach it`)
  // A socket that ran out of time says only that nothing came back in time, never that no server
  // runs there (2026-12-11 17:47Z: a dial over a walnut-net connection that had died out of sight
  // waited its 30 s, and a server running all along read "did not start"). A reset is the far
  // walnut-net dropping the stream it could not hand to a server: no server listens there. Any other
  // error with the machine reached (a close before the upgrade, an odd response) keeps that reading.
  if (up === true && isTimeoutWords(raw.message)) return new Error(netNoAnswerInTime(host))
  if (up === true) return new Error(`Host network: ${host} is reachable, but the Walnut server there did not answer (is Walnut running there?)`)
  return raw
}

/** A host network machine that walnut-net reached, whose Walnut server sent nothing back in time. */
export function netNoAnswerInTime(host: string): string {
  return `Host network: ${host} is reachable, but its Walnut server did not answer in time`
}

/** The socket's own words for running out of time (ws: "Opening handshake has timed out"; ours: "WebSocket connection timeout"; ETIMEDOUT). */
function isTimeoutWords(message: string): boolean {
  return /timed out|timeout|etimedout/i.test(message)
}
