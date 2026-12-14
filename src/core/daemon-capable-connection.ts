/**
 * The process manager connection of a host IF it is already connected and speaks `capability`:
 * the one way host-local work (changes-v1, ledger-v1) finds the host that does it. Never dials: a
 * disconnected host falls back (or waits for the next pass), it never blocks a caller.
 */
import type { DaemonConnection } from '../providers/daemon-connection.js';

export type CapableConnection = Pick<DaemonConnection, 'send' | 'hasCapability'>;

export async function connectedDaemonWith(host: string | undefined, capability: string): Promise<CapableConnection | null> {
  try {
    // A host replica's own host: the follower link (replica/self-host.ts, WP6), owner scoped by the daemon.
    const { selfHostConnection } = await import('../replica/self-host.js');
    const self = host ? selfHostConnection(host) : null;
    if (self) return self.connected && self.hasCapability(capability) ? self : null;
    const { getConnectedDaemonConnection } = await import('../providers/daemon-connection.js');
    const conn = getConnectedDaemonConnection(host ?? '__local__');
    if (conn && conn.hasCapability(capability)) return conn;
  } catch { /* provider layer unavailable (tests) */ }
  return null;
}
