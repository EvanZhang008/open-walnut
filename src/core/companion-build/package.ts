/**
 * The package this Mac sends its cloud companion through `/bridge/build`
 * (wire.ts): this Mac's own build as the compiled walnut file for the box's
 * system, the same file every host server of this Mac runs (host-file.ts), plus
 * the small entry every box starts a build through (shim.ts):
 *
 *   <id>-companion-<platform>-<arch>.tgz
 *     package/walnut         the compiled walnut file for the box's target
 *     package/dist/cli.js    starts ../walnut (any box runs `<runtime> dist/cli.js`)
 *
 * No dependencies: the box installs nothing besides the file. A box set up
 * before the compiled file existed takes the package as the dist it always took
 * (its npm step has nothing to install, its `--version` check, smoke boot and
 * launcher reach the file through dist/cli.js), so it moves to the file with no
 * step on the box. Built once per build id and kept in the data dir's cache.
 */

import { thisMachine } from '../own-machine.js'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { promisify } from 'node:util'
import zlib from 'node:zlib'
import { WALNUT_HOME } from '../../constants.js'
import { tarChunks } from '../../lib/tar.js'
import type { HostFileSource } from '../host-server/host-file.js'
import type { HostFileTarget } from '../host-server/host-target.js'
import { COMPANION_FILE_NAME, COMPANION_SHIM_JS } from './shim.js'

export interface CompanionPackage {
  /** Names this build: version and commit (the box names the build it runs the same way). */
  id: string
  version: string
  commit: string | null
  /** Always empty: the file needs nothing installed beside it. */
  dependencies: Record<string, string>
  optionalDependencies: Record<string, string>
  /** The install request's dependency set name: the one empty set every package shares. */
  companionDepsHash: string
  /** The `package.json` the build's directory gets on the box. */
  appPackageJson: string
  tgz: Buffer
  /** sha256 of the unpacked walnut file. */
  fileSha256: string
}

/** The package in use and the one before it: about 85 MB each. */
const KEEP_PACKAGES = 2
const PACKAGE_FILE = /-companion-[a-z0-9]+-[a-z0-9]+\.tgz$/

/** The one dependency set of every file package: nothing. */
export const EMPTY_DEPS_HASH = crypto.createHash('sha256').update(JSON.stringify([[], []])).digest('hex').slice(0, 16)

const gunzip = promisify(zlib.gunzip)
const cacheDir = (): string => path.join(WALNUT_HOME, 'cache', 'host-server')

async function defaultSource(): Promise<HostFileSource> {
  // Lazily: the host-server manager module pulls in the expose runtime.
  return (await import('../host-server/index.js')).sharedHostFileSource()
}

/**
 * The walnut file target a companion box runs. A box answers its Node-style
 * platform and arch; companions run a glibc Linux (Amazon Linux, Debian, Ubuntu:
 * scripts/cloud/setup.sh), and a test companion may be this Mac.
 */
export function companionTarget(platform: string, arch: string): HostFileTarget {
  if (platform !== 'linux' && platform !== 'darwin') throw new Error(`The cloud companion runs on ${platform}; the walnut file is built for linux and darwin only.`)
  if (arch !== 'x64' && arch !== 'arm64') throw new Error(`The cloud companion runs on ${arch}; the walnut file is built for x64 and arm64 only.`)
  return `${platform}-${arch}`
}

/**
 * The oldest Node a box may start the package's dist/cli.js with: the shim is an
 * ES module with `node:` imports. Every box scripts/cloud/setup.sh made has
 * Node 22 or bun (which reports a current Node version).
 */
export const SHIM_MIN_NODE_MAJOR = 16

/**
 * Why a box cannot run this Mac's companion package, or null when it can: its
 * system has a walnut file (companionTarget), and the runtime it reports in
 * `node` (wire.ts BoxBuildStatus) starts the shim. The Mac sends nothing to a
 * box this says no to.
 */
