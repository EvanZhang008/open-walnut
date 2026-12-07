/**
 * A follower whose disk takes no new file (no bytes or no inodes left) says so by name.
 *
 * 2026-12-07: clouddev ran out of inodes (524,288,000 of 524,288,000 used, 275 GB still
 * free). Every copy step its host server took threw ENOSPC, the bridge answered the generic
 * `write_failed`, and the Mac's rounds logged "copies: round failed" once per kind per round
 * (32 in an hour) without saying why. A step that fails this way now answers
 * `507 {error: 'disk_full'}`, and the leader holds it as one standing condition per target
 * (round-outage.ts): one warn when it starts, the `replica.disk_full` gauge for the Health
 * alarm, and one line when the target takes a write again.
 *
 * A leaf module: the follower routes and the leader's round-outage both read it.
 */

/** The error word a follower answers when its disk takes no new file. */
export const DISK_FULL_ERROR = 'disk_full'

/** The HTTP status that goes with it (507 Insufficient Storage, as disk-guard.ts answers). */
export const DISK_FULL_STATUS = 507

/** The gauge the Health alarm `replica.disk_full` reads (round-outage.ts): 1 while that target's disk is full. */
export const DISK_FULL_METRIC = 'replica.disk_full'

/** errno codes of a write the disk refused for room (bytes, inodes or a quota). */
const DISK_FULL_CODES = new Set(['ENOSPC', 'EDQUOT', 'SQLITE_FULL'])

/** The same in an error's words, for a wrapper that kept only the message. */
const DISK_FULL_WORDS = /\b(?:ENOSPC|EDQUOT|SQLITE_FULL)\b|no space left on device|disk quota exceeded|database or disk is full/i

/** Linux words an inotify limit as ENOSPC too: no disk is full then. */
const WATCH_LIMIT = /file watchers|inotify|watch limit/i

/** True when `err` (or the error it wraps) is a write the disk refused for room. */
export function isDiskFullError(err: unknown): boolean {
  for (let e: unknown = err, depth = 0; e && depth < 4; depth++) {
    if (typeof e === 'object') {
      const code = (e as { code?: unknown }).code
      const message = (e as { message?: unknown }).message
      if (typeof message === 'string' && WATCH_LIMIT.test(message)) return false
      if (typeof code === 'string' && DISK_FULL_CODES.has(code)) return true
      // An error with a code of its own (EACCES naming a folder called ENOSPC) is that code.
      if (typeof code !== 'string' && typeof message === 'string' && DISK_FULL_WORDS.test(message)) return true
      e = (e as { cause?: unknown }).cause
    } else {
      return typeof e === 'string' && DISK_FULL_WORDS.test(e) && !WATCH_LIMIT.test(e)
    }
  }
  return false
}
