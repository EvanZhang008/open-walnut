/**
 * Every follower the primary keeps copies on (docs/plan/walnut-servers-everywhere.md):
 * the cloud companion, and each host server. A copy (task-replica.ts,
 * search-replica.ts) loops `replicaTargets()` and keeps its own state per
 * `target.id`; how a step reaches a follower is the target's business.
 *
 *   companion  POST /bridge/replica over HTTPS (cloud-ingest.ts postToCloudReplica)
 *   host       POST /bridge/replica on the host server, over a stream the host's
 *              daemon passes from the Mac's link to the host server's
 *              (registered by core/host-server/)
 *
 * Every follower answers /bridge/replica with the same stores, so a payload is
 * the same for every target.
 */

import type { CloudReplicaReply } from '../cloud-ingest.js'
import type { FollowerKind } from '../server-role.js'
import { onOutwardDoorsOpened } from '../leader/switch/doors.js'
import { forgetTarget } from './replica-status.js'
import type { SendLeave } from './send-withdrawn.js'

export interface ReplicaTarget {
  /** 'companion' | `host:<hostKey>` */
  id: string
  kind: FollowerKind
  /** For Settings: "Cloud companion", a host's label. */
  label: string
  /** `direct`: sent now and once, not behind the copies' own uploads (cloud-ingest.ts): texts to embed. */
  post(payload: Record<string, unknown>, opts?: { timeoutMs?: number; direct?: boolean } & SendLeave): Promise<CloudReplicaReply>
  /** Set up and reachable enough to build a manifest for. */
  available(): Promise<boolean>
  /**
   * A host's choice of copied kinds (hosts.<key>.server.copies, its Settings
   * row; kinds/copy-kind.ts copyChoiceFrom fills the defaults). None: the defaults.
   */
  copies?(): Promise<unknown>
  /**
   * A host's program (core/host-server/manager.ts view): 'replica' only where
   * the host opted in and its daemon runs `web --replica`; 'host-server' and the
   * daemon's 'fallback' keep no copies (kinds/copy-kind.ts sends them none).
   */
  program?(): string | undefined
}

const COMPANION: ReplicaTarget = {
  id: 'companion',
  kind: 'companion',
  label: 'Cloud companion',
  post: async (payload, opts) => (await import('../cloud-ingest.js')).postToCloudReplica(payload, opts),
  available: async () => (await import('../cloud-ingest.js')).cloudReplicaAvailable(),
  // Its Settings rows (Phones & Cloud) write cloud_bridge.copies; the same defaults as a host's.
  copies: async () => {
    const [{ getConfig }, { companionCopiesOf }] = await Promise.all([import('../config-manager.js'), import('./companion-keep.js')])
    return companionCopiesOf(await getConfig())
  },
}

const registered = new Map<string, ReplicaTarget>()
const listeners = new Set<() => void>()

function changed(): void {
  for (const cb of listeners) {
    try { cb() } catch { /* one listener never stops the others */ }
  }
}

/** The companion first, then the host servers in the order they were registered. */
export function replicaTargets(): ReplicaTarget[] {
  return [COMPANION, ...registered.values()]
}

/** A host server came up (or its forward changed). Returns the unregister. */
export function registerReplicaTarget(target: ReplicaTarget): () => void {
  registered.set(target.id, target)
  changed()
  return () => {
    if (registered.get(target.id) !== target) return
    registered.delete(target.id)
    changed()
  }
}

/**
 * A registered follower became reachable: its server answers now (a host server
 * is registered while it is still starting, and comes back after a restart
 * under the same registration). Every copy runs a round within its debounce,
 * as for a follower that joins. `restarted`: another server process answers
 * than the last time (its copy may be gone, its build newer), so that round
 * sends every manifest and asks every rested kind again (replica-status.ts
 * forgetTarget), instead of finding its memo and sending nothing.
 */
export function replicaTargetAvailable(id: string, opts: { restarted?: boolean } = {}): void {
  if (!registered.has(id)) return
  if (opts.restarted) forgetTarget(id)
  changed()
}

export function onReplicaTargetsChanged(cb: () => void): () => void {
  listeners.add(cb)
  watchDoors()
  return () => { listeners.delete(cb) }
}

let doorsWatched = false
/**
 * A leader without the write permission sends its followers nothing: every round of every copy
 * fails at the door, and a failed round is not sent again before the sweep (5 to 10 minutes). So
 * the doors opening counts as every follower becoming reachable: each copy runs a round within
 * its debounce. Without this a leader that got the permission a few seconds after its first
 * rounds (a slow start, a lease that ran out under load) left its followers without its config
 * for minutes, and a phone's read on the companion was answered as if the experiment were off.
 */
function watchDoors(): void {
  if (doorsWatched) return
  doorsWatched = true
  onOutwardDoorsOpened(changed)
}

export function _resetReplicaTargetsForTesting(): void {
  registered.clear()
  listeners.clear()
}
