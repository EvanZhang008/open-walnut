import { createHash, randomBytes } from 'node:crypto'
import { constants as FS, type Stats } from 'node:fs'
import * as fsp from 'node:fs/promises'
import path from 'node:path'
import { readServiceMode, SERVICE_MODE_FILE, serviceRoleOf } from '../binary/service-mode.js'
import { psProgram } from '../utils/ps-program.js'

export const DAEMON_ARTIFACT_NAME = 'daemon'
export const DAEMON_ARTIFACT_VERSIONS_DIR = 'versions'
export const DAEMON_SERVICE_ARGS: readonly string[] = ['--service']

const DIR_MODE = 0o700
const FILE_MODE = 0o700
const READ_CHUNK = 1 << 20
const NOFOLLOW = typeof FS.O_NOFOLLOW === 'number' ? FS.O_NOFOLLOW : 0
const ONLY_DIR = typeof FS.O_DIRECTORY === 'number' ? FS.O_DIRECTORY : 0
const READ_FLAGS = FS.O_RDONLY | NOFOLLOW
const FILE_SYNC_FLAGS = FS.O_RDWR | NOFOLLOW
// A published version may be the one running: open it read-only to flush it (write access to a running
// executable is ETXTBSY on Linux), which fsync allows.
const PUBLISHED_SYNC_FLAGS = READ_FLAGS
const DIR_SYNC_FLAGS = FS.O_RDONLY | NOFOLLOW | ONLY_DIR

export type DaemonArtifactErrorCode =
  | 'invalidInput' | 'unusableSource' | 'unusableInstallRoot' | 'stageFailed' | 'versionConflict'

export class DaemonArtifactError extends Error {
  readonly code: DaemonArtifactErrorCode

  constructor(code: DaemonArtifactErrorCode, message: string, cause?: unknown) {
    super(`daemon service artifact: ${message}`, cause === undefined ? undefined : { cause })
    this.name = 'DaemonArtifactError'
    this.code = code
  }
}

export interface StageDaemonServiceArtifactInput {
  sourceExecutable: string
  installRoot: string
  /** The system (process.platform; tests): on macOS the staged copy loses its quarantine mark (clearQuarantine). */
  platform?: NodeJS.Platform
  /**
   * Takes com.apple.quarantine off the staged copy (the CLI's: `/usr/bin/xattr -d`, quarantineClearer).
   * copyFile keeps a source's extended attributes (an executable a browser downloaded carries the
   * mark), and Gatekeeper refuses a quarantined ad-hoc signed program with a dialog nobody at a host
   * sees, so the launcher's start would fail for good. Only that copy, under the install root this
   * account owns, is touched; its bytes and its signature stay. Absent: nothing is cleared.
   */
  clearQuarantine?: (file: string) => Promise<void>
}

/** A child-process runner as node's execFile takes one (the caller's: the CLI's own, or the daemon runtime's childUse). */
export type ExecFileLike = (file: string, args: string[], opts: { timeout: number; maxBuffer?: number }, cb: (err: Error | null, stdout: string | Buffer) => void) => unknown

/** clearQuarantine with `execFile`: best effort, a copy with no mark answers an error, which is no failure. */
export function quarantineClearer(execFile: ExecFileLike): (file: string) => Promise<void> {
  return (file) => new Promise((resolve) => { execFile('/usr/bin/xattr', ['-d', 'com.apple.quarantine', file], { timeout: 10_000 }, () => resolve()) })
}

export interface StagedDaemonServiceArtifact { executable: string; args: string[]; version: string }

interface FileFacts { sha: string; size: number; mode: number; uid: number; head: Buffer }

function fail(code: DaemonArtifactErrorCode, message: string, cause?: unknown): never {
  throw new DaemonArtifactError(code, message, cause)
}

function modeText(mode: number): string {
  return `0${(mode & 0o777).toString(8).padStart(3, '0')}`
}

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i)
    if (code < 0x20 || code === 0x7f) return true
  }
  return false
}

function checkAbsolute(label: string, value: unknown, code: DaemonArtifactErrorCode): string {
  if (typeof value !== 'string' || value.length === 0) fail(code, `${label} must be a non-empty string`)
  if (hasControlChar(value)) fail(code, `${label} must not contain control characters`)
  if (value !== value.trim()) fail(code, `${label} must not have leading or trailing whitespace`)
  if (!value.startsWith('/')) fail(code, `${label} must be an absolute path, got ${JSON.stringify(value)}`)
  for (const segment of value.split('/')) {
    if (segment === '.' || segment === '..') fail(code, `${label} must not contain "." or ".." segments`)
  }
  return value
}

