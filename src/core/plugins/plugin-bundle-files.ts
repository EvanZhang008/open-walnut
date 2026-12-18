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
 * chunk, and a missing one is an error no caller expects. The process touches each
 * entry it keeps every 20 minutes and deletes its kept files when it exits. Files a
 * process could not delete (a crash, a kill) go at the first bundle another process
 * writes into the directory (in the background): never this process's own or those of
 * a process it sees running (the owner's pid is in the name), else those whose entry
 * nobody touched for 2 hours. A pid alone cannot decide: a process in another container
 * shares the directory but not the pid space, and a restarted container reuses its pids.
 */

import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { createSubsystemLogger } from '../../logging/index.js'
import { isProcessAlive } from '../../utils/process.js'

const log = createSubsystemLogger('plugin-loader')

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'
/** `<stem>.mjs` (the entry), `<stem>-<hash>.mjs` (a chunk), `<stem>-warm.mjs` (its gate; any extension); stem = `<plugin>-p<pid>-<uuid>`. */
const OWNED = new RegExp(`^(.+-p(\\d+)-${UUID})(-[^/]*)?\\.[A-Za-z0-9]+$`)
/** A one-file bundle of an older build (`<plugin>-<uuid>.mjs`): it was removed once evaluated. */
const LEGACY = new RegExp(`-${UUID}\\.mjs$`)
/** A one-file load holds its file for seconds; one older than this was left by a load that never finished. */
const LEGACY_STALE_MS = 10 * 60_000
/** A kept bundle's entry is touched this often by its process... */
const TOUCH_MS = 20 * 60_000
/** ...so one untouched for this long has no process keeping it. */
export const BUNDLE_STALE_MS = 2 * 60 * 60_000

const ownStems = new Set<string>()
/** The split bundles this process keeps: entry -> every file. Entries are touched every TOUCH_MS. */
const kept = new Map<string, readonly string[]>()
let touchTimer: ReturnType<typeof setInterval> | null = null
let exitHook = false

/** `<plugin>-p<pid>-<uuid>`: every file of one bundle starts with it. */
export function bundleStem(pluginName: string): string {
  const stem = `${pluginName}-p${process.pid}-${randomUUID()}`
  ownStems.add(stem)
  return stem
}

/** At exit, synchronously (nothing async runs then): the files of every bundle this process kept. */
export function removeKeptBundlesNow(): void {
  for (const files of kept.values()) {
    for (const file of files) { try { fs.rmSync(file, { force: true }) } catch { /* best effort */ } }
  }
  kept.clear()
}

/** Keep this bundle's files until the process exits (entry first), touching the entry meanwhile. */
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
  await Promise.all([...kept.keys()].map((file) => fsp.utimes(file, at, at).catch(() => undefined)))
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
 * number of files removed. Never throws.
 */
export async function pruneDeadBundles(dir: string, now = Date.now()): Promise<number> {
  const key = path.resolve(dir)
  if (pruned.has(key)) return 0
  pruned.add(key)
  let names: string[]
  try { names = await fsp.readdir(dir) } catch { return 0 }
  const groups = new Map<string, { pid: number; files: string[] }>()
  const doomed: string[] = []
  for (const name of names) {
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
    if (ownStems.has(stem)) continue
    // Another user's process (EPERM) reads as gone here: its bundle is judged by age.
    if (group.pid !== process.pid && isProcessAlive(group.pid)) continue
    const marker = group.files.includes(`${stem}.mjs`) ? `${stem}.mjs` : group.files[0]!
    const st = await fsp.stat(path.join(dir, marker)).catch(() => null)
    if (st && now - st.mtimeMs <= BUNDLE_STALE_MS) continue
    doomed.push(...group.files)
  }
  let removed = 0
  for (const name of doomed) {
    await fsp.rm(path.join(dir, name), { force: true }).then(() => { removed++ }, () => undefined)
  }
  if (removed) log.info('plugin bundles: removed the files no running process keeps', { dir, removed })
  return removed
}

/** Tests: forget which directories were pruned and which bundles are this process's. */
export function resetBundleFilesForTesting(): void {
  pruned.clear()
  ownStems.clear()
  kept.clear()
  if (touchTimer) clearInterval(touchTimer)
  touchTimer = null
}

/** Every file of the bundle whose entry is `outfile` (a failed build may have written part of them). */
export async function removeBundleOf(outfile: string): Promise<void> {
  const dir = path.dirname(outfile)
  const stem = path.basename(outfile, '.mjs')
  const names = await fsp.readdir(dir).catch(() => [] as string[])
  await removeBundleFiles(names.filter((n) => n === `${stem}.mjs` || n.startsWith(`${stem}-`)).map((n) => path.join(dir, n)))
}

/** Delete these files now. Only for a bundle never evaluated, or a one-file bundle once evaluated. */
export async function removeBundleFiles(files: readonly string[]): Promise<void> {
  await Promise.all(files.map((f) => fsp.rm(f, { force: true }).catch(() => undefined)))
}
