/**
 * What a task move leaves on the old host, by the pack that left it ('task-move-whole-v1',
 * transfer-pack-core.ts with `whole`): nothing stays without a line that names it. Runs in the
 * daemon beside the files; pure but for `walkFolder`'s listing. In both daemon hash lists.
 */
import type fsType from 'node:fs'
import type pathType from 'node:path'
import { isSecretFolder, staysAsSecret } from '../lib/secret-names.js'

/**
 * Why something stayed:
 *   secret    a key, a token or a sign-in by its name: never carried
 *   ignored   git ignores it, and nothing says it can be made again: the new host may need it
 *   rebuild   dependencies or build output, made again there
 *   large     past the size cap (the smallest files ride first)
 *   failed    it should have come and could not (`note` says why)
 */
export type StayWhy = 'secret' | 'ignored' | 'rebuild' | 'large' | 'failed'
export interface Stay { why: StayWhy; count: number; bytes?: number; sample: string[]; note?: string }

const SAMPLE = 8

/** The stays of one pack, one entry per reason (and per note, for those that say more). */
export function stayList() {
  const by = new Map<string, Stay>()
  return {
    add(why: StayWhy, name: string, bytes?: number, note?: string): void {
      const key = `${why} ${note ?? ''}`
      const s: Stay = by.get(key) ?? { why, count: 0, sample: [], ...(note ? { note } : {}) }
      by.set(key, s)
      s.count++
      if (s.sample.length < SAMPLE) s.sample.push(name)
      if (bytes !== undefined) s.bytes = (s.bytes ?? 0) + bytes
    },
    list: (): Stay[] => [...by.values()],
  }
}
export type StayList = ReturnType<typeof stayList>

/** Always made again: a package manager's or an interpreter's own folder. */
const DEPENDENCIES = new Set(['node_modules', '.venv', '__pycache__'])
/** Made again when a build file sits beside it; else a folder the task named so. */
const BUILD_OUTPUT = new Set(['dist', 'build', 'target'])
const BUILD_FILES = new Set(['package.json', 'cargo.toml', 'pom.xml', 'build.gradle', 'build.gradle.kts', 'setup.py', 'pyproject.toml', 'cmakelists.txt', 'makefile', 'build.sbt'])

/** Of what git ignores: made again by an install or a build. Named apart, so the few that are not stand out. */
const IGNORED_REBUILD = /^(node_modules|\.?venv|__pycache__|dist|build|target|out|coverage|\.next|\.nuxt|\.turbo|\.cache|\.parcel-cache|\.gradle|\.pytest_cache|\.mypy_cache|\.ruff_cache|\.tox|\.eggs|DerivedData|Pods|\.DS_Store|.*\.egg-info|.*\.pyc|.*\.o|.*\.tsbuildinfo)$/

export function ignoredWhy(entry: string): StayWhy {
  if (staysAsSecret(entry)) return 'secret'
  return IGNORED_REBUILD.test(entry.replace(/\/+$/, '').split('/').pop() ?? '') ? 'rebuild' : 'ignored'
}

export interface Sized { name: string; size: number }

/** The files that fit under `cap` together, smallest first (the most files ride), and the rest. */
export function fit(files: readonly Sized[], cap: number): { ride: Sized[]; stay: Sized[] } {
  const ride: Sized[] = []
  const stay: Sized[] = []
  let sum = 0
  for (const f of [...files].sort((a, b) => a.size - b.size)) {
    if (sum + f.size <= cap) { sum += f.size; ride.push(f) } else stay.push(f)
  }
  return { ride, stay }
}

export interface FolderWalk {
  files: Sized[]
  /** Folders with nothing in them, relative. */
  empty: string[]
  /** Repositories inside, relative: each rides as one of its own. */
  repos: string[]
}

const MAX_ENTRIES = 200_000

/**
 * What a plain folder holds: every file with its size, the repositories in it (not looked into), and
 * what a rule leaves out. `skip` is relative to the root (a repository that rides on its own).
 * Links count as files of no size and are not followed; an empty folder is named as itself. The
 * archive is made from this list and nothing else, so what is not in `files` is in `stays`.
 */
export async function walkFolder(o: {
  fs: typeof fsType; path: typeof pathType; root: string; skip: readonly string[]; stays: StayList; maxEntries?: number
}): Promise<FolderWalk> {
  const out: FolderWalk = { files: [], empty: [], repos: [] }
  const skip = new Set(o.skip)
  const max = o.maxEntries ?? MAX_ENTRIES
  const queue: string[] = ['']
  let seen = 0
  const abs = (p: string) => o.path.join(o.root, p)
  for (let at = 0; at < queue.length; at++) {
    const rel = queue[at]!
    if (seen >= max) { o.stays.add('failed', `${rel}/`, undefined, 'the folder holds too many files to look at each'); continue }
    const entries = await o.fs.promises.readdir(abs(rel), { withFileTypes: true }).then((l) => l.sort((x, y) => (x.name < y.name ? -1 : 1)), () => null)
    if (!entries) { o.stays.add('failed', `${rel || '.'}/`, undefined, 'it could not be read'); continue }
    if (rel && entries.some((e) => e.name === '.git')) { out.repos.push(rel); continue }
    if (rel && !entries.length) out.empty.push(rel)
    const builds = entries.some((e) => BUILD_FILES.has(e.name.toLowerCase()))
    const files: string[] = []
    // A folder is looked at whole, however many it holds: a name left out of the list would be said nowhere.
    seen += entries.length
    for (const e of entries) {
      const p = rel ? `${rel}/${e.name}` : e.name
      if (skip.has(p)) continue
      // A repository packed as a folder is one git refuses to read (another owner's, a broken one): its files ride,
      // never its git data, which holds the addresses it signs in with.
      if (p === '.git') { o.stays.add('failed', '.git/', undefined, 'git could not read this repository, so its history stays'); continue }
      if (e.isDirectory()) {
        if (DEPENDENCIES.has(e.name) || (builds && BUILD_OUTPUT.has(e.name))) o.stays.add('rebuild', `${p}/`)
        else if (isSecretFolder(e.name)) o.stays.add('secret', `${p}/`)
        else queue.push(p)
      } else if (staysAsSecret(p)) o.stays.add('secret', p)
      else if (e.isFile() || e.isSymbolicLink()) files.push(p)
      else o.stays.add('failed', p, undefined, 'it is a socket or a device')
    }
    for (let i = 0; i < files.length; i += 64) {
      const batch = files.slice(i, i + 64)
      const sizes = await Promise.all(batch.map(async (p) => {
        const st = await o.fs.promises.lstat(abs(p)).then((x) => x, () => null)
        if (!st || !st.isFile()) return st ? 0 : null
        return o.fs.promises.access(abs(p), 4 /* R_OK */).then(() => st.size, () => -1)
      }))
      sizes.forEach((size, k) => {
        if (size === -1) o.stays.add('failed', batch[k]!, undefined, 'it could not be read')
        else if (size !== null) out.files.push({ name: batch[k]!, size })
      })
    }
  }
  return out
}
