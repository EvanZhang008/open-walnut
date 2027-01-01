/**
 * An idle checkout that must stay (a commit nobody landed, a change nobody committed) keeps its git
 * directory and its own work, and gives back the files git can write again: it is "parked".
 *
 * 2027-01-01: the sweep removed only a checkout that holds nothing unique, so one unlanded commit of
 * 3 KB kept a whole tree of 24,000 files, 360 MB. On a Mac 38 of 64 checkouts in task directories
 * stayed for such a reason, some for two months, and every new experiment added one.
 *
 * Parked is git's own sparse checkout with a pattern nothing matches, so every git command knows the
 * state: `git status` says what it said before, a commit never reads the absent files as deleted, and
 * `git sparse-checkout disable` writes them back. A note in the checkout says so (PARKED_NOTE).
 *
 * Only a file git holds byte for byte goes. Each one is hashed as it lies on the disk and compared
 * with the blob the index names, that blob is asked for, and what lies between (a filter, a line-end
 * rule, a symlink, a submodule, a file git was told not to look at) leaves the file or the whole
 * checkout as it is. Changed, staged-and-changed, untracked and ignored files are never touched.
 *
 * A clone that borrows its objects (`clone --shared`) survived the loss of its lender by its files
 * alone. So before they go, every object its HEAD and its index need that the lender's main line does
 * not hold is packed into the clone itself.
 *
 * The order survives a crash at any point: the sparse settings, then the index, then the files. A
 * file still there while the index calls it absent is simply there for git 2.37 and newer, the oldest
 * one this runs with.
 *
 * Bundled into the binary daemon and the task-dir-core.cjs sidecar (both version hash lists).
 */
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import type { GitRunner } from './task-dir-inspect.js'
import { operationInProgress } from './task-dir-inspect.js'
import { LSTAT_BATCH, exists, real, within } from './task-dir-paths.js'

/** The note a parked checkout carries, listed in its own .git/info/exclude so git does not report it. */
export const PARKED_NOTE = 'WALNUT-PARKED.txt'
const NOTE_TEXT = `Walnut put this checkout's files away: nobody had used it for a while.
Nothing is lost. Its commits, branches, stashes, changed files and untracked files are all here.

Bring the files back, in this folder:

    git sparse-checkout disable && rm ${PARKED_NOTE}

Why: docs/reference/session-lifecycle.md in the Walnut repository, "Parked checkouts".
`
/** A pattern no path matches. */
const NO_PATH = '/.walnut-parked-no-such-path'
/** Less than this to give back is not worth a parked checkout. */
export const PARK_MIN_BYTES = 10 * 1024 * 1024
/** A file over this stays: hashing it takes the time of hundreds. */
const MAX_FILE_BYTES = 256 * 1024 * 1024
/** Files one `git hash-object` reads: a busy disk still ends well inside a git call's timeout. */
const HASH_BATCH = 2_000
/** What a borrowing clone may have to keep for itself; more means its lender does not hold its history. */
const MAX_OWN_PACK_BYTES = 64 * 1024 * 1024
/** Attributes that make git write other bytes than the blob holds. */
const REWRITING_ATTRS = ['filter', 'eol', 'working-tree-encoding', 'ident']
/** Never start a file watcher for a checkout nobody uses. */
const QUIET = ['-c', 'core.fsmonitor=false']

export interface ParkResult { parked: boolean; files: number; bytes: number; /** Why it stays as it is. */ why?: string }
const stays = (why: string): ParkResult => ({ parked: false, files: 0, bytes: 0, why })

const nul = (out: string): string[] => out.split('\0').filter(Boolean)
const same = (a: fs.BigIntStats, b: fs.BigIntStats): boolean =>
  a.ino === b.ino && a.size === b.size && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs
const lstat = (p: string): Promise<fs.BigIntStats | null> => fsp.lstat(p, { bigint: true }).catch(() => null)

async function gitVersionOk(repo: string, git: GitRunner): Promise<boolean> {
  const m = /(\d+)\.(\d+)/.exec(await git(repo, ['--version']))
  return !!m && (Number(m[1]) > 2 || (Number(m[1]) === 2 && Number(m[2]) >= 37))
}

