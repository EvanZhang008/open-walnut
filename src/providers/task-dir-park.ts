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
 * A clone that borrows its objects (`clone --shared`) survived any change of its lender by its files
 * alone: a branch deleted there, a reset, a cleanup, the folder gone. So before they go, every object
 * its HEAD and its index need is packed into the clone itself, except what the lender got from a remote
 * on the network, which is there whatever becomes of this machine's copies. (2027-01-01, a large
 * repository: 0 to 45 MB for a clone of 360 MB.)
 *
 * The order survives a crash at any point: the sparse settings, then the index, then the files. A
 * file still there while the index calls it absent is simply there for git 2.37 and newer, the oldest
 * one this runs with. An error before the index is written takes the settings back.
 *
 * Bundled into the binary daemon and the task-dir-core.cjs sidecar (both version hash lists).
 */
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import type { GitRunner } from './task-dir-inspect.js'
import { operationInProgress } from './task-dir-inspect.js'
import { LSTAT_BATCH, exists, real } from './task-dir-paths.js'

/** The note a parked checkout carries, listed in its own .git/info/exclude so git does not report it. */
export const PARKED_NOTE = 'WALNUT-PARKED.txt'
const NOTE_TEXT = `Walnut put this checkout's files away: nobody had used it for a while.
Nothing is lost. Its commits, branches, stashes, changed files and untracked files are all here.

Bring the files back, in this folder:

    git sparse-checkout disable && rm ${PARKED_NOTE}

Do that before you work here: until then git refuses to add a file, and a
worktree made from this checkout is empty too.

If the repository this was cloned from is gone and git names a missing object:
git fetch <its address on the network>, then the line above.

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
/** The most of what it gives back that a borrowing clone may take for a pack of its own. */
const OWN_PACK_SHARE = 0.5
/** Attributes that make git write other bytes than the blob holds. */
const REWRITING_ATTRS = ['filter', 'eol', 'working-tree-encoding', 'ident']
/** Never start a file watcher for a checkout nobody uses. */
const QUIET = ['-c', 'core.fsmonitor=false']

export interface ParkResult { parked: boolean; files: number; bytes: number; /** Why it stays as it is. */ why?: string; /** It stays for the moment only: in use, or the sweep was stopped. */ later?: true }
const stays = (why: string, later?: true): ParkResult => ({ parked: false, files: 0, bytes: 0, why, ...(later ? { later } : {}) })

/** Whether `ls-files -v` names a file as away (skip-worktree). While the sparse settings stand, git leaves out one that is there all the same. */
const marksFilesAway = (out: string): boolean => /(^|\0)[Ss] /.test(out)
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
    // git sees no change of such a file's mode, so it could not write it back.
    if (key === 'core.filemode' && !on) return 'file modes are not watched'
  }
  return null
}

/**
 * The git directories this clone borrows from, also through another clone, or null when one cannot be read.
 */
async function lendersOf(gitDir: string): Promise<string[] | null> {
  const found: string[] = []
  const walk = async (objects: string): Promise<boolean> => {
    let text: string
    try { text = await fsp.readFile(path.join(objects, 'info', 'alternates'), 'utf8') } catch (err) { return (err as NodeJS.ErrnoException).code === 'ENOENT' }
    for (const line of text.split('\n')) {
      if (!line || line.startsWith('#')) continue
      const lent = await real(path.resolve(objects, line))
      if (found.includes(path.dirname(lent))) continue
      if (!(await exists(lent))) return false
      found.push(path.dirname(lent))
      if (!(await walk(lent))) return false
    }
    return true
  }
  return await walk(path.join(gitDir, 'objects')) ? found : null
}

/** `scheme://host/...` or `host:path`; never file://, a path, or a drive letter. */
const NETWORK_URL = /^(?!file:)[a-z][a-z0-9+.-]*:\/\/|^[^/\\:]{2,}:(?!\/\/)/i
/** The branches code lands on, directly under a remote's name: `origin/ann/main` is somebody's own, and may be deleted there. */
const MAIN_LINES = ['main', 'master', 'mainline', 'trunk', 'develop']

