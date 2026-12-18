import fs from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { randomUUID } from 'node:crypto'
import type { PluginManifest } from '../integration-types.js'
import { moduleHasJobs } from '../plugin-jobs/manifest.js'
import { PluginRestartRequiredError } from './restart-pending.js'
import { removeBundleFiles, trackBundle } from './plugin-bundle-files.js'
import { stopBundleWarm, warmBundlePackages, warmBundleRest } from './plugin-bundle-warm.js'
import {
  createPluginGeneration,
  disposePluginGeneration,
  probePluginTree,
  pruneOrphanGenerations,
  skippedLinkPackage,
} from './plugin-module-snapshot.js'
import { createSubsystemLogger } from '../../logging/index.js'

const log = createSubsystemLogger('plugin-loader')

export interface PluginModuleFunctions {
  activate: ((api: any) => unknown | Promise<unknown>) | null
  deactivate: (() => void | Promise<void>) | null
  /** Present for generation-backed loads: removes THIS generation's copy, nothing else. */
  dispose?: () => Promise<void>
  /** Set when a hot swap cannot fully replace the old code. The load itself is fine; a REPLACEMENT is not. */
  reloadUnsafeReason?: string
  /** The copy this module was imported from, so sibling files (web entry, manifest) can be read from the same tree. */
  sourceRoot?: string
}

function functionsFrom(mod: Record<string, any>, unified: boolean): PluginModuleFunctions {
  if (!unified) return { activate: typeof mod.default === 'function' ? mod.default : null, deactivate: null }
  return {
    activate: typeof mod.activate === 'function'
      ? mod.activate
      : typeof mod.default?.activate === 'function' ? mod.default.activate.bind(mod.default) : null,
    deactivate: typeof mod.deactivate === 'function'
      ? mod.deactivate
      : typeof mod.default?.deactivate === 'function' ? mod.default.deactivate.bind(mod.default) : null,
  }
}

interface LoadOptions {
  dir: string
  builtin: boolean
  manifest: PluginManifest
  /**
   * `files`: every file of the bundle, entry first (a split bundle's chunks, its gate); absent =
   * the entry alone. `gate`: the file that says when the npm packages its code imports are
   * evaluated, one per turn (written by plugin-bundle-gate.ts, attached by plugin-bundle-warm.ts);
   * absent = with the files that import them.
   */
  bundle(dir: string, entry: string): Promise<{ outfile?: string; files?: string[]; gate?: string; error?: string }>
  deadline<T>(pending: Promise<T>, id: string, phase: string): Promise<T>
  cacheRoot?: string
  replacement?: boolean
  /**
   * For a builtin: the host's own import of the plugin module, so it shares the
   * host's core modules (src/integrations/host-modules.ts). The build ships no
   * file of its own for such a builtin, so none is looked for.
   */
  hostModule?: () => Promise<Record<string, any>>
}

type Loaded = {
  mod: Record<string, any>
  dispose?: () => Promise<void>
  reloadUnsafeReason?: string
  sourceRoot?: string
}

const pendingEvaluations = new Set<string>()

/**
 * `before` runs first (a bundle's package warm-up, which never throws), counted as part of the
 * evaluation for a concurrent load but not under the code deadline: that bounds the plugin's
 * code, not the turns the loop takes back in between. `importing` is told right before the import.
 */
async function evaluate(
  options: LoadOptions, file: string, cacheBust: boolean,
  hooks: { before?: () => Promise<unknown>; importing?: () => void } = {},
): Promise<Record<string, any>> {
  const url = pathToFileURL(file).href + (cacheBust ? `?v=${randomUUID()}` : '')
  const key = path.resolve(options.dir)
  pendingEvaluations.add(key)
  if (hooks.before) await hooks.before().catch(() => undefined)
  hooks.importing?.()
  const from = performance.now()
  const work = import(url)
  void work.then(() => pendingEvaluations.delete(key), () => pendingEvaluations.delete(key))
  // What the warm-up did not evaluate (a package the code takes with require(), the plugin's own
  // modules in the entry's static graph) is evaluated here, in one hold of the loop: the line
  // names the plugin it was for.
  void work.then(() => noteSlowEvaluation(options.manifest.id, performance.now() - from), () => undefined)
  return options.deadline(work, options.manifest.id, 'module evaluation')
}

