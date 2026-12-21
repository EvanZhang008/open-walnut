/**
 * A file's identity, and when content read under it may be kept: the one home of both, for every
 * cache that answers a file's content without reading it (config.yaml's kept text in
 * config-file-io.ts and config-memory.ts, the ssh config scan, the team guidance a send shows).
 *
 * The stamp is the device, inode, size, mtime and ctime. An edit in place moves the mtime and the
 * ctime; a file replaced by rename is another inode (and a rename or a delete moves the old one's
 * ctime too), even when a copy kept the old mtime; a deleted file has no stamp.
 *
 * Only content whose stamp was settled (last changed at least STAMP_SETTLED_MS before the read
 * began) may be kept, under the stamp taken before the read: any later write gives the file a ctime
 * at or after the read's start, which a stamp that old cannot have, even on a filesystem that keeps
 * whole seconds or two; two writes of the same size within one timestamp tick are never hidden.
 * src/utils/json-kept.ts keeps its stores by git's racy rule (100 ms) instead: it trusts a local
 * filesystem's fine timestamps, to keep files written a moment ago.
 *
 * What a path stat cannot see: on NFS the attribute cache may answer an edit made on another machine
 * up to about 60 s late (acregmax); on a FUSE filesystem that reports ctime as the mtime and a stable
 * inode (sshfs), an in-place edit of the same size that keeps the mtime (cp -p, rsync --inplace -t)
 * is not seen until the next real edit. Accepted: the ssh scan always checked this way, and
 * config-memory.ts vouches by a path stat too. A file stamped ahead of this machine's clock (a
 * skewed NFS server, touch -d tomorrow) is never settled, so it is read every time until the clock
 * passes it: the safe direction.
 */
import fs from 'node:fs/promises'

export interface FileStamp { dev: number; ino: number; size: number; mtimeMs: number; ctimeMs: number }
/** A file's stamp: null when it does not exist, 'unreadable' when it cannot be told (never the same as any, never settled). */
export type FileStampRead = FileStamp | null | 'unreadable'

export const STAMP_SETTLED_MS = 2_000
/** The settle window of the callers that pass none (the ssh scan, the guidance text). */
let defaultSettledMs = STAMP_SETTLED_MS

/** The stamp of a stat's answer. */
export function stampOf(st: { dev: number; ino: number; size: number; mtimeMs: number; ctimeMs: number }): FileStamp {
  return { dev: st.dev, ino: st.ino, size: st.size, mtimeMs: st.mtimeMs, ctimeMs: st.ctimeMs }
}

/** The file's stamp now, by its path. Never throws. */
export async function fileStamp(file: string): Promise<FileStampRead> {
  try {
    return stampOf(await fs.stat(file))
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code
    return code === 'ENOENT' || code === 'ENOTDIR' ? null : 'unreadable'
  }
}

/**
 * Same file, unchanged. Two missing files are; an unreadable one never is. `ctime: false` for
 * config.yaml's commit check: a backup tool or a sync client that only touches metadata (xattrs)
 * moves ctime alone, and a filesystem with an attribute cache can report it differently on the path
 * than on the descriptor, which would make every commit conflict.
 */
export function sameStamp(a: FileStampRead, b: FileStampRead, opts: { ctime?: boolean } = {}): boolean {
  if (a === 'unreadable' || b === 'unreadable') return false
  if (a === null || b === null) return a === b
  return a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.mtimeMs === b.mtimeMs
    && (opts.ctime === false || a.ctimeMs === b.ctimeMs)
}

/**
 * May content read under `stamp`, in a read begun at `readAt` (Date.now()), be kept? A missing file's may.
 *
 * Whole milliseconds on both sides: `readAt` is one, a file's times carry a fraction of one. Taken
 * as they come, a file last changed in the read's own millisecond read as changed after the read
 * began (1000 - 1000.6), so with no settle window (a test's file, written a moment ago) it was not
 * kept, once in a long while.
 */
export function stampSettled(stamp: FileStampRead, readAt: number, settledMs = defaultSettledMs): boolean {
  if (stamp === 'unreadable') return false
  return stamp === null || readAt - Math.floor(Math.max(stamp.mtimeMs, stamp.ctimeMs)) >= settledMs
}

/** Tests: the settle window of the callers that pass none (null: STAMP_SETTLED_MS). */
export function _setStampSettledForTest(ms: number | null): void {
  defaultSettledMs = ms ?? STAMP_SETTLED_MS
}
