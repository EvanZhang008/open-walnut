/**
 * `walnut share-checkout <dir>`: the program of checkout-share.ts, which says when it runs. It is
 * always its own process, started by git's hook or by workspace-core, never on a server's loop.
 *
 * It must cost a git command next to nothing: comparing and swapping 21,600 files one by one took 22 s
 * on a busy Mac. So it asks git instead of reading files, and clones whole directories (macOS clones
 * one with a single call: 20,600 files in half a second at load 151):
 *  - a file is the same in both checkouts when both indexes name the same blob, git finds both
 *    unchanged (`diff-files`), and both are written under the same attributes and filters. A file git
 *    was told not to look at (assume-unchanged, skip-worktree) or runs through a filter is left alone;
 *  - a directory where nearly all files are the same is cloned and swapped whole. In the clone the few
 *    that differ are replaced by the new checkout's own files, and what only the source has is removed;
 *    elsewhere the same files go one by one;
 *  - the clone is made under a private name, and a file in it counts only if the source's file still has
 *    the times it had before git checked it;
 *  - what was swapped out is looked at again before it goes: a file written meanwhile, or a new one,
 *    is put back (and when that fails, nothing is deleted). The rest is deleted after the git command returned;
 *  - git's index gets the new files' times and inode numbers (the documented index format), as git's
 *    own refresh would read every file again: 11 s, on whichever git command came next.
 */
import { execFile, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs, { type BigIntStats } from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { isMacGuarded } from '../core/hosts/mac-places.js'
import { GIT_REPO_REDIRECT_VARS } from '../lib/git-env.js'
import { CHECKOUT_SHARE_KEYWORD, CHECKOUT_SHARE_RECORD } from './checkout-share.js'

const TMP_DIR = 'walnut-share-tmp'
/** No new piece is started after this: a git command waits on it. */
const BUDGET_MS = 8_000
const MAX_SOURCES = 3
/** Another source is asked only while more than this part of the checkout is still its own. */
const WORTH = 0.05
/** A directory is cloned whole when at least this part of its files is the same. */
const MOSTLY = 0.75

export interface CheckoutShareResult {
  /** shared: at least one file; none: nothing to share; unsupported: this disk cannot clone. */
  outcome: 'shared' | 'none' | 'no-source' | 'unsupported' | 'already'
  files: number
  bytes: number
  /** Tracked bytes in the checkout. */
  total: number
  /** The time ran out with files left. */
  late?: boolean
  /** A swapped-out file could not be put back, so TMP_DIR stays for a person to look at. */
  kept?: boolean
  /** git's index knows the shared files (false: the next git command reads them again). */
  indexed?: boolean
  ms: number
  sources: string[]
}

export interface CheckoutShareDeps {
  /** Make `to` a copy-on-write clone of the file `from`, or throw: never a copy. */
  cloneFile?: (from: string, to: string) => void
  /** The same for a whole directory; null: this system cannot, so it goes file by file. */
  cloneDir?: ((from: string, to: string) => void) | null
  /** Two directories trade places. */
  exchange?: (a: string, b: string) => void
  /** Delete the swapped-out files, after this returned. */
  tidy?: (tmpDir: string, top: string, indexed: boolean) => void
  now?: () => number
  budgetMs?: number
}

const coded = (code: string, what: string): Error => Object.assign(new Error(`${what}: ${code}`), { code })

const cloneFileForced = (from: string, to: string): void => {
  fs.copyFileSync(from, to, fs.constants.COPYFILE_FICLONE_FORCE | fs.constants.COPYFILE_EXCL)
}

/** bun's own require: only the bun-built program has bun:ffi. */
declare const require: (id: string) => unknown

type TwoPaths = (a: string, b: string) => void

/** clonefile(2), which clones a directory in one call, and renamex_np(2), which swaps two. No runtime API reaches them, so libc through bun:ffi (as socket-peer-pid.ts). */
function macCalls(): { cloneDir: TwoPaths; exchange: TwoPaths } | null {
  if (process.platform !== 'darwin') return null
  try {
    const ffi = require('bun:ffi') as {
      dlopen(lib: string, defs: Record<string, { args: string[]; returns: string }>): { symbols: Record<string, (...a: unknown[]) => number> }
    }
    const def = { args: ['ptr', 'ptr', 'u32'], returns: 'i32' }
    const { symbols } = ffi.dlopen('/usr/lib/libSystem.B.dylib', { clonefile: def, renamex_np: def })
    const text = (s: string): Buffer => Buffer.from(s + '\0')
    const call = (name: string, flags: number): TwoPaths => (a, b) => { if (symbols[name]!(text(a), text(b), flags) !== 0) throw coded('EMACCALL', name) }
    const RENAME_SWAP = 2
    return { cloneDir: call('clonefile', 0), exchange: call('renamex_np', RENAME_SWAP) }
  } catch { return null }
}

/** Two files, where macOS's own call is not there (Linux disks that clone files): `b` is never missing. */
function exchangeFiles(a: string, b: string): void {
  const aside = `${a}-aside`
  fs.linkSync(b, aside)
  fs.renameSync(a, b)
  fs.renameSync(aside, a)
}

/** Two directories, where macOS's own call is not there (a test on another system). */
function exchangeByRenames(a: string, b: string): void {
  const aside = `${a}-aside`
  fs.renameSync(b, aside)
  try { fs.renameSync(a, b) } catch (err) { fs.renameSync(aside, b); throw err }
  fs.renameSync(aside, a)
}

/** git asked about one checkout: no redirect, no hook of ours, no write to an index. */
function gitEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, LC_ALL: 'C', GIT_TERMINAL_PROMPT: '0', WALNUT_CHECKOUT_SHARE: '0' }
  for (const k of GIT_REPO_REDIRECT_VARS) delete env[k]
  return env
}

