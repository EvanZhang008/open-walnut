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

/** What a release commit changes: these files and nothing else. bun.lock holds no version of its own. */
export const RELEASE_FILES = ['package.json', 'CHANGELOG.md']

export const releaseBranchVersion = (branch) => /^release\/(\d+\.\d+\.\d+)$/.exec(branch ?? '')?.[1] ?? null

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
 * The commits of `rev` that `main` does not hold, neither themselves nor as the same patch
 * (whitespace and line numbers aside), the release commit aside. A pick that had to be changed to
 * apply is another patch, and so is one whose neighbouring lines differ here: named too.
 */
export function onlyOnBranch(git, rev, main) {
  return git(['rev-list', '--cherry-pick', '--left-only', `${rev}...${main}`]).split('\n').filter(Boolean)
    .filter((sha) => !isReleaseRoll(git, sha))
}

/**
 * Whether `next` goes on after `stable`, one of them cut on a release branch: every commit of the
 * stable is in it, itself or as the same patch. Without that an update would take code away.
 */
export function carriesRelease(git, stable, next) {
  try { return onlyOnBranch(git, stable, next).length === 0 } catch { return false }
}