// Refuse any foreign directory or file; never chmod or chown something that belongs to someone else.
function checkOwned(target: string, facts: { uid: number; mode: number }, code: DaemonArtifactErrorCode): void {
  const uid = typeof process.getuid === 'function' ? process.getuid() : null
  if (uid !== null && facts.uid !== uid) {
    fail(code, `${target} is owned by uid ${facts.uid}, not this user (uid ${uid}); move it aside yourself`)
  }
  if ((facts.mode & 0o077) !== 0) {
    fail(code, `${target} is mode ${modeText(facts.mode)}; group and other must have no access`)
  }
}

export function daemonArtifactVersionsDir(installRoot: string): string {
  return path.join(checkAbsolute('installRoot', installRoot, 'invalidInput'), DAEMON_ARTIFACT_VERSIONS_DIR)
}

export function daemonArtifactExecutable(installRoot: string, version: string): string {
  if (!/^[0-9a-f]{64}$/.test(version)) {
    fail('invalidInput', `version must be a sha256 digest, got ${JSON.stringify(version)}`)
  }
  return path.join(daemonArtifactVersionsDir(installRoot), version, DAEMON_ARTIFACT_NAME)
}

async function lstatOrNull(target: string, code: DaemonArtifactErrorCode): Promise<Stats | null> {
  try {
    return await fsp.lstat(target)
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null
    return fail(code, `cannot inspect ${target}`, err)
  }
}

// O_NOFOLLOW + fstat: never follow a symlink when reading the target, and never read the whole binary into memory.
async function readFacts(target: string, code: DaemonArtifactErrorCode): Promise<FileFacts> {
  const handle = await fsp.open(target, READ_FLAGS).catch((err) => fail(code, `cannot open ${target}`, err))
  try {
    const stat = await handle.stat()
    if (!stat.isFile()) fail(code, `${target} is not a regular file`)
    const hash = createHash('sha256')
    const buffer = Buffer.allocUnsafe(READ_CHUNK)
    let size = 0
    let head = Buffer.alloc(0)
    for (;;) {
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, null)
      if (bytesRead === 0) break
      const chunk = buffer.subarray(0, bytesRead)
      if (size === 0) head = Buffer.from(chunk.subarray(0, Math.min(4, bytesRead)))
      hash.update(chunk)
      size += bytesRead
    }
    return { sha: hash.digest('hex'), size, mode: stat.mode & 0o777, uid: stat.uid, head }
  } finally {
    await handle.close().catch(() => {})
  }
}

// Flush to disk both before and after publishing: a failed flush must become a failure, never be treated as published.
async function syncPath(target: string, flags: number): Promise<void> {
  const unflushed = (err: unknown): never => fail('stageFailed', `cannot flush ${target} to disk`, err)
  const handle = await fsp.open(target, flags).catch(unflushed)
  try {
    await handle.sync()
  } catch (err) {
    unflushed(err)
  } finally {
    await handle.close().catch(() => {})
  }
}

async function readSource(requested: string): Promise<{ source: string; facts: FileFacts }> {
  const source = await fsp
    .realpath(requested)
    .catch((err) => fail('unusableSource', `no daemon binary at ${requested}`, err))
  const facts = await readFacts(source, 'unusableSource')
  if (facts.size === 0) fail('unusableSource', `${requested} is empty`)
  if (facts.head.subarray(0, 2).toString('latin1') === '#!') {
    fail('unusableSource', `${requested} is an interpreter script; the service needs a prebuilt standalone binary`)
  }
  return { source, facts }
}

async function checkedDir(target: string, code: DaemonArtifactErrorCode): Promise<Stats | null> {
  const stat = await lstatOrNull(target, code)
  if (!stat) return null
  if (stat.isSymbolicLink()) fail(code, `${target} is a symlink; point it at a real directory`)
  if (!stat.isDirectory()) fail(code, `${target} is not a directory`)
  checkOwned(target, stat, code)
  return stat
}

async function ensureVersionsDir(installRoot: string): Promise<string> {
  await checkedDir(installRoot, 'unusableInstallRoot')
  const versions = path.join(installRoot, DAEMON_ARTIFACT_VERSIONS_DIR)
  await checkedDir(versions, 'unusableInstallRoot')
  try {
    await fsp.mkdir(versions, { recursive: true, mode: DIR_MODE })
  } catch (err) {
    fail('unusableInstallRoot', `cannot create ${versions}`, err)
  }
  // Re-check after mkdir, because it is a silent no-op on an existing directory; confirm the shape ourselves.
  for (const dir of [installRoot, versions]) {
    const shape = await checkedDir(dir, 'unusableInstallRoot')
    if (!shape) fail('unusableInstallRoot', `${dir} vanished while being created`)
  }
  return versions
}

