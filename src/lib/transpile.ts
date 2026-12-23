/**
 * Bundling plugin TypeScript at runtime (src/core/integration-loader.ts): the one
 * place that compiles code while Walnut runs (docs/plan/walnut-single-binary.md).
 *
 * Walnut runs only on bun, whose bundler is built in (`Bun.build`): no esbuild,
 * which the compiled file does not carry. It bundles the plugin into one ES
 * module (or an entry and its chunks, `split`), keeps every npm package an
 * import resolved at runtime, and lets the
 * caller place the plugin's parent-relative imports (`../../core/x.js`).
 * A failure throws an Error whose lines read
 * `<file>:<line>:<column>: ERROR: <text>` (the shape esbuild printed, which
 * callers and plugin authors read).
 */

import { existsSync, readFileSync } from 'node:fs'
import fs from 'node:fs/promises'
import { isBuiltin } from 'node:module'
import path from 'node:path'
import { chunkNamer, pathLabeler, renameChunks, type BundleLabel } from './bundle-names.js'
import { ONE_EXPORT_ENTRY, bundleSources, placesWritten, type BundleMetafile } from './bundle-sources.js'
import { ON_BUN, bunGlobal } from './runtime.js'

export interface BundleRequest {
  entry: string
  outfile: string
  /** Prepended to the output. */
  banner: string
  /** A file for a parent-relative import (`../`), or undefined to resolve it the usual way. */
  resolveParent(specifier: string, importer: string): string | undefined
  /**
   * One file that runs anywhere on its own (a plugin job, src/core/plugin-jobs/bundle.ts):
   * every npm package inlined and Node's target, so node and bun alike can run it on a
   * machine with no node_modules. Default: packages stay imports, for bun.
   */
  selfContained?: boolean
  /**
   * With selfContained: the directory a bare package is looked up from when the
   * importer's own tree has no copy of it. A plugin outside any node_modules tree
   * imports packages Walnut carries (express); its server load gets them from Walnut
   * at run time, so its job bundle must inline them from the same tree.
   */
  fallbackPackageRoot?: string
  /** Folders whose paths differ from build to build: what the output's `// <path>` lines call them (bundle-names.ts). */
  labels?: readonly BundleLabel[]
  /**
   * Keep only this export of `entry` and what it uses; the rest of the module, and all that only
   * the rest imports, is left out. For an entry that names the export itself and has no default
   * export (exportsOnlyByName); any other is bundled whole, since its export may come another way.
   * A plugin's server module exports its jobs beside the server half (2026-12-23: a job of five
   * small files was a 33 MB bundle, 24 MB of it Walnut's own code the server half imports, so every
   * update of Walnut changed it: written again and the job started again at each of 80 starts a day).
   */
  only?: string
  /**
   * Split the code at every dynamic import: `outfile` holds the entry, and each chunk is a
   * file beside it named `<outfile's stem>-<key>.mjs`, imported only when its import runs.
   * The key says what the chunk is, not what it holds (bundle-names.ts): with the same stem and
   * `labels`, the same source gives the same files, and a changed module changes its own chunk
   * and the few that name something new in it.
   * A server-side plugin bundle pulls a private copy of most of Walnut's src/ through the
   * dynamic imports of the core modules it uses (2026-11-29: 2,926 modules, 19 MB in one
   * file, whose parse held the loop 0.8 s at every boot); split, a load parses only what it
   * runs, one chunk at a time. The chunks must stay on disk while the module may import them.
   * An asset output (`import f from './x.bin' with { type: 'file' }`) is refused, as the
   * one-file bundle refused it: Bun names it by a path relative to the working directory.
   */
  split?: boolean
  /**
   * With split: each code output's text and the file it goes to, before it is written (no
   * second read from disk); what it answers is written instead. Called in one order for one source.
   */
  transform?(code: string, file: string): string
  /** With split: writes one output instead of fs.writeFile. */
  write?(file: string, code: string): Promise<void>
}

interface BunBuildLog {
  message: string
  position?: { file: string; line: number; column: number } | null
}

interface BunBuildOutput {
  success: boolean
  logs: BunBuildLog[]
  outputs: Array<{ path: string; kind?: string; text(): Promise<string> }>
  metafile?: BundleMetafile
}

