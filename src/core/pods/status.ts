/** What a cluster says of its pods: read fresh, or once for everybody who polls at the same time. */
import type { PodsStatus, PodView } from '../../pods/protocol.js'
import type { PodBackendConfig } from './types.js'
import { podsClient } from './client.js'
import { loadMonths, monthOf, noteMonth } from './spend.js'

/** How old a read others share may be. */
const POLL_MS = 3_000
/** The same while a pod wakes: a message waits for it. */
export const WAKE_POLL_MS = 500

export async function statusOf(b: PodBackendConfig): Promise<PodsStatus> {
  await loadMonths()
  const read = await podsClient(b).status()
  const status = { ...read, month: monthOf(b.id, read) }
  noteMonth(b.id, status.month)
  return status
}

/** One read for everybody who polls at the same time: a controller answers one call after another. */
const polled = new Map<string, { readAt: number; status: Promise<PodsStatus> }>()
export function polledStatus(b: PodBackendConfig, maxAgeMs = POLL_MS): Promise<PodsStatus> {
  const hit = polled.get(b.id)
  if (hit && Date.now() < hit.readAt + maxAgeMs) return hit.status
  // Shared while it runs, then until it is older than the next one to ask allows.
  const mine = { readAt: Infinity, status: statusOf(b) }
  polled.set(b.id, mine)
  void mine.status.then(() => { mine.readAt = Date.now() }, () => { mine.readAt = -Infinity })
  return mine.status
}
/** As the pod stood within the last `maxAgeMs`; `was` when that read is older than the pod or failed. */
export async function pollView(b: PodBackendConfig, name: string, was: PodView | undefined, maxAgeMs = POLL_MS): Promise<PodView | undefined> {
  return polledStatus(b, maxAgeMs).then((s) => s.pods.find((p) => p.name === name) ?? was, () => was)
}
/** After a change this Walnut made there: what was polled before is older than it. */
export function forgetPolled(backend: string): void { polled.delete(backend) }
