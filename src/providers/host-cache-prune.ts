/**
 * Rebuildable tool caches on a host that grow without a bound, pruned while its
 * disk is below the floor (`taskdir.pruneCaches`, capability host-cache-prune-v1;
 * the server asks only for its own machine, src/core/task-dir-sweep.ts).
 *
 * Three caches. Bun's runtime transpiler cache (`@t@`), one file per module
 * version it ever compiled, never evicted. 2026-11-10: 3.1 GB on a Mac whose
 * agents run many checkouts, 2.5 GB of it untouched for 6 hours. Only regular
 * files directly in that folder and older than the cutoff go; bun compiles a
 * missing one again on its next run, and a file a running bun has open stays
 * readable through its descriptor.
 *
 * And bun's package cache (`~/.bun/install/cache`), one folder per package version any
 * install ever fetched, never evicted either (host-cache-prune-v2; 2 GB on the Mac on
 * 2026-12-01): its version folders unused for longer than the cutoff go, every sweep round on
 * every host, never while an install runs; the next install that needs one fetches it again,
 * and node_modules made from it keep their own copy (bun clones or hard-links files out of the
 * cache, with the hoisted or isolated linker).
 *
 * And Xcode's own compile caches (host-cache-prune-v3, pruneXcodeCaches), only on the server's
 * machine while its disk is low.
 *
 * Bundled into the binary daemon and the task-dir-core.cjs sidecar.
 */
import fsp from 'node:fs/promises'
import path from 'node:path'
import { XCODE_PROJECT_PARTS, XCODE_STORES, scanBuild } from './task-dir-builds.js'
import { exists, real, realAll, within } from './task-dir-paths.js'
import type { SweepStop } from './task-dir-sweep-gate.js'
import { removeTree } from '../utils/remove-tree.js'

/** Where bun keeps its transpiler cache on this host (the folders that exist are pruned). */
export function bunTranspilerCacheDirs(env: NodeJS.ProcessEnv, home: string, platform: string = process.platform): string[] {
  // Only bun's default places, each ending in its own `@t@` folder: a path named in
  // BUN_RUNTIME_TRANSPILER_CACHE_PATH could be anything, and is left alone.
  const dirs = new Set<string>()
  if (env.XDG_CACHE_HOME) dirs.add(path.join(env.XDG_CACHE_HOME, 'bun', '@t@'))
  dirs.add(path.join(home, '.cache', 'bun', '@t@'))
  if (platform === 'darwin') dirs.add(path.join(home, 'Library', 'Caches', 'bun', '@t@'))
  return [...dirs]
}

/**
 * Where bun keeps its package cache, in bun's own order: BUN_INSTALL, then XDG_CACHE_HOME, then
 * ~/.bun. A folder named in BUN_INSTALL_CACHE_DIR could be anything, and is left alone.
 */
export function bunInstallCacheDirs(env: NodeJS.ProcessEnv, home: string): string[] {
  if (env.BUN_INSTALL_CACHE_DIR) return []
  if (env.BUN_INSTALL) return [path.join(env.BUN_INSTALL, 'install', 'cache')]
  if (env.XDG_CACHE_HOME) return [path.join(env.XDG_CACHE_HOME, '.bun', 'install', 'cache')]
  return [path.join(home, '.bun', 'install', 'cache')]
}

/** A command line that runs a bun install or bunx (`ps -o args=` output, one per line). */
const BUN_INSTALL_ARGS = /(?:^|\/|\s)(?:bun(?:\s+--?\S+)*\s+(?:install|i|add|a|update|remove|rm|link|pm|x|create|upgrade)(?:\s|$)|bunx(?:\s|$))/
export function bunInstallInPs(psOutput: string): boolean {
  return psOutput.split('\n').some((l) => BUN_INSTALL_ARGS.test(l))
}

export interface CachePruneResult { removedFiles: number; removedBytes: number; dirs: string[] }

