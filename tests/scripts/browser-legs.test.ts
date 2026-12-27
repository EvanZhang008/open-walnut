/**
 * CI's browser legs run the spec files scripts/browser-legs.mjs deals them, by time.
 *
 * 2026-11-25 (run 45707758565): Playwright's own --shard=N/16 split by test count, the host
 * fixture specs (one at a time, about 70 minutes) all fell in shard 16, which ran out of time on
 * every run with 112 tests never finished, and six other shards ran over too. Pins that every spec
 * the main config runs is in exactly one leg, each in the group playwright.config.ts gives it,
 * that no leg's plan is longer than its budget, and that ci.yml runs the planned lists, as many
 * as the plan asks for (2026-12-08: a fixed matrix of 26 went red when new specs outgrew it).
 */
import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { parse as parseYaml } from 'yaml'
import {
  DEFAULT_SECONDS_PER_TEST, LEG_BUDGET_SECONDS, MAX_LEGS, TEST_DIR, TIMES_FILE, WALL_FACTOR, WORKERS, compareWithList, deal, fileArg, listedFiles, legSeconds, legsNeeded, plan, readTimes, specFiles, timesFromReports, weigh,
} from '../../scripts/browser-legs.mjs'
import { HOST_FIXTURE_CALL, SIGN_IN_CALL, specsCalling } from '../e2e/browser/one-at-a-time-specs'
import { sideConfigSpecs } from '../e2e/browser/side-config-specs'
import { localImports } from '../helpers/script-imports'

const ROOT = path.resolve(__dirname, '../..')
const DIR = path.join(ROOT, TEST_DIR)
type Step = { run?: string; name?: string; id?: string; uses?: string; with?: Record<string, string>; env?: Record<string, string> }
const ci = parseYaml(fs.readFileSync(path.join(ROOT, '.github/workflows/ci.yml'), 'utf8')) as {
  jobs: Record<string, { name?: string; needs?: string | string[]; outputs?: Record<string, string>; strategy?: { matrix?: { shard?: unknown } }; steps: Step[] }>
}
/** The legs CI runs: the plan's own count, which ci.yml reads from job browser-legs on every run. */
const LEGS = legsNeeded().legs as number // null when none fits
const CLI = path.join(ROOT, 'scripts/browser-legs.mjs')
const needsOf = (job: string) => [ci.jobs[job]!.needs ?? []].flat()
type Spec = { file: string; group: 'host' | 'signIn' | 'parallel'; tests: number }

describe('specFiles: the specs the main config runs, in its groups', () => {
  const specs = specFiles() as Spec[]
  const names = (g: string) => specs.filter((s) => s.group === g).map((s) => `**/${s.file}`).sort()

  it('is every spec file but the side configs\' and the local ones', () => {
    const side = new Set(sideConfigSpecs(DIR).map((g) => g.replace('**/', '')))
    const all = fs.readdirSync(DIR).filter((f) => f.endsWith('.spec.ts') && !f.endsWith('.local.spec.ts') && !side.has(f)).sort()
    expect(specs.map((s) => s.file)).toEqual(all)
    expect(specs.length).toBeGreaterThan(500)
  })

  it('puts the host fixture and sign-in specs in their one-at-a-time groups, as playwright.config.ts does', () => {
    const side = new Set(sideConfigSpecs(DIR))
    const host = specsCalling(DIR, HOST_FIXTURE_CALL).filter((g) => !side.has(g)).sort()
    expect(names('host')).toEqual(host)
    expect(names('signIn')).toEqual(specsCalling(DIR, SIGN_IN_CALL).filter((g) => !host.includes(g) && !side.has(g)).sort())
    expect(host.length).toBeGreaterThan(10)
  })
})

describe('deal', () => {
  const spec = (file: string, group: Spec['group'], seconds: number) => ({ file, group, seconds, tests: 1 })

  it('lasts as long as a leg\'s longest one-at-a-time chain or its share of the work', () => {
    expect(legSeconds({ host: 600, signIn: 0, parallel: 400 }, 4)).toBe(600)
    expect(legSeconds({ host: 100, signIn: 100, parallel: 3800 }, 4)).toBe(1000)
  })

  it('spreads the one-at-a-time specs over the legs instead of chaining them on one', () => {
    // The 2026-11-25 shape: 29 host fixture files of about 145 s each, after the parallel ones.
    const specs = [
      ...Array.from({ length: 29 }, (_, i) => spec(`host-${String(i).padStart(2, '0')}.spec.ts`, 'host', 145)),
      ...Array.from({ length: 200 }, (_, i) => spec(`p-${String(i).padStart(3, '0')}.spec.ts`, 'parallel', 300)),
    ]
    const legs = deal(specs, 8, 4)
    expect(Math.max(...legs.map((l) => l.host))).toBeLessThanOrEqual(4 * 145)
    const secs = legs.map((l) => legSeconds(l, 4))
    expect(Math.max(...secs) - Math.min(...secs)).toBeLessThanOrEqual(300 / 4 + 145)
    // A leg's estimate is its wall time: the work over the workers, times the measured overhead.
    for (const l of legs) expect(l.seconds).toBe(Math.round(WALL_FACTOR * legSeconds(l, 4)))
    expect(legs.flatMap((l) => l.files).sort()).toEqual(specs.map((s) => s.file).sort())
  })

  it('is the same split whatever order the files come in', () => {
    const specs = Array.from({ length: 50 }, (_, i) => spec(`s-${i}.spec.ts`, i % 7 ? 'parallel' : 'host', 100 + (i % 5) * 10))
    expect(deal([...specs].reverse(), 5)).toEqual(deal(specs, 5))
  })
})

