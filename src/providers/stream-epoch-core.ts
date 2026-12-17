/**
 * The epoch of a session's stream file: which INCARNATION of the file a byte
 * offset belongs to. Written `dev:ino:birthtimeMs`, the one formula every
 * producer uses (the host's Walnut server, the leader's remote stat, the fold
 * checkpoint, the ledgers).
 *
 * Two epochs name the same file when the inode and the birth time match. The
 * device number is carried for older readers but is NOT part of the identity:
 * macOS gives a volume a new st.dev at every mount, so after a reboot every
 * file on the data volume reads a new dev while it is byte for byte the same
 * file. Comparing the whole string took each reboot as "every stream file was
 * recreated" (2026-12-17: dev 16777234 -> 16777232 across one reboot, 31
 * sessions logged a false epoch reset and their fold checkpoints were thrown
 * away). Compare epochs with sameStreamEpoch, never with === / !==
 * (tests/providers/stream-epoch-compare-ratchet.test.ts).
 *
 * Dependency free: it is part of the host's Walnut server bundle.
 */

export interface StreamEpochStat {
  dev: number | bigint
  ino: number | bigint
  birthtimeMs: number
}

/** The epoch string of a stat'd stream file. */
export function streamEpochOf(st: StreamEpochStat): string {
  return st.dev + ':' + st.ino + ':' + Math.floor(st.birthtimeMs)
}

/**
 * The part of an epoch that names the file: `ino:birthtimeMs`. An epoch of
 * another shape (fewer parts) is its own identity.
 */
export function streamEpochIdentity(epoch: string): string {
  const first = epoch.indexOf(':')
  if (first < 0) return epoch
  return epoch.indexOf(':', first + 1) < 0 ? epoch : epoch.slice(first + 1)
}

/** `dev:ino:birthtimeMs`: three parts, the shape streamEpochOf writes. */
const EPOCH_SHAPE = /^[^:]*:[^:]+:[^:]+$/
/** A birth time of 0: a file system that keeps none, where the inode alone would name the file. */
const NO_BIRTH = /:0$/

/**
 * Whether two epochs name the same stream file incarnation. Anything that is
 * not a string compares as `===` does, so `sameStreamEpoch(undefined, undefined)`
 * is true and a string never equals a missing epoch: a drop-in for `a === b`.
 * Only two epochs of the three-part shape with a birth time are compared by identity.
 */
export function sameStreamEpoch(a: string | null | undefined, b: string | null | undefined): boolean {
  if (typeof a !== 'string' || typeof b !== 'string') return a === b
  if (a === b) return true
  // Without a birth time the inode alone is too weak (ext4 hands a freed inode straight back):
  // such epochs are compared whole, as before.
  if (NO_BIRTH.test(a) || NO_BIRTH.test(b)) return false
  return EPOCH_SHAPE.test(a) && EPOCH_SHAPE.test(b) && streamEpochIdentity(a) === streamEpochIdentity(b)
}
