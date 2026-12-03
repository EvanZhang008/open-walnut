/**
 * Every script reads a workflow run's jobs through scripts/lib/run-jobs.mjs, a page of at most 30.
 *
 * GitHub builds a page of a run's jobs, with their steps, in about a tenth of a second a job and
 * gives up at about ten seconds: a page of 100 answered HTTP 502 every time for CI run 47072312819
 * (97 jobs), and ci-start's follow-up failed on it four times in a row (2026-12-03, run
 * 47116849441: "running a leg of CI run 47072312819 again failed: gh: Server Error (HTTP 502)").
 * A page of 50 took 8 s, a page of 30 took 6 s. The class: a jobs page bigger than 30, or a script
 * that builds its own jobs URL (ci-red-range.mjs had its own, at 100 a page).
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { JOBS_PER_PAGE, MAX_PAGES, allJobs, jobsPage } from '../../scripts/lib/run-jobs.mjs'

const ROOT = path.resolve(import.meta.dirname, '../..')
const HELPER = 'scripts/lib/run-jobs.mjs'

function scriptFiles(dir: string): string[] {
  return fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap((e) => {
    const rel = path.join(dir, e.name)
    if (e.isDirectory()) return e.name === 'node_modules' ? [] : scriptFiles(rel)
    return /\.(?:mjs|cjs|js|ts)$/.test(e.name) ? [rel] : []
  })
}

/** Each line (1-based) that builds a URL of a run's jobs list; comment lines are left out. */
export function jobsUrls(src: string): number[] {
  const found: number[] = []
  src.split('\n').forEach((line, i) => {
    if (/^\s*(?:\*|\/\*|\/\/)/.test(line)) return
    if (/actions\/runs\/[^/\s'"`]*\/(?:attempts\/[^/\s'"`]*\/)?jobs(?:\?|[`'"])/.test(line)) found.push(i + 1)
  })
  return found
}

describe('a run\'s jobs are read 30 a page, through the one helper', () => {
  it('a page holds at most 30 jobs, and the bound still reads about 1000', () => {
    expect(JOBS_PER_PAGE).toBeLessThanOrEqual(30)
    expect(JOBS_PER_PAGE * MAX_PAGES).toBeGreaterThanOrEqual(1000)
    expect(jobsPage(5, 2)).toBe(`repos/{owner}/{repo}/actions/runs/5/jobs?per_page=${JOBS_PER_PAGE}&page=2`)
    expect(jobsPage(5, 1, 'acme/app')).toBe(`repos/acme/app/actions/runs/5/jobs?per_page=${JOBS_PER_PAGE}&page=1`)
  })

  it('97 jobs, the run that went 502, are read whole in four pages', () => {
    const jobs = Array.from({ length: 97 }, (_, i) => ({ name: `job ${i}` }))
    const pages: number[] = []
    const got = allJobs((n: number) => { pages.push(n); return { total_count: 97, jobs: jobs.slice((n - 1) * JOBS_PER_PAGE, n * JOBS_PER_PAGE) } })
    expect(got).toHaveLength(97)
    expect(pages).toEqual([1, 2, 3, 4])
  })

  it('the detector finds a jobs URL and leaves other run routes', () => {
    expect(jobsUrls('gh(`repos/${repo}/actions/runs/${runId}/jobs?per_page=100&page=${page}`)')).toEqual([1])
    expect(jobsUrls('a `actions/runs/${id}/attempts/${n}/jobs?per_page=50`')).toEqual([1])
    expect(jobsUrls('gh(`repos/{owner}/{repo}/actions/runs/${id}/rerun-failed-jobs`)')).toEqual([])
    expect(jobsUrls('gh(`repos/{owner}/{repo}/actions/jobs/${id}/rerun`)')).toEqual([])
    expect(jobsUrls(' * `page(n)` answers GitHub\'s `actions/runs/<id>/jobs` as parsed JSON.')).toEqual([])
  })

  it('no script but the helper builds a jobs URL', () => {
    const offenders = scriptFiles('scripts')
      .filter((f) => f !== HELPER)
      .flatMap((f) => jobsUrls(fs.readFileSync(path.join(ROOT, f), 'utf8')).map((n) => `${f}:${n}`))
    expect(offenders, `read a run's jobs with allJobs and jobsPage (${HELPER})`).toEqual([])
    expect(jobsUrls(fs.readFileSync(path.join(ROOT, HELPER), 'utf8')).length).toBe(1)
  })
})