describe('the plan for ci.yml\'s browser legs', () => {
  // With no count that fits, the case below says so; the split of the most legs keeps this file running till then.
  const legs = plan(LEGS ?? MAX_LEGS)

  it('runs every spec file once', () => {
    const files = legs.flatMap((l) => l.files)
    expect(new Set(files).size).toBe(files.length)
    expect(files.sort()).toEqual((specFiles() as Spec[]).map((s) => s.file).sort())
    for (const l of legs) expect(l.files.length, `leg ${l.leg}`).toBeGreaterThan(0)
  })

  it('names each file to Playwright so that it picks that one file only', () => {
    // Playwright reads a plain file argument as a case-insensitive regular expression over the
    // whole path (forceRegExp): an argument that also matched another spec would run it twice.
    const read = (file: string) => new RegExp(fileArg(file), 'i')
    expect(read('board.spec.ts').test(path.join(DIR, 'board.spec.ts'))).toBe(true)
    expect(read('board.spec.ts').test(path.join(DIR, 'my-board.spec.ts'))).toBe(false)
    const paths = (specFiles() as Spec[]).map((s) => path.join(DIR, s.file))
    for (const file of legs.flatMap((l) => l.files)) {
      const re = read(file)
      expect(paths.filter((p) => re.test(p)), file).toEqual([path.join(DIR, file)])
    }
  })

  it('keeps every leg inside its budget: the plan adds a leg when one outgrows it', () => {
    expect(LEGS, `not even ${MAX_LEGS} browser legs fit the budget: put the newest main CI run's times in ${TIMES_FILE} first (artifact browser-spec-times); if that is not enough, raise MAX_LEGS with the browser job's max-parallel for a pull request`).not.toBeNull()
    expect(LEGS).toBeLessThanOrEqual(MAX_LEGS)
    // The fewest that fit: one leg fewer runs over (or leaves a leg empty).
    if (LEGS > 1) expect(legsNeeded(ROOT, LEGS - 1).legs).toBeNull()
    const longest = Math.max(...legs.map((l) => l.seconds))
    expect(legsNeeded().seconds).toBe(longest)
    expect(longest, `the longest browser leg is planned at ${Math.round(longest / 60)} min`).toBeLessThanOrEqual(LEG_BUDGET_SECONDS)
    // The run's own limit (ci.yml, --global-timeout of 45 minutes) leaves room for a slow leg:
    // leg 1 of run 46327693909 needed about 1.55 times its plan.
    expect(LEG_BUDGET_SECONDS * 1.6).toBeLessThanOrEqual(45 * 60)
    // Most of the weight is measured, not guessed.
    const times = readTimes()
    const specs = specFiles() as Spec[]
    expect(specs.filter((x) => times[x.file]).length / specs.length).toBeGreaterThan(0.8)
  })

  it('weighs a measured file by its time and an unmeasured one by its tests', () => {
    const s = { file: 'x.spec.ts', group: 'host' as const, tests: 3 }
    expect(weigh(s, {})).toBe(3 * DEFAULT_SECONDS_PER_TEST.host)
    expect(weigh(s, { 'x.spec.ts': 77 })).toBe(77)
    // The times on file name only spec files that exist.
    const known = new Set((specFiles() as Spec[]).map((x) => x.file))
    expect(Object.keys(readTimes()).filter((f) => !known.has(f))).toEqual([])
  })
})