async function assertPublished(versionDir: string, executable: string, sha: string): Promise<void> {
  const dir = await lstatOrNull(versionDir, 'versionConflict')
  if (!dir || dir.isSymbolicLink() || !dir.isDirectory()) {
    fail('versionConflict', `${versionDir} is not a real directory`)
  }
  if ((dir.mode & 0o777) !== DIR_MODE) {
    fail('versionConflict', `${versionDir} is mode ${modeText(dir.mode)}, expected ${modeText(DIR_MODE)}`)
  }
  checkOwned(versionDir, dir, 'versionConflict')
  const file = await lstatOrNull(executable, 'versionConflict')
  if (!file) fail('versionConflict', `${versionDir} exists without ${DAEMON_ARTIFACT_NAME}`)
  if (file.isSymbolicLink()) fail('versionConflict', `${executable} is a symlink`)
  const facts = await readFacts(executable, 'versionConflict')
  if (facts.sha !== sha) fail('versionConflict', `${executable} hashes ${facts.sha}, expected ${sha}`)
  if (facts.mode !== FILE_MODE) {
    fail('versionConflict', `${executable} is mode ${modeText(facts.mode)}, expected ${modeText(FILE_MODE)}`)
  }
  checkOwned(executable, facts, 'versionConflict')
}

export async function stageDaemonServiceArtifact(
  input: StageDaemonServiceArtifactInput,
): Promise<StagedDaemonServiceArtifact> {
  const requested = checkAbsolute('sourceExecutable', input?.sourceExecutable, 'invalidInput')
  const installRoot = checkAbsolute('installRoot', input?.installRoot, 'invalidInput')

  const { source, facts } = await readSource(requested)
  const versions = await ensureVersionsDir(installRoot)
  const versionDir = path.join(versions, facts.sha)
  const executable = path.join(versionDir, DAEMON_ARTIFACT_NAME)
  const staged = (): StagedDaemonServiceArtifact => ({ executable, args: [...DAEMON_SERVICE_ARGS], version: facts.sha })

  if (await lstatOrNull(versionDir, 'versionConflict')) {
    await assertPublished(versionDir, executable, facts.sha)
    await syncPath(executable, PUBLISHED_SYNC_FLAGS)
    await syncPath(versionDir, DIR_SYNC_FLAGS)
    await syncPath(versions, DIR_SYNC_FLAGS)
    return staged()
  }

  const staging = path.join(versions, `.staging-${facts.sha.slice(0, 12)}-${randomBytes(6).toString('hex')}`)
  try {
    await fsp.mkdir(staging, { mode: DIR_MODE })
  } catch (err) {
    fail('stageFailed', `cannot create the staging directory ${staging}`, err)
  }

  try {
    const stagedFile = path.join(staging, DAEMON_ARTIFACT_NAME)
    try {
      await fsp.chmod(staging, DIR_MODE)
      await fsp.copyFile(source, stagedFile, FS.COPYFILE_EXCL)
      await fsp.chmod(stagedFile, FILE_MODE)
    } catch (err) {
      fail('stageFailed', `cannot copy ${source} into ${staging}`, err)
    }
    const copied = await readFacts(stagedFile, 'stageFailed')
    if (copied.sha !== facts.sha || copied.size !== facts.size) {
      fail('stageFailed', `the copy hashes ${copied.sha} (${copied.size}B), expected ${facts.sha} (${facts.size}B)`)
    }
    if (copied.mode !== FILE_MODE) {
      fail('stageFailed', `the copy is mode ${modeText(copied.mode)}, expected ${modeText(FILE_MODE)}`)
    }
    checkOwned(stagedFile, copied, 'stageFailed')
    if ((input.platform ?? process.platform) === 'darwin' && input.clearQuarantine) await input.clearQuarantine(stagedFile).catch(() => {})
    await syncPath(stagedFile, FILE_SYNC_FLAGS)
    await syncPath(staging, DIR_SYNC_FLAGS)

    try {
      await fsp.rename(staging, versionDir)
    } catch (err) {
      if (!(await lstatOrNull(versionDir, 'versionConflict'))) {
        fail('stageFailed', `cannot publish ${staging} as ${versionDir}`, err)
      }
      await assertPublished(versionDir, executable, facts.sha)
      await syncPath(executable, PUBLISHED_SYNC_FLAGS)
      await syncPath(versionDir, DIR_SYNC_FLAGS)
    }
    await syncPath(versions, DIR_SYNC_FLAGS)
    return staged()
  } finally {
    await fsp.rm(staging, { recursive: true, force: true }).catch(() => {})
  }
}

/**
 * The executables processes run now, as real absolute paths: Linux from /proc, macOS from ps (with
 * `execFile`); null when that cannot be told. On macOS ps names the path each process was started
 * by (`comm`), which may be relative or a link: every process of this account (`uid`) must name an
 * absolute path, each resolved to its real one, or the answer is null and nothing is pruned.
 */