export function boxRunsPackage(box: { platform: string; arch: string; node?: string | null }): string | null {
  try { companionTarget(box.platform, box.arch) } catch (err) { return err instanceof Error ? err.message : String(err) }
  const major = /^v(\d+)\./.exec(box.node ?? '')?.[1]
  if (!major) return `The cloud companion did not say which Node it runs (${JSON.stringify(box.node ?? null)}), so ${thisMachine()} does not send it a build.`
  if (Number(major) < SHIM_MIN_NODE_MAJOR) {
    return `The cloud companion runs Node ${box.node}, and the build ${thisMachine()} sends starts with Node ${SHIM_MIN_NODE_MAJOR} or newer, or bun. Run scripts/cloud/setup.sh on the box again: it moves the box to bun.`
  }
  return null
}

/** The id this Mac's build installs under on the companion; throws, saying why, when it has none to send. */
export async function companionBuildId(source?: HostFileSource): Promise<string> {
  return (await (source ?? await defaultSource()).buildId()).id
}

/**
 * The package, gzipped, written to `file` as it is packed, and its bytes. Nothing else reaches the
 * disk: until 2026-12-10 every new build wrote the unpacked walnut file to a work dir, the archive
 * beside it and the archive again into the cache (325 MB for an 87 MB package, at each deploy).
 * The entries carry the time they were packed, as `tar` gave them the files' own: the box ages a
 * build's directory by its mtime (host-server/install.ts removes a `.partial` older than an hour).
 */
async function packInto(file: string, walnut: Buffer): Promise<Buffer> {
  const mtime = Math.floor(Date.now() / 1000)
  const chunks = tarChunks([
    { path: 'package', type: 'dir', mtime },
    { path: `package/${COMPANION_FILE_NAME}`, type: 'file', mode: 0o755, data: walnut, mtime },
    { path: 'package/dist', type: 'dir', mtime },
    { path: 'package/dist/cli.js', type: 'file', mode: 0o755, data: Buffer.from(COMPANION_SHIM_JS), mtime },
  ])
  // Off the event loop (zlib's thread pool): the file is over 100 MB unpacked.
  await pipeline(Readable.from(chunks, { objectMode: false }), zlib.createGzip(), fs.createWriteStream(file))
  // Read back, not gathered on the way: one copy of the archive in memory, not two.
  return fs.promises.readFile(file)
}

/** A pack a stopped server left half written is this old before it goes. */
const PART_KEEP_MS = 60 * 60_000

async function pruneCache(dir: string, keep: readonly string[] = []): Promise<void> {
  const all = await fs.promises.readdir(dir)
  // A server stopped while packing leaves `<package>.tmp` (up to the package's size), under a build
  // id no later pack writes over.
  for (const n of all.filter((name) => PACKAGE_FILE.test(name.replace(/\.tmp$/, '')) && name.endsWith('.tmp'))) {
    const at = (await fs.promises.stat(path.join(dir, n)).catch(() => null))?.mtimeMs
    if (at !== undefined && Date.now() - at > PART_KEEP_MS) await fs.promises.rm(path.join(dir, n), { force: true })
  }
  const names = all.filter((n) => PACKAGE_FILE.test(n))
  const aged = await Promise.all(names.map(async (n) => {
    try { return { n, t: (await fs.promises.stat(path.join(dir, n))).mtimeMs } } catch { return null }
  }))
  const present = aged.filter((a): a is { n: string; t: number } => a !== null).sort((a, b) => b.t - a.t)
  const kept = new Set(keep)
  for (const { n } of present.slice(KEEP_PACKAGES)) {
    if (kept.has(n.replace(PACKAGE_FILE, ''))) continue
    await fs.promises.rm(path.join(dir, n), { force: true })
    await fs.promises.rm(path.join(dir, `${n}.json`), { force: true })
  }
}

/**
 * The commit a build id names (`<version>-<commit>`, wire.ts buildIdOf); null for a build of a
 * tree with uncommitted changes (`-d<hash>` after the commit), which no later stage passes.
 */
export function commitOfBuildId(id: string): string | null {
  if (/-[0-9a-f]{7,40}-d[0-9a-f]{6}$/.test(id)) return null
  return /-([0-9a-f]{7,40})$/.exec(id)?.[1] ?? null
}

/** A package this Mac built and kept, for a box of one system: its build id and commit. */
export interface CachedPackage { id: string; commit: string | null }

/**
 * The packages kept for a box of `platform`-`arch`, newest first. A later pipeline stage may pass
 * an older build than the one this Mac runs now (mac.ts: the update gate), so builds this Mac ran
 * stay here a while (buildCompanionPackage's `keep`).
 */