describe('compareWithList: the split against Playwright\'s list', () => {
  const list = (...files: string[]) => ({ suites: files.map((file) => ({ file, title: file, specs: [], suites: [{ title: 'd', specs: [{ file, title: 't', tests: [{}] }] }] })) })

  it('names a spec Playwright runs that no leg deals, and one a leg deals that Playwright does not run', () => {
    expect(compareWithList(list('a.spec.ts', 'b.spec.ts'), ['b.spec.ts', 'c.spec.ts'])).toEqual({ onlyListed: ['a.spec.ts'], onlyDealt: ['c.spec.ts'] })
    expect(compareWithList(list('a.spec.ts'), ['a.spec.ts'])).toEqual({ onlyListed: [], onlyDealt: [] })
  })

  it('counts a file only when it holds a test', () => {
    expect(listedFiles({ suites: [{ file: 'empty.spec.ts', specs: [], suites: [] }, ...list('a.spec.ts').suites] })).toEqual(['a.spec.ts'])
  })
})

describe('timesFromReports', () => {
  const report = (file: string, results: Array<{ duration: number; status?: string }>) => ({
    suites: [{ file, title: file, specs: [], suites: [{ title: 'd', specs: [{ file, title: 't', tests: [{ projectName: 'chromium', results }] }] }] }],
  })

  it('sums every result of a file, retries included, across reports', () => {
    const got = timesFromReports([report('a.spec.ts', [{ duration: 10_000 }, { duration: 5_000 }]), report('b.spec.ts', [{ duration: 2_000 }])])
    expect(got).toEqual({ 'a.spec.ts': 15, 'b.spec.ts': 2 })
  })

  it('leaves out a file a report did not finish: its time would read short', () => {
    expect(timesFromReports([report('a.spec.ts', [{ duration: 10_000, status: 'interrupted' }]), report('b.spec.ts', [])])).toEqual({})
    // Split over two shards by test, finished in one and cut off in the other: still left out.
    expect(timesFromReports([report('a.spec.ts', [{ duration: 10_000 }]), report('a.spec.ts', [])])).toEqual({})
  })

  it('record keeps the times of files a report did not run, and writes where --out says', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-browser-legs-'))
    try {
      const file = (specFiles() as Spec[])[0]!.file
      fs.writeFileSync(path.join(tmp, 'browser-1.json'), JSON.stringify(report(file, [{ duration: 42_000 }])))
      const out = path.join(tmp, 'times.json')
      execFileSync(process.execPath, [path.join(ROOT, 'scripts/browser-legs.mjs'), 'record', '--out', out, tmp], { encoding: 'utf8' })
      const doc = JSON.parse(fs.readFileSync(out, 'utf8'))
      expect(doc.files[file]).toBe(42)
      for (const [f, s] of Object.entries(readTimes())) if (f !== file) expect(doc.files[f]).toBe(s)
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })
})

describe('legs and matrix: the count CI reads', () => {
  const cli = (...args: string[]) => spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8' })

  it('prints the planned count, and the same count as the matrix list', () => {
    expect(cli('legs').stdout).toBe(`${LEGS}\n`)
    expect(JSON.parse(cli('matrix').stdout)).toEqual(Array.from({ length: LEGS }, (_, i) => i + 1))
  })

  it('fails loudly, with nothing on stdout, when not even the most legs fit', () => {
    for (const mode of ['legs', 'matrix']) {
      const r = cli(mode, '--max', '1')
      expect(r.status, mode).toBe(1)
      expect(r.stdout, mode).toBe('')
      expect(r.stderr, mode).toMatch(/^::error::even 1 browser legs plan the longest at \d+ min, over the 28 min budget/)
    }
  })

  it('needs no install: the planner imports only node: modules and files under tests/e2e/browser/', () => {
    const files = ['scripts/browser-legs.mjs', ...localImports('scripts/browser-legs.mjs')]
    for (const f of files) {
      for (const m of fs.readFileSync(path.join(ROOT, f), 'utf8').matchAll(/^(?:import|export)\s[^'"]*?\bfrom\s*['"]([^'"]+)['"]|^import\s*['"]([^'"]+)['"]|\bimport\s*\(\s*['"`]([^'"`]+)['"`]/gm)) {
        const spec = (m[1] ?? m[2] ?? m[3])!
        expect(spec.startsWith('node:') || spec.startsWith('.'), `${f}: ${spec}`).toBe(true)
      }
    }
    expect(files.filter((f) => f !== 'scripts/browser-legs.mjs' && !f.startsWith(`${TEST_DIR}/`))).toEqual([])
  })
})

