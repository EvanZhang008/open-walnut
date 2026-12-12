/**
 * Whether a link this machine's walnut-net reports (`net.status` peers[].link) is up: the one
 * rule every reader uses (net-link.ts netPeerLinked, net-seen.ts machineLinks, the host network
 * route's peer list).
 *
 * Up means a path (direct or through a relay) and, from walnut-net 0.3.3 (protocol 4), `live`:
 * the connection heard its peer within its quiet bound (native/walnut-net/src/liveness.rs). A
 * connection QUIC still holds open reads as up for its whole 30 s idle timeout otherwise; on
 * 2026-12-11 a dead one read as linked for about 30 s three times on a shuttle's Wi-Fi. An older
 * walnut-net says no `live`: its links are judged by their path alone, as before.
 */
export function netLinkUp(link: unknown): boolean {
  return netLinkHasPath(link) && (link as { live?: unknown }).live !== false
}

/**
 * Whether walnut-net holds a connection with a path (direct or through a relay), quiet or not: what
 * a silent Walnut link is held on (net-link.ts netPeerConnection). A quiet connection is not closed,
 * so a redial would still ride it; only being linked asks that it still hears its peer.
 */
export function netLinkHasPath(link: unknown): boolean {
  if (!link || typeof link !== 'object') return false
  const l = link as { path?: unknown }
  return typeof l.path === 'string' && l.path !== 'none'
}
