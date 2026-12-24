/**
 * The generations of the web-asset mirror on disk (static-mirror.ts): one directory per build under
 * `<mirror>/gens/`, listed, ranked and measured. Every file call is a fs.promises call.
 */
import fs from 'node:fs'
import path from 'node:path'

/** Where the per-build copies live inside the mirror dir. */
export const GENS_DIR = 'gens'

/**
 * The entry bundle's hash as named by index.html, or null when unparseable.
 *
 * Matches the `<script>` tag specifically, because the CLIENT half reads
 * `document.scripts` (`runningBundleId` in web/src/utils/stale-assets.ts). A
 * `<link rel="modulepreload">` for some future `index-*` chunk would otherwise
 * make the two halves name different hashes for the same page — permanent
 * "drift" that reloads to the rate cap.
 */
export function bundleIdInHtml(html: string): string | null {
  const script = /<script[^>]+src=["'][^"']*assets\/index-([A-Za-z0-9_-]+)\.js/.exec(html)
  return script ? script[1] : null
}

export interface Generation {
  id: string
  dir: string
  /** The directory's mtime: when it went live, or when a pass last saw a window on it. */
  stampedAt: number
  bytes: number
}

/**
 * File calls in flight at once, over the whole tree: the copy and the size walk each make one list
 * of the tree's files first, then work through it with this many at a time. The file pool's threads
 * stay busy for the whole copy; what this bounds is the queue another file call of the start waits
 * behind (at most this many small calls), not how many of the pool's threads the copy uses.
 */
const IN_FLIGHT = 8

/** `each` over `items`, at most IN_FLIGHT at once. */
export async function inPool<T>(items: readonly T[], each: (item: T) => Promise<unknown>): Promise<void> {
  let next = 0
  const worker = async (): Promise<void> => { while (next < items.length) await each(items[next++]!) }
  await Promise.all(Array.from({ length: Math.min(IN_FLIGHT, items.length) }, worker))
}

/** A tree under `root`: its directories (parents first) and its files and links, as paths relative to it. */
export interface Tree { dirs: string[]; files: string[]; links: string[] }

export async function listTree(root: string): Promise<Tree> {
  const tree: Tree = { dirs: [], files: [], links: [] }
  // One directory read at a time: a build has about 20.
  const walk = async (rel: string): Promise<void> => {
    const entries = await fs.promises.readdir(path.join(root, rel), { withFileTypes: true })
    for (const e of entries) {
      const at = rel ? path.join(rel, e.name) : e.name
      if (e.isDirectory()) { tree.dirs.push(at); await walk(at) } else if (e.isSymbolicLink()) tree.links.push(at); else tree.files.push(at)
    }
  }
  await walk('')
  return tree
}

/**
 * A generation is usable only if it has the index.html AND the entry chunk that
 * index names. Anything less is a partial copy, not a build.
 */
export async function isUsableGeneration(dir: string): Promise<boolean> {
  try {
    const id = bundleIdInHtml(await fs.promises.readFile(path.join(dir, 'index.html'), 'utf-8'))
    if (!id) return false
    return (await fs.promises.stat(path.join(dir, 'assets', `index-${id}.js`))).isFile()
  } catch {
    return false
  }
}


/** A directory name in gens/ that is no generation: a copy being made, or one being deleted. */
export const isWorkDir = (name: string) => name.includes('.partial-') || name.includes('.evicting-')

/** The current build first, then the newest stamp first. */
export function sortGenerations(gens: Generation[], currentId: string | null): Generation[] {
  return gens.sort((a, b) => Number(b.id === currentId) - Number(a.id === currentId) || b.stampedAt - a.stampedAt)
}

/**
 * Every usable generation: the primary's current build first, then newest stamp
 * first. The stamp alone cannot rank the current build: two refreshes in one
 * millisecond tie, and a clock stepped back between deploys stamps the new build
 * older than the one it replaced, so a new load would get the old index.html.
 */
export async function listGenerations(mirrorDir: string, currentId: string | null): Promise<Generation[]> {
  const gensDir = path.join(mirrorDir, GENS_DIR)
  let names: string[]
  try { names = await fs.promises.readdir(gensDir) } catch { return [] }
  const gens: Generation[] = []
  for (const id of names) {
    const dir = path.join(gensDir, id)
    if (isWorkDir(id)) continue
    let stampedAt: number
    try {
      const st = await fs.promises.stat(dir)
      if (!st.isDirectory()) continue
      stampedAt = st.mtimeMs
    } catch { continue }
    if (!(await isUsableGeneration(dir))) continue
    gens.push({ id, dir, stampedAt, bytes: 0 })
  }
  return sortGenerations(gens, currentId)
}

/** Each generation's bytes, in the list's order, each file once: what a build adds to the disk beside the ones before it. */
export async function measureGenerations(gens: Generation[]): Promise<void> {
  const counted = new Set<string>()
  for (const g of gens) g.bytes = await dirBytes(g.dir, counted)
}

/** The bytes under `dir` of files not yet in `counted` (a hard link shares its file's number). */
async function dirBytes(dir: string, counted: Set<string>): Promise<number> {
  let tree: Tree
  try { tree = await listTree(dir) } catch { return 0 }
  let total = 0
  await inPool([...tree.files, ...tree.links], async (f) => {
    try {
      const st = await fs.promises.stat(path.join(dir, f))
      const file = `${st.dev}:${st.ino}`
      if (counted.has(file)) return
      counted.add(file)
      total += st.size
    } catch { /* raced away */ }
  })
  return total
}

/** A name beside a generation for a copy being made or a directory being deleted: `<dir>.<kind>-<pid>-<n>`. */
let workSeq = 0
export function workDirFor(dir: string, kind: 'partial' | 'evicting'): string {
  return `${dir}.${kind}-${process.pid}-${++workSeq}`
}