export async function runningExecutables(platform: NodeJS.Platform, execFile?: ExecFileLike, uid: number | null = typeof process.getuid === 'function' ? process.getuid() : null): Promise<string[] | null> {
  if (platform === 'linux') {
    const out: string[] = []
    for (const pid of await fsp.readdir('/proc').catch(() => [] as string[])) {
      if (!/^\d+$/.test(pid)) continue
      const exe = await fsp.readlink(`/proc/${pid}/exe`).catch(() => null)
      if (exe) out.push(exe)
    }
    return out
  }
  if (platform !== 'darwin' || !execFile || uid === null) return null
  const text = await new Promise<string | null>((resolve) => {
    execFile(psProgram(), ['-axww', '-o', 'uid=', '-o', 'comm='], { timeout: 15_000, maxBuffer: 16 << 20 }, (err, stdout) => resolve(err ? null : String(stdout)))
  })
  if (text === null) return null
  const out: string[] = []
  for (const line of text.split('\n')) {
    const m = /^\s*(\d+)\s+(.+?)\s*$/.exec(line)
    if (!m || Number(m[1]) !== uid) continue
    const named = m[2]!
    if (!named.startsWith('/')) {
      // A shell, node or claude by its bare name runs nothing staged here; one named as a staged file
      // (argv[0] is the caller's to set) may run from a version dir: then what runs cannot be told.
      if (STAGED_NAMES.has(path.basename(named.replace(/^-/, '')))) return null
      continue
    }
    out.push(named, await fsp.realpath(named).catch(() => named))
  }
  return out
}

/** The names a staged file runs under: the version dir's file, and the walnut file it is a copy of. */
const STAGED_NAMES: ReadonlySet<string> = new Set([DAEMON_ARTIFACT_NAME, 'walnut'])

/**
 * On macOS the prune runs only where this Walnut asked the one service as a host's follower (its mode
 * file is there with the replica role: macos_one_service), never on a person's own leading Mac.
 */
async function darwinPruneAsked(installRoot: string): Promise<boolean> {
  const text = await fsp.readFile(path.join(installRoot, SERVICE_MODE_FILE), 'utf8').catch(() => null)
  if (text === null) return false
  const read = readServiceMode(installRoot, { readFileSync: () => text, readdirSync: () => [], realpathSync: (f) => f, statSync: () => ({ isDirectory: () => false }) })
  return 'mode' in read && serviceRoleOf(read.mode) === 'replica'
}

/**
 * Remove staged versions nothing needs: every version dir except the ones whose
 * executable is in `keep` (the running service and its rollback target) and any
 * a live process of this account still runs (a plugin job the daemon started
 * from it), and with `keepNewerThanMs` any staged that recently. What runs where is
 * read from /proc on Linux and from ps on macOS, run with the caller's `execFile` (a
 * Mac host's one Walnut service stages its ~100 MB walnut file at every update, so
 * its versions must go too; only where its mode file shows the service was asked);
 * where it cannot be read, nothing is removed. Only plain, private, sha-named dirs
 * are touched. Returns the removed dirs.
 */
export async function pruneDaemonServiceVersions(
  installRoot: string, keep: string[],
  opts: { keepNewerThanMs?: number; platform?: NodeJS.Platform; execFile?: ExecFileLike; runningExes?: () => Promise<string[] | null> } = {},
): Promise<string[]> {
  const platform = opts.platform ?? process.platform
  const versions = daemonArtifactVersionsDir(installRoot)
  if (platform === 'darwin' && !(await darwinPruneAsked(installRoot))) return []
  const running = await (opts.runningExes ?? (() => runningExecutables(platform, opts.execFile)))().catch(() => null)
  if (!running) return []
  const kept = new Set(keep.map((exe) => path.basename(path.dirname(exe))))
  const root = await fsp.realpath(versions).catch(() => versions)
  // macOS /var is /private/var: a path ps names under either form counts.
  const roots = [...new Set([root, versions])]
  for (const exe of running) {
    const under = roots.find((r) => exe.startsWith(r + path.sep))
    if (under) kept.add(path.relative(under, exe).split(path.sep)[0])
  }
  const uid = typeof process.getuid === 'function' ? process.getuid() : null
  const removed: string[] = []
  for (const name of await fsp.readdir(versions).catch(() => [] as string[])) {
    if (!/^[0-9a-f]{64}$/.test(name) || kept.has(name)) continue
    const dir = path.join(versions, name)
    const stat = await fsp.lstat(dir).catch(() => null)
    if (!stat || !stat.isDirectory() || stat.isSymbolicLink() || (uid !== null && stat.uid !== uid) || (stat.mode & 0o077)) continue
    // Staged a moment ago (an update that has not asked for its switch yet): never this one's to remove.
    if (opts.keepNewerThanMs && Date.now() - stat.mtimeMs < opts.keepNewerThanMs) continue
    await fsp.rm(dir, { recursive: true, force: true })
    removed.push(dir)
  }
  return removed
}
