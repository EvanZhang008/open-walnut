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
/**
 * The most bytes the stored builds take together, kept (`.walnut`, about 172 MB each) and packed
 * (`.tgz`, about 90 MB) alike; past it the last of `keep` (the least needed) goes first. Why (2026-12-15): once held
 * builds were kept as plain files, the 6 recent and 8 candidate builds mac.ts keeps held 12 files,
 * 1.8 GB, on a Mac under its free-space floor. 1.25 GiB is about what 14 packages took before.
 */
export const STORE_BUDGET_BYTES = 1.25 * 1024 ** 3
let storeBudget = STORE_BUDGET_BYTES
/** Tests: a smaller budget (null: the default). */
export function _setStoreBudgetForTesting(n: number | null): void { storeBudget = n ?? STORE_BUDGET_BYTES }
/**
 * A stored build: its package (`.tgz`), or the build kept but not packed (`.walnut`, keepCompanionBuild:
 * the plain walnut file, a copy-on-write clone of the one beside the running build, packed only when
 * a send picks it, cachedCompanionPackage).
 */
const STORED_FILE = /-companion-[a-z0-9]+-[a-z0-9]+\.(?:tgz|walnut)$/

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

/**
 * `stored`: the build just written, the newest whatever the files' times say. Why (2026-12-18): builds
 * written within one tick of the file system's clock (a few ms on Linux) share an mtime, and their
 * order came from which stat answered first, so a test that stored three builds in a row kept the
 * oldest one now and then and dropped the newer.
 */
