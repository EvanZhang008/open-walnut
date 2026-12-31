/**
 * The other local branches and the stashes of a repository a task made ('task-move-whole-v1'): a
 * move took only HEAD and the branch checked out, and left them on the old host without a word.
 *
 *   packRefs   names every other branch that holds something no remote has, and every stash, and
 *              writes refs.bundle with the commits HEAD's history lacks. The names it bundles under
 *              are made in a bare repository of its own in outDir that borrows the source's objects,
 *              so the source is only read.
 *   setUpRefs  after the checkout is set up: a branch the new copy lacks, or that only goes forward,
 *              is set; one that went elsewhere there stays, and the moved one comes beside it
 *              (`<name>-moved`). Stashes go on the stash list, oldest first, one it holds is not
 *              added twice. It never fails the set-up: what it could not do is in its answer.
 *
 * A linked worktree shares its branches and stashes with the repository's other worktrees: they are
 * not this task's, none rides, and how many there are is said (`sharedRefs`).
 */
import type fsType from 'node:fs'
import type pathType from 'node:path'
import { removeTree } from '../utils/remove-tree.js'
import { staysAsSecret } from '../lib/secret-names.js'
import type { StayList } from './transfer-stays-core.js'

export interface RefsGitResult { code: number; stdout: Buffer; stderr: string; timedOut: boolean }
export type RefsGit = (cwd: string, args: string[], extra?: { timeoutMs?: number; input?: string }) => Promise<RefsGitResult>
export interface RefsDeps { git: RefsGit; fs: typeof fsType; path: typeof pathType; lastLine(s: string): string
  /** The disk-write ledger of the server this runs in, when it has one (core/observability/disk-writes.ts). */
  noteWrite?: (file: string, bytes: number) => void
}

export interface MovedRefs {
  branches: Array<{ name: string; sha: string }>
  /** Newest first, as the stash list names them. */
  stashes: Array<{ sha: string; message: string }>
}
export interface SharedRefs { of: string; branches: number; stashes: number }
export interface SetUpRefs {
  branches: string[]
  /** Set beside a branch of that name that went elsewhere: the names they got. */
  beside: string[]
  stashes: number
  failed?: string
}

/** The message of a stash a return set aside on this host (applyInto): that host's own, never carried on. */
export const SET_ASIDE = 'walnut: what this checkout held when its work moved away'
export const REFS_FILE = 'refs.bundle'
const MAX_REFS = 200
const BUNDLE_MS = 3 * 60_000
/** Commits past HEAD from which on what a remote has is left to the remote. */
const FAR_PAST = 2000