/** An entry whose evaluation took this long or longer is named in the log. */
export const SLOW_ENTRY_MS = 100

/** Logs a plugin whose entry took SLOW_ENTRY_MS or longer to evaluate; says whether it did. */
export function noteSlowEvaluation(id: string, ms: number, write: (fields: { plugin: string; ms: number }) => void = (fields) => log.info('plugin entry slow to evaluate', fields)): boolean {
  if (ms < SLOW_ENTRY_MS) return false
  write({ plugin: id, ms: Math.round(ms) })
  return true
}

/**
 * A .ts plugin is bundled onto Walnut's source tree. A one-file bundle goes once
 * evaluated. A split one's chunks are imported as the code reaches them, so once its
 * entry is imported its files stay until the process exits, whatever becomes of the
 * load: failed, timed out, disposed or replaced (plugin-bundle-files.ts).
 */
async function loadBundled(options: LoadOptions, entry: string): Promise<Loaded> {
  const result = await options.bundle(options.dir, entry)
  if (!result.outfile) throw new Error(`could not be bundled: ${result.error}`)
  const files = result.files ?? [result.outfile]
  const outfile = result.outfile
  const gate = result.gate
  // The gate is not code a later import reaches by itself: only a chunk's dynamic import asks it.
  // By name: the bundler and the loader need not spell a path the same way.
  const entryAndGate = new Set([outfile, ...(gate ? [gate] : [])].map((file) => path.basename(file)))
  const split = files.some((file) => !entryAndGate.has(path.basename(file)))
  const bundle = trackBundle(files)
  let mod: Record<string, any>
  try {
    mod = await evaluate(options, outfile, true, {
      ...(gate ? { before: () => warmBundlePackages(gate, { plugin: options.manifest.id }) } : {}),
      importing: bundle.evaluated,
    })
  } catch (error) {
    // No background for a load that failed or timed out (a chunk its code still imports asks the gate as before).
    if (gate) stopBundleWarm(gate)
    if (split) await bundle.release()
    else await removeBundleFiles(files)
    throw error
  }
  if (!split) {
    if (gate) stopBundleWarm(gate)
    await removeBundleFiles(files)
    return { mod }
  }
  await bundle.release()
  // The entry is in: the packages behind the chunks nothing imported yet follow in the
  // background, until the plugin is disposed (plugin-bundle-warm.ts).
  if (gate) void warmBundleRest(gate)
  return { mod, dispose: async () => { if (gate) stopBundleWarm(gate); await bundle.release() } }
}

async function loadPrecompiled(options: LoadOptions, entry: string): Promise<Loaded> {
  const { dir, manifest, cacheRoot } = options
  const relative = path.relative(dir, entry)
  if (!relative || relative.startsWith('..')) throw new Error('entry point is outside the plugin directory')
  const probe = await probePluginTree(dir)
  if (probe.native.length || probe.external.length) {
    const reason = probe.native.length
      ? `native addon ${path.basename(probe.native[0])} is loaded in place and cannot be replaced in a running process`
      : `link ${probe.external[0]} leaves the plugin directory and runtime code can reach it, so this load cannot be copied into a replaceable generation`
    if (options.replacement) throw new PluginRestartRequiredError(`Plugin "${manifest.id}" requires a process restart: ${reason}`)
    return { mod: await evaluate(options, entry, false), reloadUnsafeReason: reason }
  }
  // The copy first: a stopped process's copy of the same source is taken over, the rest pruned after.
  let generation: Awaited<ReturnType<typeof createPluginGeneration>>
  try {
    generation = await createPluginGeneration({ id: manifest.id, dir, entryRelative: relative, cacheRoot })
  } finally {
    // Never the error a load reports: a prune that fails is tried again at the next load.
    await pruneOrphanGenerations(manifest.id, cacheRoot).catch(() => {})
  }
  try {
    if (generation.unsafeReason) {
      await disposePluginGeneration(generation)
      if (options.replacement) throw new PluginRestartRequiredError(`Plugin "${manifest.id}" requires a process restart: ${generation.unsafeReason}`)
      return { mod: await evaluate(options, entry, false), reloadUnsafeReason: generation.unsafeReason }
    }
    let mod: Record<string, any>
    try {
      mod = await evaluate(options, generation.entry, false)
    } catch (error) {
      // The copy left out dev-only links. A plugin whose runtime code still imports through one (a
      // runtime package listed under devDependencies) loads in place, as every outbound link did before.
      const missing = missingSkippedPackage(error, generation.skippedLinks)
      if (!missing) throw error
      await disposePluginGeneration(generation)
      const reason = `runtime code imports ${missing}, a devDependency that links out of the plugin directory; list it under dependencies`
      if (options.replacement) throw new PluginRestartRequiredError(`Plugin "${manifest.id}" requires a process restart: ${reason}`)
      return { mod: await evaluate(options, entry, false), reloadUnsafeReason: reason }
    }
    return {
      mod,
      dispose: () => disposePluginGeneration(generation),
      reloadUnsafeReason: generation.unsafeReason,
      sourceRoot: generation.root,
    }
  } catch (error) {
    if (!(error instanceof Error && error.name === 'PluginCodeTimeoutError')) await disposePluginGeneration(generation)
    throw error
  }
}

