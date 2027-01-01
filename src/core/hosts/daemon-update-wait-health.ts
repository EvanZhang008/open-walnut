/**
 * A host's daemon update that has waited long (src/providers/daemon-update-wait.ts updateWaitIsLong:
 * postponed past the overdue bound, or a skip that means something went wrong for more than an hour),
 * and a host behind this server's build for a day whatever it waits for (updateBehindIsLong: the
 * person's own hold and the host's steady facts too), is a Walnut Health item (audience.ts: an
 * operation error with no needsYou, never a popup), one per host. The minute sweep over every connected
 * host (host-down-gauge.ts) asks; the item is raised once per wait (the same build waiting since the
 * same time; a host behind: since the same time, whichever build it waits for), not at every sweep. A host away is not asked (its link drops do not raise and recover
 * the item again and again).
 *
 * It recovers when the wait is really over: the update landed (endUpdateWait), the wait is one Health
 * does not carry, or RECOVER_AFTER_SWEEPS sweeps in a row found no wait. A connected host reads no wait
 * for a moment now and then while its update still waits (an SSH decision made again every minute, the
 * host network updater's "not connected" round and its settle after a reconnect): one such sweep must
 * not recover the item, or Health raises and recovers it again and again. After a restart each host
 * may still have an item an earlier process left: it recovers by the same rule. A host no longer listed
 * (removed, turned off) recovers its item at the next sweep, and its clocks go (forgetDaemonUpdateWaits).
 */
import type { NewNotification } from '../notifications/store.js'
import { isTestPod } from '../pods/test-pod-name.js'
import { healthConditions, hostLabel } from '../notifications/health-items.js'
import { daemonUpdateWaitSentence, forgetUpdateWait, keepBehindSeen, sinceTime, updateBehindIsLong, updateWaitEnded, updateWaitIsLong, WAIT_CLOCKS, type DaemonUpdateWait } from '../../providers/daemon-update-wait.js'

const conditions = healthConditions('daemon-update-wait')
/** Sweeps in a row with no wait before the item recovers (the sweep runs every minute). */
export const RECOVER_AFTER_SWEEPS = 3
/**
 * Per host: the wait raised this process (`tag`: build and since; null: maybe one an earlier process
 * left) and the sweeps in a row since with no wait; 'clear': none is raised. Absent: not looked at yet.
 */
const hosts = new Map<string, { tag: string | null; misses: number } | 'clear'>()

export function daemonUpdateWaitKey(hostKey: string): string {
  return `daemon-update-wait:${hostKey}`
}

/**
 * A wait the person chose (WAIT_CLOCKS, where a new kind of wait must name its class). A host behind
 * for one is a state to read on the Health page: nothing failed and nothing ends it but a request, so
 * at `warning` the alarm on errors that keep happening (health-investigate.ts) would ring for it a day
 * after every update, for good. A daemon kept for another Walnut is none: it may lack what this build needs.
 */
function waitAsChosen(w: DaemonUpdateWait): boolean {
  return WAIT_CLOCKS[w.kind] === 'own-choice'
}

/** `behind`: raised because the host is a day behind this server's build (updateBehindIsLong), not for the wait itself. */
export function daemonUpdateWaitItem(hostKey: string, label: string, w: DaemonUpdateWait, behind = false, now: number = Date.now()): NewNotification {
  const sentence = daemonUpdateWaitSentence(label, w, now)
  const behindWords = behind && w.behindSince !== undefined
    ? ` ${label} has run an older build than this Walnut's since ${sinceTime(w.behindSince, now)}; host_daemon_update ${hostKey} updates it now and leaves its setting as it is.`
    : ''
  return {
    kind: 'operation-error',
    severity: behind && waitAsChosen(w) ? 'info' : 'warning',
    title: behind ? `The Walnut server on ${label} has been behind this Walnut's build for over a day` : `The Walnut server on ${label} still waits for its update`,
    body: `${sentence}.${behindWords} Its sessions keep running on the Walnut server it has.`,
    detail: `Walnut update of ${hostKey} to ${w.expected} waits (${w.kind}) since ${new Date(w.since).toISOString()}${w.behindSince !== undefined ? `, behind since ${new Date(w.behindSince).toISOString()}` : ''}: ${w.why}`,
    dedupKey: daemonUpdateWaitKey(hostKey),
    recoveryKey: daemonUpdateWaitKey(hostKey),
    category: 'Sessions',
    host: hostKey,
  }
}

function recover(hostKey: string): void {
  hosts.set(hostKey, 'clear')
  void conditions.recover(daemonUpdateWaitKey(hostKey))
}

/**
 * The host's update wait as it is now (null: none), at each sweep of a connected host. `napping`: its
 * link may be one a dark wake holds (a sleeping laptop, daemon-update-wait.ts DARK_WAKE_LINK_MS), so
 * its wait is no news either way: nothing is raised and an item already up stays as it is; the update
 * lands once the machine is awake. A day behind is still raised (updateBehindIsLong), napping or not.
 */
export function noteDaemonUpdateWait(hostKey: string, wait: DaemonUpdateWait | null | undefined, now: number = Date.now(), opts: { napping?: boolean } = {}): void {
  const was = hosts.get(hostKey)
  if (wait) keepBehindSeen(hostKey, now)
  // Napping says nothing new either way: an item up stays up (no raise and recover each time the lid shuts).
  if (opts.napping && wait && !updateBehindIsLong(wait, now)) {
    if (was && was !== 'clear') was.misses = 0
    return
  }
  // Napping and a day behind: said as the day behind, the one thing that is news then.
  const long = !!wait && !opts.napping && updateWaitIsLong(wait, now)
  // A pod for tests runs an older build for a day by design (test-pod-name.ts).
  const behind = !long && !!wait && !isTestPod(hostKey) && updateBehindIsLong(wait, now)
  if (wait && (long || behind)) {
    // A host behind is raised once for as long as it stays behind: each new build it waits for is no new item.
    // Once more when what holds it turns from a setting into a fault, or back: the item's severity changes.
    const tag = long ? `${wait.expected}@${wait.since}` : `behind@${wait.behindSince}${waitAsChosen(wait) ? ':as-chosen' : ''}`
    if (was && was !== 'clear' && was.tag === tag) { was.misses = 0; return }
    hosts.set(hostKey, { tag, misses: 0 })
    void conditions.raise(daemonUpdateWaitKey(hostKey), async () => daemonUpdateWaitItem(hostKey, await hostLabel(hostKey), wait, behind, now))
    return
  }
  if (was === 'clear') return
  // A wait that is there but not one for Health (the person held it, a short one after its clock
  // started again), or one that really ended: over now. No wait at all: over only after a few sweeps.
  const misses = (was?.misses ?? 0) + 1
  if (wait || updateWaitEnded(hostKey) || misses >= RECOVER_AFTER_SWEEPS) recover(hostKey)
  else hosts.set(hostKey, { tag: was?.tag ?? null, misses })
}

/** After a sweep over `listed` (every host in the config): a host swept before and gone now recovers its item, and its wait clocks go. */
export function forgetDaemonUpdateWaits(listed: ReadonlySet<string>): void {
  for (const [host, s] of hosts) {
    if (listed.has(host)) continue
    if (s !== 'clear') void conditions.recover(daemonUpdateWaitKey(host))
    hosts.delete(host)
    forgetUpdateWait(host)
  }
}

/** Tests only: every Health write started so far has ended. */
export const daemonUpdateWaitHealthSettled = (): Promise<void> => conditions.settled()

/** Tests only. */
export function _resetDaemonUpdateWaitHealthForTesting(): void {
  conditions.reset()
  hosts.clear()
}