interface BunBuildPluginBuilder {
  onResolve(
    options: { filter: RegExp },
    callback: (args: { path: string; importer: string }) => { path: string; namespace?: string } | undefined,
  ): void
  onLoad(options: { filter: RegExp; namespace: string }, callback: () => { contents: string; loader: 'js' }): void
}

const SCAN_MAX_BYTES = 1024 * 1024
/** Whether the module at `file` says `export ... name` in its own text and has no default export. */
async function exportsOnlyByName(file: string, name: string): Promise<boolean> {
  try {
    // A module this long is a plugin's own build, one file already: little to leave out, and the scan holds the loop.
    if ((await fs.stat(file)).size > SCAN_MAX_BYTES) return false
    const code = await fs.readFile(file, 'utf8')
    // `export * from 'node:path'` in a module that is not the entry: Bun 1.4.4 leaves the name it reads unbound.
    if (/\bexport\s*\*/.test(code)) return false
    const loader = /\.tsx$/.test(file) ? 'tsx' : /\.[cm]?ts$/.test(file) ? 'ts' : 'js'
    const { exports } = new (bunGlobal<{ Transpiler: new (o: { loader: string }) => { scan(code: string): { exports: string[] } } }>().Transpiler)({ loader }).scan(code)
    return exports.includes(name) && !exports.includes('default')
  } catch { return false /* the build itself says what is wrong with it */ }
}

interface BunBuildConfig {
  entrypoints: string[]
  target: 'bun' | 'node'
  format: 'esm'
  packages: 'external' | 'bundle'
  banner: string
  throw: false
  metafile?: boolean
  plugins: Array<{ name: string; setup(builder: BunBuildPluginBuilder): void }>
  splitting?: boolean
  outdir?: string
  naming?: { entry: string; chunk: string; asset: string }
}

/**
 * Bundle `entry` into the ES module `outfile` (with `split`, its chunks beside it); the
 * files written, entry first. Throws on a runtime without Bun.build (Node).
 */
export async function bundleEsm(req: BundleRequest): Promise<string[]> {
  const { outputs } = await buildOutputs(req)
  if (req.split) return writeSplit(req, outputs)
  await fs.mkdir(path.dirname(req.outfile), { recursive: true })
  await fs.writeFile(req.outfile, pathLabeler(req.labels ?? [])(await outputs[0]!.text()))
  return [req.outfile]
}

/**
 * Bundle `entry` into one ES module and answer its text, writing nothing: the caller names
 * the file by its bytes and writes it only when no file holds them yet (a plugin job,
 * src/core/plugin-jobs/bundle.ts). `sources` says what it was made from: two texts with one
 * `sources` are one source (bundle-sources.ts); undefined when that cannot be told. Throws as
 * bundleEsm throws.
 */
export async function bundleEsmText(req: Omit<BundleRequest, 'outfile' | 'split' | 'transform' | 'write'>): Promise<{ code: string; sources?: string }> {
  const since = Date.now()
  const { outputs, metafile } = await buildOutputs({ ...req, outfile: 'bundle.mjs' }, true)
  const text = await outputs[0]!.text()
  // A slice of whole lines at a time, with a turn of the loop between: the text can be 30 MB.
  const label = pathLabeler(req.labels ?? [])
  const parts: string[] = []
  const places: string[] = []
  for (let at = 0; at < text.length;) {
    const end = text.indexOf('\n', at + LABEL_SLICE) + 1 || text.length
    const part = label(text.slice(at, end))
    parts.push(part)
    places.push(...placesWritten(part))
    at = end
    await new Promise<void>((resolve) => setImmediate(resolve))
  }
  const seed = JSON.stringify([process.versions.bun, req.banner, req.selfContained === true, places, ...(req.only ? [req.only] : [])])
  const sources = metafile && await bundleSources(metafile, { since, seed, name: (file) => label(`// ${file}`) })
  return { code: parts.join(''), ...(sources ? { sources } : {}) }
}

/** How much of a job bundle is labelled in one turn of the loop (characters). */
const LABEL_SLICE = 2 * 1024 * 1024