async function pruneCache(dir: string, keep: readonly string[] = [], stored?: string): Promise<void> {
  const all = await fs.promises.readdir(dir)
  // A server stopped while packing leaves `<package>.tmp` (up to the package's size), under a build
  // id no later pack writes over; one stopped while keeping a build leaves `<kept file>.tmp`.
  for (const n of all.filter((name) => STORED_FILE.test(name.replace(/\.tmp$/, '')) && name.endsWith('.tmp'))) {
    const at = (await fs.promises.stat(path.join(dir, n)).catch(() => null))?.mtimeMs
    if (at !== undefined && Date.now() - at > PART_KEEP_MS) await fs.promises.rm(path.join(dir, n), { force: true })
  }
  // Per build: its package, its kept file, or both (a kept build packed when it was sent).
  const newest = new Map<string, number>()
  await Promise.all(all.filter((n) => STORED_FILE.test(n)).map(async (n) => {
    const t = (await fs.promises.stat(path.join(dir, n)).catch(() => null))?.mtimeMs
    const id = n.replace(STORED_FILE, '')
    if (t !== undefined) newest.set(id, Math.max(newest.get(id) ?? 0, t))
  }))
  const kept = new Set(keep)
  // Newest first: the build just stored, then by mtime, then (one tick, one mtime) by id, so the
  // order never depends on which stat answered first.
  const byAge = [...newest]
    .sort((a, b) => Number(b[0] === stored) - Number(a[0] === stored) || b[1] - a[1] || (a[0] < b[0] ? 1 : a[0] > b[0] ? -1 : 0))
    .map(([id]) => id)
  const filesOf = (id: string) => all.filter((name) => STORED_FILE.test(name) && name.replace(STORED_FILE, '') === id)
  const drop = async (id: string) => {
    for (const n of filesOf(id)) {
      await fs.promises.rm(path.join(dir, n), { force: true })
      await fs.promises.rm(path.join(dir, `${n}.json`), { force: true })
    }
  }
  const left: string[] = []
  for (const id of byAge.slice(KEEP_PACKAGES)) {
    if (kept.has(id)) left.push(id)
    else await drop(id)
  }
  // The byte budget, kept builds included: the last of `keep` goes first (the caller lists them most
  // needed first: mac.ts keptWhileHeld); the newest two and this build (keep[0]) always stay.
  const sizeOf = async (id: string) => {
    let n = 0
    for (const f of filesOf(id)) n += (await fs.promises.stat(path.join(dir, f)).catch(() => null))?.size ?? 0
    return n
  }
  const sizes = new Map<string, number>()
  for (const id of [...byAge.slice(0, KEEP_PACKAGES), ...left]) sizes.set(id, await sizeOf(id))
  let total = [...sizes.values()].reduce((a, b) => a + b, 0)
  const rank = (id: string) => keep.indexOf(id)
  for (const id of [...left].sort((a, b) => rank(b) - rank(a))) {
    if (total <= storeBudget) break
    if (id === keep[0] || id === stored) continue
    await drop(id)
    total -= sizes.get(id) ?? 0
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
  const tail = `-companion-${box.platform}-${box.arch}`
  let names: string[]
  try { names = (await fs.promises.readdir(dir)).filter((n) => n.endsWith(`${tail}.tgz`) || n.endsWith(`${tail}.walnut`)) } catch { return [] }
  const found = await Promise.all(names.map(async (n) => {
    try {
      // Kept whole: its facts are written last (buildCompanionPackage, keepCompanionBuild). Ordered as pruneCache orders.
      await fs.promises.access(path.join(dir, `${n}.json`))
      const t = (await fs.promises.stat(path.join(dir, n))).mtimeMs
      const id = n.slice(0, n.lastIndexOf(tail))
      return { id, commit: commitOfBuildId(id), t }
    } catch { return null }
  }))
  // A build kept in both forms (packed when a send picked it) is one build.
  const newest = new Map<string, CachedPackage & { t: number }>()
  for (const f of found) if (f && (newest.get(f.id)?.t ?? -1) < f.t) newest.set(f.id, f)
  return [...newest.values()].sort((a, b) => b.t - a.t).map(({ id, commit }) => ({ id, commit }))
}

interface PackageMeta { fileSha256?: string; version?: string; commit?: string | null }

/**
 * A kept package (cachedCompanionPackages), read whole; null when it is gone or was never kept
 * whole. A build kept as its plain file (keepCompanionBuild) is packed now, once: a send picked it.
 */
export async function cachedCompanionPackage(id: string, box: { platform: string; arch: string }): Promise<CompanionPackage | null> {
  const cached = path.join(cacheDir(), `${id}-companion-${box.platform}-${box.arch}.tgz`)
  const facts = (meta: PackageMeta): Omit<CompanionPackage, 'tgz'> | null => {
    if (typeof meta.fileSha256 !== 'string') return null
    const version = meta.version ?? id.replace(/-[^-]+$/, '')
    const commit = meta.commit !== undefined ? meta.commit : commitOfBuildId(id)
    return packageFacts(id, version, commit, meta.fileSha256)
  }
  try {
    const known = facts(JSON.parse(await fs.promises.readFile(`${cached}.json`, 'utf8')) as PackageMeta)
    if (!known) return null
    return { ...known, tgz: await fs.promises.readFile(cached) }
  } catch { /* not packed: kept as its plain file? */ }
  const kept = keptFileOf(id, box)
  try {
    const meta = JSON.parse(await fs.promises.readFile(`${kept}.json`, 'utf8')) as PackageMeta
    const known = facts(meta)
    if (!known) return null
    const keptAt = (await fs.promises.stat(kept)).mtime
    const walnut = await fs.promises.readFile(kept)
    // The bytes the facts name, or no package: the box checks only the archive's own sum.
    if (crypto.createHash('sha256').update(walnut).digest('hex') !== meta.fileSha256) return null
    const tgz = await packInto(`${cached}.tmp`, walnut)
    await fs.promises.rename(`${cached}.tmp`, cached)
    // Its place among the kept builds stays the one it had (they are ordered by this time, mac.ts
    // newestPassedPackage); set after the rename, so a stale-part sweep never takes it for one.
    await fs.promises.utimes(cached, keptAt, keptAt)
    await fs.promises.writeFile(`${cached}.json.tmp`, JSON.stringify(meta))
    await fs.promises.rename(`${cached}.json.tmp`, `${cached}.json`)
    // The package holds the file now: one form of a build is enough.
    await fs.promises.rm(`${kept}.json`, { force: true })
    await fs.promises.rm(kept, { force: true })
    return { ...known, tgz }
  } catch {
    return null
  } finally {
    await fs.promises.rm(`${cached}.tmp`, { force: true }).catch(() => {})
  }
}

const keptFileOf = (id: string, box: { platform: string; arch: string }): string =>
  path.join(cacheDir(), `${id}-companion-${box.platform}-${box.arch}.walnut`)

/** Tests only: how a kept build's plain file is cloned (default: a copy-on-write clone, never a copy of the bytes). */
let cloneFile = (from: string, to: string): Promise<void> => fs.promises.copyFile(from, to, fs.constants.COPYFILE_FICLONE_FORCE)
export function _setCompanionCloneForTesting(fn: ((from: string, to: string) => Promise<void>) | null): void {
  cloneFile = fn ?? ((from, to) => fs.promises.copyFile(from, to, fs.constants.COPYFILE_FICLONE_FORCE))
}

/** sha256 of a file, read as a stream (nothing is written). */
async function fileSha256(file: string): Promise<string> {
  const hash = crypto.createHash('sha256')
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk as Buffer)
  return hash.digest('hex')
}

