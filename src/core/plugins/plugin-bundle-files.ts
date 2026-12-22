/**
 * The files of an external .ts plugin's server bundle (integration-loader.ts
 * bundleExternalPlugin): their names and when they go. When the npm packages they
 * import are evaluated is plugin-bundle-warm.ts.
 *
 * Why a split bundle and a warm-up (2026-11-29, a stall of the loop after every start
 * of a server with such a plugin): a plugin that imports Walnut's core
 * (`../../core/config-manager.js`) is bundled with a private copy of it, and the core's
 * own dynamic imports pulled most of src/ in, as one file. Evaluating it held the loop
 * in one turn: the parse of the whole file (about 0.8 s measured on a dev box) plus the
 * CommonJS evaluation of every npm package the copy imports (express, yaml, ajv, the
 * AWS SDK...). Now the bundle is split at every dynamic import, so a load parses only
 * the code it runs, a chunk at a time; and before a file is imported, each package its
 * static imports reach is evaluated in a turn of its own.
 *
 * A chunk is imported when its import runs, so once a bundle's entry has been
 * evaluated its files stay until the process exits, whatever happens to the load
 * (a reload, a dispose, a failed or timed-out evaluation): its code may still import a
 * chunk, and a missing one is an error no caller expects.
 *
 * Each bundle has a folder of its own, `<plugin>-p<pid>-<uuid>/`, and in it file names that
 * follow the source alone (`<stem>.mjs`, the same stem for every bundle of the plugin):
 * the module cache never mixes two loads, and the files' text, which names the chunks,
 * is the same from one start to the next (2026-12-22: the pid and uuid were in every
 * file's name and so in its text, and each start wrote all of them again;
 * plugin-bundle-store.ts). The process touches each folder it keeps every 20 minutes and
 * deletes them when it exits. One a process could not delete (a crash, a kill) goes at the
 * first bundle another process writes beside it (in the background): never this process's
 * own or that of a process it sees running (the owner's pid is in the name), else one
 * nobody touched for 2 hours. A pid alone cannot decide: a process in another container
 * shares the directory but not the pid space, and a restarted container reuses its pids.
 */

import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { createSubsystemLogger } from '../../logging/index.js'
import { isProcessAlive } from '../../utils/process.js'

const log = createSubsystemLogger('plugin-loader')

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'
/** A bundle's folder: `<plugin>-p<pid>-<uuid>`. */
const OWNED_DIR = new RegExp(`^.+-p(\\d+)-${UUID}$`)
/** The files of an older build's split bundle, beside each other: `<plugin>-p<pid>-<uuid>.mjs` and `<that>-<hash or warm>.<ext>`. */
const OWNED = new RegExp(`^(.+-p(\\d+)-${UUID})(-[^/]*)?\\.[A-Za-z0-9]+$`)
/** A one-file bundle of an older build (`<plugin>-<uuid>.mjs`): it was removed once evaluated. */
const LEGACY = new RegExp(`-${UUID}\\.mjs$`)
/** A one-file load holds its file for seconds; one older than this was left by a load that never finished. */
const LEGACY_STALE_MS = 10 * 60_000
/** A kept bundle's folder is touched this often by its process... */
const TOUCH_MS = 20 * 60_000
/** ...so one untouched for this long has no process keeping it. */
export const BUNDLE_STALE_MS = 2 * 60 * 60_000

const ownDirs = new Set<string>()
/** The split bundles this process keeps: entry -> every file. Their folders are touched every TOUCH_MS. */
const kept = new Map<string, readonly string[]>()
let touchTimer: ReturnType<typeof setInterval> | null = null
let exitHook = false

/**
 * What every file of a plugin's bundle is named after, the same for each of its bundles. The hex is
 * what no plugin's own code says: a mention of `<stem>-` in a bundle is a mention of its files
 * (plugin-bundle-gate.ts).
 */
export function bundleStem(pluginName: string): string {
  return `${pluginName}-b${createHash('sha256').update(pluginName).digest('hex').slice(0, 12)}`
}

/** A folder for one bundle of the plugin in `parent`, not made yet, and its entry's path. */
export function newBundleEntry(parent: string, pluginName: string): string {
  const dir = path.join(path.resolve(parent), `${pluginName}-p${process.pid}-${randomUUID()}`)
  ownDirs.add(dir)
  return path.join(dir, `${bundleStem(pluginName)}.mjs`)
}

/** The bundle's own folder, or null for a bundle that has none (a test's, beside others). */
const ownDirOf = (file: string): string | null => {
  const dir = path.dirname(path.resolve(file))
  return OWNED_DIR.test(path.basename(dir)) ? dir : null
}

/** The directory a bundle lies in, beside others: its packages are found from there, whichever bundle asks. */
export function bundlesDirOf(file: string): string {
  return path.dirname(ownDirOf(file) ?? path.resolve(file))
}

