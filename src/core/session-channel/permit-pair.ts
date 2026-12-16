/**
 * A leader's standing as a host reads it: the pair (permitNumber, epoch), compared in that order.
 * The channel's resume (channel.ts), the door's welcome, the host's credential file and its fact
 * log all compare leaders by it.
 */
/** Which leader a host trusts: the write permission's record number (0: no permit system), then the leader's claim epoch. */
export interface PermitPair { permitNumber: number; epoch: number }

/** Is `v` a pair of two safe non-negative integers? */
export function isPermitPair(v: unknown): v is PermitPair {
  const p = v as Partial<PermitPair> | null
  return !!p && typeof p === 'object' && Number.isSafeInteger(p.permitNumber) && Number.isSafeInteger(p.epoch) && p.permitNumber! >= 0 && p.epoch! >= 0
}

/**
 * The one comparison of two leaders' standing (resume and the door's welcome): by permitNumber,
 * then by epoch. Negative when `a` is lower, 0 when equal, positive when higher.
 */
export function comparePermit(a: PermitPair, b: PermitPair): number {
  if (a.permitNumber !== b.permitNumber) return a.permitNumber < b.permitNumber ? -1 : 1
  if (a.epoch !== b.epoch) return a.epoch < b.epoch ? -1 : 1
  return 0
}

/** A resume's pair: an older leader sends no epoch, and its permitNumber was the epoch (0, n). */
export function permitOfResume(f: { permitNumber?: unknown; epoch?: unknown }): PermitPair | null {
  const pair = f.epoch === undefined ? { permitNumber: 0, epoch: f.permitNumber as number } : { permitNumber: f.permitNumber as number, epoch: f.epoch as number }
  return isPermitPair(pair) ? pair : null
}
