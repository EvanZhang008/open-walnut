/**
 * Every script reads a workflow run's jobs through scripts/lib/run-jobs.mjs, a page of at most 30.
 *
 * GitHub builds a page of a run's jobs, with their steps, in about a tenth of a second a job and
 * gives up at about ten seconds: a page of 100 answered HTTP 502 every time for CI run 47072312819
 * (97 jobs), and ci-start's follow-up failed on it four times in a row (2026-12-03, run
 * 47116849441: "running a leg of CI run 47072312819 again failed: gh: Server Error (HTTP 502)").
 * A page of 50 took 8 s, a page of 30 took 6 s. The class: a jobs page bigger than 30, or a script
 * that builds its own jobs URL (ci-red-range.mjs had its own, at 100 a page).
 * 2026-12-07: CI run 47784752749 (101 jobs) answered 502 at 30 a page every time and at 10 at once,
 * and the Release check's nightly pick failed on it (run 47874158997): a page GitHub cannot build
 * is read again smaller, and every reader passes the size on.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { JOBS_PER_PAGE, MAX_PAGES, PAGE_SIZES, allJobs, jobsPage, resetPageSize } from '../../scripts/lib/run-jobs.mjs'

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
  beforeEach(() => resetPageSize())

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

  const BAD_GATEWAY = Object.assign(new Error('Command failed: gh api repos/o/r/actions/runs/47784752749/jobs?per_page=30&page=1'), { stderr: 'gh: Server Error (HTTP 502)\n' })
  /** 101 jobs that GitHub answers only `fits` or fewer a page; every call recorded as [page, size]. */
  const slowRun = (fits: number, err: Error = BAD_GATEWAY) => {
    const jobs = Array.from({ length: 101 }, (_, i) => ({ name: `job ${i}` }))
    const calls: Array<[number, number]> = []
    const page = (n: number, size: number) => {
      calls.push([n, size])
      if (size > fits) throw err
      return { total_count: 101, jobs: jobs.slice((n - 1) * size, n * size) }
    }
    return { page, calls }
  }

  it('a run whose page of 30 GitHub cannot build is read whole again at a smaller size', () => {
    const { page, calls } = slowRun(10)
    const got = allJobs(page)
    expect(got.map((j: { name: string }) => j.name)).toEqual(Array.from({ length: 101 }, (_, i) => `job ${i}`))
    expect(calls.slice(0, 2)).toEqual([[1, 30], [1, 15]])
    expect(calls.slice(2).every(([, size]) => size === 10)).toBe(true)
    expect(calls.slice(2).map(([n]) => n)).toEqual(Array.from({ length: 11 }, (_, i) => i + 1))
  })

  it('the next list starts at the size that worked, not at 30 again', () => {
    allJobs(slowRun(10).page)
    const next = slowRun(10)
    expect(allJobs(next.page)).toHaveLength(101)
    expect(next.calls.every(([, size]) => size === 10)).toBe(true)
  })

  it('a failure that is not GitHub building the page is thrown at once, and so is the smallest size\'s', () => {
    const denied = Object.assign(new Error('Command failed'), { stderr: 'gh: Not Found (HTTP 404)\n' })
    const notFound = slowRun(0, denied)
    expect(() => allJobs(notFound.page)).toThrow('Command failed')
    expect(notFound.calls).toEqual([[1, 30]])
    const never = slowRun(0)
    expect(() => allJobs(never.page)).toThrow(BAD_GATEWAY)
    expect(never.calls.map(([, size]) => size)).toEqual(PAGE_SIZES)
  })

  it('every reader hands allJobs\'s size to jobsPage', () => {
    const calls = scriptFiles('scripts').filter((f) => f !== HELPER).flatMap((f) => fs.readFileSync(path.join(ROOT, f), 'utf8').split('\n')
      .map((line, i) => ({ line, at: `${f}:${i + 1}` })).filter(({ line }) => /\ballJobs\(/.test(line) && !/^\s*(\*|\/\/|import )/.test(line)))
    expect(calls.length).toBeGreaterThanOrEqual(5)
    const sized = /allJobs\(\(\s*(\w+)\s*,\s*(\w+)\s*\)\s*=>.*jobsPage\([^)]*,\s*\2\s*\)/
    expect(calls.filter(({ line }) => !sized.test(line)).map(({ at, line }) => `${at}: ${line.trim()}`)).toEqual([])
  })
})
