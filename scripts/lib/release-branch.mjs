/**
 * A stable cut beside main: branch `release/<x.y.z>` starts at a commit of main, takes only
 * fixes main already has (cherry-picked), and is released once its own CI passed.
 * Why (2026-12-29): main took 430 to 840 commits a day and a CI run lasts over three hours, so
 * each run found mostly new failures; no commit of main passed for a week and nothing shipped.
 * Read by scripts/release.mjs (cuts it), ci-gate.mjs (its CI counts) and stable-promote.mjs (the
 * next stable from main goes on after it). docs/reference/releasing.md, "A stable from a release branch".
 */

/** What a release commit changes: these files and nothing else. bun.lock holds no version of its own. */
export const RELEASE_FILES = ['package.json', 'CHANGELOG.md']

export const releaseBranchVersion = (branch) => /^release\/(\d+\.\d+\.\d+)$/.exec(branch ?? '')?.[1] ?? null

/**
 * The commits of `rev` that `main` does not hold, neither themselves nor as the same patch, the
 * release commit aside. `git` runs one git command and returns its output. A pick that had to be
 * changed to apply is another patch, so it is named here too: main never tested it.
 */
export function onlyOnBranch(git, rev, main) {
  return git(['rev-list', '--cherry-pick', '--left-only', `${rev}...${main}`]).split('\n').filter(Boolean)
    .filter((sha) => {
      const files = git(['diff-tree', '--no-commit-id', '--name-only', '-r', '-m', sha]).split('\n').filter(Boolean)
      return files.length === 0 || !files.every((f) => RELEASE_FILES.includes(f))
    })
}
