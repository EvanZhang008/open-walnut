/**
 * Which requests a non-cloud server trusts without a credential: this machine only.
 *
 * A request counts as "this machine" when all three hold:
 *
 *  1. The socket is loopback and no proxy header names another client. A local
 *     reverse proxy or tunnel forwards remote traffic over loopback, so the
 *     socket address alone proves nothing.
 *  2. The Host header names a loopback host. A DNS-rebinding page reaches
 *     127.0.0.1 under its own domain name, and Host still carries that name.
 *  3. The Origin, when present, is this server's own origin: a loopback name
 *     AND the port the request arrived on. Any web page the user opens can send
 *     a form post or open a WebSocket to localhost (CORS stops neither), and the
 *     browser labels that request with the page's Origin. The port matters too:
 *     a dev server on another local port, or a service the session web view
 *     frames at http://127.0.0.1:<forwarded port>, is a different site. The Vite
 *     dev proxy restates its own pages' Origin as its target's (web/dev-proxy-origin.ts).
 *     "Arrived on" is either port: the socket's, or the one in Host, which is the
 *     port the browser addressed. They differ behind a port forward
 *     (`ssh -L 8080:localhost:3456`): the page is http://localhost:8080 and every
 *     request it makes says so in both Origin and Host. A page on another port
 *     still names that other port in Origin, so it matches neither.
 *
 * Everyone else, private networks included, presents a credential: a device
 * token minted on this machine (the pairing QR carries one) or a config.yaml
 * API key. Until 2026-09 any private-network address was waived, which let
 * anyone on the same Wi-Fi open a terminal through /ws.
 *
 * Limit: a local reverse proxy that adds none of the proxy headers below (a
 * bare nginx proxy_pass, socat, `ssh -R`) is indistinguishable from a local
 * client. The docs tell anyone putting a proxy in front to send X-Forwarded-For,
 * and the tunnels Walnut runs itself connect to the tunnel port, where loopback
 * is never trusted (markTunnelPort below).
 *
 * Zero imports on purpose: the HTTP middleware and the WS upgrade share it.
 */

import type { IncomingHttpHeaders } from 'node:http'

const LOOPBACK_ADDRS = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1'])

export function isLoopbackAddress(addr: string | undefined): boolean {
  return !!addr && LOOPBACK_ADDRS.has(addr)
}

/**
 * A name that always resolves to this machine. Deliberately excludes the
 * wildcard binds (0.0.0.0, ::), since browsers have routed http://0.0.0.0 to
 * localhost, and `*.localhost`, which some resolvers send to real DNS.
 */
export function isLoopbackName(hostname: string): boolean {
  const h = hostname.replace(/^\[|\]$/g, '').toLowerCase()
  return h === 'localhost'
    || /^127(?:\.\d{1,3}){3}$/.test(h)
    || h === '::1'
}

/** Hostname part of a Host header (`localhost:3456`, `[::1]:3456`). */
function hostHeaderName(host: string): string {
  if (host.startsWith('[')) {
    const end = host.indexOf(']')
    return end > 0 ? host.slice(0, end + 1) : host
  }
  const colon = host.lastIndexOf(':')
  return colon > 0 ? host.slice(0, colon) : host
}

/** Port part of a Host header; a bare name means the http default. */
export function hostHeaderPort(host: string): number | undefined {
  const rest = host.slice(hostHeaderName(host).length)
  if (rest === '') return 80
  const port = Number(rest.slice(1))
  return rest.startsWith(':') && Number.isInteger(port) && port > 0 ? port : undefined
}

/**
 * No Origin (curl, the CLI, native apps, same-origin GETs), or this server's
 * own: a loopback name on `ownPort`. Without a known port only the name counts.
 */
export function isOwnOrigin(origin: string | undefined, ownPort?: number): boolean {
  if (origin === undefined) return true
  try {
    const u = new URL(origin)
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false
    if (!isLoopbackName(u.hostname)) return false
    if (ownPort === undefined) return true
    return Number(u.port || (u.protocol === 'https:' ? 443 : 80)) === ownPort
  } catch {
    return false // includes the opaque "null" origin of sandboxed frames
  }
}

export type LocalTrust =
  | { trusted: true }
  | { trusted: false; reason: 'not-loopback' | 'proxied' | 'tunnel-port' | 'foreign-host' | 'foreign-origin' }

