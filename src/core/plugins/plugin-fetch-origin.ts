/**
 * A plugin's `http.fetch` to THIS server is a self-call like the op executor's
 * (src/lib/caller-origin.ts). While plugin code runs for a caller off this Mac
 * (an op a remote host called, a route a paired phone requested), a request it
 * sends to a loopback name carries that caller's origin, so the "this Mac only"
 * routes refuse it exactly as they would refuse the caller. A request elsewhere
 * is left untouched: the header means nothing to another server.
 */

import { ORIGIN_HEADER, REMOTE_HTTP_ORIGIN, ambientCallerOrigin, isLocalOrigin, lowerOrigin } from '../../lib/caller-origin.js'
import { forwardProofHeader } from '../../lib/forward-proof.js'
import { getSelfApiRoot } from '../../lib/self-api-root.js'
import { isLoopbackName } from '../../web/middleware/local-trust.js'
import { CALLER_HEADER, CALLER_OP_HEADER, CALLER_TASK_HEADER, callerHeaders } from '../../lib/caller-name.js'

function hostName(host: string): string {
  if (host.startsWith('[')) {
    const end = host.indexOf(']')
    return end > 0 ? host.slice(0, end + 1) : host
  }
  const colon = host.lastIndexOf(':')
  return colon > 0 ? host.slice(0, colon) : host
}

/** True when either the URL or a Host header the plugin set names this machine. */
function addressesThisMachine(url: string, hostHeader: string | undefined): boolean {
  if (hostHeader !== undefined && isLoopbackName(hostName(hostHeader.trim()))) return true
  try {
    return isLoopbackName(new URL(url).hostname)
  } catch {
    // fetch rejects it anyway; a label on a request that never leaves costs nothing.
    return true
  }
}

/**
 * True only when the URL itself names this server (a loopback host and this server's port): the
 * forward proof is never handed to another server, whatever Host header the plugin set.
 */
function urlIsThisServer(url: string): boolean {
  const root = getSelfApiRoot()
  if (!root) return false
  try {
    const u = new URL(url)
    const self = new URL(root)
    const port = (x: URL) => x.port || (x.protocol === 'https:' ? '443' : '80')
    return isLoopbackName(u.hostname) && port(u) === port(self)
  } catch {
    return false
  }
}

/** The headers to send: the plugin's own, plus the caller's origin on a self-call. */
export function labelPluginFetch(
  url: string,
  headers: Record<string, string> | undefined,
): Record<string, string> | undefined {
  const origin = ambientCallerOrigin()
  if (origin === undefined || isLocalOrigin(origin)) return headers
  const out: Record<string, string> = {}
  let claimed: string | undefined
  let hostHeader: string | undefined
  for (const [name, value] of Object.entries(headers ?? {})) {
    const lower = name.toLowerCase()
    // Any spelling of the origin header the plugin set is replaced, never kept beside ours.
    if (lower === ORIGIN_HEADER) { claimed = String(value); continue }
    if (lower === 'host') hostHeader = String(value)
    out[name] = value
  }
  if (!addressesThisMachine(url, hostHeader)) return headers
  out[ORIGIN_HEADER] = lowerOrigin(claimed, origin)
  // A self-call made for a paired device proves it is this server's own (lib/forward-proof.ts).
  if (out[ORIGIN_HEADER] === REMOTE_HTTP_ORIGIN && urlIsThisServer(url)) Object.assign(out, forwardProofHeader())
  return out
}

/**
 * The headers with the plugin named as the caller, for this machine's request log (lib/caller-name.ts):
 * only on a request to this machine, never to another server, and in place of any spelling the
 * plugin set itself. A label: it grants nothing.
 */
export function namePluginFetch(
  url: string,
  headers: Record<string, string> | undefined,
  pluginId: string,
): Record<string, string> | undefined {
  const hostHeader = Object.entries(headers ?? {}).find(([n]) => n.toLowerCase() === 'host')?.[1]
  if (!addressesThisMachine(url, hostHeader === undefined ? undefined : String(hostHeader))) return headers
  const out: Record<string, string> = {}
  const ours = new Set([CALLER_HEADER, CALLER_OP_HEADER, CALLER_TASK_HEADER])
  for (const [name, value] of Object.entries(headers ?? {})) if (!ours.has(name.toLowerCase())) out[name] = value
  return { ...out, ...callerHeaders({ kind: 'plugin', detail: pluginId }) }
}