/** `stop`: a sweep's checkpoint (task-dir-sweep-gate.ts), read between entries; truthy ends the pass with what went. */
export async function pruneHostCaches(dirs: readonly string[], olderThanMs: number, now = Date.now(), stop?: () => unknown): Promise<CachePruneResult> {
  const out: CachePruneResult = { removedFiles: 0, removedBytes: 0, dirs: [] }
  const cutoff = now - olderThanMs
  for (const dir of dirs) {
    if (stop?.()) break
    let names: string[]
    try {
      if (!(await fsp.lstat(dir)).isDirectory()) continue
      names = await fsp.readdir(dir)
    } catch { continue }
    out.dirs.push(dir)
    let n = 0
    for (const name of names) {
      // Counted first: an entry skipped by a `continue` below still counts toward the checkpoint and the yield.
      if (n++ % 50 === 0 && stop?.()) break
      if (n % 200 === 0) await new Promise((r) => setImmediate(r))
      const p = path.join(dir, name)
      try {
        const st = await fsp.lstat(p)
        if (!st.isFile() || st.mtimeMs >= cutoff) continue
        await fsp.unlink(p)
        out.removedFiles++
        out.removedBytes += st.size
      } catch { /* gone or busy: next time */ }
    }
  }
  return out
}

/** The disk space under a path, not following links (an entry about to go: how much its removal frees at most). Blocks, not lengths: a compiler's store can be a sparse file. */
async function bytesUnder(p: string): Promise<number> {
  let total = 0
  const stack = [p]
  let n = 0
  while (stack.length > 0) {
    const q = stack.pop()!
    let st
    try { st = await fsp.lstat(q) } catch { continue }
    total += st.blocks * 512
    if (st.isDirectory()) {
      try { for (const e of await fsp.readdir(q)) stack.push(path.join(q, e)) } catch { /* unreadable: counted as far as seen */ }
    }
    if (++n % 500 === 0) await new Promise((r) => setImmediate(r))
  }
  return total
}

/** A package version's folder (`left-pad@1.0.0@@@1`), the only kind of entry pruned. */
const PACKAGE_ENTRY = /^[^.@][^/]*@/
/** Bun's own executables for other targets (`bun build --compile --target`): kept, an offline build needs them. */
const BUN_TARGET = /^bun-[a-z]+-[a-z0-9_]+(-[a-z0-9]+)*-v\d/

export interface CacheEntryPruneOpts {
  now?: number
  /** At most this many entries per call, so one call ends well inside the server's wait. */
  limit?: number
  /** True while an install may be reading the cache: nothing goes this time. */
  busy?: () => Promise<boolean>
  /** A sweep's checkpoint (task-dir-sweep-gate.ts), read before each entry: truthy ends the pass with what went. */
  stop?: () => unknown
}

/**
 * Bun's package cache: the package version folders directly in each cache folder (or in a
 * `@scope` folder there) not written or read for longer than the cutoff go (the later of
 * their modification and access times; a cache hit reads the folder, an extraction writes it).
 * Never a link, a file, a dot folder or bun's own target binaries. Then the version links bun
 * keeps per package (`tar/7.5.23@@@1` pointing at `tar@7.5.23@@@1`) whose folder is gone are
 * removed, links that point inside the cache only. `removedFiles` counts the folders.
 */
