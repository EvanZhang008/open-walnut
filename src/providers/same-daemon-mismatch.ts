/**
 * Two aliases recorded as one daemon (same-daemon-record.ts) whose links name different daemon
 * instances: forgotten as one daemon only once that lasts, never at the first look.
 *
 * While a daemon is replaced (an update, a rollback, a restart), one alias's link can be up on the
 * new instance while the other's link still holds the instance that just exited: its socket over a
 * relay closes a second or two later. Forgotten at that first look, the pair split, the first link
 * pushed its own alias as the daemon's name, and the host's one Walnut service restarted itself
 * under that name in the middle of the update's probation, which read the restart as another
 * instance and rolled the host back to a daemon with no session side (2026-11-30: `newdev` and
 * `clouddev`, every session of that host refused for 15 minutes). Kept for MISMATCH_GRACE_MS, the
 * stale link closes and reconnects on the new instance, and the pair matches again; two machines
 * really recorded as one still split, a little later.
 */

/** How long two aliases of one recorded daemon may name different instances before they are split. */
export const MISMATCH_GRACE_MS = 120_000
/**
 * A mismatch last seen longer ago than this is not the one seen now: its clock starts again. Only
 * a look that saw them agree, or one link down, ends a mismatch (mismatchEnded); with no look in
 * between, an old blip's first sight would split a later blip at once.
 */
export const MISMATCH_STALE_MS = 5 * MISMATCH_GRACE_MS

/** `host\nother` (sorted) -> when their links were first seen on different instances, and last. */
const seen = new Map<string, { since: number; last: number }>()

const pairKey = (a: string, b: string): string => (a < b ? `${a}\n${b}` : `${b}\n${a}`)

/**
 * The links of `host` and `other`, recorded as one daemon, name different instances now: true when
 * that has lasted MISMATCH_GRACE_MS (forget the pair), false while it is new (keep it as one daemon).
 * The clock stays once it lasted: another look that read the pair's record before the first one forgot
 * it says the same, and does not start a new clock and keep the pair (2026-12-28).
 */
export function mismatchLasted(host: string, other: string, now: number = Date.now(), graceMs: number = MISMATCH_GRACE_MS): boolean {
  const key = pairKey(host, other)
  const prev = seen.get(key)
  const w = prev && now - prev.last <= MISMATCH_STALE_MS ? prev : { since: now, last: now }
  w.last = now
  seen.set(key, w)
  return now - w.since >= graceMs
}

/** Their links name one instance again, or one of them is down: a later mismatch starts its own clock. */
export function mismatchEnded(host: string, other: string): void {
  seen.delete(pairKey(host, other))
}

/** Tests only. */
export function _resetSameDaemonMismatchForTesting(): void {
  seen.clear()
}
