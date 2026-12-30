/**
 * A CI leg GitHub never gave a machine is run again (scripts/ci-runner-retry.mjs, called by
 * scripts/ci-start.mjs on every ask). 2026-11-10, CI run 42851742614: the live update rehearsal
 * on macos-26 waited 21 minutes for a runner, was cancelled with no step run, and CI OK went red on
 * a commit nothing had tested. 2026-12-02, CI run 46841840074: two iOS UI shards waited two and a
 * half hours the same way beside legs that ran red, and nothing ran them. A leg that ran and failed
 * is never run again.
 */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { parse as parseYaml } from 'yaml'
import { MAX_ATTEMPT, WORKFLOWS, ghRetry, neverRan, planRetry, requiredLegPatterns } from '../../scripts/ci-runner-retry.mjs'
import { JOBS_PER_PAGE } from '../../scripts/lib/run-jobs.mjs'

const ROOT = path.resolve(__dirname, '../..')
const ciYml = fs.readFileSync(path.join(ROOT, '.github/workflows/ci.yml'), 'utf8')
const ci = parseYaml(ciYml) as { jobs: Record<string, { name?: string; needs?: string[]; uses?: string; strategy?: { matrix?: Record<string, unknown> } }> }
const patterns = requiredLegPatterns(ciYml)

type Job = { id: number; name: string; conclusion: string; runner_name: string; steps: { name: string; conclusion: string | null; status?: string; started_at?: string }[] }
const ran = (id: number, name: string, conclusion = 'success'): Job => ({ id, name, conclusion, runner_name: `GitHub Actions ${id}`, steps: [{ name: 'Set up job', conclusion: 'success' }] })
/** A leg whose machine died: GitHub ended it at its limit with this step still going, as its API lists it. */
const lost = (id: number, name: string, step: string): Job => ({ id, name, conclusion: 'cancelled', runner_name: `GitHub Actions ${id}`, steps: [
  { name: 'Set up job', conclusion: 'success', status: 'completed', started_at: '2026-12-29T18:52:20Z' },
  { name: step, conclusion: null, status: 'in_progress', started_at: '2026-12-29T18:53:11Z' },
  { name: 'A later step', conclusion: null, status: 'pending' }] })
const dropped = (id: number, name: string): Job => ({ id, name, conclusion: 'cancelled', runner_name: '', steps: [] })

// Run 42851742614's jobs that matter here, as GitHub listed them.
const run42851742614 = (): Job[] => [
  ran(1, 'Lint & build'),
  ran(2, 'Release rehearsal (macos-26)'),
  ran(3, 'Release rehearsal, field update (macos-26)'),
  ran(4, 'Release rehearsal, live update (ubuntu-24.04)'),
  dropped(130007400115, 'Release rehearsal, live update (macos-26)'),
  ran(5, 'Archive (darwin-x64)'),
  ran(6, 'iOS app (unit)', 'failure'),
  ran(7, 'iOS app (ui 1/3)', 'failure'),
  ran(8, 'Browser baseline', 'failure'),
  ran(9, 'CI OK', 'failure'),
]

describe('the legs CI OK needs', () => {
  it('are read from ci.yml the way GitHub names them', () => {
    const gate = Object.values(ci.jobs).find((j) => j.name === 'CI OK')!
    expect(patterns).toHaveLength(gate.needs!.length)
    for (const key of gate.needs!) {
      const job = ci.jobs[key]
      // A leg's name with each matrix expression filled in with something; a called
      // workflow's jobs are "<the calling job's name> / <their own>".
      const name = (job.name ?? key).replace(/\$\{\{.*?\}\}/g, 'x') + (job.uses ? ' / x' : '')
      expect(patterns.some((p) => p.test(name)), key).toBe(true)
    }
    for (const name of ['Release rehearsal, live update (macos-26)', 'Archive (darwin-x64)', 'Lint & build']) expect(patterns.some((p) => p.test(name)), name).toBe(true)
  })

  it('leave out the report-only jobs', () => {
    for (const name of ['iOS app (unit)', 'iOS app (ui 2/3)', 'Browser baseline', 'CI OK']) expect(patterns.some((p) => p.test(name)), name).toBe(false)
  })
})