describe('ci.yml runs the planned legs', () => {
  const job = ci.jobs.browser!
  const run = job.steps.find((s) => s.run?.includes('bun x playwright test'))!.run!

  it('runs each leg\'s own file list, never Playwright\'s count split', () => {
    expect(run).toContain('bun scripts/browser-legs.mjs files ${{ matrix.shard }} ${{ strategy.job-total }}')
    expect(run).not.toContain('--shard')
    expect(run).toMatch(/bun x playwright test [^\n]*"\$\{files\[@\]\}"$/m)
    // An empty list would run every spec: the step refuses it first.
    expect(run).toMatch(/^\[ "\$\{#files\[@\]\}" -gt 0 \] \|\| \{ .*; exit 1; \}$/m)
    expect(run.indexOf('browser-legs.mjs files')).toBeLessThan(run.indexOf('bun x playwright test'))
    expect(job.name).toBe('Report (browser ${{ matrix.shard }}/${{ strategy.job-total }})')
  })

  it('takes its matrix from job browser-legs, which runs the planner\'s own commands', () => {
    expect(job.strategy!.matrix!.shard).toBe('${{ fromJson(needs.browser-legs.outputs.shards) }}')
    expect(needsOf('browser').sort()).toEqual(['browser-legs', 'build'])
    const planJob = ci.jobs['browser-legs']!
    expect(planJob.outputs).toEqual({ legs: '${{ steps.plan.outputs.legs }}', shards: '${{ steps.plan.outputs.shards }}' })
    const step = planJob.steps.find((s) => s.id === 'plan')!
    expect(step.run).toContain('legs=$(bun scripts/browser-legs.mjs legs)\n')
    expect(step.run).toContain('shards=$(bun scripts/browser-legs.mjs matrix)\n')
    // readTimes() reads a missing times file as no times: the plan would weigh every spec by
    // its default and differ from the Node side's. The step refuses that before it plans.
    expect(step.run!.indexOf('test -s tests/e2e/browser/ci-spec-times.json ||')).toBeGreaterThanOrEqual(0)
    expect(step.run!.indexOf('test -s tests/e2e/browser/ci-spec-times.json')).toBeLessThan(step.run!.indexOf('legs=$('))
    expect(step.run).toContain('echo "legs=$legs" >> "$GITHUB_OUTPUT"')
    expect(step.run).toContain('echo "shards=$shards" >> "$GITHUB_OUTPUT"')
    // No install: the planner needs none (above), and the job stays a few seconds long.
    expect(planJob.steps.some((s) => s.run?.includes('bun install'))).toBe(false)
  })

  it('the baseline names a missing report among as many legs as the plan has', () => {
    expect(needsOf('browser-baseline')).toContain('browser-legs')
    const step = ci.jobs['browser-baseline']!.steps.find((s) => s.run?.includes('browser-baseline.mjs check'))!
    const judge = step.run!
    expect(step.env?.BROWSER_LEGS).toBe('${{ needs.browser-legs.outputs.legs }}')
    expect(judge).toContain('of $BROWSER_LEGS')
    expect(judge).toContain('$(seq 1 "$BROWSER_LEGS")')
    // The count comes from the plan, never a number written here.
    for (const line of judge.split('\n').filter((l) => !l.trim().startsWith('#'))) expect(line).not.toMatch(/\bof \d+\b|seq 1 \d/)
  })

  it('records the legs\' times before the rerun, as an artifact to commit', () => {
    const steps = ci.jobs['browser-baseline']!.steps
    const record = steps.findIndex((s) => s.run?.includes('browser-legs.mjs record --out'))
    expect(record).toBeGreaterThan(steps.findIndex((s) => s.uses?.startsWith('actions/download-artifact')))
    expect(record).toBeLessThan(steps.findIndex((s) => s.name === 'Run the new failures again, alone'))
    expect(steps[record + 1]!.with?.name).toBe('browser-spec-times')
  })

  it('the Node side job (CI OK needs it) checks the split against Playwright\'s own list, and blocks', () => {
    const steps = ci.jobs['node-side']!.steps
    const list = steps.findIndex((x) => x.run === 'bun x playwright test --list --project=chromium --project=chromium-host-fixture --reporter=json > "$RUNNER_TEMP/browser-list.json"')
    // As many legs as the plan: the same command job browser-legs runs, so a plan that fits in no
    // allowed count also blocks CI OK through this job.
    const check = steps.findIndex((x) => x.run === 'legs=$(bun scripts/browser-legs.mjs legs)\nbun scripts/browser-legs.mjs check "$RUNNER_TEMP/browser-list.json" "$legs"\n')
    expect(list).toBeGreaterThan(-1)
    expect(check).toBeGreaterThan(list)
    // The same projects the legs run.
    expect(run).toContain('--project=chromium --project=chromium-host-fixture')
  })

  it('counts on the workers a CI leg runs', () => {
    expect(WORKERS).toBe(4)
    expect(fs.readFileSync(path.join(ROOT, 'tests/e2e/browser/pw-concurrency.ts'), 'utf8')).toMatch(/if \(process\.env\.CI\) return 4\b/)
  })
})
