/**
 * Path helpers the task-dir sweeps share (task-dir-core.ts and the modules it is split into), all
 * off the event loop. Bundled into the binary daemon and the task-dir-core.cjs sidecar.
 */
import fsp from 'node:fs/promises'
import path from 'node:path'

/** fs calls in flight at once in a walk (libuv runs four at a time by default). */
export const LSTAT_BATCH = 64

export const within = (p: string, root: string) => p === root || p.startsWith(root.endsWith(path.sep) ? root : root + path.sep)
/** The real path when it exists (macOS /var is /private/var; git reports real paths). Off the loop: the sweeps call it per repo and per build folder. */
export const real = async (p: string): Promise<string> => { try { return await fsp.realpath(p) } catch { return path.resolve(p) } }
/** Many real paths, LSTAT_BATCH at a time: an lsof list can hold tens of thousands, and the thread pool serves everyone else's fs too. */
export async function realAll(paths: string[]): Promise<string[]> {
  const out: string[] = []
  for (let i = 0; i < paths.length; i += LSTAT_BATCH) out.push(...await Promise.all(paths.slice(i, i + LSTAT_BATCH).map((p) => real(p))))
  return out
}
/** fs.existsSync off the loop (follows links the same way). */
export const exists = (p: string): Promise<boolean> => fsp.access(p).then(() => true, () => false)

/** The newest change time of a folder and its direct entries (a build folder that something is writing into reads new). */
export async function newestMtime(dir: string): Promise<number> {
  let newest = 0
  try {
    newest = (await fsp.lstat(dir)).mtimeMs
    const names = (await fsp.readdir(dir)).slice(0, 5000)
    for (let i = 0; i < names.length; i += LSTAT_BATCH) {
      const times = await Promise.all(names.slice(i, i + LSTAT_BATCH).map((n) => fsp.lstat(path.join(dir, n)).then((st) => st.mtimeMs, () => 0)))
      for (const t of times) newest = Math.max(newest, t)
    }
  } catch { return Number.POSITIVE_INFINITY }
  return newest
}