export async function pruneCacheEntries(dirs: readonly string[], olderThanMs: number, opts: CacheEntryPruneOpts = {}): Promise<CachePruneResult> {
  const out: CachePruneResult = { removedFiles: 0, removedBytes: 0, dirs: [] }
  const cutoff = (opts.now ?? Date.now()) - olderThanMs
  const limit = opts.limit ?? 1000
  if (opts.busy && await opts.busy()) return out
  for (const dir of dirs) {
    if (opts.stop?.()) break
    let names: string[]
    try {
      if (!(await fsp.lstat(dir)).isDirectory()) continue
      names = await fsp.readdir(dir)
    } catch { continue }
    out.dirs.push(dir)
    // Entries: a version folder at the top, or inside a scope folder.
    const entries: string[] = []
    const linkHolders: string[] = []
    for (const name of names) {
      if (name.startsWith('@')) {
        try { for (const child of await fsp.readdir(path.join(dir, name))) entries.push(path.join(name, child)) } catch { /* not a folder */ }
      } else entries.push(name)
    }
    for (const rel of entries) {
      const base = path.basename(rel)
      const p = path.join(dir, rel)
      let st
      try { st = await fsp.lstat(p) } catch { continue }
      if (st.isSymbolicLink() || !st.isDirectory()) continue
      if (!PACKAGE_ENTRY.test(base)) { if (!base.startsWith('.')) linkHolders.push(p); continue }
      // Stopped: no more removals this pass; the stale links of what already went are still cleared below.
      if (opts.stop?.()) break
      if (BUN_TARGET.test(base) || out.removedFiles >= limit) continue
      if (Math.max(st.mtimeMs, st.atimeMs) >= cutoff) continue
      try {
        const bytes = await bytesUnder(p)
        await removeTree(p)
        out.removedFiles++
        out.removedBytes += bytes
      } catch { /* gone or busy: next time */ }
    }
    if (out.removedFiles === 0) continue
    const inside = await fsp.realpath(dir).catch(() => dir)
    for (const holder of linkHolders) {
      let links: string[]
      try { links = await fsp.readdir(holder) } catch { continue }
      for (const l of links) {
        const lp = path.join(holder, l)
        try {
          if (!(await fsp.lstat(lp)).isSymbolicLink()) continue
          const target = path.resolve(holder, await fsp.readlink(lp))
          if (!(target.startsWith(dir + path.sep) || target.startsWith(inside + path.sep))) continue
          if (await fsp.stat(lp).then(() => true, () => false)) continue
          await fsp.unlink(lp)
        } catch { /* gone: fine */ }
      }
    }
  }
  return out
}

/**
 * Where Xcode and clang keep what they compile for every project of the account: Xcode's default
 * derived data folder and clang's module cache in the account's own cache folder (`C` beside the
 * `T` that macOS gives as the temp folder; a temp folder anywhere else names none). macOS only. A
 * derived data folder moved in Xcode's settings, or named on a command line, is not looked for.
 */
export function xcodeCacheDirs(home: string, tmpdir: string, platform: string = process.platform): string[] {
  if (platform !== 'darwin') return []
  const dirs = [path.join(home, 'Library', 'Developer', 'Xcode', 'DerivedData')]
  const t = /^((?:\/private)?\/var\/folders\/[^/]+\/[^/]+)\/T\/?$/.exec(tmpdir)
  if (t) dirs.push(path.join(t[1], 'C', 'clang', 'ModuleCache'))
  return dirs
}

/** A process that compiles now (`ps -o comm=` output, one per line). Xcode's build service idles for hours after a build and is not one. */
const COMPILING = /(?:^|\/)(?:xcodebuild|swift-build|swift-test|swift-driver|swift-frontend|swiftc|clang(?:\+\+)?|ld|actool|ibtool)$/
export function compileInPs(psOutput: string): boolean {
  return psOutput.split('\n').some((l) => COMPILING.test(l.trim()))
}

/** A folder on its way out, moved here first: a removal cut short leaves this, never half a cache under its own name. */
const REMOVING = '.walnut-removing-'

export interface XcodeCachePruneOpts {
  now?: number
  /** Every path under a folder that a process has open; null = could not tell, so nothing goes. */
  openPaths: (under: string) => Promise<string[] | null>
  /** True while something compiles, null when that cannot be told: nothing goes either way. */
  busy: () => Promise<boolean | null>
  stop?: SweepStop
}

/**
 * Xcode's compile caches not written for longer than the cutoff: of each project its intermediates,
 * index and module caches, and the module and compile caches all projects share. 2026-12-22: a Mac
 * at 24 GB free rang the disk alarm; its cleanup knew nothing of these, freed 0.0 GB, and a person
 * then cleared 2.6 GiB of them by hand. The next build makes them again.
 *
 * Kept: a folder with anything in it written since the cutoff, or that holds a repo, or that a link
 * leads to; one a process has a file open in (a project's: anywhere in that project's folder; a shared
 * one: anywhere in the derived data, since a build in a script phase shows no compiler); everything
 * while a compile runs. All are read right before each removal, and what stopped the pass is `skipped`:
 * with `inUse` when the caches are in use, which is no failure, and without it when a check did not read.
 */