/** Every blob and tree at the tips of a lender's main lines on the network: these exist whatever happens on this machine. */
async function heldOnNetwork(lender: string, git: GitRunner): Promise<string[]> {
  const ask = (...args: string[]) => git(lender, ['--git-dir', lender, ...args])
  const out: string[] = []
  for (const name of (await ask('remote')).split('\n').filter(Boolean)) {
    if (!NETWORK_URL.test((await ask('remote', 'get-url', name).catch(() => '')).trim())) continue
    const lines = new Set(MAIN_LINES.map((l) => `refs/remotes/${name}/${l}`))
    for (const ref of (await ask('for-each-ref', '--format=%(refname)', `refs/remotes/${name}`)).split('\n')) {
      if (lines.has(ref)) out.push(...await treeObjects(lender, ref, (repo, args) => git(repo, ['--git-dir', lender, ...args])))
    }
  }
  return out
}
/** The blobs and trees of a commit, submodules left out. */
const treeObjects = async (repo: string, commit: string, git: GitRunner): Promise<string[]> =>
  nul(await git(repo, ['ls-tree', '-r', '-t', '-z', '--full-tree', commit])).flatMap((l) => /^\d{6} (?:blob|tree) ([0-9a-f]+)\t/.exec(l)?.[1] ?? [])

/** The disk-write ledger of the server this runs in (daemon-runtime-types.ts noteDiskWrite). */
type NoteWrite = (file: string, bytes: number) => void

async function writeNoted(file: string, text: string, noteWrite?: NoteWrite): Promise<void> {
  await fsp.writeFile(file, text)
  noteWrite?.(file, Buffer.byteLength(text))
}

/** Room on the disk for a pack of at most `needBytes`, held until released. */
export type RoomToPack = (ask: { gitDir: string; needBytes: number; label: string }) => Promise<{ ok: true; release: () => Promise<void> } | { ok: false; reason: string }>

/** A write this small a share of the free space needs no other floor (git-repack-room.ts SMALL_SHARE). */
const SMALL_SHARE = 0.05
/** For a program of its own, which has no ledger of the machine's other writers: a small share of what is free, or nothing. */
const roomByFreeSpace: RoomToPack = async ({ gitDir, needBytes }) => {
  const st = await fsp.statfs(gitDir).catch(() => null)
  return !st || needBytes <= Number(st.bavail) * Number(st.bsize) * SMALL_SHARE
    ? { ok: true, release: async () => { /* nothing held */ } }
    : { ok: false, reason: 'the disk has little free space' }
}

/**
 * What HEAD and the index need that no network remote of a lender holds, in a pack of the clone's own
 * of at most `maxBytes`. Null: it stands on its own. Else why it stays whole, `later`: asked again.
 */