/** The bundler's outputs for `req`, in memory (and what it read, with `meta`); throws, in esbuild's shape, when the build fails. */
async function buildOutputs(req: BundleRequest, meta = false): Promise<Pick<BunBuildOutput, 'outputs' | 'metafile'>> {
  if (!ON_BUN) throw new Error(`bundling a plugin needs bun's bundler, and this process runs on Node ${process.version}`)
  const stem = path.basename(req.outfile).replace(/\.m?js$/, '')
  const only = req.only && await exportsOnlyByName(req.entry, req.only) ? req.only : undefined
  const result = await bunGlobal<{ build(config: BunBuildConfig): Promise<BunBuildOutput> }>().build({
    // Split: every output is named after outfile and written beside it (the caller gives each
    // bundle a folder of its own), so every chunk's import.meta.url names the entry's folder:
    // src/constants.ts and others find Walnut's files by walking up from there.
    ...(req.split ? { splitting: true, naming: { entry: path.basename(req.outfile), chunk: `${stem}-[hash].mjs`, asset: `${stem}-[name]-[hash].[ext]` } } : {}),
    entrypoints: [only ? ONE_EXPORT_ENTRY : req.entry],
    target: req.selfContained ? 'node' : 'bun',
    format: 'esm',
    packages: req.selfContained ? 'bundle' : 'external',
    banner: req.banner,
    throw: false,
    ...(meta ? { metafile: true } : {}),
    plugins: [{
      name: 'rebase-open-walnut-imports',
      setup(b) {
        if (only) {
          b.onResolve({ filter: new RegExp(`^${ONE_EXPORT_ENTRY}$`) }, () => ({ path: ONE_EXPORT_ENTRY, namespace: ONE_EXPORT_ENTRY }))
          b.onLoad({ filter: /./, namespace: ONE_EXPORT_ENTRY }, () => ({ contents: `export { ${only} } from ${JSON.stringify(req.entry)}\n`, loader: 'js' }))
        }
        b.onResolve({ filter: /^\.\.\// }, (args) => {
          const file = req.resolveParent(args.path, args.importer)
          return file ? { path: file } : undefined
        })
        const fallback = req.selfContained ? req.fallbackPackageRoot : undefined
        if (fallback) b.onResolve({ filter: /^[^./]/ }, (args) => fallbackPackage(args.path, args.importer, fallback))
      },
    }],
  })
  if (!result.success || (req.split ? result.outputs.length === 0 : result.outputs.length !== 1)) {
    const lines = result.logs.map((entry) => {
      const at = entry.position ? `${entry.position.file}:${entry.position.line}:${entry.position.column}: ` : ''
      return `${at}ERROR: ${entry.message}`
    })
    if (lines.length === 0) lines.push(`ERROR: the bundle has ${result.outputs.length} outputs, not ${req.split ? 'one or more' : '1'}`)
    throw new Error(`Build failed with ${lines.length} error${lines.length === 1 ? '' : 's'}:\n${lines.join('\n')}`)
  }
  return result
}

/** Code outputs read and written per batch, with a turn of the loop between batches. */
const WRITE_BATCH = 32

/** Write a split build's in-memory outputs beside outfile; the files, entry first. */
async function writeSplit(req: BundleRequest, outputs: BunBuildOutput['outputs']): Promise<string[]> {
  const dir = path.dirname(req.outfile)
  const asset = outputs.find((o) => o.kind === 'asset')
  if (asset) {
    throw new Error(`Build failed with 1 error:\nERROR: a plugin's server code cannot import a file as an asset (${path.basename(asset.path)}): read it from the plugin's directory instead`)
  }
  const entry = path.basename(req.outfile)
  const stem = entry.replace(/\.m?js$/, '')
  if (!outputs.some((o) => path.basename(o.path) === entry)) throw new Error(`the bundle has no entry file ${req.outfile}`)
  const label = pathLabeler(req.labels ?? [])
  /** Each batch's outputs with their labelled text, and the loop's turn after it. */
  const inBatches = async (list: BunBuildOutput['outputs'], run: (batch: Array<{ name: string; code: string }>) => Promise<void> | void): Promise<void> => {
    for (let i = 0; i < list.length; i += WRITE_BATCH) {
      await run(await Promise.all(list.slice(i, i + WRITE_BATCH).map(async (o) => ({ name: path.basename(o.path), code: label(await o.text()) }))))
      await new Promise<void>((resolve) => setImmediate(resolve))
    }
  }
  // Each chunk's own name first: any file may name any chunk.
  const hashOf = (name: string): string => name.slice(stem.length + 1, -'.mjs'.length)
  const namer = chunkNamer(stem)
  await inBatches(outputs.filter((o) => path.basename(o.path) !== entry), (batch) => { for (const { name, code } of batch) namer.add(hashOf(name), code) })
  const keys = namer.keys()
  const nameOf = (bunName: string): string => (bunName === entry ? entry : `${stem}-${keys.get(hashOf(bunName))}.mjs`)
  // One order for one source (Bun's own follows its hashes): the entry, then by name.
  const ordered = outputs
    .map((o) => ({ o, name: nameOf(path.basename(o.path)) }))
    .sort((a, b) => Number(b.name === entry) - Number(a.name === entry) || (a.name < b.name ? -1 : 1))
    .map(({ o }) => o)
  const files: string[] = []
  await fs.mkdir(dir, { recursive: true })
  await inBatches(ordered, async (batch) => {
    await Promise.all(batch.map(({ name, code }) => {
      const file = path.resolve(dir, nameOf(name))
      files.push(file)
      const named = renameChunks(code, stem, keys)
      const text = req.transform ? req.transform(named, file) : named
      return req.write ? req.write(file, text) : fs.writeFile(file, text)
    }))
  })
  return files
}

