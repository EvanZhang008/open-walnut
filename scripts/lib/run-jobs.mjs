/**
 * Every job of one workflow run, page by page: GitHub lists at most 100 a page. CI's run holds
 * about 80 since it calls the binary matrix (2026-11-24), so a reader of the first page alone
 * would lose CI OK or a matrix row, and judge the run without it, the day the run passes 100.
 * Read by scripts/ci-gate.mjs, scripts/ci-runner-retry.mjs and scripts/lib/release-in-flight.mjs.
 *
 * `page(n, size)` answers `jobsPage(runId, n, repo, size)` (GitHub's `actions/runs/<id>/jobs`) as
 * parsed JSON, and throws what the request threw.
 *
 * A page holds 30 jobs, not GitHub's most of 100: GitHub builds a page of jobs with their steps
 * in about a tenth of a second a job and gives up at about ten seconds, so a page of 100 answered
 * HTTP 502 every time for CI run 47072312819 (97 jobs; 2026-12-03, ci-start's follow-up failed
 * on it four times in a row), while 50 took 8 s and 30 took 6 s.
 * A page GitHub still cannot build in time is read again smaller: CI run 47784752749 (101 jobs,
 * 26 browser legs; 2026-12-07) answered 502 at 30 a page every time and at 10 at once, and the
 * Release check's nightly pick failed on it (run 47874158997). The whole list is read again at the
 * next size of PAGE_SIZES (pages of one size line up from the first), a failure other than
 * GitHub's own (5xx, a timeout) is thrown at once, and the smallest size's failure is thrown. The
 * next list in the same process starts at the size that worked.
 * tests/scripts/run-jobs-page-size.test.ts holds the sizes and that every script reads jobs here.
 */
export const JOBS_PER_PAGE = 30
/** The sizes a jobs list is read at, the next one only when GitHub failed to build a page. */
export const PAGE_SIZES = [JOBS_PER_PAGE, 15, 10, 5]
/** A failure of GitHub's own building a page, which a smaller page may get past. */
export const PAGE_TOO_SLOW = /HTTP 50[0234]|Server Error|Bad Gateway|Gateway Time-?out|timed out|ETIMEDOUT/i
/** A bound, so an answer that never runs short cannot loop: 34 pages are about 1000 jobs. */
export const MAX_PAGES = 34

/** `repo` is `owner/name`; left out, gh fills in the repository it runs in. */
export const jobsPage = (runId, n, repo = '{owner}/{repo}', size = JOBS_PER_PAGE) => `repos/${repo}/actions/runs/${runId}/jobs?per_page=${size}&page=${n}`

function readAt(page, size) {
  const jobs = []
  for (let n = 1; n <= MAX_PAGES * Math.ceil(JOBS_PER_PAGE / size); n++) {
    const { jobs: got = [], total_count: total } = page(n, size) ?? {}
    jobs.push(...got)
    if (got.length < size || (Number.isFinite(total) && jobs.length >= total)) break
  }
  return jobs
}

/** The size the last list was read at, where the next one starts: a walk over 30 commits of
 * about 100-job runs would otherwise pay each failed size (its caller's retries too) again a run. */
let startAt = 0
/** Back to the first size (tests). */
export const resetPageSize = () => { startAt = 0 }

export function allJobs(page) {
  for (let i = startAt; ; i++) {
    try {
      const jobs = readAt(page, PAGE_SIZES[i])
      startAt = i
      return jobs
    } catch (err) {
      const text = `${err?.message ?? ''}\n${err?.stderr ?? ''}`
      if (i + 1 >= PAGE_SIZES.length || !PAGE_TOO_SLOW.test(text)) throw err
      process.stderr.write(`run-jobs: a page of ${PAGE_SIZES[i]} jobs failed (${text.trim().split('\n')[0].slice(0, 120)}); reading the list again ${PAGE_SIZES[i + 1]} a page\n`)
    }
  }
}