function gitOut(cwd: string, args: string[], input?: string): Promise<string | null> {
  return new Promise((resolve) => {
    const child = execFile('git', args, { cwd, env: gitEnv(), encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, timeout: 60_000 }, (err, out) => resolve(err ? null : out))
    if (input !== undefined) { child.stdin?.on('error', () => {}); child.stdin?.end(input) }
  })
}

/** Where a source really is, or null: gone, or in a place whose first touch would put a macOS consent dialog on the screen. */
const realOf = async (p: string): Promise<string | null> => (isMacGuarded(p, os.homedir()) ? null : fsp.realpath(p).catch(() => null))

/** The working trees of one repository: `git worktree list`, the main one first. */
async function treesOf(repo: string): Promise<Array<{ top: string; head: string; main: boolean }>> {
  const out: Array<{ top: string; head: string; main: boolean }> = []
  for (const [i, block] of ((await gitOut(repo, ['worktree', 'list', '--porcelain'])) ?? '').split('\n\n').entries()) {
    const top = /^worktree (.+)$/m.exec(block)?.[1]
    if (!top || /^(bare|prunable.*)$/m.test(block)) continue
    out.push({ top, head: /^HEAD ([0-9a-f]+)$/m.exec(block)?.[1] ?? '', main: i === 0 })
  }
  return out
}

/**
 * The checkouts this one most likely repeats: its repository's other worktrees, and those of the
 * local repository it was cloned from (its alternates, or an origin that is a path), on the same disk. A tree at the
 * same commit first, then a repository's main tree, then the rest.
 */