const NODE_MODULES_SEGMENT = `${path.sep}node_modules${path.sep}`

/**
 * A bare package the importer's own tree has no copy of, resolved from `root` instead;
 * undefined (the usual resolution, and its error) for a builtin, an importer inside a
 * package, or a package found in neither tree. Copies are looked for on disk: bun's
 * resolveSync also answers from its global install cache, which Bun.build never uses.
 */
function fallbackPackage(specifier: string, importer: string, root: string): { path: string } | undefined {
  if (!importer || importer.includes(NODE_MODULES_SEGMENT) || isBuiltin(specifier)) return undefined
  const parts = specifier.split('/')
  const name = specifier.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0]!
  if (packageDirAbove(path.dirname(importer), name)) return undefined
  const dir = packageDirAbove(root, name)
  if (!dir) return undefined
  const file = exportsTarget(dir, `.${specifier.slice(name.length)}`)
  if (file !== undefined) return file ? { path: file } : undefined
  try {
    return { path: bunGlobal<{ resolveSync(specifier: string, from: string): string }>().resolveSync(specifier, root) }
  } catch { return undefined }
}

/** `<dir or a directory above it>/node_modules/<name>`, or null. */
function packageDirAbove(dir: string, name: string): string | null {
  for (let d = path.resolve(dir); ; d = path.dirname(d)) {
    const candidate = path.join(d, 'node_modules', name)
    if (existsSync(candidate)) return candidate
    if (path.dirname(d) === d) return null
  }
}

/** The conditions a job bundle (Bun.build target node, ES modules) resolves with. */
const JOB_CONDITIONS = ['node', 'import', 'default']

/**
 * The file a package's `exports` names for `subpath` under JOB_CONDITIONS: a path,
 * null when `exports` has no entry for it, or undefined when the package has no
 * `exports` (main fields, which resolveSync reads the way the bundler does). resolveSync
 * itself resolves with bun's conditions, which would inline a bun-only entry.
 */
function exportsTarget(dir: string, subpath: string): string | null | undefined {
  let exp: unknown
  try { exp = (JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8')) as { exports?: unknown }).exports } catch { return undefined }
  if (exp === undefined) return undefined
  const isMap = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
  const subpathMap = isMap(exp) && Object.keys(exp).some((k) => k.startsWith('.'))
  let target: unknown = subpathMap ? undefined : subpath === '.' ? exp : undefined
  let star = ''
  if (subpathMap) {
    const map = exp as Record<string, unknown>
    if (subpath in map) target = map[subpath]
    else {
      for (const key of Object.keys(map)) {
        const at = key.indexOf('*')
        if (at < 0) continue
        const head = key.slice(0, at), tail = key.slice(at + 1)
        if (subpath.startsWith(head) && subpath.endsWith(tail) && subpath.length >= key.length - 1) {
          target = map[key]; star = subpath.slice(head.length, subpath.length - tail.length); break
        }
      }
    }
  }
  const pick = (v: unknown): string | null => {
    if (typeof v === 'string') return v
    if (Array.isArray(v)) { for (const x of v) { const r = pick(x); if (r) return r } return null }
    if (isMap(v)) { for (const [k, x] of Object.entries(v)) if (JOB_CONDITIONS.includes(k)) { const r = pick(x); if (r) return r } }
    return null
  }
  const rel = pick(target)
  return rel ? path.join(dir, rel.replace(/\*/g, () => star)) : null
}
