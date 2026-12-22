/**
 * PW_EVENT_START_TRIAL (tests/e2e/browser/event-start-trial.ts) makes every input's start worse than
 * it is, to prove the listener path on Linux. With it on, a red spec can pass and a red budget can
 * become a skip with exit 0 (review r2 B2, 2026-12-22), so a run with it set never ends as a success
 * and never starts as CI. Checked on a real Playwright run of one test that passes.
 */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { TRIAL_TEARDOWN, parseTrial, runningTrial, trialTeardown } from '../e2e/browser/event-start-trial'

const REPO = path.resolve(import.meta.dirname, '../..')
const TRIAL = path.join(REPO, 'tests/e2e/browser/event-start-trial.ts')
/** Two Playwright starts on a busy machine (each 2 to 9 s there). */
const RUN_MS = 60_000
let dir = ''

beforeAll(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-event-trial-'))
  fs.symlinkSync(path.join(REPO, 'node_modules'), path.join(dir, 'node_modules'), 'dir')
  // CommonJS: Playwright cannot load an ES module config on bun, which runs this test and its child.
  fs.writeFileSync(path.join(dir, 'package.json'), '{}')
  // As playwright.config.ts has it.
  fs.writeFileSync(path.join(dir, 'playwright.config.ts'), `import { trialTeardown } from ${JSON.stringify(TRIAL)}\nexport default { testDir: '.', testMatch: 'one.spec.ts', workers: 1, reporter: 'list', globalTeardown: trialTeardown() }\n`)
  fs.writeFileSync(path.join(dir, 'one.spec.ts'), "import { test } from '@playwright/test'\ntest('one test that passes', () => {})\n")
})
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }))

/** The run's exit code and what it printed. */
function run(env: Record<string, string>, ...args: string[]): { code: number; out: string } {
  const base = { ...process.env }
  delete base.CI
  delete base.PW_EVENT_START_TRIAL
  try {
    return { code: 0, out: execFileSync(process.execPath, [path.join(REPO, 'node_modules/@playwright/test/cli.js'), 'test', ...args], { cwd: dir, env: { ...base, ...env }, encoding: 'utf8', stdio: 'pipe' }) }
  } catch (e) {
    const x = e as { status: number | null; stdout: string; stderr: string }
    return { code: x.status ?? -1, out: `${x.stdout}${x.stderr}` }
  }
}

describe('a run with the trial switch set never counts', () => {
  it('without it the run passes', { timeout: RUN_MS }, () => {
    const { code, out } = run({})
    expect(out).toContain('1 passed')
    expect(code).toBe(0)
  })

  it('with it the same run fails at its end and says why, its test\'s own outcome still there, whatever reporter is asked for', { timeout: RUN_MS }, () => {
    // --reporter takes the config's reporters away: the teardown is not one of them.
    const { code, out } = run({ PW_EVENT_START_TRIAL: 'foreign' }, '--reporter=line')
    expect(out).toContain('1 passed')
    expect(out).toContain('TRIAL RUN, no verdict: PW_EVENT_START_TRIAL=foreign')
    expect(code).toBe(1)
  })

  it('with it and CI set, or a value it does not know, nothing runs', { timeout: RUN_MS }, () => {
    const ci = run({ PW_EVENT_START_TRIAL: 'foreign', CI: '1' })
    expect(ci.code).toBe(1)
    expect(ci.out).toContain('PW_EVENT_START_TRIAL is set with CI set')
    expect(ci.out).not.toContain('passed')
    const typo = run({ PW_EVENT_START_TRIAL: 'forein' })
    expect(typo.code).toBe(1)
    expect(typo.out).toContain('"forein" is none of')
    expect(typo.out).not.toContain('passed')
  })

  it('a config that does not fail a trial run gets no trial: the start throws there', () => {
    const on = { PW_EVENT_START_TRIAL: 'foreign' } as NodeJS.ProcessEnv
    expect(() => runningTrial(null, on)).toThrow(/does not fail a trial run/)
    expect(() => runningTrial('/some/other-teardown.ts', on)).toThrow(/does not fail a trial run/)
    expect(runningTrial(TRIAL_TEARDOWN, on).shift).toBe(1e12)
    expect(runningTrial(null, {} as NodeJS.ProcessEnv)).toEqual({ shift: 0, stallBefore: 0, stallAfter: 0 })
  })

  it('the suite\'s config has that teardown, and only in a trial run', () => {
    const config = fs.readFileSync(path.join(REPO, 'playwright.config.ts'), 'utf8')
    expect(config).toMatch(/^const globalTeardown = trialTeardown\(\)$/m)
    expect(config).toMatch(/^ {2}globalTeardown,$/m)
    expect(trialTeardown({} as NodeJS.ProcessEnv)).toBeUndefined()
    expect(fs.existsSync(TRIAL_TEARDOWN)).toBe(true)
  })

  it('reads its parts, and refuses one it does not know or a time that is not one', () => {
    expect(parseTrial('foreign, stall-before=400,stall-after=250')).toEqual({ shift: 1e12, stallBefore: 400, stallAfter: 250 })
    expect(parseTrial(undefined)).toEqual({ shift: 0, stallBefore: 0, stallAfter: 0 })
    for (const bad of ['forein', 'foreign=1', 'stall-after', 'stall-after=abc', 'stall-after=0', 'stall-before=-5', 'stall-before=1=2']) expect(() => parseTrial(bad), bad).toThrow(/is none of/)
  })
})