export async function shareSources(top: string, disk = fs.statSync(top).dev): Promise<string[]> {
  const [common, head, origin] = (await Promise.all([
    gitOut(top, ['rev-parse', '--path-format=absolute', '--git-common-dir']),
    gitOut(top, ['rev-parse', '-q', '--verify', 'HEAD']),
    gitOut(top, ['config', '--get', 'remote.origin.url']),
  ])).map((o) => o?.trim())
  if (!common) return []
  const repos = new Set([common])
  try {
    for (const l of fs.readFileSync(path.join(common, 'objects', 'info', 'alternates'), 'utf8').split('\n')) {
      if (l && !l.startsWith('#')) repos.add(path.dirname(path.resolve(common, 'objects', l)))
    }
  } catch { /* not a --shared clone */ }
  const from = origin?.replace(/^file:\/\//, '')
  if (from && path.isAbsolute(from) && !repos.has(path.join(from, '.git'))) repos.add(from)
  const self = await realOf(top)
  const found = new Map<string, number>()
  const trees = await Promise.all([...repos].filter((repo) => !isMacGuarded(repo, os.homedir())).map(treesOf))
  for (const t of trees.flat()) {
    const at = await realOf(t.top)
    if (!at || at === self || found.has(at) || (await fsp.stat(at)).dev !== disk) continue
    found.set(at, (head && t.head === head ? 0 : 2) + (t.main ? 0 : 1))
  }
  return [...found].sort((a, b) => a[1] - b[1]).slice(0, MAX_SOURCES).map(([p]) => p)
}

interface Side {
  top: string
  /** Tracked files: `<mode> <blob>`, unmerged paths left out. */
  files: Map<string, string>
  /** Times and sizes, read BEFORE git was asked what changed. */
  st: Map<string, BigIntStats>
  /** What is not simply a tracked file as git wrote it: changed, untracked (a directory ends with /). */
  odd: string[]
  /** Tracked files git was told to look away from: it cannot say whether they changed. */
  unseen: string[]
  /** Tracked files written through a filter, which can call other bytes the same file. */
  filtered: string[]
  /** What decides how a blob is written out: the attribute files, the filters and line-end settings. */
  writing: string
}

const lstat = (p: string): BigIntStats | null => { try { return fs.lstatSync(p, { bigint: true }) } catch { return null } }
const list = (z: string | null): string[] => (z ?? '').split('\0').filter(Boolean)

/** Many at once: the first look at a file just made costs the disk most, 1.5 s for 21,000 of them in turn. */
async function statAll(rels: Iterable<string>, at: (rel: string) => string): Promise<Map<string, BigIntStats>> {
  const out = new Map<string, BigIntStats>()
  await Promise.all([...rels].map(async (rel) => { const st = await fsp.lstat(at(rel), { bigint: true }).catch(() => null); if (st) out.set(rel, st) }))
  return out
}

/** One checkout as git sees it now, or null when git cannot say. */
async function survey(top: string): Promise<Side | null> {
  const staged = await gitOut(top, ['ls-files', '-s', '-v', '-z'])
  if (staged === null) return null
  const files = new Map<string, string>()
  const odd: string[] = []
  const unseen: string[] = []
  const filtered: string[] = []
  for (const line of list(staged)) {
    const tab = line.indexOf('\t')
    const [tag, mode, blob, stage] = line.slice(0, tab).split(' ')
    // A small letter: assume-unchanged. S: skip-worktree. diff-files passes over both.
    if (tag !== 'H') unseen.push(line.slice(tab + 1))
    if (stage === '0') files.set(line.slice(tab + 1), `${mode} ${blob}`)
    else odd.push(line.slice(tab + 1))
  }
  const st = await statAll(files.keys(), (rel) => path.join(top, rel))
  const [changed, untracked, config, common] = await Promise.all([
    gitOut(top, ['-c', 'core.fsmonitor=false', 'diff-files', '--name-only', '-z']),
    gitOut(top, ['ls-files', '-o', '--directory', '--no-empty-directory', '-z']),
    gitOut(top, ['config', '-z', '--get-regexp', '^(core\\.(autocrlf|eol|attributesfile|symlinks)|filter\\.)']),
    gitOut(top, ['rev-parse', '--path-format=absolute', '--git-common-dir']),
  ])
  if (changed === null || untracked === null || common === null) return null
  odd.push(...list(changed), ...list(untracked))
  let own = ''
  try { own = fs.readFileSync(path.join(common.trim(), 'info', 'attributes'), 'utf8') } catch { /* none */ }
  const attributes = [...files].filter(([f]) => path.posix.basename(f) === '.gitattributes')
  // Large file storage names a file by its hash; any other filter may turn two different files into one blob.
  if (list(config).some((c) => /^filter\.(?!lfs\.)/.test(c))) {
    const said = (await gitOut(top, ['check-attr', '-z', '--stdin', 'filter'], [...files.keys()].join('\0')))?.split('\0')
    if (!said) return null
    for (let i = 0; i + 2 < said.length; i += 3) if (!['unspecified', 'unset', 'lfs'].includes(said[i + 2]!)) filtered.push(said[i]!)
  }
  return { top, files, st, odd, unseen, filtered, writing: JSON.stringify([attributes, own, list(config).sort()]) }
}

/** The same file, not written since. A rename changes the ctime on some disks: `moved` leaves it out. */
const same = (a: BigIntStats | null | undefined, b: BigIntStats | null | undefined, moved = false): boolean =>
  !!a && !!b && a.ino === b.ino && a.size === b.size && a.mtimeNs === b.mtimeNs && (moved || a.ctimeNs === b.ctimeNs)

/** Every file below `dir`, by its path under `prefix`; an empty directory ends with /. */
function filesBelow(dir: string, prefix: string, out: string[] = []): string[] {
  const entries = fs.readdirSync(dir, { withFileTypes: true })
  if (!entries.length) out.push(`${prefix}/`)
  for (const e of entries) {
    if (e.isDirectory()) filesBelow(path.join(dir, e.name), `${prefix}/${e.name}`, out)
    else out.push(`${prefix}/${e.name}`)
  }
  return out
}

const parents = (rel: string): string[] => {
  const out: string[] = []
  for (let at = rel.replace(/\/$/, '').lastIndexOf('/'); at > 0; at = rel.lastIndexOf('/', at - 1)) out.push(rel.slice(0, at))
  return out
}

interface WholeDir { dir: string; same: string[]; own: string[] }

/** What `to` can take from `from`: the largest directories that are mostly the same, and single files elsewhere, the largest first. */
export function sharePlan(from: Side, to: Side, taken: { has(rel: string): boolean }, wholeDirs: boolean): { dirs: WholeDir[]; files: string[] } {
  const odd = new Set([...from.odd, ...to.odd, ...from.unseen, ...to.unseen, ...from.filtered, ...to.filtered])
  const good = new Set<string>()
  // A directory never cloned whole: it holds something unusual of the new checkout's, a submodule, or a
  // whole untracked directory of the source's (its node_modules).
  const never = new Set<string>()
  const tally = new Map<string, { same: number; all: number }>()
  const count = (rel: string, isSame: boolean): void => {
    for (const d of parents(rel)) {
      const t = tally.get(d) ?? { same: 0, all: 0 }
      t.all++
      if (isSame) t.same++
      tally.set(d, t)
    }
  }
  const block = (rel: string): void => { for (const d of parents(rel)) never.add(d); if (rel.endsWith('/')) never.add(rel.slice(0, -1)) }
  for (const [rel, what] of to.files) {
    const a = from.st.get(rel)
    const b = to.st.get(rel)
    const equal = from.files.get(rel) === what && !odd.has(rel) && !taken.has(rel) && !!a && !!b
      && (what.startsWith('100') ? a.isFile() && b.isFile() && a.size === b.size && b.nlink === 1n : what.startsWith('120') && a.isSymbolicLink() && b.isSymbolicLink())
    if (equal) good.add(rel)
    count(rel, equal)
    // A symlink of its own cannot be kept by a hard link: macOS links the file it points to.
    if (taken.has(rel) || what.startsWith('160') || (what.startsWith('120') && !equal)) block(rel)
  }
  for (const [rel, what] of from.files) { if (!to.files.has(rel)) count(rel, false); if (what.startsWith('160')) block(rel) }
  for (const rel of to.odd) block(rel)
  for (const rel of from.odd) if (rel.endsWith('/')) block(rel)
  const whole = (rel: string): string | undefined => (wholeDirs
    // The outermost one that will do: parents() lists the innermost first.
    ? parents(rel).filter((d) => !never.has(d) && tally.get(d)!.same >= tally.get(d)!.all * MOSTLY).pop() : undefined)
  const dirs = new Map<string, WholeDir>()
  const files: string[] = []
  for (const [rel, what] of to.files) {
    const dir = whole(rel)
    if (dir !== undefined) {
      const d = dirs.get(dir) ?? { dir, same: [], own: [] }
      dirs.set(dir, d)
      if (good.has(rel)) d.same.push(rel)
      else if (to.st.has(rel)) d.own.push(rel)
    } else if (good.has(rel) && what.startsWith('100') && to.st.get(rel)!.size > 0n) files.push(rel)
  }
  files.sort((x, y) => Number(to.st.get(y)!.size - to.st.get(x)!.size))
  return { dirs: [...dirs.values()].sort((a, b) => b.same.length - a.same.length), files }
}

/** A clone gets the mode git gave the file it replaces. Its times stay the source's: the index is told them. */
async function dress(at: string, from: BigIntStats, like: BigIntStats): Promise<void> {
  if (like.isFile() && from.mode !== like.mode) await fsp.chmod(at, Number(like.mode & 0o7777n))
}

const sizeOf = (side: Side, rels: string[]): number => rels.reduce((n, f) => n + Number(side.st.get(f)!.isFile() ? side.st.get(f)!.size : 0n), 0)

/** What git's index is to know about files that are now others, by path. */
type NewStats = Map<string, BigIntStats>

/** Swap one whole directory for a clone. The files now shared; `news` gets every file git must learn anew. */
async function shareDir(plan: WholeDir, from: Side, to: Side, tmp: string, calls: { cloneDir: TwoPaths; exchange: TwoPaths }, news: NewStats): Promise<string[]> {
  const { dir } = plan
  const place = path.join(to.top, dir)
  const inTmp = (rel: string): string => path.join(tmp, rel.slice(dir.length + 1))
  calls.cloneDir(path.join(from.top, dir), tmp)
  const here = new Set(filesBelow(tmp, dir))
  const shared = new Set<string>()
  const own = [...plan.own]
  for (const rel of plan.same) {
    if (here.has(rel) && same(lstat(path.join(from.top, rel)), from.st.get(rel))) shared.add(rel)
    else own.push(rel)
  }
  for (const rel of here) if (!shared.has(rel)) {
    if (rel.endsWith('/')) fs.rmdirSync(inTmp(rel))
    else fs.unlinkSync(inTmp(rel))
    // The directories it leaves empty go too: git keeps none.
    for (const d of parents(rel)) { if (d === dir) break; try { fs.rmdirSync(inTmp(d)) } catch { break } }
  }
  for (const rel of own) {
    if (!to.st.get(rel)!.isFile()) throw coded('ESYMLINK', rel)
    fs.mkdirSync(path.dirname(inTmp(rel)), { recursive: true })
    fs.linkSync(path.join(to.top, rel), inTmp(rel))
  }
  // All of them when the two were made under different umasks.
  await Promise.all([...shared].map((rel) => dress(inTmp(rel), from.st.get(rel)!, to.st.get(rel)!)))
  for (const d of new Set([...shared, ...own].flatMap(parents))) {
    if (d !== dir && !d.startsWith(`${dir}/`)) continue
    const [is, was] = [lstat(d === dir ? tmp : inTmp(d)), lstat(path.join(to.top, d))]
    if (is && was?.isDirectory() && is.mode !== was.mode) fs.chmodSync(d === dir ? tmp : inTmp(d), Number(was.mode & 0o7777n))
  }
  const made = await statAll(shared, inTmp)
  if (made.size !== shared.size) throw coded('ENOENT', dir)
  calls.exchange(tmp, place)
  // Nobody should have worked here yet. Whoever did keeps what they wrote.
  const linked = new Set(own)
  let mine: string[]
  try {
    mine = filesBelow(tmp, dir).filter((rel) => {
      const now = lstat(inTmp(rel))
      return linked.has(rel) ? now?.ino !== to.st.get(rel)!.ino : !same(now, to.st.get(rel))
    })
  } catch (err) {
    try { calls.exchange(tmp, place) } catch { throw new Stranded(dir) }
    throw err
  }
  for (const rel of mine) {
    try {
      if (rel.endsWith('/')) { fs.mkdirSync(path.join(to.top, rel), { recursive: true }); continue }
      fs.mkdirSync(path.dirname(path.join(to.top, rel)), { recursive: true })
      fs.renameSync(inTmp(rel), path.join(to.top, rel))
    } catch { throw new Stranded(rel) }
    shared.delete(rel)
    linked.delete(rel)
  }
  for (const rel of shared) news.set(rel, made.get(rel)!)
  const sure = new Set(own.filter((rel) => !to.odd.includes(rel) && !to.unseen.includes(rel)))
  // Its other name goes now, as that changes the file's ctime, which the index holds.
  for (const rel of linked) {
    fs.rmSync(inTmp(rel), { force: true })
    const was = to.st.get(rel)!
    const now = lstat(path.join(to.top, rel))
    if (now && now.ino === was.ino && now.size === was.size && now.mtimeNs === was.mtimeNs) {
      to.st.set(rel, now)
      if (sure.has(rel)) news.set(rel, now)
    }
  }
  return [...shared]
}

/** Someone's file is still among the swapped-out ones: nothing there may be deleted. */
class Stranded extends Error {}

async function shareFile(rel: string, from: Side, to: Side, tmp: string, cloneFile: TwoPaths, exchange: TwoPaths, news: NewStats): Promise<boolean> {
  const place = path.join(to.top, rel)
  cloneFile(path.join(from.top, rel), tmp)
  if (!same(lstat(path.join(from.top, rel)), from.st.get(rel))) return false
  await dress(tmp, from.st.get(rel)!, to.st.get(rel)!)
  const made = lstat(tmp)
  if (!made || !same(lstat(place), to.st.get(rel))) return false
  exchange(tmp, place)
  // Written in that instant: it goes back.
  if (!same(lstat(tmp), to.st.get(rel), true)) {
    try { fs.renameSync(tmp, place) } catch { throw new Stranded(rel) }
    return false
  }
  const now = lstat(place)
  if (same(now, made, true)) news.set(rel, now!)
  return true
}

/**
 * Put the shared files' new times and inode numbers into git's index, under git's own lock. Only
 * versions 2 and 3 with a SHA-1 trailer (gitformat-index); any other is left to git. The blobs and the
 * order stay as they are. The times are those the file had before anyone could reach it, so a file
 * edited since then still shows as changed.
 */
export function patchIndex(index: string, news: ReadonlyMap<string, BigIntStats>): boolean {
  const lock = `${index}.lock`
  let fd: number
  try { fd = fs.openSync(lock, 'wx', 0o644) } catch { return false }
  let moved = false
  try {
    const buf = fs.readFileSync(index)
    const body = buf.length - 20
    const sum = (): Buffer => createHash('sha1').update(buf.subarray(0, body)).digest()
    const version = buf.readUInt32BE(4)
    if (buf.toString('latin1', 0, 4) !== 'DIRC' || (version !== 2 && version !== 3) || !sum().equals(buf.subarray(body))) return false
    let at = 12
    for (let left = buf.readUInt32BE(8); left > 0; left--) {
      const name = at + 62 + (buf.readUInt16BE(at + 60) & 0x4000 ? 2 : 0)
      const end = buf.indexOf(0, name)
      const st = news.get(buf.toString('utf8', name, end))
      if (st) {
        const put = (off: number, v: bigint): void => { buf.writeUInt32BE(Number(BigInt.asUintN(32, v)), at + off) }
        put(0, st.ctimeNs / 1_000_000_000n); put(4, st.ctimeNs % 1_000_000_000n)
        put(8, st.mtimeNs / 1_000_000_000n); put(12, st.mtimeNs % 1_000_000_000n)
        put(16, st.dev); put(20, st.ino); put(28, st.uid); put(32, st.gid); put(36, st.size)
      }
      at += (end - at + 8) & ~7
    }
    sum().copy(buf, body)
    fs.writeFileSync(fd, buf)
    fs.renameSync(lock, index)
    moved = true
    return true
  } catch { return false } finally {
    fs.closeSync(fd)
    // Once it became the index, a lock of that name is another git's.
    if (!moved) fs.rmSync(lock, { force: true })
  }
}

/** Delete in a process of its own, so the git command returns now; then a git status, when git has yet to learn the files. */
function tidyLater(tmpDir: string, top: string, indexed: boolean): void {
  const child = spawn('/bin/sh', ['-c', `rm -rf -- "$1"${indexed ? '' : '; git -C "$2" status --porcelain'}`, 'sh', tmpDir, top], {
    detached: true, stdio: 'ignore', env: gitEnv(),
  })
  child.on('error', () => {})
  child.unref()
}

/** Share a new checkout's files with the checkouts it repeats. */
export async function shareCheckout(dir: string, deps: CheckoutShareDeps = {}): Promise<CheckoutShareResult> {
  const cloneFile = deps.cloneFile ?? cloneFileForced
  const mac = deps.cloneDir === undefined ? macCalls() : null
  const cloneDir = deps.cloneDir === undefined ? mac?.cloneDir : deps.cloneDir
  const exchange = deps.exchange ?? mac?.exchange
  const calls = cloneDir ? { cloneDir, exchange: exchange ?? exchangeByRenames } : null
  const now = deps.now ?? Date.now
  const t0 = now()
  const r: CheckoutShareResult = { outcome: 'none', files: 0, bytes: 0, total: 0, ms: 0, sources: [] }
  const [top, gitDir] = (await Promise.all([gitOut(dir, ['rev-parse', '--show-toplevel']), gitOut(dir, ['rev-parse', '--absolute-git-dir'])])).map((o) => o?.replace(/\n$/, ''))
  if (!top || !gitDir) return r
  const record = path.join(gitDir, CHECKOUT_SHARE_RECORD)
  if (fs.existsSync(record)) return { ...r, outcome: 'already' }
  // A clone and a rename both stay on one disk: the private name is in the git dir, so that counts too.
  const disk = fs.statSync(top).dev
  if (fs.statSync(gitDir).dev !== disk) return { ...r, outcome: 'unsupported' }
  r.sources = await shareSources(top, disk)
  if (!r.sources.length) return { ...r, outcome: 'no-source' }

  const tmpDir = path.join(gitDir, TMP_DIR)
  const taken = new Set<string>()
  const news: NewStats = new Map()
  // There already: another run is at work, or one was killed and this may hold the only copy of an edit.
  try { fs.mkdirSync(tmpDir, { mode: 0o700 }) } catch { return { ...r, outcome: 'already' } }
  try {
    if (!canShare(gitDir, tmpDir, top, cloneFile)) { r.outcome = 'unsupported'; return r }
    const [to, first] = await Promise.all([survey(top), survey(r.sources[0]!)])
    if (!to) return r
    r.total = sizeOf(to, [...to.st.keys()])
    for (const [i, source] of r.sources.entries()) {
      const from = i === 0 ? first : await survey(source)
      if (from?.writing === to.writing) await sharePieces(from, to)
      if (r.late || r.kept || r.total - r.bytes < r.total * WORTH) break
    }
    if (!r.files) return r
    r.outcome = 'shared'
    const index = (await gitOut(top, ['rev-parse', '--path-format=absolute', '--git-path', 'index']))?.replace(/\n$/, '')
    r.indexed = !!index && patchIndex(index, news)
    return r
  } finally {
    r.ms = now() - t0
    try { fs.writeFileSync(record, JSON.stringify({ at: new Date().toISOString(), ...r }) + '\n') } catch { /* the checkout may be gone */ }
    if (!r.kept) (deps.tidy ?? tidyLater)(tmpDir, top, r.indexed !== false)
  }

  async function sharePieces(from: Side, to: Side): Promise<void> {
    const plan = sharePlan(from, to, taken, !!calls)
    let n = taken.size
    const took = (rels: string[]): void => { for (const f of rels) taken.add(f); r.files += rels.length; r.bytes += sizeOf(to, rels) }
    const late = (): boolean => now() - t0 > (deps.budgetMs ?? BUDGET_MS) && (r.late = true)
    for (const d of plan.dirs) {
      if (late()) return
      try { took(await shareDir(d, from, to, path.join(tmpDir, `d${n++}`), calls!, news)) } catch (err) {
        if (err instanceof Stranded) { r.kept = true; return }
      }
    }
    for (const f of plan.files) {
      if (late()) return
      try { if (await shareFile(f, from, to, path.join(tmpDir, `f${n++}`), cloneFile, exchange ?? exchangeFiles, news)) took([f]) } catch (err) {
        if (err instanceof Stranded) { r.kept = true; return }
      }
    }
  }
}

/** Does this disk clone a file, and take a rename from the git dir into the checkout (two mounts of one disk refuse it)? */
function canShare(gitDir: string, tmpDir: string, top: string, cloneFile: (a: string, b: string) => void): boolean {
  const probe = path.join(tmpDir, 'probe')
  const there = path.join(top, `.walnut-share-probe-${process.pid}`)
  try {
    cloneFile(path.join(gitDir, 'index'), probe)
    fs.renameSync(probe, there)
    return true
  } catch { return false } finally { fs.rmSync(there, { force: true }) }
}

/** `walnut share-checkout <dir>`: always exit 0 (the caller is a git hook). */
export async function runCheckoutShareCli(argv: readonly string[]): Promise<number> {
  try {
    if (argv[0]) process.stdout.write(JSON.stringify(await shareCheckout(argv[0])) + '\n')
    else process.stderr.write(`usage: walnut ${CHECKOUT_SHARE_KEYWORD} <checkout>\n`)
  } catch (err) {
    process.stderr.write(`walnut: ${(err as Error).message}\n`)
  }
  return 0
}