/**
 * `plain` cloned to `kept` with its facts; false (nothing left behind) where no clone can be made,
 * or the clone is not the file `facts` names (the file beside the build was written again since it
 * was read).
 */
async function cloneKept(plain: string, kept: string, facts: { sha256: string; version: string; commit: string | null }): Promise<boolean> {
  try {
    await fs.promises.mkdir(path.dirname(kept), { recursive: true })
    await fs.promises.rm(`${kept}.tmp`, { force: true })
    await cloneFile(plain, `${kept}.tmp`)
    // A clone keeps the file's own times: it takes the time it was kept, as a package takes the time it was packed.
    const now = new Date()
    await fs.promises.utimes(`${kept}.tmp`, now, now)
    if (await fileSha256(`${kept}.tmp`) !== facts.sha256) throw new Error('the file changed since it was read')
    await fs.promises.rename(`${kept}.tmp`, kept)
    await fs.promises.writeFile(`${kept}.json.tmp`, JSON.stringify({ fileSha256: facts.sha256, version: facts.version, commit: facts.commit }))
    await fs.promises.rename(`${kept}.json.tmp`, `${kept}.json`)
    return true
  } catch {
    for (const f of [`${kept}.tmp`, kept, `${kept}.json.tmp`, `${kept}.json`]) await fs.promises.rm(f, { force: true }).catch(() => {})
    return false
  }
}

/**
 * Keep this Mac's build for a box of `platform`-`arch` so a later send can pick it (mac.ts: the
 * update gate holds this build, and a later pipeline stage may pass it): as a copy-on-write clone of
 * the walnut file beside the running build, which writes no data, packed only if a send picks it.
 * Where no clone can be made (no plain file beside the build, a file system without clones) it is
 * packed as buildCompanionPackage packs it.
 *
 * Why (2026-12-15): while the gate held, every start of the Mac's server packed its new build, an
 * 87 MB archive written to disk 22 times a day (about 2 GB, the largest writer of a start), and
 * none of them was sent in two days: the companion took only builds the gate named.
 */
export async function keepCompanionBuild(
  box: { platform: string; arch: string },
  opts: { source?: HostFileSource; keep?: readonly string[] } = {},
): Promise<'kept' | 'packed'> {
  const { platform, arch } = box
  const source = opts.source ?? await defaultSource()
  const file = await source.file(companionTarget(platform, arch))
  const dir = cacheDir()
  const kept = keptFileOf(file.id, box)
  const packed = path.join(dir, `${file.id}-companion-${platform}-${arch}.tgz`)
  const hasMeta = async (f: string): Promise<boolean> => {
    try { return (JSON.parse(await fs.promises.readFile(`${f}.json`, 'utf8')) as PackageMeta).fileSha256 === file.sha256 } catch { return false }
  }
  if (await hasMeta(packed) || await hasMeta(kept)) {
    if (opts.keep) await pruneCache(dir, opts.keep)
    return (await hasMeta(packed)) ? 'packed' : 'kept'
  }
  if (file.plainFile && await cloneKept(file.plainFile, kept, file)) {
    await pruneCache(dir, opts.keep, file.id)
    return 'kept'
  }
  // The file already read is the one packed: no second gzip of it.
  const once: HostFileSource = { buildId: () => source.buildId(), file: async () => file, published: (t) => source.published(t) }
  await buildCompanionPackage(box, { source: once, keep: opts.keep })
  return 'packed'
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
    await pruneCache(dir, opts.keep, file.id)
    return { ...facts, tgz }
  } finally {
    await fs.promises.rm(`${cached}.tmp`, { force: true })
  }
}