/** At exit, synchronously (nothing async runs then): the files of every bundle this process kept. */
export function removeKeptBundlesNow(): void {
  for (const files of kept.values()) {
    for (const file of files) { try { fs.rmSync(file, { force: true }) } catch { /* best effort */ } }
    const dir = files[0] ? ownDirOf(files[0]) : null
    if (dir) { try { fs.rmdirSync(dir) } catch { /* another process's prune took it, or something else is in it */ } }
  }
  kept.clear()
}

/** Keep this bundle's files until the process exits (entry first), touching its folder meanwhile. */
export function keepBundle(files: readonly string[]): void {
  if (!files[0]) return
  kept.set(path.resolve(files[0]), files)
  if (!exitHook) {
    exitHook = true
    process.once('exit', removeKeptBundlesNow)
  }
  if (touchTimer) return
  touchTimer = setInterval(() => { void touchKeptBundles() }, TOUCH_MS)
  touchTimer.unref?.()
}

/** Mark every bundle this process keeps as kept (the timer's work). */
export async function touchKeptBundles(at = new Date()): Promise<void> {
  await Promise.all([...kept.keys()].map((file) => fsp.utimes(ownDirOf(file) ?? file, at, at).catch(() => undefined)))
}

/** The bundles this process keeps (their entries). */
export function keptBundles(): string[] {
  return [...kept.keys()]
}

/**
 * One split bundle's files across its load. `evaluated()` is called right before its entry
 * is imported; from then on `release()` keeps the files to the process's exit (keepBundle),
 * and before then it deletes them.
 */
export function trackBundle(files: readonly string[]): { evaluated(): void; release(): Promise<void> } {
  let imported = false
  return {
    evaluated: () => { imported = true },
    release: async () => {
      if (imported) keepBundle(files)
      else await removeBundleFiles(files)
    },
  }
}

const pruned = new Set<string>()

/**
 * Remove the bundle files in `dir` no process keeps (the rule is at the top of this
 * file): once per directory per process, before the first bundle written there. The
 * number of folders (and files of an older build) removed. Never throws.
 */
export async function pruneDeadBundles(dir: string, now = Date.now()): Promise<number> {
  const key = path.resolve(dir)
  if (pruned.has(key)) return 0
  pruned.add(key)
  let names: string[]
  try { names = await fsp.readdir(dir) } catch { return 0 }
  /** Nobody keeps what was last touched at `mtimeMs` by process `pid`. Another user's process (EPERM) reads as gone: judged by age. */
  const dead = (pid: number, mtimeMs: number | undefined): boolean =>
    !(pid !== process.pid && isProcessAlive(pid)) && !(mtimeMs !== undefined && now - mtimeMs <= BUNDLE_STALE_MS)
  const mtimeOf = async (name: string): Promise<number | undefined> => (await fsp.stat(path.join(dir, name)).catch(() => null))?.mtimeMs
  const groups = new Map<string, { pid: number; files: string[] }>()
  const doomed: string[] = []
  for (const name of names) {
    const folder = OWNED_DIR.exec(name)
    if (folder) {
      if (!ownDirs.has(path.join(key, name)) && dead(Number(folder[1]), await mtimeOf(name))) doomed.push(name)
      continue
    }
    const owned = OWNED.exec(name)
    if (owned) {
      const stem = owned[1]!
      const group = groups.get(stem) ?? { pid: Number(owned[2]), files: [] }
      group.files.push(name)
      groups.set(stem, group)
    } else if (LEGACY.test(name)) {
      const st = await fsp.stat(path.join(dir, name)).catch(() => null)
      if (st?.isFile() && now - st.mtimeMs > LEGACY_STALE_MS) doomed.push(name)
    }
  }
  for (const [stem, group] of groups) {
    const marker = group.files.includes(`${stem}.mjs`) ? `${stem}.mjs` : group.files[0]!
    if (dead(group.pid, await mtimeOf(marker))) doomed.push(...group.files)
  }
  let removed = 0
  for (const name of doomed) {
    await fsp.rm(path.join(dir, name), { recursive: true, force: true }).then(() => { removed++ }, () => undefined)
  }
  if (removed) log.info('plugin bundles: removed the bundles no running process keeps', { dir, removed })
  return removed
}

/** Tests: forget which directories were pruned and which bundles are this process's. */
export function resetBundleFilesForTesting(): void {
  pruned.clear()
  ownDirs.clear()
  kept.clear()
  if (touchTimer) clearInterval(touchTimer)
  touchTimer = null
}

/** The folder of the bundle whose entry is `outfile` (newBundleEntry), whatever part of it a failed build wrote. */
export async function removeBundleOf(outfile: string): Promise<void> {
  const dir = ownDirOf(outfile)
  if (dir) await fsp.rm(dir, { recursive: true, force: true }).catch(() => undefined)
}

/** Delete these files now. Only for a bundle never evaluated, or a one-file bundle once evaluated. */
export async function removeBundleFiles(files: readonly string[]): Promise<void> {
  await Promise.all(files.map((f) => fsp.rm(f, { force: true }).catch(() => undefined)))
  const dir = files[0] ? ownDirOf(files[0]) : null
  if (dir) await fsp.rmdir(dir).catch(() => undefined)
}
