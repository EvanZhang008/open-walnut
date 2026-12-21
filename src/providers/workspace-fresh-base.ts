/**
 * Where a default git workspace starts from, host side ('workspace-fresh-base-v1').
 *
 * 2026-12-21: a task on the Mac inherited its lead's folder, a clone an old task move had made
 * on 2026-10-30 and left on a task branch. Its default workspace was a worktree of that clone at
 * its HEAD: seven weeks behind the main the Mac's own checkout of the same repository holds, so
 * the task's code matched nothing that runs.
 *
 * A default workspace (nobody named a base) now starts from the freshest copy of its repository
 * the host has, at that copy's mainline:
 *   - the copies: the folder's own repository, and each sibling folder the server knows on this
 *     host (where earlier workspaces were made from, the project's folder, a known checkout) that
 *     is a checkout of the same repository (same remote URL);
 *   - a copy's mainline: its default branch (origin/HEAD's name, else main, else master), the
 *     local branch or its remote-tracking one, whichever holds the other (the local one when they
 *     part: the user's machine is where work lands);
 *   - a sibling wins only when its local default branch is newer than the folder's own (a copy is
 *     ranked by what was worked on there, never by what a fetch brought: on the Mac a land writes
 *     main and the remote gets other, tree-identical commits later, so a stale clone that fetches
 *     would look newer than the checkout everything runs from);
 *   - the folder's own repository: its HEAD when HEAD is built on the mainline (a lead's branch
 *     with commits of its own on top of current main), else the mainline tip (an old branch);
 *   - a HEAD with commits the mainline lacks, the newest of them from the last RECENT_WORK_DAYS,
 *     is someone's work in progress (a feature branch, a lead's copy): it is the base, in the
 *     folder's own repository, whatever is newer elsewhere. Only an old branch gives way;
 *   - a retry or a remake of the same workspace (its `walnut/<slug>` branch already in one of the
 *     copies) stays in that copy, so its commits are never left behind in another one.
 * A repository with no remote has no siblings, and one with no mainline keeps its HEAD.
 */

export interface FreshGitReply { ok: boolean; out: string }
export type FreshGit = (args: string[], cwd?: string) => Promise<FreshGitReply>

export interface Mainline {
  ref: string
  sha: string
  /** The tip's commit time (epoch seconds). */
  at: number
  /** What ranks the copy: the local default branch's commit time, else the tip's. */
  rank: number
}

export interface FreshCopy {
  /** The repository's main working tree (what `git worktree add` runs in). */
  mainTop: string
  key: string | null
  mainline: Mainline | null
}

export interface FreshAnchor extends FreshCopy {
  head: string
  headAt: number
  /** HEAD holds the mainline tip (it is the tip, or built on it). */
  headOnMainline: boolean
  /** HEAD has commits the mainline lacks (true when there is no mainline to tell). */
  headOwnWork: boolean
}

export interface FreshPick {
  mainTop: string
  sha: string
  /** The ref named as the base (absent: the anchor's own HEAD, named by its branch elsewhere). */
  ref?: string
  why: 'head' | 'work' | 'mainline' | 'sibling' | 'no-mainline' | 'existing'
}

/** Commits on HEAD the mainline lacks, the newest this recent, are work in progress: kept as the base. */
export const RECENT_WORK_DAYS = 14
const DAY_S = 86_400

/**
 * A repository's identity: its remote URL as host/path, lower case, without credentials, scheme
 * or `.git` (`git@host:o/r.git`, `ssh://git@host/o/r` and `https://host/o/r` are one). Pure.
 */
export function freshRepoKey(url: string | undefined | null): string | null {
  let u = (url ?? '').trim()
  if (!u) return null
  const scp = /^[^/@:]+@([^/:]+):(?!\/)(.+)$/.exec(u)
  if (scp) u = `${scp[1]}/${scp[2]}`
  else u = u.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '').replace(/^[^@/]+@/, '').replace(/^([^/:]+):\d+\//, '$1/')
  return u.replace(/\.git\/?$/, '').replace(/\/+$/, '').toLowerCase() || null
}

