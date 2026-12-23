/**
 * Bound one cache folder by age, then by size, on each file's own mtime: files older than `maxAgeMs`
 * go, then the oldest until the folder fits `maxBytes`. A file `live` names (a write still queued or
 * running) is never removed. Async throughout; never throws. Shared by the caches that keep one file
 * per entry (history-disk-cache.ts, sessions/host-history-kept-disk.ts).
 */
import fsp from 'node:fs/promises'
import path from 'node:path'
import { log } from '../logging/index.js'

export interface PruneResult { removed: number; freedBytes: number; remainingBytes: number }

export async function pruneCacheDir(dir: string, opts: {
  maxAgeMs: number
  maxBytes: number
  now?: number
  /** Which names are entries (others are left alone). */
  entry: (name: string) => boolean
  live?: (file: string) => boolean
  /** A second file that is part of an entry: its size counts with it, the newer of the two is the entry's age, and it goes with it. */
  beside?: (file: string) => string
  /** Told of each entry removed. */
  removed?: (file: string) => void
}): Promise<PruneResult> {
  const now = opts.now ?? Date.now()
  const live = opts.live ?? (() => false)
  const out: PruneResult = { removed: 0, freedBytes: 0, remainingBytes: 0 }
  let names: string[]
  try {
    names = await fsp.readdir(dir)
  } catch (err) {
    log.session.debug('cache folder prune skipped', { dir: path.basename(dir), error: err instanceof Error ? err.message : String(err) })
    return out
  }
  const entries: Array<{ file: string; mtimeMs: number; size: number }> = []
  for (const name of names) {
    if (!opts.entry(name)) continue
    const file = path.join(dir, name)
    try {
      const st = await fsp.stat(file)
      if (!st.isFile()) continue
      const beside = opts.beside?.(file)
      const more = beside ? await fsp.stat(beside).catch(() => null) : null
      entries.push({ file, mtimeMs: Math.max(st.mtimeMs, more?.mtimeMs ?? 0), size: st.size + (more?.size ?? 0) })
    } catch { /* vanished between readdir and stat */ }
  }
  const victims = new Set<string>()
  for (const e of entries) if (!live(e.file) && now - e.mtimeMs > opts.maxAgeMs) victims.add(e.file)
  let total = entries.filter((e) => !victims.has(e.file)).reduce((n, e) => n + e.size, 0)
  for (const e of [...entries].sort((a, b) => a.mtimeMs - b.mtimeMs)) {
    if (total <= opts.maxBytes) break
    if (victims.has(e.file) || live(e.file)) continue
    victims.add(e.file)
    total -= e.size
  }
  for (const e of entries) {
    if (!victims.has(e.file)) continue
    try {
      await fsp.unlink(e.file)
      if (opts.beside) await fsp.rm(opts.beside(e.file), { force: true })
      opts.removed?.(e.file)
      out.removed++
      out.freedBytes += e.size
    } catch { /* already gone */ }
  }
  out.remainingBytes = total
  return out
}