export async function cachedCompanionPackages(box: { platform: string; arch: string }): Promise<CachedPackage[]> {
  const dir = cacheDir()
  const tail = `-companion-${box.platform}-${box.arch}.tgz`
  let names: string[]
  try { names = (await fs.promises.readdir(dir)).filter((n) => n.endsWith(tail)) } catch { return [] }
  const found = await Promise.all(names.map(async (n) => {
    try {
      // Kept whole: its facts are written last (buildCompanionPackage). Ordered as pruneCache orders.
      await fs.promises.access(path.join(dir, `${n}.json`))
      const t = (await fs.promises.stat(path.join(dir, n))).mtimeMs
      const id = n.slice(0, -tail.length)
      return { id, commit: commitOfBuildId(id), t }
    } catch { return null }
  }))
  return found.filter((f): f is CachedPackage & { t: number } => f !== null).sort((a, b) => b.t - a.t).map(({ id, commit }) => ({ id, commit }))
}

/** A kept package (cachedCompanionPackages), read whole; null when it is gone or was never kept whole. */
export async function cachedCompanionPackage(id: string, box: { platform: string; arch: string }): Promise<CompanionPackage | null> {
  const cached = path.join(cacheDir(), `${id}-companion-${box.platform}-${box.arch}.tgz`)
  try {
    const meta = JSON.parse(await fs.promises.readFile(`${cached}.json`, 'utf8')) as { fileSha256?: string; version?: string; commit?: string | null }
    if (typeof meta.fileSha256 !== 'string') return null
    const version = meta.version ?? id.replace(/-[^-]+$/, '')
    const commit = meta.commit !== undefined ? meta.commit : commitOfBuildId(id)
    return { ...packageFacts(id, version, commit, meta.fileSha256), tgz: await fs.promises.readFile(cached) }
  } catch {
    return null
  }
}

function packageFacts(id: string, version: string, commit: string | null, fileSha256: string): Omit<CompanionPackage, 'tgz'> {
  return {
    id,
    version,
    commit,
    dependencies: {},
    optionalDependencies: {},
    companionDepsHash: EMPTY_DEPS_HASH,
    appPackageJson: JSON.stringify({ name: 'open-walnut', version, private: true, type: 'module' }, null, 2),
    fileSha256,
  }
}

/**
 * This Mac's build as the companion package for a box of `platform`-`arch`.
 * `say` hears how getting the file goes (a build in a clone takes about a minute).
 * `keep`: build ids whose packages stay besides the newest two (mac.ts keeps the builds a later
 * pipeline stage may still pass).
 */
export async function buildCompanionPackage(
  box: { platform: string; arch: string },
  opts: { source?: HostFileSource; say?: (message: string) => void; keep?: readonly string[] } = {},
): Promise<CompanionPackage> {
  const { platform, arch } = box
  const target = companionTarget(platform, arch)
  const source = opts.source ?? await defaultSource()
  const file = await source.file(target, opts.say)
  const dir = cacheDir()
  const name = `${file.id}-companion-${platform}-${arch}.tgz`
  const cached = path.join(dir, name)
  const metaFile = `${cached}.json`
  const facts = packageFacts(file.id, file.version, file.commit, file.sha256)
  try {
    const meta = JSON.parse(await fs.promises.readFile(metaFile, 'utf8')) as { fileSha256?: string }
    if (meta.fileSha256 === file.sha256) {
      const tgz = await fs.promises.readFile(cached)
      if (opts.keep) await pruneCache(dir, opts.keep)
      return { ...facts, tgz }
    }
  } catch { /* pack it */ }

  await fs.promises.mkdir(dir, { recursive: true })
  try {
    const tgz = await packInto(`${cached}.tmp`, await gunzip(file.gz))
    await fs.promises.rename(`${cached}.tmp`, cached)
    await fs.promises.writeFile(`${metaFile}.tmp`, JSON.stringify({ fileSha256: file.sha256, version: file.version, commit: file.commit }))
    await fs.promises.rename(`${metaFile}.tmp`, metaFile)
    await pruneCache(dir, opts.keep)
    return { ...facts, tgz }
  } finally {
    await fs.promises.rm(`${cached}.tmp`, { force: true })
  }
}