describe('planRetry', () => {
  it('runs again the one required leg that got no runner, the 2026-11-10 run', () => {
    expect(neverRan(dropped(1, 'x'))).toBe(true)
    expect(neverRan(ran(1, 'x', 'cancelled'))).toBe(false)
    expect(planRetry(run42851742614(), patterns, 1)).toMatchObject({ action: 'job', ids: [130007400115] })
    expect(planRetry(run42851742614(), patterns, 2)).toMatchObject({ action: 'job' })
  })

  it('runs every failed job again when several required legs got no runner and nothing else is red', () => {
    const quiet = run42851742614().filter((j) => !['iOS app (unit)', 'iOS app (ui 1/3)', 'Browser baseline'].includes(j.name))
    expect(planRetry([...quiet, dropped(10, 'Release rehearsal (ubuntu-24.04)')], patterns, 1)).toMatchObject({ action: 'failed' })
  })

  it('runs them one per attempt when a report-only job is red, so "rerun failed jobs" never runs it again', () => {
    // The iOS UI shards are red on their own (six macOS runners): a dropped leg must not bring them back.
    const jobs = [...run42851742614(), dropped(10, 'Release rehearsal (ubuntu-24.04)')]
    expect(planRetry(jobs, patterns, 1)).toMatchObject({ action: 'job', ids: [130007400115] })
    // The next attempt: the first is green now, the second is run.
    const next = jobs.map((j) => (j.id === 130007400115 ? ran(j.id, j.name) : j))
    expect(planRetry(next, patterns, 2)).toMatchObject({ action: 'job', ids: [10] })
  })

  it('runs CI OK again alone when every required leg passed after it judged them', () => {
    // A leg's rerun that did not take CI OK along (a called workflow's job) leaves CI OK red on legs
    // that all passed now.
    const after = run42851742614().map((j) => (j.id === 130007400115 ? ran(j.id, j.name) : j))
    expect(planRetry(after, patterns, 2)).toMatchObject({ action: 'job', ids: [9], names: ['CI OK'] })
    // Not when a required leg was skipped: CI OK is right to be red then.
    const skipped = after.map((j) => (j.name === 'Archive (darwin-x64)' ? { ...j, conclusion: 'skipped' } : j))
    expect(planRetry(skipped, patterns, 2).action).toBe('none')
  })

  it('runs a leg that got no runner again beside a leg that ran red, and never the red one', () => {
    // A run of main runs to the end: the red leg stays red, the dropped one still runs.
    for (const red of [ran(11, 'Test (slow)', 'failure'), ran(12, 'Release rehearsal (ubuntu-24.04)', 'cancelled')]) {
      expect(planRetry([...run42851742614(), red], patterns, 1), red.name).toMatchObject({ action: 'job', ids: [130007400115] })
    }
  })

  it('runs a leg whose machine died under it again, whatever step it was in, beside red ones too', () => {
    const green = run42851742614().map((j) => (j.id === 130007400115 ? ran(j.id, j.name) : j))
    for (const step of ['Run actions/checkout@v5', 'Run actions/cache@v4', 'Run actions/download-artifact@v4', 'Run bun scripts/build-binary.mjs --all']) {
      const jobs = [...green.filter((j) => j.name !== 'Archive (darwin-x64)'), lost(31, 'Archive (darwin-x64)', step)]
      expect(planRetry(jobs, patterns, 1), step).toMatchObject({ action: 'job', ids: [31], why: 'Archive (darwin-x64) lost its runner' })
      expect(planRetry([...jobs, ran(32, 'Test (quick 1/8)', 'failure')], patterns, 1), step).toMatchObject({ action: 'job', ids: [31], ranRed: true })
      expect(planRetry(jobs, patterns, MAX_ATTEMPT).action).toBe('none')
    }
  })

  it('never takes a leg our own code hung for one that lost its machine: its steps are finished', () => {
    // CI run 52495348418, "Test (e2e 3/12)": the limit ended the test step, and the machine said so.
    const cut: Job = { ...ran(33, 'Test (e2e 3/12)', 'cancelled'), steps: [{ name: 'e2e tests', conclusion: 'cancelled', status: 'completed', started_at: '2026-12-29T10:35:00Z' }] }
    const green = run42851742614().map((j) => (j.id === 130007400115 ? ran(j.id, j.name) : j))
    expect(planRetry([...green, cut], patterns, 1).action).toBe('none')
  })

  it('runs a report-only leg that got no runner again, the 2026-12-02 run: two iOS UI shards, CI OK red on legs that ran', () => {
    const jobs = [
      ...run42851742614().filter((j) => j.id !== 130007400115),
      ran(11, 'Test (slow)', 'failure'),
      dropped(143324192544, 'iOS app (ui 9/9)'),
      dropped(143324192982, 'iOS app (ui 8/9)'),
    ]
    expect(planRetry(jobs, patterns, 1)).toMatchObject({ action: 'job', ids: [143324192544] })
    const next = jobs.map((j) => (j.id === 143324192544 ? ran(j.id, j.name) : j))
    expect(planRetry(next, patterns, 2)).toMatchObject({ action: 'job', ids: [143324192982] })
    // And when CI OK passed: a report-only leg that never ran is still a leg the run did not run.
    const green = jobs.map((j) => (j.name === 'CI OK' || j.id === 11 ? { ...j, conclusion: 'success' } : j))
    expect(planRetry(green, patterns, 1)).toMatchObject({ action: 'job', ids: [143324192544] })
  })

  it('takes the legs in turn: four starved beside a red one each get an attempt, the 2026-12-24 run', () => {
    // CI run 51645084293: attempts 2 to 5 all took the first of these, and GitHub had no machine each time.
    const at = (id: number, name: string, completed_at: string) => ({ ...dropped(id, name), completed_at })
    let jobs = [
      ran(1, 'Test (quick 1/8)', 'failure'),
      at(2, 'Release rehearsal (macos-26)', '2026-12-24T19:37:53Z'),
      at(3, 'Release rehearsal, field update (macos-26, 1 of 1)', '2026-12-24T20:03:29Z'),
      at(4, 'Release rehearsal, live update (macos-26)', '2026-12-24T19:40:33Z'),
      at(5, 'Binary matrix / macos-26 (walnut-darwin-arm64)', '2026-12-24T20:19:05Z'),
      ran(9, 'CI OK', 'failure'),
    ]
    const taken: string[] = []
    for (let attempt = 1; attempt < MAX_ATTEMPT; attempt++) {
      const plan = planRetry(jobs, patterns, attempt)
      expect(plan.action).toBe('job')
      taken.push(plan.names![0])
      // A machine never comes: the leg ends again, now the latest.
      jobs = jobs.map((j) => (j.id === plan.ids![0] ? at(j.id, j.name, `2026-12-24T2${attempt}:30:00Z`) : j))
    }
    expect(new Set(taken).size).toBe(4)
    expect(taken[0]).toBe('Release rehearsal (macos-26)')
  })

  it('takes a required leg that got no runner before a report-only one', () => {
    const jobs = [...run42851742614(), dropped(5, 'iOS app (ui 1/9)')].sort((a, b) => a.id - b.id)
    expect(planRetry(jobs, patterns, 1)).toMatchObject({ action: 'job', ids: [130007400115] })
  })

  it('leaves a run alone when every leg ran, or it already ran again four times', () => {
    const all = run42851742614().map((j) => (j.id === 130007400115 ? ran(j.id, j.name, 'failure') : j))
    expect(planRetry(all, patterns, 1).action).toBe('none')
    const green = all.map((j) => ({ ...j, conclusion: 'success' }))
    expect(planRetry(green, patterns, 1).action).toBe('none')
    expect(planRetry(run42851742614(), patterns, MAX_ATTEMPT).action).toBe('none')
  })
})

