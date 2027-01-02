/**
 * A stable cut beside main: branch `release/<x.y.z>` starts at a commit of main, takes only
 * fixes main already has (cherry-picked), and is released once its own CI passed.
 * Why (2026-12-29): main took 430 to 840 commits a day and a CI run lasts over three hours, so
 * each run found mostly new failures; no commit of main passed for a week and nothing shipped.
 * Read by scripts/release.mjs (cuts it), ci-gate.mjs (its CI counts, its commits are main's) and
 * stable-promote.mjs (the next stable from main goes on after it).
 * docs/reference/releasing.md, "A stable from a release branch".
 * `git` below runs one git command (an argument list) and returns its trimmed output.
 */

import { RELEASE_BRANCH } from './main-runs.mjs'

/** What a release commit changes: these files and nothing else. bun.lock holds no version of its own. */
export const RELEASE_FILES = ['package.json', 'CHANGELOG.md']

export const releaseBranchVersion = (branch) => RELEASE_BRANCH.exec(branch ?? '')?.[1] ?? null

/** Whether `sha` only rolls a release: one parent, the CHANGELOG, and of package.json the version alone. */
export function isReleaseRoll(git, sha) {
  if (git(['rev-list', '--parents', '-n', '1', sha]).split(' ').length !== 2) return false
  const files = git(['diff-tree', '--no-commit-id', '--name-only', '-r', sha]).split('\n').filter(Boolean)
  if (!files.length || !files.every((f) => RELEASE_FILES.includes(f))) return false
  if (!files.includes('package.json')) return true
  const rest = (rev) => JSON.stringify({ ...JSON.parse(git(['show', `${rev}:package.json`])), version: '' })
  return rest(sha) === rest(`${sha}^`)
}

/**
 * Whether `sha` is a pick (`git cherry-pick -x`) of a commit `main` holds, told by making that pick
 * again: the same start and the same commit of main give the same files. So the lines beside the
 * change may differ, and a pick finished or edited by hand, put in another place or made of a merge
 * is none. No merge driver of this machine has a say, and a git without `merge-tree --write-tree`
 * (before 2.38) answers no.
 */
function isPickOf(git, sha, main) {
  const single = (rev) => git(['rev-list', '--parents', '-n', '1', rev]).split(' ').length === 2
  if (!single(sha)) return false
  const named = git(['log', '-1', '--format=%B', sha]).matchAll(/^\(cherry picked from commit ([0-9a-f]{40})\)$/gm)
  return [...named].some(([, from]) => {
    try {
      git(['merge-base', '--is-ancestor', from, main])
      if (!single(from)) return false
      // The pick's start as a child of main's commit before the fix: merging the fix into it is the pick.
      const start = git(['-c', 'user.name=pick', '-c', 'user.email=pick@localhost', 'commit-tree', `${sha}^^{tree}`, '-p', `${from}^`, '-m', 'pick'])
      return git(['-c', 'core.attributesFile=/dev/null', 'merge-tree', '--write-tree', start, from]) === git(['rev-parse', `${sha}^{tree}`])
    } catch { return false }
  })
}

/**
 * The commits of `rev` that `main` does not hold: not themselves, not as the same patch
 * (whitespace and line numbers aside), not as a clean pick of a commit of main it names. The
 * release commit aside. A pick that had to be changed to apply is named too.
 */
export function onlyOnBranch(git, rev, main) {
  return git(['rev-list', '--cherry-pick', '--left-only', `${rev}...${main}`]).split('\n').filter(Boolean)
    .filter((sha) => !isReleaseRoll(git, sha) && !isPickOf(git, sha, main))
}

/**
 * Whether `next` goes on after `stable`, one of them cut on a release branch: every commit of the
 * stable is in it, itself or as the same patch. Without that an update would take code away.
 */
export function carriesRelease(git, stable, next) {
  try { return onlyOnBranch(git, stable, next).length === 0 } catch { return false }
}
