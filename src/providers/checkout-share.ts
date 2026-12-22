/**
 * A new checkout shares its files' disk blocks with a checkout of the same repository already on
 * this disk ('checkout-share').
 *
 * 2026-12-22: on the Mac every new checkout of a 270 MB tree wrote all of it again. Fifteen were
 * made in three hours, about half by Walnut (a task's workspace) and half by the tasks themselves
 * (`git clone --shared`, `git worktree add`), and the disk lost 6 GB. `--shared` shares the git
 * objects only; the working files, nearly all of them byte for byte what the source checkout
 * holds, were full copies. APFS (and btrfs, XFS with reflinks) can store two equal files once.
 *
 * How: right after git wrote the checkout, each tracked file whose bytes equal the same path in a
 * source checkout is replaced by a copy-on-write clone of it. Editing either file later copies
 * only what changed, and deleting either leaves the other whole.
 *
 * When: git's own `post-checkout` hook, named in the environment every Walnut child gets
 * (checkoutShareEnv; no config file is written, and the repository's own hooks still run). git
 * runs it before `clone` or `worktree add` returns, so nobody works in the checkout yet. git 2.54
 * and newer know hooks named in config; an older git ignores them, so workspace-core also calls
 * the program itself for the workspaces Walnut makes.
 *
 * What keeps it safe:
 *  - only a new checkout, once (a record in its git dir; an old one is never touched);
 *  - the clone is made under a private name first and compared with the file it would replace, so a
 *    source edited meanwhile can never leak in; the swap is one rename;
 *  - a file that changed since it was read, a symlink, a hard link or an odd type is left alone;
 *  - a disk that cannot clone says so on the first file and nothing more is tried. The clone call
 *    never falls back to a copy (node's own flag does on macOS, so only bun's build is used there);
 *  - it always exits 0: a hook's failure would become the exit code of the user's git command.
 */
import { execFileSync } from 'node:child_process'
import fs, { type BigIntStats } from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { GIT_REPO_REDIRECT_VARS } from '../lib/git-env.js'

/** The `walnut` keyword that runs it, and the hook's name in git's config. */
export const CHECKOUT_SHARE_KEYWORD = 'share-checkout'
const HOOK = 'hook.walnut-share-checkout'
/** In the checkout's git dir: it ran here (never again), and what it saved. */
export const CHECKOUT_SHARE_RECORD = 'walnut-share.json'
const TMP_DIR = 'walnut-share-tmp'
/** How long a git command may wait on this. The largest files go first, so a busy disk still gives most of the space. */
const BUDGET_MS = 20_000
const MAX_SOURCES = 3
const CHUNK = 4 * 1024 * 1024
/** Files at once: a file waits about 1 ms on a busy Mac, so 21,600 took 22 s this way and 60 one by one; more than 8 was no faster. */
const WORKERS = 8

const shQuote = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`

/**
 * The hook's shell line. git appends its three arguments; the third is 1 for a checkout of a branch
 * (a clone and a new worktree too). New means made minutes ago, by the one file git writes only then:
 * a worktree's `.git`, a clone's `.git/description`. The old HEAD cannot tell: leaving an unborn
 * branch in an old checkout says all zeros as a clone does, and a clone made with --no-checkout does
 * not. An index under 16 KB (about 150 files: test fixtures) is not worth a program start.
 */
export function checkoutShareHookLine(shim: string): string {
  return [
    'walnut_share() {',
    '[ "$3" = 1 ] && [ -e .git ] && [ "$WALNUT_CHECKOUT_SHARE" != 0 ] || return 0',
    '[ -n "$(find .git .git/description -maxdepth 0 -type f -mmin -10 2>/dev/null)" ] || return 0',
    'g=$(git rev-parse --git-dir 2>/dev/null) || return 0',
    `[ ! -e "$g/${CHECKOUT_SHARE_RECORD}" ] && [ -n "$(find "$g/index" -size +31 2>/dev/null)" ] || return 0`,
    `w=${shQuote(shim)}; [ -x "$w" ] || return 0`,
    `"$w" ${CHECKOUT_SHARE_KEYWORD} "$PWD" </dev/null >/dev/null 2>&1`,
    'return 0',
    '}; walnut_share',
  ].join('\n')
}

/** Our own settings in GIT_CONFIG_PARAMETERS, as checkoutShareEnv writes them. */
const OWN_PARAMETERS = new RegExp(` ?'${HOOK.replace(/\./g, '\\.')}\\.[^']*'(?:\\\\''[^']*')*`, 'g')

