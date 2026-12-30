/** What a cluster says of its pods: read fresh, or once for everybody who polls at the same time. */
import type { PodsStatus, PodView } from '../../pods/protocol.js'
import type { PodBackendConfig } from './types.js'
import { podsClient } from './client.js'
import { loadMonths, noteMonth } from './spend.js'

const POLL_MS = 3_000

export async function statusOf(b: PodBackendConfig): Promise<PodsStatus> {
  await loadMonths()
  const status = await podsClient(b).status()
  noteMonth(b.id, status.month)
  return status
}

/** One read for everybody who polls at the same time: a controller answers one call after another. */
const polled = new Map<string, { until: number; status: Promise<PodsStatus> }>()
export function polledStatus(b: PodBackendConfig): Promise<PodsStatus> {
  const hit = polled.get(b.id)
  if (hit && Date.now() < hit.until) return hit.status
  // Shared for as long as it takes, then for POLL_MS.
  const mine = { until: Infinity, status: statusOf(b) }
  polled.set(b.id, mine)
  void mine.status.then(() => { mine.until = Date.now() + POLL_MS }, () => { mine.until = 0 })
  return mine.status
}
/** As the pod stood within the last POLL_MS; `was` when that read is older than the pod or failed. */
export async function pollView(b: PodBackendConfig, name: string, was: PodView | undefined): Promise<PodView | undefined> {
  return polledStatus(b).then((s) => s.pods.find((p) => p.name === name) ?? was, () => was)
}
/** After a change this Walnut made there: what was polled before is older than it. */
export function forgetPolled(backend: string): void { polled.delete(backend) }
