/**
 * Keeps one folder of scratch or rebuildable files bounded: what nobody wrote or used for
 * `maxAgeMs` goes, then the least recently used until the folder holds at most `maxBytes`.
 *
 * Only regular files directly in the folder whose name `mine` knows: never a link, a folder, or a
 * file something else put there. A folder that is missing, or is itself a link, is left alone. It
 * never throws. The clocks that call it are the server's sweep round (core/home-limits.ts) and the
 * process manager's hourly one (providers/host-exec-limits.ts); it has none of its own.
 *
 * Leaf module, bundled into the process manager: node built-ins only.
 */
import fsp from 'node:fs/promises'
import path from 'node:path'

export const DAY_MS = 24 * 60 * 60_000

export interface FolderLimit {
  dir: string
  mine: (name: string) => boolean
  maxAgeMs: number
  maxBytes: number
  /** A file younger than this stays, however much the folder holds. */
  minAgeMs?: number
  /** A file that stays whatever its age, asked right before it would go. */
  inUse?: (file: string) => boolean
  now?: number
}

export interface Removed { files: number; bytes: number }

/** Unlinks a regular file nobody wrote since it was looked at (`mtimeMs`): whether it went. */
export async function unlinkUnchanged(file: string, mtimeMs: number): Promise<boolean> {
  try {
    const st = await fsp.lstat(file)
    if (!st.isFile() || st.mtimeMs !== mtimeMs) return false
    await fsp.unlink(file)
    return true
  } catch { return false }
}

export async function limitFolder(l: FolderLimit): Promise<Removed> {
  const out: Removed = { files: 0, bytes: 0 }
  const now = l.now ?? Date.now()
  let names: string[]
  try {
    if (!(await fsp.lstat(l.dir)).isDirectory()) return out
    names = (await fsp.readdir(l.dir)).filter(l.mine)
  } catch { return out }
  const files: Array<{ file: string; at: number; size: number }> = []
  let total = 0
  for (const name of names) {
    const file = path.join(l.dir, name)
    try {
      const st = await fsp.lstat(file)
      if (!st.isFile()) continue
      files.push({ file, at: st.mtimeMs, size: st.size })
      total += st.size
    } catch { /* gone meanwhile */ }
  }
  files.sort((a, b) => a.at - b.at)
  for (const f of files) {
    const age = now - f.at
    // Oldest first: from the first file that may stay, every later one may too.
    if (age <= l.maxAgeMs && (total <= l.maxBytes || age < (l.minAgeMs ?? 0))) break
    if (l.inUse?.(f.file) || !(await unlinkUnchanged(f.file, f.at))) continue
    out.files++
    out.bytes += f.size
    total -= f.size
  }
  return out
}

/**
 * Says a kept file was used today, so limitFolder takes the least recently used first. By its
 * modification time: a read moves the access time only on some mounts. One touch a day at most.
 */
export async function noteUsed(file: string, now = Date.now()): Promise<void> {
  try {
    const st = await fsp.lstat(file)
    if (st.isFile() && now - st.mtimeMs > DAY_MS) await fsp.utimes(file, new Date(now), new Date(now))
  } catch { /* gone, or not ours to touch */ }
}
