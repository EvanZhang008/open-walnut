/**
 * A host's new link waits for the apply of its link before to end (leader-side.ts LINK_WAIT_SAY_MS),
 * and that apply hangs: nothing of that host's sessions applies here until it ends. ONE Walnut
 * Health item per host (`session-link-wait:<host>`), raised once the wait passed the bound,
 * recovered when it ends. Nothing here throws, and nothing waits for it.
 */
import type { NewNotification } from '../notifications/store.js'
import { healthConditions } from '../notifications/health-items.js'

const conditions = healthConditions('session-link-wait')

export function linkWaitHealthKey(host: string): string {
  return `session-link-wait:${host}`
}

function itemOf(host: string, waitedMs: number): NewNotification {
  return {
    kind: 'operation-error',
    severity: 'warning',
    title: `Sessions on ${host} are not updating`,
    body: `The link to ${host} came back, but the work of its link before has not ended after ${Math.round(waitedMs / 1000)} s, so nothing ${host} sends is applied yet. It goes on by itself once that work ends; restarting this Walnut ends it.`,
    detail: `session channel: the new link of ${host} waits for the apply of its link before (${waitedMs} ms)`,
    dedupKey: linkWaitHealthKey(host),
    recoveryKey: linkWaitHealthKey(host),
    category: 'Sessions',
  }
}

/** LeaderSideDeps.onLinkWait: raised with how long it waited, or recovered (null). */
export function noteLinkWait(host: string, waitedMs: number | null): void {
  if (waitedMs !== null) void conditions.raise(linkWaitHealthKey(host), async () => itemOf(host, waitedMs)).catch(() => {})
  else void conditions.recover(linkWaitHealthKey(host)).catch(() => {})
}