// Binary matrix run 43036597217 (2026-11-11): macos-15 got no runner. Since 2026-11-24 its rows are
// jobs of CI's own run (ci.yml calls the matrix, CI OK needs it), named as GitHub names a called
// workflow's jobs, so a dropped row is a required CI leg like any other.
describe('the binary matrix, inside CI\'s run', () => {
  const rows = (): Job[] => [
    ...run42851742614().filter((j) => j.name !== 'Release rehearsal, live update (macos-26)'),
    ran(20, 'Binary matrix / Build the files'), ran(21, 'Binary matrix / ubuntu:24.04 (walnut-linux-x64)'),
    dropped(130579022498, 'Binary matrix / macos-15 (walnut-darwin-arm64)'),
  ]

  it('its rows are required legs, its own name alone is not a job', () => {
    for (const name of ['Binary matrix / Build the files', 'Binary matrix / macos-15 (walnut-darwin-arm64)', 'Binary matrix / centos 7 VM (kernel 3.10)']) {
      expect(patterns.some((p) => p.test(name)), name).toBe(true)
    }
    // A job of the same name outside the call (a report-only one, say) is not one of them.
    expect(patterns.some((p) => p.test('Binary matrix (x)'))).toBe(false)
  })

  it('runs again the one row that got no runner, alone: the red iOS jobs are not run again', () => {
    expect(planRetry(rows(), patterns, 1)).toMatchObject({ action: 'job', ids: [130579022498], names: ['Binary matrix / macos-15 (walnut-darwin-arm64)'] })
    // GitHub's docs promise the job's dependents, not the caller's CI OK: if CI OK stayed red, the
    // next attempt runs it again.
    const after = rows().map((j) => (j.id === 130579022498 ? ran(j.id, j.name) : j))
    expect(planRetry(after, patterns, 2)).toMatchObject({ action: 'job', names: ['CI OK'] })
  })

  it('never runs again a row that ran and did not pass, the 2026-11-11 run with its hung VM', () => {
    const hung = ran(22, 'Binary matrix / centos 7 VM (kernel 3.10)', 'cancelled')
    expect(planRetry([...rows(), hung], patterns, 1)).toMatchObject({ action: 'job', ids: [130579022498] })
    const after = [...rows(), hung].map((j) => (j.id === 130579022498 ? ran(j.id, j.name) : j))
    expect(planRetry(after, patterns, 2).action).toBe('none')
    expect(planRetry(rows(), patterns, MAX_ATTEMPT).action).toBe('none')
  })

  it('a build that got no runner is run again: GitHub runs again the rows that need it', () => {
    const jobs = [...rows().filter((j) => j.id !== 130579022498 && j.id !== 20 && j.id !== 21), dropped(23, 'Binary matrix / Build the files'),
      { ...ran(24, 'Binary matrix / macos-15 (walnut-darwin-arm64)'), conclusion: 'skipped' }]
    expect(planRetry(jobs, patterns, 1)).toMatchObject({ action: 'job', ids: [23] })
  })
})

