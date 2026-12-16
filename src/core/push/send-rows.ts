/**
 * Which phone rows THIS box sends to: the one answer every sender that may run off the Mac asks.
 *
 *   the Mac (the leader)   its own config.yaml `push_tokens`, the registry (registry.ts), as always;
 *   the cloud companion    its copy of the Mac's APNs rows (replication/kinds/push-targets.ts),
 *                          which the Mac sends only while its experiment `companion_owns_asks` is
 *                          on, used only while the copy is the Mac's word now (copyInUse), with
 *                          each origin seen from the companion;
 *   anywhere else          none: a host replica never takes the copy (gate.ts COMPANION_ONLY_KINDS).
 *
 * A follower never writes these rows (deliver.ts): the Mac prunes its own store, and the next
 * round brings the change.
 */

import { getConfig } from '../config-manager.js'
import { isFollower } from '../server-role.js'
import type { PushTokenEntry } from '../types.js'

export async function sendableRows(): Promise<PushTokenEntry[]> {
  if (!isFollower()) return (await getConfig()).push_tokens ?? []
  const { pushTargetsHere } = await import('../replication/kinds/push-targets.js')
  return pushTargetsHere()
}