async function ownItsObjects(repo: string, gitDir: string, lenders: string[], maxBytes: number, git: GitRunner, roomToPack: RoomToPack, noteWrite?: NoteWrite): Promise<{ why: string; later?: true } | null> {
  const need = new Set(nul(await git(repo, [...QUIET, 'ls-files', '-s', '-z'])).flatMap((e) => /^1[02]\d{4} ([0-9a-f]+) /.exec(e)?.[1] ?? []))
  need.add((await git(repo, ['rev-parse', '--verify', 'HEAD^{commit}'])).trim())
  need.add((await git(repo, ['rev-parse', '--verify', 'HEAD^{tree}'])).trim())
  for (const id of await treeObjects(repo, 'HEAD', git)) need.add(id)
  for (const lender of lenders) for (const id of await heldOnNetwork(lender, git)) need.delete(id)
  if (need.size === 0) return null
  const base = path.join(gitDir, 'objects', 'pack', 'pack')
  const ids = [...need].map((id) => `${id}\n`).join('')
  // Their sizes unpacked: the most a pack of them comes to, whatever git makes of the lender's deltas.
  const needBytes = (await git(repo, ['cat-file', '--batch-check=%(objectsize)'], ids)).trim().split('\n').reduce((n, size) => n + Number(size), 0)
  if (!Number.isFinite(needBytes)) return { why: 'objects are missing' }
  const room = await roomToPack({ gitDir, needBytes, label: `parking ${path.basename(repo)}` })
  if (!room.ok) return { why: `no room for what it borrows (${room.reason})`, later: true }
  let hash = ''
  try { hash = (await git(repo, ['pack-objects', '-q', base], ids)).trim() } finally { await room.release() }
  if ((await fsp.stat(`${base}-${hash}.pack`)).size <= maxBytes) {
    // A later `git gc` here leaves out what the lender holds that day, and with it this pack, unless it is marked to stay.
    await writeNoted(`${base}-${hash}.keep`, 'Walnut: what this parked checkout needs, whatever becomes of the repository it borrows from\n', noteWrite)
    return null
  }
  for (const ext of ['idx', 'rev', 'pack']) await fsp.unlink(`${base}-${hash}.${ext}`).catch(() => { /* not written */ })
  return { why: 'it cannot keep what it borrows' }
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
  // What says a `target` beside it is Cargo's build output (task-dir-builds.ts) stays while that is there.
  for (const rel of blobOf.keys()) if (/(^|\/)Cargo\.(toml|lock)$/.test(rel) && await exists(path.join(repo, path.dirname(rel), 'target'))) blobOf.delete(rel)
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

/** The times the sweeps read as a use (repoTouchedAt), put back where this work made them newer: of folders, the note and git's own files, never of a file somebody may have written meanwhile. */
async function timesOf(repo: string, gitDir: string): Promise<() => Promise<void>> {
  const look = async (): Promise<Map<string, fs.Stats>> => {
    const out = new Map<string, fs.Stats>()
    for (const d of [repo, gitDir]) for (const p of [...(await fsp.readdir(d).catch(() => [] as string[])).map((n) => path.join(d, n)), d]) {
      const st = await fsp.lstat(p).catch(() => null)
      if (st) out.set(p, st)
    }
    return out
  }
  const was = await look()
  const newest = [...was.values()].reduce((a, b) => (b.mtimeMs > a.mtimeMs ? b : a))
  return async () => {
    for (const [p, st] of await look()) {
      if (path.dirname(p) === repo && !st.isDirectory() && path.basename(p) !== PARKED_NOTE) continue
      const old = was.get(p) ?? newest
      if (!st.isSymbolicLink() && st.mtimeMs > old.mtimeMs) await fsp.utimes(p, old.atime, old.mtime).catch(() => { /* reads as used: waits longer */ })
    }
  }
}

/**
 * Park one checkout. `git` reads (a sweep's stop ends it), `writeGit` writes (the stop does not: a
 * begun change is finished). `unused` is asked right before the first write.
 */
export async function parkCheckout(repoDir: string, ctx: {
  git: GitRunner; writeGit: GitRunner; dryRun?: boolean
  stopped?: () => boolean
  unused: () => boolean | Promise<boolean>
  noteWrite?: NoteWrite
  /** Default: judged by the free space alone. */
  roomToPack?: RoomToPack
}): Promise<ParkResult> {
  const { git, writeGit } = ctx
  try {
    const repo = await real(repoDir)
    const gitDir = path.join(repo, '.git')
    // A linked worktree's settings belong to a repository elsewhere, maybe the user's own.
    if (!(await fsp.lstat(gitDir)).isDirectory()) return stays('a linked worktree')
    if (!(await gitVersionOk(repo, git))) return stays('git is older than 2.37')
    // Settings of ours and no file away: an ended run stopped before the files went.
    if ((await fsp.readFile(path.join(gitDir, 'info', 'sparse-checkout'), 'utf8').catch(() => '')).trim() === NO_PATH && !ctx.dryRun
      && !marksFilesAway(await git(repo, [...QUIET, 'ls-files', '-v', '-z']))) await (await writeSettings(repo, gitDir, writeGit, ctx.noteWrite))()
    const odd = await oddSetting(repo, git)
    if (odd) return stays(odd)
    if (await operationInProgress(repo, git)) return stays('an operation in progress')
    const index = await lstat(path.join(gitDir, 'index'))
    const held = await filesGitHolds(repo, git, ctx.stopped ?? (() => false))
    if (typeof held === 'string') return stays(held, held === 'stopped' ? true : undefined)
    const bytes = held.reduce((n, h) => n + Number(h.st.blocks) * 512, 0)
    if (bytes < PARK_MIN_BYTES) return stays('little to give back')
    const lenders = await lendersOf(gitDir)
    if (!lenders) return stays('what it borrows from cannot be read')
    if (!(await ctx.unused())) return stays('in use', true)
    if (ctx.dryRun) return { parked: true, files: held.length, bytes }

    const before = await statusOf(repo, git)
    const putTimesBack = await timesOf(repo, gitDir)
    try {
      const lacks = lenders.length > 0 ? await ownItsObjects(repo, gitDir, lenders, bytes * OWN_PACK_SHARE, git, ctx.roomToPack ?? roomByFreeSpace, ctx.noteWrite) : null
      if (lacks) return stays(lacks.why, lacks.later)
      const takeBack = await writeSettings(repo, gitDir, writeGit, ctx.noteWrite)
      try {
        // A git command of a session since the files were read: another branch may be checked out now.
        const now = await lstat(path.join(gitDir, 'index'))
        if (!index || !now || !same(index, now)) { await takeBack(); return stays('in use', true) }
        await writeGit(repo, [...QUIET, 'update-index', '-z', '--skip-worktree', '--stdin'], held.map((h) => `${h.rel}\0`).join(''))
      } catch (err) { await takeBack(); throw err }
      const gone = await removeHeld(repo, held)
      if (await statusOf(repo, writeGit).catch(() => null) !== before) {
        // The files come back, or it stays parked with all it needs: both lose nothing.
        try { await unpark(repo, writeGit) } catch { return { parked: true, ...gone } }
        return stays('git saw a difference, so the files are back', true)
      }
      return { parked: true, ...gone }
    } finally { await putTimesBack() }
  } catch (err) {
    return stays(`could not check (${((err as Error).message || '').split('\n')[0]!.slice(0, 120)})`, true)
  }
}

/** The note and git's own sparse settings, before the index says which files are away. Returns what takes them back. */
async function writeSettings(repo: string, gitDir: string, git: GitRunner, noteWrite?: NoteWrite): Promise<() => Promise<void>> {
  const info = path.join(gitDir, 'info')
  // The index first: with the settings gone and a file still marked as away, git would never show a
  // change of it, and the removal rule would take the checkout for clean. git ends both together. When
  // it cannot now, the settings stay, and the pattern file says whose they are: the next round ends this.
  const takeBack = async (): Promise<void> => {
    try {
      if (marksFilesAway(await git(repo, ['-c', 'core.sparseCheckout=false', ...QUIET, 'ls-files', '-v', '-z']))) await git(repo, [...QUIET, 'sparse-checkout', 'disable'])
      else for (const key of ['core.sparseCheckout', 'core.sparseCheckoutCone']) {
        // 5: it is not set.
        await git(repo, ['config', '--worktree', '--unset', key]).catch((err: { code?: unknown }) => { if (err.code !== 5) throw err })
      }
    } catch { return }
    for (const p of [path.join(repo, PARKED_NOTE), path.join(info, 'sparse-checkout')]) await fsp.unlink(p).catch(() => { /* not written */ })
  }
  try {
    await fsp.mkdir(info, { recursive: true })
    const exclude = path.join(info, 'exclude')
    const excluded = await fsp.readFile(exclude, 'utf8').catch(() => '')
    if (!excluded.split('\n').includes(`/${PARKED_NOTE}`)) await writeNoted(exclude, `${excluded}${excluded && !excluded.endsWith('\n') ? '\n' : ''}/${PARKED_NOTE}\n`, noteWrite)
    await writeNoted(path.join(repo, PARKED_NOTE), NOTE_TEXT, noteWrite)
    await writeNoted(path.join(info, 'sparse-checkout'), `${NO_PATH}\n`, noteWrite)
    await git(repo, ['config', 'extensions.worktreeConfig', 'true'])
    await git(repo, ['config', '--worktree', 'core.sparseCheckoutCone', 'false'])
    await git(repo, ['config', '--worktree', 'core.sparseCheckout', 'true'])
  } catch (err) { await takeBack(); throw err }
  return takeBack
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
      // One that cannot go stays and is simply there.
      try { await fsp.unlink(p) } catch { return }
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