/**
 * The variable that gives a child's git the hook, beside any setting it already carries (its own
 * earlier ones are replaced: a Walnut started inside a session). It is the variable `git -c` itself
 * passes on. GIT_CONFIG_COUNT with its KEY_n and VALUE_n would do the same, but an engine that drops
 * variables named *KEY* (a Codex setting) leaves the count without its keys, and then every git
 * command stops; one variable is there whole or not at all. WALNUT_CHECKOUT_SHARE=0 turns it off.
 */
export function checkoutShareEnv(env: Record<string, string | undefined>, shim: string): Record<string, string> {
  if (env.WALNUT_CHECKOUT_SHARE === '0') return {}
  const others = (env.GIT_CONFIG_PARAMETERS ?? '').replace(OWN_PARAMETERS, '').trim()
  const own = [`${HOOK}.event=post-checkout`, `${HOOK}.command=${checkoutShareHookLine(shim)}`].map(shQuote)
  return { GIT_CONFIG_PARAMETERS: [...(others ? [others] : []), ...own].join(' ') }
}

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

function gitOut(cwd: string, args: string[], timeout = 60_000): string | null {
  const env: NodeJS.ProcessEnv = { ...process.env, LC_ALL: 'C', GIT_TERMINAL_PROMPT: '0' }
  for (const k of GIT_REPO_REDIRECT_VARS) delete env[k]
  try {
    return execFileSync('git', args, { cwd, env, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, timeout, stdio: ['ignore', 'pipe', 'ignore'] })
  } catch { return null }
}

const real = (p: string): string | null => { try { return fs.realpathSync(p) } catch { return null } }

/** The working trees of one repository: `git worktree list`, the main one first. */
function treesOf(repo: string): Array<{ top: string; head: string; main: boolean }> {
  const out: Array<{ top: string; head: string; main: boolean }> = []
  for (const [i, block] of (gitOut(repo, ['worktree', 'list', '--porcelain']) ?? '').split('\n\n').entries()) {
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
export function shareSources(top: string, disk = fs.statSync(top).dev): string[] {
  const common = gitOut(top, ['rev-parse', '--path-format=absolute', '--git-common-dir'])?.trim()
  const head = gitOut(top, ['rev-parse', '-q', '--verify', 'HEAD'])?.trim() ?? ''
  if (!common) return []
  const repos = [common]
  try {
    for (const l of fs.readFileSync(path.join(common, 'objects', 'info', 'alternates'), 'utf8').split('\n')) {
      if (l && !l.startsWith('#')) repos.push(path.dirname(path.resolve(common, 'objects', l)))
    }
  } catch { /* not a --shared clone */ }
  const origin = gitOut(top, ['config', '--get', 'remote.origin.url'])?.trim().replace(/^file:\/\//, '')
  if (origin && path.isAbsolute(origin)) repos.push(origin)
  const self = real(top)
  const found = new Map<string, number>()
  for (const repo of repos) {
    for (const t of treesOf(repo)) {
      const at = real(t.top)
      if (at && at !== self && !found.has(at) && fs.statSync(at).dev === disk) found.set(at, (head && t.head === head ? 0 : 2) + (t.main ? 0 : 1))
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
  const top = gitOut(dir, ['rev-parse', '--show-toplevel'])?.replace(/\n$/, '')
  const gitDir = gitOut(dir, ['rev-parse', '--absolute-git-dir'])?.replace(/\n$/, '')
  if (!top || !gitDir) return r
  const record = path.join(gitDir, CHECKOUT_SHARE_RECORD)
  if (fs.existsSync(record)) return { ...r, outcome: 'already' }
  // A clone and a rename both stay on one disk: the private name is in the git dir, so that counts too.
  const disk = fs.statSync(top).dev
  if (fs.statSync(gitDir).dev !== disk) return { ...r, outcome: 'unsupported' }
  r.sources = shareSources(top, disk)
  if (!r.sources.length) return { ...r, outcome: 'no-source' }

  let left: NewFile[] = []
  await pool([...new Set((gitOut(top, ['ls-files', '-z']) ?? '').split('\0'))].filter(Boolean), async (rel) => {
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
    if (r.files) gitOut(top, ['update-index', '-q', '--refresh'], Math.max(0, deadline - now()) + 5_000)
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
