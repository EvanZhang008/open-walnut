/**
 * "Which daemon runs this trigger, and can it?" — the ONE answer, shared by
 * save-time validation, the `check-test` route and "Run now".
 *
 * A check is host work (docs/plan/walnut-trigger.md): the script reads that
 * host's files and runs that host's tools, and the daemon there owns the clock,
 * the dedup state and the fire queue. So every trigger path starts by resolving
 * a CONNECTED daemon that advertises `triggers-v1`, and the two failure modes
 * are deliberately different answers:
 *
 *   - connected but old  → 400: the user's input is fine, the host needs a
 *                          newer daemon (auto-deploys on the next send).
 *   - not connected      → 503: nothing is wrong with the request; come back.
 *
 * The lookup is a settable seam so a test can answer for a daemon without a real
 * check running. Production never touches it. While a test stands in, no real
 * daemon is armed with this server's triggers either (triggerDaemonStandIn): a test
 * server's own Walnut server runs every armed check for real, and a stand-in's
 * triggers name scripts that are not there (2026-12-11, tests/e2e/trigger-park.test.ts:
 * each check failed 5 s after it was armed, and its notice landed in a turn the test
 * held open).
 */

import { SessionControlError } from '../sessions/session-controls.js';
import { needCapability } from '../../providers/daemon-capability-need.js';
import { setTriggerStandIn, triggerDaemonStandIn } from './trigger-stand-in.js';

export const TRIGGERS_CAPABILITY = 'triggers-v1';

/** The slice of DaemonConnection every trigger path needs. */
export interface TriggerDaemon {
  host: string;
  hasCapability(cap: string): boolean;
  /** False while no `hello` answered on this connection, so hasCapability knows nothing yet. */
  readonly capabilitiesKnown?: boolean;
  send(cmd: string, params?: Record<string, unknown>, timeoutMs?: number): Promise<{ ok: boolean; error?: string;[key: string]: unknown }>;
  /**
   * True once this server's `triggers.configure` was accepted on the live
   * connection, i.e. the daemon's armed set is ours. Absent/false means a fire
   * for an unknown id may be another server's and must not be acked.
   */
  readonly triggersPushed?: boolean;
}

export type TriggerDaemonLookup = (host: string) => TriggerDaemon | null;

let lookupOverride: TriggerDaemonLookup | null = null;

/**
 * Test seam (@internal): stand in for the daemon pool. Pass null to restore the
 * real lookup — always do that in afterEach, or the next file inherits a fake.
 */
export function setTriggerDaemonLookupForTest(fn: TriggerDaemonLookup | null): void {
  lookupOverride = fn;
  setTriggerStandIn(fn !== null);
}

/** Whether a test stands in for the daemon pool now (setTriggerDaemonLookupForTest): then no real daemon is armed. */
export { triggerDaemonStandIn };

/** A cold local daemon is spawned and dialed on demand; this bounds that wait. */
const LOCAL_WARM_TIMEOUT_MS = 20_000;

/**
 * The connected daemon for a host, or null. A REMOTE host is never dialed here (a
 * route must not pay for SSH; the host warmup and the sessions keep those pools
 * warm). The LOCAL daemon is different: on a fresh install nothing has connected
 * it yet when the first `/walnut-trigger` arrives, and answering "not connected"
 * about the user's own machine would be wrong, so it is warmed on demand.
 */
export async function findTriggerDaemon(host: string): Promise<TriggerDaemon | null> {
  if (lookupOverride) return lookupOverride(host);
  // A check on this machine's own host row runs on this machine's own daemon, which the pool holds as `__local__` only.
  host = await (await import('../hosts/this-machine-row.js')).asLocalIfOwnRow(host);
  // Lazy: daemon-connection pulls in the whole session stack, and cron/routines
  // are imported from it in the other direction.
  const dc = await import('../../providers/daemon-connection.js');
  const pooled = dc.getConnectedDaemonConnection(host);
  if (pooled || host !== '__local__') return pooled;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      (await import('../hosts/link.js')).link('__local__'),
      new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), LOCAL_WARM_TIMEOUT_MS); }),
    ]);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** Normalize a host value from user/agent input. */
export function triggerHost(raw: unknown): string {
  return typeof raw === 'string' && raw.trim() ? raw.trim() : '__local__';
}

/**
 * The daemon that will run this check, or a SessionControlError naming which of
 * the two problems it is.
 */
export async function requireTriggerDaemon(host: string): Promise<TriggerDaemon> {
  const conn = await findTriggerDaemon(host);
  if (!conn) {
    throw new SessionControlError(`the Walnut server on ${host} is not connected: a trigger runs on its host, so it cannot be saved while that host is unreachable`, 503);
  }
  if (!needCapability(conn, TRIGGERS_CAPABILITY)) {
    throw new SessionControlError(`the Walnut server on ${host} needs an update (it updates by itself on the next send)`, 400);
  }
  return conn;
}

/** Same resolution, as a reason string instead of a throw (for "Run now"). */
export async function triggerDaemonOrReason(host: string): Promise<{ conn: TriggerDaemon } | { reason: string }> {
  try {
    return { conn: await requireTriggerDaemon(host) };
  } catch (err) {
    return { reason: err instanceof Error ? err.message : String(err) };
  }
}