/** The repo's settings that make its files something else than what its own objects say, or null. */
async function oddSetting(repo: string, git: GitRunner): Promise<string | null> {
  for (const entry of nul(await git(repo, ['config', '--list', '-z']))) {
    const at = entry.indexOf('\n')
    const key = (at < 0 ? entry : entry.slice(0, at)).toLowerCase()
    const value = at < 0 ? 'true' : entry.slice(at + 1).toLowerCase()
    const on = !['false', 'no', 'off', '0', ''].includes(value)
    if (key === 'core.sparsecheckout' && on) return 'a sparse checkout already'
    // Its missing objects are on a server: no reading here may fetch them.
    if (key === 'extensions.partialclone' || (/^remote\..*\.promisor$/.test(key) && on)) return 'a partial clone'
    if (key === 'core.worktree' || (key === 'core.bare' && on)) return 'its files are elsewhere'
    if (key === 'core.autocrlf' && on) return 'line ends are rewritten'
  }
  return null
}

/**
 * The commit of the main line of each repository outside the task root this clone borrows from, also
 * through a clone beside it: what stays when every task directory is gone. Null when one cannot be read.
 */
async function lastingLenders(gitDir: string, root: string, git: GitRunner): Promise<string[] | null> {
  const heads: string[] = []
  const seen = new Set<string>()
  const walk = async (objects: string): Promise<boolean> => {
    let text: string
    try { text = await fsp.readFile(path.join(objects, 'info', 'alternates'), 'utf8') } catch (err) { return (err as NodeJS.ErrnoException).code === 'ENOENT' }
    for (const line of text.split('\n')) {
      if (!line || line.startsWith('#')) continue
      const lent = await real(path.resolve(objects, line))
      if (seen.has(lent)) continue
      seen.add(lent)
      if (!(await exists(lent))) return false
      if (within(lent, root)) { if (!(await walk(lent))) return false; continue }
      const owner = path.dirname(lent)
      const branch = (await git(owner, ['--git-dir', owner, 'symbolic-ref', '-q', 'HEAD'])).trim()
      if (!branch.startsWith('refs/heads/')) return false
      heads.push((await git(owner, ['--git-dir', owner, 'rev-parse', '--verify', '-q', `${branch}^{commit}`])).trim())
    }
    return true
  }
  try { return await walk(path.join(gitDir, 'objects')) ? heads : null } catch { return null }
}

/**
 * What HEAD and the index need beyond `lenders`, in a pack of the clone's own: the objects of the
 * commits only it has, and the staged blobs. False: it cannot stand on its own. (Named one by one:
 * `pack-objects --indexed-objects` packs the whole index, whatever the lenders hold.)
 */
async function ownItsObjects(repo: string, gitDir: string, lenders: string[], git: GitRunner): Promise<boolean> {
  const own = (await git(repo, ['rev-list', '--objects', '--no-object-names', 'HEAD', '--not', ...lenders])).split('\n').filter(Boolean)
  // `:<mode> <mode> <blob in HEAD> <blob in the index> <letter>`, then the path.
  const staged = nul(await git(repo, [...QUIET, 'diff-index', '--cached', '--no-renames', '--raw', '--no-abbrev', '-z', 'HEAD']))
    .flatMap((e) => /^:\d{6} 100\d{3} [0-9a-f]+ ([0-9a-f]+) /.exec(e)?.[1] ?? []).filter((id) => !/^0+$/.test(id))
  const ids = [...new Set([...own, ...staged])]
  if (ids.length === 0) return true
  const base = path.join(gitDir, 'objects', 'pack', 'pack')
  const hash = (await git(repo, ['pack-objects', '-q', base], ids.map((id) => `${id}\n`).join(''))).trim()
  const size = await fsp.stat(`${base}-${hash}.pack`).then((s) => s.size)
  if (size <= MAX_OWN_PACK_BYTES) return true
  for (const ext of ['idx', 'rev', 'pack']) await fsp.unlink(`${base}-${hash}.${ext}`).catch(() => { /* not written */ })
  return false
}

interface Held { rel: string; st: fs.BigIntStats }