export async function pruneXcodeCaches(dirs: readonly string[], olderThanMs: number, opts: XcodeCachePruneOpts): Promise<CachePruneResult & { skipped?: string; inUse?: true }> {
  const out: CachePruneResult & { skipped?: string; inUse?: true } = { removedFiles: 0, removedBytes: 0, dirs: [] }
  const cutoff = (opts.now ?? Date.now()) - olderThanMs
  // Each with its cache folder and the folders whose open files keep it.
  const targets: Array<{ top: string; rel: string; scopes: string[] }> = []
  const childDirs = async (dir: string): Promise<string[]> => {
    try { return (await fsp.readdir(dir, { withFileTypes: true })).filter((e) => e.isDirectory() && !e.isSymbolicLink()).map((e) => e.name) } catch { return [] }
  }
  const derived = dirs.filter((d) => path.basename(d) === 'DerivedData')
  for (const dir of dirs) {
    try { if (!(await fsp.lstat(dir)).isDirectory()) continue } catch { continue }
    out.dirs.push(dir)
    const top = await real(dir)
    const shared = (rel: string) => targets.push({ top, rel, scopes: [...new Set([dir, ...derived])] })
    // A module cache holds one folder per compiler setup, each made again by itself.
    const names = (await childDirs(top)).filter((n) => !n.startsWith(REMOVING))
    if (!derived.includes(dir)) { for (const n of names) shared(n); continue }
    for (const name of names) {
      if (name === 'ModuleCache.noindex') for (const n of await childDirs(path.join(top, name))) shared(path.join(name, n))
      else if (XCODE_STORES.includes(name)) shared(name)
      // Xcode writes an info.plist naming the project into each folder it makes.
      else if (await exists(path.join(top, name, 'info.plist'))) for (const part of XCODE_PROJECT_PARTS) targets.push({ top, rel: path.join(name, part), scopes: [path.join(top, name)] })
    }
  }
  /** A real folder at this very place: no link on the way to it, whose target's open files nobody looked at. */
  const inPlace = async (dir: string): Promise<boolean> => {
    try { return (await fsp.lstat(dir)).isDirectory() && await fsp.realpath(dir) === dir } catch { return false }
  }
  for (const t of targets) {
    if (opts.stop?.()) break
    const dir = path.join(t.top, t.rel)
    if (!(await inPlace(dir))) continue
    const scan = await scanBuild(dir, opts.stop)
    if (scan.repo || !scan.complete || scan.newest >= cutoff) continue
    const bytes = await bytesUnder(dir)
    let inUse = false
    for (const scope of t.scopes) {
      const open = await opts.openPaths(scope).catch(() => null)
      // Open files that do not read now will not read for the next one either.
      if (open === null) { out.skipped = 'open files not readable'; break }
      const root = await real(scope)
      if ((await realAll(open)).some((o) => within(o, root))) { inUse = true; break }
    }
    if (out.skipped) break
    if (inUse) continue
    const compiling = await opts.busy()
    if (compiling === null) { out.skipped = 'running programs not readable'; break }
    if (compiling) { out.skipped = 'a compile runs'; out.inUse = true; break }
    if (!(await inPlace(dir))) continue
    try { await fsp.rename(dir, path.join(t.top, `${REMOVING}${process.pid}-${Date.now()}-${out.removedFiles}`)) } catch { continue /* gone, or not ours to move */ }
    out.removedFiles++
    out.removedBytes += bytes
    await clearRemoving(t.top)
  }
  // What an earlier pass moved aside and did not finish.
  for (const dir of out.dirs) if (!opts.stop?.()) await clearRemoving(await real(dir))
  return out
}

/** Deletes what a removal moved aside in this cache folder; what stays is met again next round. */
async function clearRemoving(top: string): Promise<void> {
  const names = await fsp.readdir(top).catch(() => [] as string[])
  for (const n of names) if (n.startsWith(REMOVING)) await removeTree(path.join(top, n)).catch(() => {})
}
