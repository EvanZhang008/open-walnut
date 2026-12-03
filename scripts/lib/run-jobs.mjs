/**
 * Every job of one workflow run, page by page: GitHub lists at most 100 a page. CI's run holds
 * about 80 since it calls the binary matrix (2026-11-24), so a reader of the first page alone
 * would lose CI OK or a matrix row, and judge the run without it, the day the run passes 100.
 * Read by scripts/ci-gate.mjs, scripts/ci-runner-retry.mjs and scripts/lib/release-in-flight.mjs.
 *
 * `page(n)` answers `jobsPage(runId, n)` (GitHub's `actions/runs/<id>/jobs`) as parsed JSON.
 *
 * A page holds 30 jobs, not GitHub's most of 100: GitHub builds a page of jobs with their steps
 * in about a tenth of a second a job and gives up at about ten seconds, so a page of 100 answered
 * HTTP 502 every time for CI run 47072312819 (97 jobs; 2026-12-03, ci-start's follow-up failed
 * on it four times in a row), while 50 took 8 s and 30 took 6 s.
 * tests/scripts/run-jobs-page-size.test.ts holds the size and that every script reads jobs here.
 */
export const JOBS_PER_PAGE = 30
/** A bound, so an answer that never runs short cannot loop: 34 pages are about 1000 jobs. */
export const MAX_PAGES = 34

/** `repo` is `owner/name`; left out, gh fills in the repository it runs in. */
export const jobsPage = (runId, n, repo = '{owner}/{repo}') => `repos/${repo}/actions/runs/${runId}/jobs?per_page=${JOBS_PER_PAGE}&page=${n}`

export function allJobs(page) {
  const jobs = []
  for (let n = 1; n <= MAX_PAGES; n++) {
    const { jobs: got = [], total_count: total } = page(n) ?? {}
    jobs.push(...got)
    if (got.length < JOBS_PER_PAGE || (Number.isFinite(total) && jobs.length >= total)) break
  }
  return jobs
}
