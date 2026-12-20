/**
 * A file's identity, for a cache that answers a file's content without reading it: the content
 * kept is answered only while the file's stamp is still the one taken before it was read.
 *
 * The stamp is the device, inode, size, mtime and ctime. An edit in place moves the mtime and the
 * ctime; a file replaced by rename is another inode (and a rename or a delete moves the old one's
 * ctime too), even when a copy kept the old mtime; a deleted file has no stamp. Only content whose
 * stamp was settled (last changed at least STAMP_SETTLED_MS before the read began) may be kept: on a
 * filesystem with coarse timestamps, two writes of the same size within one tick leave one stamp.
 */
import fs from 'node:fs/promises'

export interface FileStamp { dev: number; ino: number; size: number; mtimeMs: number; ctimeMs: number }
/** A file's stamp: null when it does not exist, 'unreadable' when the stat failed otherwise (never the same as any). */
export type FileStampRead = FileStamp | null | 'unreadable'

export const STAMP_SETTLED_MS = 2_000
let settledMs = STAMP_SETTLED_MS

/** The file's stamp now. Never throws. */
export async function fileStamp(file: string): Promise<FileStampRead> {
  try {
    const s = await fs.stat(file)
    return { dev: s.dev, ino: s.ino, size: s.size, mtimeMs: s.mtimeMs, ctimeMs: s.ctimeMs }
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code
    return code === 'ENOENT' || code === 'ENOTDIR' ? null : 'unreadable'
  }
}

/** Is `a` the same file, unchanged, as `b`? Two missing files are; an unreadable stat never is. */
export function sameStamp(a: FileStampRead, b: FileStampRead): boolean {
  if (a === 'unreadable' || b === 'unreadable') return false
  if (a === null || b === null) return a === b
  return a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs
}

/** May content read under `stamp`, in a read begun at `readAt` (Date.now()), be kept? A missing file's may. */
export function stampSettled(stamp: FileStampRead, readAt: number): boolean {
  if (stamp === 'unreadable') return false
  return stamp === null || readAt - Math.max(stamp.mtimeMs, stamp.ctimeMs) >= settledMs
}

/** Tests: how long ago a file must have changed for its content to be kept (null: the default). */
export function _setStampSettledForTest(ms: number | null): void {
  settledMs = ms ?? STAMP_SETTLED_MS
}