describe('the script against a fake gh', () => {
  it('reads every page of the run\'s jobs and runs again the matrix row on the second page', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-runner-retry-'))
    try {
      // One page and one more job: CI OK and report-only legs fill page 1, the dropped row is on page 2.
      const legs = JOBS_PER_PAGE - 1
      const page1 = [ran(9, 'CI OK', 'failure'), ...Array.from({ length: legs }, (_, i) => ran(1000 + i, `Browser (${i + 1}/${legs})`))]
      const page2 = [dropped(777, 'Binary matrix / macos-15 (walnut-darwin-arm64)')]
      fs.writeFileSync(path.join(tmp, 'pages.json'), JSON.stringify({ 1: page1, 2: page2 }))
      const bin = path.join(tmp, 'bin')
      fs.mkdirSync(bin)
      fs.writeFileSync(path.join(bin, 'gh'), `#!${process.execPath}
const fs = require('fs'), path = require('path')
const dir = ${JSON.stringify(tmp)}
const args = process.argv.slice(2)
fs.appendFileSync(path.join(dir, 'calls.log'), args.join(' ') + '\\n')
if (args.includes('POST')) process.exit(0)
const m = /runs\\/123\\/jobs\\?per_page=${JOBS_PER_PAGE}&page=(\\d+)/.exec(args[1])
if (!m) { process.stderr.write('unexpected ' + args.join(' ')); process.exit(1) }
const pages = JSON.parse(fs.readFileSync(path.join(dir, 'pages.json'), 'utf8'))
process.stdout.write(JSON.stringify({ total_count: ${JOBS_PER_PAGE + 1}, jobs: pages[m[1]] ?? [] }))
`, { mode: 0o755 })
      execFileSync(process.execPath, [path.join(ROOT, 'scripts/ci-runner-retry.mjs'), '123', '1', 'CI'], {
        encoding: 'utf8', env: { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH}` }, stdio: ['ignore', 'pipe', 'pipe'],
      })
      const calls = fs.readFileSync(path.join(tmp, 'calls.log'), 'utf8').trim().split('\n')
      expect(calls).toEqual([
        `api repos/{owner}/{repo}/actions/runs/123/jobs?per_page=${JOBS_PER_PAGE}&page=1`,
        `api repos/{owner}/{repo}/actions/runs/123/jobs?per_page=${JOBS_PER_PAGE}&page=2`,
        'api -X POST repos/{owner}/{repo}/actions/jobs/777/rerun',
      ])
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })
})

describe('who runs it', () => {
  it('scripts/ci-start.mjs on every ask, with no workflow of its own: a run of main starts no workflow_run', () => {
    expect(Object.keys(WORKFLOWS)).toEqual(['CI'])
    expect(fs.existsSync(path.join(ROOT, '.github/workflows/ci-runner-retry.yml'))).toBe(false)
    const start = fs.readFileSync(path.join(ROOT, 'scripts/ci-start.mjs'), 'utf8')
    expect(start).toMatch(/import \{[^}]*\bplanRetry\b[^}]*\bstartRetry\b[^}]*\} from '\.\/ci-runner-retry\.mjs'/)
  })
})

describe('an Apple silicon leg run again asks GitHub\'s other Apple silicon image', () => {
  // Nine runs of main to 2026-12-24: CI OK's six Apple silicon legs asked for a machine 80 times and
  // got none 51 times (CI run 51343568704: five legs, four attempts each, not one machine).
  type Mac = { needs?: string | string[]; uses?: string; 'runs-on'?: string; strategy?: { matrix?: { os?: string[]; include?: Array<Record<string, string>> } } }
  const jobsOf = (file: string) => (parseYaml(fs.readFileSync(path.join(ROOT, file), 'utf8')) as { jobs: Record<string, Mac> }).jobs
  const OS = "${{ matrix.os == 'macos-26' && github.run_attempt > 1 && 'xcode-27' || matrix.os }}"
  const FILE = "${{ inputs.files == '' && matrix.file == 'walnut-darwin-arm64' && github.run_attempt > 2 && 'xcode-27' || matrix.runner }}"
  const armMac = (label: unknown) => /^macos-\d+$/.test(String(label))

  it('every leg CI OK needs that has an Apple silicon row does, the called workflow\'s too', () => {
    const all = jobsOf('.github/workflows/ci.yml')
    const needed = Object.entries(all).filter(([k]) => (all['ci-ok']!.needs as string[]).includes(k))
      .flatMap(([k, j]) => (j.uses ? Object.entries(jobsOf(j.uses)).map(([n, x]) => [`${k}/${n}`, x] as const) : [[k, j] as const]))
    const macs = needed.filter(([, j]) => armMac(j['runs-on']) || (j.strategy?.matrix?.os ?? []).some(armMac)
      || (j.strategy?.matrix?.include ?? []).some((row) => armMac(row.os) || armMac(row.runner)))
    expect(Object.fromEntries(macs.map(([k, j]) => [k, j['runs-on']]))).toEqual({
      onboarding: OS, rehearsal: OS, field: OS, live: OS, 'binary-matrix/macos': FILE,
    })
  })

  it('what a release publishes is tried on the systems it names, never the other image', () => {
    expect(FILE).toContain("inputs.files == '' &&")
    expect(jobsOf('.github/workflows/release.yml')['promote-smoke']!['runs-on']).toBe('${{ matrix.os }}')
    for (const [name, j] of Object.entries(jobsOf('.github/workflows/release-archives.yml'))) expect(String(j['runs-on']), name).not.toContain('xcode')
  })

  it('so do the Mac joins and the Mac windows, which are run again the same way', () => {
    const job = "${{ github.run_attempt > 1 && 'xcode-27' || 'macos-26' }}"
    expect(jobsOf('.github/workflows/fresh-mac-join.yml').join!['runs-on']).toBe(job)
    const nightly = Object.values(jobsOf('.github/workflows/nightly-extra-tests.yml')) as Array<Mac & { name?: string }>
    expect(nightly.find((j) => j.name === 'Mac app windows (update, pop-out)')!['runs-on']).toBe(job)
  })

  it('a job that may run on the other image says so when it does', () => {
    for (const f of ['ci.yml', 'binary-matrix.yml', 'fresh-mac-join.yml', 'nightly-extra-tests.yml']) {
      for (const [name, j] of Object.entries(jobsOf(`.github/workflows/${f}`)) as Array<[string, Mac & { steps?: Array<{ run?: string }> }]>) {
        if (!String(j['runs-on']).includes('xcode-27')) continue
        expect(j.steps!.some((s) => s.run?.startsWith('bash scripts/ci/mac-system.sh ')), `${f} ${name}`).toBe(true)
      }
    }
  })

  it('leaves attempts to spare: the binary matrix asks for its own system twice first', () => {
    expect(MAX_ATTEMPT).toBeGreaterThan(3)
  })
})

describe('gh calls ride out GitHub\'s own errors', () => {
  // 2026-11-11, run 43089327630: `gh: Server Error (HTTP 502)` during an Actions outage ended the job.
  const fail = (text: string) => Object.assign(new Error(`Command failed: gh api\n${text}`), { stderr: text })
  const noSleep = () => {}

  it('a 502, a 429 or a dropped connection is tried again, then the answer is returned', () => {
    for (const text of ['gh: Server Error (HTTP 502)', 'gh: HTTP 429: rate limited', 'read ECONNRESET', 'error connecting to api.github.com']) {
      let calls = 0
      const out = ghRetry(() => { if (++calls < 3) throw fail(text); return '{"jobs":[]}' }, ['api', 'x'], { sleep: noSleep })
      expect(out).toBe('{"jobs":[]}')
      expect(calls).toBe(3)
    }
  })

  it('stops after its tries and throws the last error', () => {
    let calls = 0
    expect(() => ghRetry(() => { calls++; throw fail('gh: Server Error (HTTP 503)') }, ['api', 'x'], { tries: 4, sleep: noSleep })).toThrow(/503/)
    expect(calls).toBe(4)
  })

  it('any other error is thrown at once', () => {
    let calls = 0
    expect(() => ghRetry(() => { calls++; throw fail('gh: Not Found (HTTP 404)') }, ['api', 'x'], { sleep: noSleep })).toThrow(/404/)
    expect(calls).toBe(1)
  })

  it('a rerun whose first answer was lost and is then refused counts as done', () => {
    let calls = 0
    const run = () => { if (++calls === 1) throw fail('gh: Server Error (HTTP 502)'); throw fail('gh: This job is already running (HTTP 403)') }
    expect(ghRetry(run, ['api', '-X', 'POST', 'jobs/1/rerun'], { sleep: noSleep })).toBe('')
    expect(calls).toBe(2)
  })

  it('every gh call of the script goes through it', () => {
    const src = fs.readFileSync(path.join(ROOT, 'scripts/ci-runner-retry.mjs'), 'utf8')
    expect(src.match(/execFileSync\('gh'/g)?.length).toBe(1)
    expect(src).toMatch(/return ghRetry\(\(a\) => execFileSync\('gh'/)
  })
})
