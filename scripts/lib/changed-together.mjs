/**
 * Which tests changed most often in the commits that changed these files: what a change may break when
 * nothing imports it (a server test and a browser spec reach the code through a running server).
 * `history`: `git log --no-merges --format=tformat:@ --name-only`, an "@" line and then the paths of each commit.
 * The count of a file that every commit changes says little, so it weighs less (its square root); a commit of
 * more than WIDE_COMMIT files says nothing. Returns the tests `isTest` holds for, likeliest first.
 * Measured 2026-12-29 on ten main CI runs: the first 8 server tests of a commit held 14 of the 22 it broke.
 */
export const WIDE_COMMIT = 60

export function changedTogether(history, changed, isTest) {
  const code = new Set(changed.filter((f) => !isTest(f)))
  const seen = new Map()
  const score = new Map()
  const together = new Map()
  for (const commit of history.split(/^@.*\n/m)) {
    const files = commit.split('\n').filter(Boolean)
    if (files.length > WIDE_COMMIT) continue
    const tests = files.filter(isTest)
    for (const f of files) {
      if (!code.has(f)) continue
      seen.set(f, (seen.get(f) ?? 0) + 1)
      const m = together.get(f) ?? new Map()
      together.set(f, m)
      for (const t of tests) m.set(t, (m.get(t) ?? 0) + 1)
    }
  }
  for (const [f, m] of together) for (const [t, n] of m) score.set(t, (score.get(t) ?? 0) + n / Math.sqrt(seen.get(f)))
  return [...score.keys()].sort((a, b) => score.get(b) - score.get(a) || a.localeCompare(b))
}