/**
 * The skipped package a failed import was looking for, or null. Only that miss falls back: the
 * plugin's own missing file or a typo stays the error it is, never a "restart" it cannot fix.
 */
function missingSkippedPackage(error: unknown, skippedLinks: string[]): string | null {
  const code = (error as NodeJS.ErrnoException | null)?.code
  if (code !== 'ERR_MODULE_NOT_FOUND' && code !== 'MODULE_NOT_FOUND') return null
  // Node names the specifier in quotes: "Cannot find package 'x' imported from", "Cannot find module 'x'".
  const specifier = /Cannot find (?:package|module) '([^']+)'/.exec((error as Error).message)?.[1]
  if (!specifier || specifier.startsWith('.') || path.isAbsolute(specifier)) return null
  const segments = specifier.split('/')
  const name = specifier.startsWith('@') ? segments.slice(0, 2).join('/') : segments[0]
  return skippedLinks.some(link => skippedLinkPackage(link) === name) ? name : null
}

export async function preparePluginModule(options: LoadOptions): Promise<PluginModuleFunctions> {
  const { dir, builtin, manifest } = options
  if (pendingEvaluations.has(path.resolve(dir))) throw new Error(`Plugin "${manifest.id}" module evaluation is still running`)
  const unified = manifest.apiVersion === 1
  const candidates = unified
    ? manifest.server
      ? [manifest.server, ...(builtin && manifest.server.endsWith('.js') ? [manifest.server.replace(/\.js$/, '.ts')] : [])]
      : []
    : ['index.ts', 'plugin.ts', 'index.js', 'plugin.js', 'index.mjs']
  if (candidates.length === 0) return { activate: null, deactivate: null }
  // A builtin with a host module is part of the host bundle: the build ships no file of its
  // own for it (tsup.config.ts), so there is no entry on disk to look for.
  const hostOnly = builtin && options.hostModule ? [candidates[0]!] : null
  const errors: string[] = []
  for (const filename of hostOnly ?? candidates) {
    const entry = path.join(dir, filename)
    if (!hostOnly && !await fs.stat(entry).then(stat => stat.isFile()).catch(() => false)) continue
    let loaded: Loaded | undefined
    try {
      // A builtin is Walnut's own code: host updates arrive with a restart, not a reload.
      loaded = builtin
        ? { mod: options.hostModule
            ? await options.deadline(options.hostModule(), manifest.id, 'module evaluation')
            : await evaluate(options, entry, false) }
        : entry.endsWith('.ts')
          ? await loadBundled(options, entry)
          : await loadPrecompiled(options, entry)
      const functions = functionsFrom(loaded.mod, unified)
      // A plugin that is only jobs (its compute runs under a daemon) needs no activate.
      if (!functions.activate && unified && manifest.jobs && moduleHasJobs(loaded.mod)) functions.activate = () => undefined
      if (!functions.activate) throw new Error('module has no activation export')
      return {
        ...functions,
        dispose: loaded.dispose,
        reloadUnsafeReason: loaded.reloadUnsafeReason,
        sourceRoot: loaded.sourceRoot,
      }
    } catch (error) {
      await loaded?.dispose?.()
      if (error instanceof Error && error.name === 'PluginCodeTimeoutError') throw error
      errors.push(`${filename}: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  throw new Error(`Plugin "${manifest.id}" has no valid entry point${errors.length ? `: ${errors.join('; ')}` : ''}`)
}