export function createTransferRefs(deps: RefsDeps) {
  const { git, fs, path } = deps
  const text = (r: RefsGitResult): string => (r.code === 0 ? r.stdout.toString('utf8').trim() : '')
  const lines = (r: RefsGitResult): string[] => text(r).split('\n').filter(Boolean)
  const why = (r: RefsGitResult): string => (r.timedOut ? 'timed out' : deps.lastLine(r.stderr) || `exit ${r.code}`)
  const pairs = (r: RefsGitResult): Array<[string, string]> => lines(r).map((l) => { const i = l.indexOf(' '); return i < 0 ? [l, ''] : [l.slice(0, i), l.slice(i + 1)] })

  async function packRefs(o: {
    root: string; outDir: string; head: string; branch: string | null; maxBytes: number
    /** Commits another host can get; null when no other host reaches a remote of it (every branch then rides). */
    remoteTips: string[] | null
    /** Every remote of it is a checkout on this host, whose branches are not this task's. */
    ofCheckoutHere: boolean
    stays: StayList
    /** Name them and write nothing. */
    look?: boolean
  }): Promise<{ refs?: MovedRefs; sharedRefs?: SharedRefs; file?: string }> {
    const { root, stays } = o
    const heads = pairs(await git(root, ['for-each-ref', '--format=%(objectname) %(refname:lstrip=2)', 'refs/heads'])).map(([sha, name]) => ({ sha, name })).filter((b) => b.name !== o.branch)
    const stashed = pairs(await git(root, ['stash', 'list', '--format=%H %gs'])).map(([sha, message]) => ({ sha, message })).filter((s) => !s.message.includes(SET_ASIDE))
    if (!heads.length && !stashed.length) return {}
    const [own, common] = text(await git(root, ['rev-parse', '--git-dir', '--git-common-dir'])).split('\n').map((d) => path.resolve(root, d))
    if (own !== common) return { sharedRefs: { of: common!.replace(/\/\.git$/, ''), branches: heads.length, stashes: stashed.length } }

    const branches: MovedRefs['branches'] = []
    for (const b of heads) {
      // On the remote the target clones, or in the local checkout this one was cloned from: not this
      // task's alone. A look that failed proves neither, so the branch rides. `--stdin` before `--not`,
      // which older gits carry over to it.
      if (o.remoteTips) {
        const own = await git(root, ['rev-list', '-n', '1', '--ignore-missing', b.sha, '--stdin', ...(o.ofCheckoutHere ? ['--not', '--remotes'] : [])], { input: o.remoteTips.map((sha) => `^${sha}\n`).join('') })
        if (own.code === 0 && !text(own)) continue
      }
      if (branches.length < MAX_REFS) branches.push(b)
      else stays.add('failed', `branch ${b.name}`, undefined, `at most ${MAX_REFS} branches move`)
    }
    const stashes: MovedRefs['stashes'] = []
    for (const [i, s] of stashed.entries()) {
      // The third parent holds the untracked files, and the ignored ones when they were stashed too.
      // The second holds what was staged; what the stash itself changed is the difference to the first.
      const changed = async (tip: string) => text(await git(root, ['diff', '--name-only', '--no-renames', '-z', `${s.sha}^1`, tip])).split('\u0000')
      const untracked = text(await git(root, ['ls-tree', '-r', '-z', '--name-only', `${s.sha}^3`])).split('\u0000')
      const secret = [...untracked, ...await changed(s.sha), ...await changed(`${s.sha}^2`)].filter(Boolean).find(staysAsSecret)
      if (secret) stays.add('secret', `stash "${s.message}" (it holds ${secret})`)
      else if (i < MAX_REFS) stashes.push(s)
      else stays.add('failed', `stash "${s.message}"`, undefined, `at most ${MAX_REFS} stashes move`)
    }
    if (!branches.length && !stashes.length) return {}

    const tips = [...branches, ...stashes].map((r) => r.sha)
    const past = Number(text(await git(root, ['rev-list', '--count', ...tips, `^${o.head}`])) || NaN)
    if (past === 0 || o.look) return { refs: { branches, stashes } }
    const allStay = (as: 'failed' | 'large', reason?: string): Record<string, never> => {
      for (const b of branches) stays.add(as, `branch ${b.name}`, undefined, reason)
      for (const s of stashes) stays.add(as, `stash "${s.message}"`, undefined, reason)
      return {}
    }
    const bare = path.join(o.outDir, 'refs.git')
    const file = path.join(o.outDir, REFS_FILE)
    const dropBare = () => removeTree(bare, { fs })
    await dropBare()
    try {
      const init = await git(o.outDir, ['init', '-q', '--bare', bare])
      if (init.code !== 0) return allStay('failed', `git init: ${why(init)}`)
      const objects = path.resolve(root, text(await git(root, ['rev-parse', '--git-path', 'objects'])))
      const alternates = path.join(bare, 'objects', 'info', 'alternates'), shallow = path.join(bare, 'shallow')
      await fs.promises.writeFile(alternates, objects + '\n')
      deps.noteWrite?.(alternates, Buffer.byteLength(objects) + 1)
      if (await fs.promises.copyFile(path.join(common!, 'shallow'), shallow).then(() => true, () => false /* a full clone has none */)) {
        deps.noteWrite?.(shallow, (await fs.promises.stat(shallow)).size)
      }
      const names: string[] = []
      for (const [i, sha] of tips.entries()) {
        names.push(`refs/walnut-refs/${i}`)
        const r = await git(bare, ['update-ref', names[i]!, sha])
        if (r.code !== 0) return allStay('failed', `git update-ref: ${why(r)}`)
      }
      // HEAD's own history is there once the checkout is set up.
      const known = [o.head, ...(past > FAR_PAST && o.remoteTips ? o.remoteTips.slice(0, 200) : [])].map((sha) => `^${sha}`)
      const b = await git(bare, ['bundle', 'create', file, ...known, ...names], { timeoutMs: BUNDLE_MS })
      if (b.code !== 0) return allStay('failed', `git bundle: ${why(b)}`)
      if ((await fs.promises.stat(file)).size > o.maxBytes) {
        await fs.promises.unlink(file)
        return allStay('large')
      }
      return { refs: { branches, stashes }, file: REFS_FILE }
    } finally { await dropBare() }
  }

  /** A free branch name beside `name`, whose own went elsewhere here. */
  async function besideName(dest: string, name: string): Promise<string> {
    for (let i = 1; ; i++) {
      const free = `${name}-moved${i > 1 ? `-${i}` : ''}`
      if ((await git(dest, ['rev-parse', '-q', '--verify', `refs/heads/${free}`])).code !== 0) return free
    }
  }

  async function setUpRefs(o: {
    dest: string; bundleDir: string; refs: MovedRefs; current: string | null
    /** A clone this set-up made: a branch in it is the clone's own default, never someone's work. */
    fresh: boolean
    fetchRemote: () => Promise<boolean>; timeoutMs: number
  }): Promise<SetUpRefs> {
    const { dest, refs } = o
    const out: SetUpRefs = { branches: [], beside: [], stashes: 0 }
    const missing: string[] = []
    const ok = async (args: string[]) => (await git(dest, args)).code === 0
    const file = path.join(o.bundleDir, REFS_FILE)
    if (await fs.promises.stat(file).then(() => true, () => false)) {
      const fetchBundle = () => git(dest, ['fetch', '-q', '--no-tags', file, '+refs/walnut-refs/*:refs/walnut-move/refs/*'], { timeoutMs: o.timeoutMs })
      let f = await fetchBundle()
      if (f.code !== 0 && await o.fetchRemote()) f = await fetchBundle()
      if (f.code !== 0) missing.push(why(f))
    }
    const has = (sha: string) => ok(['cat-file', '-e', `${sha}^{commit}`])
    for (const b of refs.branches) {
      if (b.name === o.current) continue
      if (!await has(b.sha)) { missing.push(`branch ${b.name}`); continue }
      const there = text(await git(dest, ['rev-parse', '-q', '--verify', `refs/heads/${b.name}`]))
      // It holds the moved commits already, or it went past them.
      if (there && !o.fresh && await ok(['merge-base', '--is-ancestor', b.sha, there])) continue
      const forward = !there || o.fresh || await ok(['merge-base', '--is-ancestor', there, b.sha])
      const name = forward ? b.name : await besideName(dest, b.name)
      const set = await git(dest, ['branch', '-q', '--no-track', '-f', name, b.sha])
      if (set.code !== 0) missing.push(`branch ${b.name} (${why(set)})`)
      else (forward ? out.branches : out.beside).push(name)
    }
    const held = new Set(lines(await git(dest, ['stash', 'list', '--format=%H'])))
    for (const s of [...refs.stashes].reverse()) {
      if (held.has(s.sha)) continue
      if (await has(s.sha) && await ok(['stash', 'store', '-q', '-m', s.message, s.sha])) out.stashes++
      else missing.push(`stash "${s.message}"`)
    }
    for (const r of lines(await git(dest, ['for-each-ref', '--format=%(refname)', 'refs/walnut-move']))) await git(dest, ['update-ref', '-d', r])
    if (missing.length) out.failed = missing.slice(0, 5).join(', ')
    return out
  }

  return { packRefs, setUpRefs }
}