/** The tracked files that lie on the disk exactly as their blob, each blob there. A string: why the checkout stays whole. */
async function filesGitHolds(repo: string, git: GitRunner, stopped: () => boolean): Promise<Held[] | string> {
  const entries = nul(await git(repo, [...QUIET, 'ls-files', '-s', '-v', '-z']))
  const blobOf = new Map<string, string>()
  for (const e of entries) {
    const m = /^(\S) (\d{6}) ([0-9a-f]+) (\d)\t([\s\S]+)$/.exec(e)
    if (!m) return 'its index does not read'
    const [, tag, mode, blob, stage, rel] = m as unknown as string[]
    if (stage !== '0') return 'an unfinished merge'
    // Lower case: git was told to look away from it, so it cannot say what changed.
    if (tag !== 'H') return 'files git does not look at'
    // A line end in a name would be two names to hash-object.
    if (mode!.startsWith('100') && !/[\n\r"\\]/.test(rel!)) blobOf.set(rel!, blob!)
  }
  for (const rel of nul(await git(repo, [...QUIET, 'diff-files', '--name-only', '-z']))) blobOf.delete(rel)
  const attrs = nul(await git(repo, ['check-attr', '-z', '--stdin', ...REWRITING_ATTRS], [...blobOf.keys()].map((r) => `${r}\0`).join('')))
  for (let i = 0; i + 2 < attrs.length; i += 3) if (attrs[i + 2] !== 'unspecified' && attrs[i + 2] !== 'unset') blobOf.delete(attrs[i]!)
  const blobs = [...new Set(blobOf.values())]
  const found = (await git(repo, ['cat-file', '--batch-check=%(objecttype)'], blobs.map((b) => `${b}\n`).join(''))).split('\n')
  if (!blobs.every((_, i) => found[i] === 'blob')) return 'objects are missing'

  const held: Held[] = []
  const rels = [...blobOf.keys()]
  for (let i = 0; i < rels.length; i += HASH_BATCH) {
    if (stopped()) return 'stopped'
    const batch: Held[] = []
    const part = rels.slice(i, i + HASH_BATCH)
    for (let j = 0; j < part.length; j += LSTAT_BATCH) {
      const some = part.slice(j, j + LSTAT_BATCH)
      const sts = await Promise.all(some.map((rel) => lstat(path.join(repo, rel))))
      some.forEach((rel, k) => { const st = sts[k]; if (st?.isFile() && st.nlink === 1n && st.size <= BigInt(MAX_FILE_BYTES)) batch.push({ rel, st }) })
    }
    if (batch.length === 0) continue
    const ids = (await git(repo, ['hash-object', '--no-filters', '--stdin-paths'], batch.map((h) => `${h.rel}\n`).join(''))).split('\n')
    batch.forEach((h, k) => { if (ids[k] === blobOf.get(h.rel)) held.push(h) })
  }
  return held
}

const statusOf = (repo: string, git: GitRunner): Promise<string> => git(repo, [...QUIET, 'status', '--porcelain', '-z', '--untracked-files=normal'])

/** The times the sweeps read as a use (repoTouchedAt): each put back when this work made it newer. */
async function timesOf(dirs: string[]): Promise<() => Promise<void>> {
  const was = new Map<string, fs.Stats>()
  let newest = 0
  for (const d of dirs) for (const p of [d, ...(await fsp.readdir(d)).map((n) => path.join(d, n))]) {
    const st = await fsp.lstat(p).catch(() => null)
    if (st) { was.set(p, st); newest = Math.max(newest, st.mtimeMs) }
  }
  return async () => {
    for (const d of [...dirs].reverse()) for (const p of [...(await fsp.readdir(d).catch(() => [] as string[])).map((n) => path.join(d, n)), d]) {
      const st = await fsp.lstat(p).catch(() => null)
      if (!st || st.isSymbolicLink()) continue
      const old = was.get(p)
      if (old ? old.mtimeMs !== st.mtimeMs : st.mtimeMs > newest) await fsp.utimes(p, old?.atime ?? new Date(newest), old?.mtime ?? new Date(newest)).catch(() => { /* reads as used: waits longer */ })
    }
  }
}

/**
 * Park one checkout. `git` reads (a sweep's stop ends it), `writeGit` writes (the stop does not: a
 * begun change is finished). `unused` is asked right before the first write.
 */
export async function parkCheckout(repoDir: string, ctx: {
  git: GitRunner; writeGit: GitRunner; root: string; dryRun?: boolean
  stopped?: () => boolean
  unused: () => boolean | Promise<boolean>
}): Promise<ParkResult> {
  const { git, writeGit } = ctx
  try {
    const repo = await real(repoDir)
    const gitDir = path.join(repo, '.git')
    // A linked worktree's settings belong to a repository elsewhere, maybe the user's own.
    if (!(await fsp.lstat(gitDir)).isDirectory()) return stays('a linked worktree')
    if (!(await gitVersionOk(repo, git))) return stays('git is older than 2.37')
    const odd = await oddSetting(repo, git)
    if (odd) return stays(odd)
    if (await operationInProgress(repo, git)) return stays('an operation in progress')
    const held = await filesGitHolds(repo, git, ctx.stopped ?? (() => false))
    if (typeof held === 'string') return stays(held)
    const bytes = held.reduce((n, h) => n + Number(h.st.blocks) * 512, 0)
    if (bytes < PARK_MIN_BYTES) return stays('little to give back')
    const lenders = await lastingLenders(gitDir, await real(ctx.root), git)
    if (!lenders) return stays('what it borrows from cannot be read')
    if (!(await ctx.unused())) return stays('in use')
    if (ctx.dryRun) return { parked: true, files: held.length, bytes }

    const before = await statusOf(repo, git)
    const putTimesBack = await timesOf([repo, gitDir])
    try {
      if (await exists(path.join(gitDir, 'objects', 'info', 'alternates')) && !(lenders.length > 0 && await ownItsObjects(repo, gitDir, lenders, writeGit))) return stays('it cannot keep what it borrows')
      await fsp.mkdir(path.join(gitDir, 'info'), { recursive: true })
      const exclude = path.join(gitDir, 'info', 'exclude')
      const excluded = await fsp.readFile(exclude, 'utf8').catch(() => '')
      if (!excluded.split('\n').includes(`/${PARKED_NOTE}`)) await fsp.writeFile(exclude, `${excluded}${excluded && !excluded.endsWith('\n') ? '\n' : ''}/${PARKED_NOTE}\n`)
      await fsp.writeFile(path.join(repo, PARKED_NOTE), NOTE_TEXT)
      await fsp.writeFile(path.join(gitDir, 'info', 'sparse-checkout'), `${NO_PATH}\n`)
      await writeGit(repo, ['config', 'extensions.worktreeConfig', 'true'])
      await writeGit(repo, ['config', '--worktree', 'core.sparseCheckout', 'true'])
      await writeGit(repo, ['config', '--worktree', 'core.sparseCheckoutCone', 'false'])
      await writeGit(repo, [...QUIET, 'update-index', '-z', '--skip-worktree', '--stdin'], held.map((h) => `${h.rel}\0`).join(''))
      const gone = await removeHeld(repo, held)
      if (await statusOf(repo, writeGit) !== before) {
        await unpark(repo, writeGit)
        return stays('git saw a difference, so the files are back')
      }
      return { parked: true, ...gone }
    } finally { await putTimesBack() }
  } catch (err) {
    return stays(`could not check (${((err as Error).message || '').split('\n')[0]!.slice(0, 120)})`)
  }
}

/** The files, each still exactly the one that was hashed, then the folders they leave empty. */
async function removeHeld(repo: string, held: Held[]): Promise<{ files: number; bytes: number }> {
  let files = 0
  let bytes = 0
  const dirs = new Set<string>()
  for (let i = 0; i < held.length; i += LSTAT_BATCH) {
    await Promise.all(held.slice(i, i + LSTAT_BATCH).map(async ({ rel, st }) => {
      const p = path.join(repo, rel)
      const now = await lstat(p)
      // Written since it was hashed: it stays, and git reads it as the present file it is.
      if (!now || !same(now, st)) return
      await fsp.unlink(p)
      files++
      bytes += Number(st.blocks) * 512
      for (let d = path.dirname(rel); d !== '.'; d = path.dirname(d)) dirs.add(d)
    }))
  }
  // The deepest first; one that still holds something refuses.
  for (const d of [...dirs].sort((a, b) => b.length - a.length)) await fsp.rmdir(path.join(repo, d)).catch(() => { /* not empty */ })
  return { files, bytes }
}

/** The files back, as the note says. */
async function unpark(repo: string, git: GitRunner): Promise<void> {
  await git(repo, [...QUIET, 'sparse-checkout', 'disable'])
  await fsp.unlink(path.join(repo, PARKED_NOTE)).catch(() => { /* not there */ })
}