/** Which copy and commit a default workspace starts from (`now`: epoch seconds). Pure. */
export function pickFreshBase(anchor: FreshAnchor, siblings: FreshCopy[], now: number): FreshPick {
  const own = anchor.mainline
  if (anchor.headOwnWork && now - anchor.headAt <= RECENT_WORK_DAYS * DAY_S) return { mainTop: anchor.mainTop, sha: anchor.head, why: 'work' }
  const ownRank = Math.max(own ? own.rank : anchor.headAt, own && anchor.headOnMainline ? anchor.headAt : 0)
  let best: FreshCopy | null = null
  if (anchor.key) {
    for (const s of siblings) {
      if (s.mainTop === anchor.mainTop || s.key !== anchor.key || !s.mainline) continue
      if (s.mainline.rank > (best?.mainline?.rank ?? ownRank)) best = s
    }
  }
  if (best && best.mainline) return { mainTop: best.mainTop, sha: best.mainline.sha, ref: best.mainline.ref, why: 'sibling' }
  if (!own) return { mainTop: anchor.mainTop, sha: anchor.head, why: 'no-mainline' }
  if (anchor.headOnMainline) return { mainTop: anchor.mainTop, sha: anchor.head, why: 'head' }
  return { mainTop: anchor.mainTop, sha: own.sha, ref: own.ref, why: 'mainline' }
}

async function sha(git: FreshGit, dir: string, ref: string): Promise<string | null> {
  const r = await git(['rev-parse', '--verify', '-q', ref + '^{commit}'], dir)
  return r.ok && /^[0-9a-f]{7,64}$/.test(r.out) ? r.out : null
}

async function commitTime(git: FreshGit, dir: string, commit: string): Promise<number> {
  const r = await git(['log', '-1', '--format=%ct', commit], dir)
  const n = r.ok ? Number(r.out) : NaN
  return Number.isFinite(n) ? n : 0
}

/** Does `descendant` hold `ancestor`? */
export async function holds(git: FreshGit, dir: string, descendant: string, ancestor: string): Promise<boolean> {
  if (descendant === ancestor) return true
  return (await git(['merge-base', '--is-ancestor', ancestor, descendant], dir)).ok
}

/** The remote a repository's identity comes from: origin, else its first remote. */
async function mainRemote(git: FreshGit, dir: string): Promise<{ name: string; url: string } | null> {
  const list = await git(['remote'], dir)
  if (!list.ok || !list.out) return null
  const names = list.out.split('\n').map((s) => s.trim()).filter(Boolean)
  const name = names.includes('origin') ? 'origin' : names[0]
  const url = await git(['remote', 'get-url', name], dir)
  return url.ok && url.out ? { name, url: url.out } : null
}

/** A repository's identity and mainline. */
export async function readCopy(git: FreshGit, mainTop: string): Promise<FreshCopy> {
  const remote = await mainRemote(git, mainTop)
  const key = freshRepoKey(remote?.url)
  let branch: string | null = null
  if (remote) {
    const head = await git(['symbolic-ref', '-q', '--short', `refs/remotes/${remote.name}/HEAD`], mainTop)
    if (head.ok && head.out.startsWith(remote.name + '/')) branch = head.out.slice(remote.name.length + 1)
  }
  const names = branch ? [branch] : ['main', 'master']
  for (const name of names) {
    const local = await sha(git, mainTop, `refs/heads/${name}`)
    const tracking = remote ? await sha(git, mainTop, `refs/remotes/${remote.name}/${name}`) : null
    if (!local && !tracking) continue
    const useTracking = !!tracking && (!local || (tracking !== local && await holds(git, mainTop, tracking, local)))
    const tip = useTracking ? tracking! : local!
    const ref = useTracking ? `${remote!.name}/${name}` : name
    const at = await commitTime(git, mainTop, tip)
    const rank = local && local !== tip ? await commitTime(git, mainTop, local) : at
    return { mainTop, key, mainline: { ref, sha: tip, at, rank } }
  }
  return { mainTop, key, mainline: null }
}

/** The anchor's copy, with its HEAD and whether HEAD is built on the mainline. */
export async function readAnchor(git: FreshGit, mainTop: string, anchorDir: string): Promise<FreshAnchor | null> {
  const head = await sha(git, anchorDir, 'HEAD')
  if (!head) return null
  const copy = await readCopy(git, mainTop)
  const headAt = await commitTime(git, anchorDir, head)
  const headOnMainline = !!copy.mainline && await holds(git, mainTop, head, copy.mainline.sha)
  const headOwnWork = !copy.mainline || !(await holds(git, mainTop, copy.mainline.sha, head))
  return { ...copy, head, headAt, headOnMainline, headOwnWork }
}
