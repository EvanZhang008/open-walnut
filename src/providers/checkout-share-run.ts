/**
 * `walnut share-checkout <dir>`: the program of checkout-share.ts, which says what it does and why it
 * is safe. It runs in its own process, started by git's hook or by workspace-core, never on a server's loop.
 */
import { execFile } from 'node:child_process'
import fs, { type BigIntStats } from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { isMacGuarded } from '../core/hosts/mac-places.js'
import { GIT_REPO_REDIRECT_VARS } from '../lib/git-env.js'
import { CHECKOUT_SHARE_KEYWORD, CHECKOUT_SHARE_RECORD } from './checkout-share.js'

const TMP_DIR = 'walnut-share-tmp'
/** How long a git command may wait on this. The largest files go first, so a busy disk still gives most of the space. */
const BUDGET_MS = 20_000
const MAX_SOURCES = 3
const CHUNK = 4 * 1024 * 1024
/** Files at once: a file waits about 1 ms on a busy Mac, so 21,600 took 22 s this way and 60 one by one; more than 8 was no faster. */
const WORKERS = 8

export interface CheckoutShareResult {
  /** shared: at least one file; none: nothing to share; unsupported: this disk cannot clone. */
  outcome: 'shared' | 'none' | 'no-source' | 'unsupported' | 'already'
  files: number
  bytes: number
  /** Tracked bytes in the checkout, and those left because the time ran out. */
  total: number
  leftForTime: number
  ms: number
  sources: string[]
}

export interface CheckoutShareDeps {
  /** Make `to` a copy-on-write clone of `from`, or throw: never a copy. */
  clone?: (from: string, to: string) => void | Promise<void>
  now?: () => number
  budgetMs?: number
}

const cloneForced = (from: string, to: string): Promise<void> =>
  fsp.copyFile(from, to, fs.constants.COPYFILE_FICLONE_FORCE | fs.constants.COPYFILE_EXCL)

interface NewFile { rel: string; st: BigIntStats }

