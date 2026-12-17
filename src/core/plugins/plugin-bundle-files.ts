/**
 * The files of an external .ts plugin's server bundle (integration-loader.ts
 * bundleExternalPlugin): their names, the packages they import, and when they go.
 *
 * Why a split bundle and a warm-up (2026-11-29, the Mac's last stall over 1 s under
 * normal load): a plugin that imports Walnut's core (`../../core/config-manager.js`)
 * is bundled with a private copy of it, and the core's own dynamic imports pulled
 * most of src/ in: one 19 MB file of 2,926 modules. Evaluating it held the loop
 * 1.0 to 1.25 s 10 to 15 s after every start, in one turn: the parse of the whole
 * file (about 0.8 s measured on a dev box) plus the CommonJS evaluation of every npm
 * package the copy imports (express, yaml, ajv, the AWS SDK..., about 0.9 s in the
 * Mac's kept profile). Now the bundle is split at every dynamic import, so a load
 * parses only the code it runs, a chunk at a time; and before the entry runs, each
 * package any file imports is evaluated in a turn of its own, the same packages the
 * one file evaluated together.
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
import { isBuiltin } from 'node:module'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { createSubsystemLogger } from '../../logging/index.js'
import { isProcessAlive } from '../../utils/process.js'

const log = createSubsystemLogger('plugin-loader')

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'
/** `<stem>.mjs` (the entry), `<stem>-<hash>.mjs` (a chunk), `<stem>-warm.mjs` (any extension); stem = `<plugin>-p<pid>-<uuid>`. */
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

/**
 * Bun writes a bundle's npm imports as statements at the start of a line:
 * `import x from "pkg";`, `import { a,\n b } from "pkg";`, `import "pkg";`. A regex,
 * not Bun.Transpiler.scanImports, which took 0.5 s on the loop for a 19 MB file. A
 * miss only means that package is evaluated with the chunk that imports it, as before.
 */
const IMPORT_LINE = /^import\s+(?:[^;"'`]*?\sfrom\s*)?["']([^"'\n]+)["'];?\s*$/gm

/** The npm packages `code` imports (bare specifiers, no builtins), in order. */
export function bundlePackageImports(code: string): string[] {
  const out = new Set<string>()
  for (const m of code.matchAll(IMPORT_LINE)) {
    const spec = m[1]!
    if (spec.startsWith('.') || spec.startsWith('/') || spec.includes(':') || isBuiltin(spec)) continue
    out.add(spec)
  }
  return [...out]
}

/** A package whose evaluation took this long or longer is named in the warm-up's result and log line. */
export const SLOW_PACKAGE_MS = 100

export interface WarmResult {
  packages: number; failed: number; skipped: number
  /**
   * The packages that took SLOW_PACKAGE_MS or longer, slowest first (absent when none did): from
   * the import's start to its end, so its file reads count too. Evaluating a package holds the
   * loop for its whole module graph, and the stall record of such a hold names no file outside
   * the bundle (2026-12-17: 14 holds, 4.3 s, in one day's starts on the Mac, their packages unknown).
   */
  slow?: Array<{ package: string; ms: number }>
}

/**
 * How long a warm-up may take. It runs before the plugin code deadline starts (the
 * entry's evaluation, integration-loader.ts), so a loop that is slow to come back
 * between packages cannot time the plugin out; past this the rest are left to the entry.
 */
export const WARM_BUDGET_MS = 30_000

const nextTurn = () => new Promise<void>((resolve) => setImmediate(resolve))

/** `work`, or undefined once `ms` passed (the work goes on unwatched). */
function within(work: Promise<unknown>, ms: number): Promise<unknown> {
  let timer: ReturnType<typeof setTimeout> | undefined
  return Promise.race([
    work,
    new Promise((resolve) => { timer = setTimeout(resolve, Math.max(0, ms)); timer.unref?.() }),
  ]).finally(() => clearTimeout(timer))
}

/**
 * Evaluate `packages` (what the bundle's code imports, bundlePackageImports over the
 * build's outputs as they were written) one per turn of the loop, before the entry is
 * imported, so no turn evaluates them all. The imports run from a file beside the
 * entry, so each resolves exactly as the bundle's own import of it does and lands in the
 * same module record. A package that throws is left for the entry's own import, which
 * reports it as before. Never throws.
 */
export async function warmBundlePackages(
  entry: string,
  packages: readonly string[],
  options: { yieldTurn?: () => Promise<void>; budgetMs?: number; now?: () => number } = {},
): Promise<WarmResult> {
  const yieldTurn = options.yieldTurn ?? nextTurn
  const now = options.now ?? Date.now
  const until = now() + (options.budgetMs ?? WARM_BUDGET_MS)
  const list = [...new Set(packages)]
  if (list.length === 0) return { packages: 0, failed: 0, skipped: 0 }
  const warmFile = entry.replace(/\.m?js$/, '') + '-warm.mjs'
  let failed = 0
  let done = 0
  const slow: Array<{ package: string; ms: number }> = []
  try {
    await fsp.writeFile(warmFile, `export default [\n${list.map((s) => `  () => import(${JSON.stringify(s)}),`).join('\n')}\n]\n`)
    const loaders = (await import(warmFile)).default as Array<() => Promise<unknown>>
    for (const [i, load] of loaders.entries()) {
      await yieldTurn()
      if (now() >= until) break
      const from = now()
      try { await within(load(), until - from) } catch { failed++ }
      const ms = Math.round(now() - from)
      if (ms >= SLOW_PACKAGE_MS) slow.push({ package: list[i]!, ms })
      done++
    }
  } catch (err) {
    log.debug('plugin bundles: packages not warmed', { entry, error: err instanceof Error ? err.message : String(err) })
  } finally {
    await fsp.rm(warmFile, { force: true }).catch(() => undefined)
  }
  const skipped = list.length - done
  if (skipped > 0) log.info('plugin bundles: warm-up ran out of time, the entry evaluates the rest', { entry: path.basename(entry), skipped, of: list.length })
  slow.sort((a, b) => b.ms - a.ms)
  if (slow.length > 0) log.info('plugin bundles: packages slow to evaluate', { entry: path.basename(entry), slow })
  await yieldTurn()
  return { packages: list.length, failed, skipped, ...(slow.length > 0 ? { slow } : {}) }
}
