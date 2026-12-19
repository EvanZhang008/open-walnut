/**
 * The count of host calls refused `busy` (a full cap: nothing ran) for the health monitor's "Host
 * calls wait for a free place" alarm (`host.busy`, core/health-monitor/alarms.ts). Its one caller is
 * the web layer's refusal mark (web/middleware/handled-failure.ts markHostRefusalRepeat), which every
 * host route's refusal passes, whether Walnut refused it (host-exec.ts takeSlot, host-copy, host-http,
 * host-mcp) or the host did (its own wait caps, `cap: host-side`).
 *
 * The alarm reads this counter, never the request log's level: the log keeps one warn per caller,
 * host and cap each hour (web/middleware/handled-failure.ts busyKey), so it says nothing of how
 * often the cap stays full. 2026-12-12: that quieting held log.spike at OK while 1,301 calls were
 * refused in a day, 627 of them one task's own short commands behind its four long test runs.
 *
 * A call is counted once, whichever attempt meets the cap: the host's gateway asks a waiting call
 * again every few seconds under the same op or run id (`callId`), and each ask is refused again.
 * `cap` says which cap was full (the task's own places, the host's, its waits, the host's own...),
 * so a task that starved itself is its own alarm, never read as a full host. A refusal that is its
 * caller's own pace (host-exec-slots.ts ownPace, a long run or a wait at its own full places, all
 * live) counts under HOST_BUSY_PACED_METRIC instead, which no alarm reads.
 */
import { count } from '../observability/metrics.js'

export const HOST_BUSY_METRIC = 'host.busy'
/**
 * The refusals that are their caller's own pace (host-exec-slots.ts ownPace): a long run or a wait
 * at its own full places, all live. Kept as a series of their own for an investigation; no alarm reads it.
 */
export const HOST_BUSY_PACED_METRIC = 'host.busy.paced'

const KEEP_MS = 60 * 60_000
/**
 * A caller's reads of one job (`read\0...`, handled-failure.ts busyCallId) are one call for this
 * long: a loop asking again at once is one wait, but a read refused minute after minute is a cap
 * that stays full, and each minute counts (review 2026-12-19: an hour hid a starved reader).
 */
const READ_KEEP_MS = 60_000
const MAX = 4_000
const counted = new Map<string, number>()

/** A call to `host` refused busy at `cap`: counted once per `callId` within the hour (no id: each refusal); `paced` apart (ownPace). */
export function countBusyCall(host: string, cap: string, callId?: string, now = Date.now(), paced = false): void {
  if (callId) {
    const key = `${host}\u0000${cap}\u0000${paced ? 'paced\u0000' : ''}${callId}`
    const at = counted.get(key)
    if (at !== undefined && now - at < (callId.startsWith('read\u0000') ? READ_KEEP_MS : KEEP_MS)) return
    counted.delete(key)
    counted.set(key, now)
    while (counted.size > MAX) counted.delete(counted.keys().next().value!)
  }
  count(paced ? HOST_BUSY_PACED_METRIC : HOST_BUSY_METRIC, 1, { host, cap })
}

/** Tests: forget the calls counted. */
export function resetBusyCountForTest(): void {
  counted.clear()
}