function gitOut(cwd: string, args: string[], timeout = 60_000): Promise<string | null> {
  const env: NodeJS.ProcessEnv = { ...process.env, LC_ALL: 'C', GIT_TERMINAL_PROMPT: '0' }
  for (const k of GIT_REPO_REDIRECT_VARS) delete env[k]
  return new Promise((resolve) => {
    execFile('git', args, { cwd, env, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, timeout }, (err, out) => resolve(err ? null : out))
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
  const common = (await gitOut(top, ['rev-parse', '--path-format=absolute', '--git-common-dir']))?.trim()
  const head = (await gitOut(top, ['rev-parse', '-q', '--verify', 'HEAD']))?.trim() ?? ''
  if (!common) return []
  const repos = [common]
  try {
    for (const l of fs.readFileSync(path.join(common, 'objects', 'info', 'alternates'), 'utf8').split('\n')) {
      if (l && !l.startsWith('#')) repos.push(path.dirname(path.resolve(common, 'objects', l)))
    }
  } catch { /* not a --shared clone */ }
  const origin = (await gitOut(top, ['config', '--get', 'remote.origin.url']))?.trim().replace(/^file:\/\//, '')
  if (origin && path.isAbsolute(origin)) repos.push(origin)
  const self = await realOf(top)
  const found = new Map<string, number>()
  for (const repo of repos) {
    if (isMacGuarded(repo, os.homedir())) continue
    for (const t of await treesOf(repo)) {
      const at = await realOf(t.top)
      if (!at || at === self || found.has(at) || (await fsp.stat(at)).dev !== disk) continue
      found.set(at, (head && t.head === head ? 0 : 2) + (t.main ? 0 : 1))
    }
  }
  return [...found].sort((a, b) => a[1] - b[1]).slice(0, MAX_SOURCES).map(([p]) => p)
}

async function sameBytes(a: string, b: string, size: number): Promise<boolean> {
  if (size <= CHUNK) {
    const [x, y] = await Promise.all([fsp.readFile(a), fsp.readFile(b)])
    return x.equals(y)
  }
  const fa = await fsp.open(a, 'r')
  try {
    const fb = await fsp.open(b, 'r')
    try {
      const ba = Buffer.allocUnsafe(CHUNK)
      const bb = Buffer.allocUnsafe(CHUNK)
      for (let at = 0; at < size;) {
        const [na, nb] = [(await fa.read(ba, 0, CHUNK, at)).bytesRead, (await fb.read(bb, 0, CHUNK, at)).bytesRead]
        if (na <= 0 || na !== nb || !ba.subarray(0, na).equals(bb.subarray(0, nb))) return false
        at += na
      }
      return true
    } finally { await fb.close() }
  } finally { await fa.close() }
}

const lstat = (p: string): Promise<BigIntStats | null> => fsp.lstat(p, { bigint: true }).catch(() => null)
/** Errors of the first clone that say this disk (or this pair of disks, or this runtime) cannot. */
const CANNOT = new Set(['ENOTSUP', 'EOPNOTSUPP', 'ENOSYS', 'EXDEV', 'EINVAL', 'ENOTTY'])

/** Run `work` over `items`, WORKERS at a time, in order. */
async function pool<T>(items: readonly T[], work: (item: T) => Promise<void>): Promise<void> {
  let at = 0
  await Promise.all(Array.from({ length: WORKERS }, async () => { while (at < items.length) await work(items[at++]!) }))
}

/** Share a new checkout's files with the checkouts it repeats. Never throws for one file. */
export async function shareCheckout(dir: string, deps: CheckoutShareDeps = {}): Promise<CheckoutShareResult> {
  const clone = deps.clone ?? cloneForced
  const now = deps.now ?? Date.now
  const t0 = now()
  const r: CheckoutShareResult = { outcome: 'none', files: 0, bytes: 0, total: 0, leftForTime: 0, ms: 0, sources: [] }
  const top = (await gitOut(dir, ['rev-parse', '--show-toplevel']))?.replace(/\n$/, '')
  const gitDir = (await gitOut(dir, ['rev-parse', '--absolute-git-dir']))?.replace(/\n$/, '')
  if (!top || !gitDir) return r
  const record = path.join(gitDir, CHECKOUT_SHARE_RECORD)
  if (fs.existsSync(record)) return { ...r, outcome: 'already' }
  // A clone and a rename both stay on one disk: the private name is in the git dir, so that counts too.
  const disk = fs.statSync(top).dev
  if (fs.statSync(gitDir).dev !== disk) return { ...r, outcome: 'unsupported' }
  r.sources = await shareSources(top, disk)
  if (!r.sources.length) return { ...r, outcome: 'no-source' }

  let left: NewFile[] = []
  await pool([...new Set(((await gitOut(top, ['ls-files', '-z'])) ?? '').split('\0'))].filter(Boolean), async (rel) => {
    const st = await lstat(path.join(top, rel))
    if (!st?.isFile() || st.size === 0n) return
    r.total += Number(st.size)
    if (st.nlink === 1n) left.push({ rel, st })
  })
  left.sort((a, b) => Number(b.st.size - a.st.size))

  const tmpDir = path.join(gitDir, TMP_DIR)
  fs.mkdirSync(tmpDir, { recursive: true, mode: 0o700 })
  const deadline = t0 + (deps.budgetMs ?? BUDGET_MS)
  let made = 0
  /** Does this disk clone? Unknown until the first try answered. */
  let clones: boolean | undefined
  const cannot = (): boolean => clones === false

  /** true: shared, or not ours to touch any more. false: another source may hold it. */
  const shareOne = async (f: NewFile, source: string): Promise<boolean> => {
    const from = path.join(source, f.rel)
    const to = path.join(top, f.rel)
    const s = await lstat(from)
    if (!s?.isFile() || s.size !== f.st.size || s.ino === f.st.ino) return false
    const tmp = path.join(tmpDir, `${process.pid}-${made++}`)
    let swapped = false
    try {
      await clone(from, tmp)
      clones ??= true
      if (!(await sameBytes(tmp, to, Number(f.st.size)))) return false
      if (s.mode !== f.st.mode) await fsp.chmod(tmp, Number(f.st.mode & 0o7777n))
      await fsp.utimes(tmp, Number(f.st.atimeMs) / 1000, Number(f.st.mtimeMs) / 1000)
      const cur = await lstat(to)
      if (!cur || cur.ino !== f.st.ino || cur.size !== f.st.size || cur.mtimeNs !== f.st.mtimeNs || cur.ctimeNs !== f.st.ctimeNs) return true
      try { await fsp.rename(tmp, to) } catch (err) {
        // Two mounts of one disk have one device number and still refuse a rename: no file will do.
        if ((err as NodeJS.ErrnoException).code === 'EXDEV') clones = false
        throw err
      }
      swapped = true
      r.files++
      r.bytes += Number(f.st.size)
      return true
    } catch (err) {
      if (clones === undefined && CANNOT.has((err as NodeJS.ErrnoException).code ?? '')) clones = false
      return false
    } finally {
      if (!swapped) await fsp.rm(tmp, { force: true }).catch(() => {})
    }
  }

  try {
    for (const source of r.sources) {
      const next: NewFile[] = []
      const one = async (f: NewFile): Promise<void> => {
        if (cannot() || now() > deadline || !(await shareOne(f, source))) next.push(f)
      }
      // One at a time until the disk has answered whether it clones at all.
      let i = 0
      while (i < left.length && clones === undefined) await one(left[i++]!)
      if (cannot()) break
      await pool(left.slice(i), one)
      left = next
      if (now() > deadline) break
    }
    if (now() > deadline) r.leftForTime = left.reduce((n, f) => n + Number(f.st.size), 0)
    r.outcome = r.files ? 'shared' : cannot() ? 'unsupported' : 'none'
    // git knows a file by its inode and times: learn the new ones now, not on the first status.
    if (r.files) await gitOut(top, ['update-index', '-q', '--refresh'], Math.max(0, deadline - now()) + 5_000)
    r.ms = now() - t0
    return r
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
    try { fs.writeFileSync(record, JSON.stringify({ at: new Date().toISOString(), ...r, ms: now() - t0 }) + '\n') } catch { /* the checkout may be gone */ }
  }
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