/**
 * Loopback ports that only tunnels and reverse proxies connect to (the tunnel
 * port, docs/plan/walnut-servers-everywhere.md). A tunnel connects from loopback
 * and may add no proxy header at all, so on these ports loopback proves nothing:
 * every request needs a credential, whatever its headers say.
 */
const tunnelPorts = new Set<number>()

export function markTunnelPort(port: number): void {
  tunnelPorts.add(port)
}

export function unmarkTunnelPort(port: number): void {
  tunnelPorts.delete(port)
}

/**
 * A host replica's every port is a tunnel port (docs/plan/walnut-replica-servers-impl.md,
 * section 1): set before it listens, so not even a request that wins the race
 * against marking the bound port is waived.
 */
let everyPortIsTunnel = false

export function refuseLoopbackTrust(): void {
  everyPortIsTunnel = true
}

export function _resetLoopbackTrustForTesting(): void {
  everyPortIsTunnel = false
}

export function isTunnelPort(port: number | undefined): boolean {
  if (everyPortIsTunnel) return true
  return port !== undefined && tunnelPorts.has(port)
}

export interface RequestLike {
  socket?: { remoteAddress?: string; localPort?: number }
  headers: IncomingHttpHeaders
}

/** Headers a proxy or tunnel adds; any one means the client is somewhere else. */
const PROXY_HEADERS = ['x-forwarded-for', 'forwarded', 'x-real-ip', 'x-forwarded-host', 'x-forwarded-proto', 'via'] as const

export function classifyLocalRequest(req: RequestLike): LocalTrust {
  if (!isLoopbackAddress(req.socket?.remoteAddress)) return { trusted: false, reason: 'not-loopback' }
  if (isTunnelPort(req.socket?.localPort)) return { trusted: false, reason: 'tunnel-port' }
  return classifyLoopbackClient(req)
}

/**
 * The same rule without the tunnel-port step, for a listener that is never a tunnel's by
 * construction: a host replica's console door on the address its machine's leader served
 * (replica/console-door.ts), while every other port of that replica stays a tunnel port.
 */
export function classifyLoopbackClient(req: RequestLike): LocalTrust {
  if (!isLoopbackAddress(req.socket?.remoteAddress)) return { trusted: false, reason: 'not-loopback' }
  const h = req.headers
  if (PROXY_HEADERS.some((name) => h[name] !== undefined)) return { trusted: false, reason: 'proxied' }
  // A browser always sends Host; a missing one is a raw local client.
  if (typeof h.host === 'string' && !isLoopbackName(hostHeaderName(h.host))) {
    return { trusted: false, reason: 'foreign-host' }
  }
  const origin = typeof h.origin === 'string' ? h.origin : undefined
  const addressedPort = typeof h.host === 'string' ? hostHeaderPort(h.host) : undefined
  const own = isOwnOrigin(origin, req.socket?.localPort)
    || (addressedPort !== undefined && isOwnOrigin(origin, addressedPort))
  if (!own) return { trusted: false, reason: 'foreign-origin' }
  return { trusted: true }
}

/**
 * The request comes from a program on this machine, whatever page or extension sent it: loopback,
 * not a tunnel or a proxy, addressed by a loopback name. A browser extension's request carries its
 * own `chrome-extension://` origin, so it is never `trusted` above, yet it runs here. A fact about
 * where it runs, never a grant (screen-share.ts: only a browser here hears this screen's share).
 */
export function fromThisMachine(req: RequestLike): boolean {
  const t = classifyLocalRequest(req)
  return t.trusted || t.reason === 'foreign-origin'
}

/** The request is a browser page from another site or a rebound name, not a remote device. */
export function isCrossSiteRefusal(t: LocalTrust): boolean {
  return !t.trusted && (t.reason === 'foreign-host' || t.reason === 'foreign-origin')
}

/**
 * The client a cloud WS upgrade counts against for the auth rate limit: the
 * first X-Forwarded-For hop when the socket is this machine's own reverse
 * proxy (mirrors Express `trust proxy: 'loopback'`), else the socket. A rate
 * limit key, never a grant: a client off this machine cannot pick its own key.
 */
export function rateLimitClientIp(req: RequestLike): string {
  const peer = req.socket?.remoteAddress ?? 'unknown'
  const fwd = req.headers['x-forwarded-for']
  const first = typeof fwd === 'string' ? fwd.split(',')[0]?.trim() : undefined
  return isLoopbackAddress(peer) && first ? first : peer
}
