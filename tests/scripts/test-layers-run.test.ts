/**
 * The test layers' runner and timing recorder against real vitest runs on a scratch project:
 * a run's verdict must never read a failure as a pass, and a file's recorded cost must include
 * its imports (scripts/test-layers.mjs, scripts/lib/duration-reporter.mjs).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
// @ts-expect-error plain .mjs without types
import { runVitest, judge, parseArgs } from '../../scripts/test-layers.mjs'
// @ts-expect-error plain .mjs without types
import { vitestCommand } from '../../scripts/bun-vitest.mjs'

const REPO = path.resolve(import.meta.dirname, '../..')
let dir: string
let config: string
const write = (name: string, body: string) => fs.writeFileSync(path.join(dir, name), body)

beforeAll(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'test-layers-run-'))
  config = path.join(dir, 'vitest.config.mjs')
  write('vitest.config.mjs', `export default { test: { root: ${JSON.stringify(dir)}, include: ['*.test.mjs'], globals: true } }`)
  write('pass.test.mjs', "it('passes', () => { expect(1).toBe(1) })")
  write('fail.test.mjs', "it('fails', () => { expect(1).toBe(2) })")
  write('unhandled.test.mjs', "it('passes, and leaves a rejection nobody handles', async () => { void Promise.reject(new Error('UNHANDLED')); await new Promise((r) => setTimeout(r, 50)); expect(1).toBe(1) })")
  write('slow-import.test.mjs', "await new Promise((r) => setTimeout(r, 900))\nit('is quick itself', () => { expect(1).toBe(1) })")
  write('base.test.mjs', "it('is told where the change started', () => { expect(process.env.WALNUT_DIFF_BASE).toBe('the-base-of-this-run') })")
})
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }))

const runIn = (files: string[]) => runVitest(files, ['--maxWorkers=1'], { config, root: dir })

describe('runVitest and judge', () => {
  it('a vitest run that exits nonzero with every file passing (an unhandled rejection) fails the layer', () => {
    const first = runIn(['unhandled.test.mjs'])
    expect(first.failed).toEqual([])
    expect(first.crashed).toEqual([])
    expect(first.runError).toMatch(/unhandled/)
    expect(judge(first, { failed: [], crashed: [], ms: 0, runError: null }).fails).toEqual([expect.stringMatching(/^<run> :: /)])
  }, 60_000)

  it('a clean pass has no run error; a failing test is named; a file that never reports is a crash', () => {
    expect(runIn(['pass.test.mjs']).runError).toBeNull()
    const r = runIn(['fail.test.mjs', 'missing.test.mjs'])
    expect(r.failed).toEqual(['fail.test.mjs :: fails'])
    expect(r.crashed).toEqual(['missing.test.mjs'])
    expect(r.runError).toBeNull()
  }, 60_000)

  // A ratchet test compares with the tree where the change started (tests/helpers/key-draws-scan.ts
  // atBase). The land's gate told the runner (`--base HEAD^`) and the runner told no test, so in a
  // checkout with no ref of the main line the ratchet compared nothing and passed (2026-12-18).
  it('the tests are handed the base the run was given, and nothing when it was given none', () => {
    const saved = process.env.WALNUT_DIFF_BASE
    delete process.env.WALNUT_DIFF_BASE
    try {
      expect(runVitest(['base.test.mjs'], ['--maxWorkers=1'], { config, root: dir, base: 'the-base-of-this-run' }).failed).toEqual([])
      expect(runIn(['base.test.mjs']).failed, 'no base given: the test sees none').toEqual(['base.test.mjs :: is told where the change started'])
    } finally {
      if (saved !== undefined) process.env.WALNUT_DIFF_BASE = saved
    }
  }, 60_000)

  // Review r3 R3-I2. A run that was given no base works one out for its own diff (defaultBase),
  // and handed that on too: in a clone far from origin/main that is the word HEAD, which a ratchet
  // reads as "HEAD's first parent", so on a branch of several commits it compared the tip with the
  // commit before it. A ratchet that is handed nothing finds where the branch left the main line
  // itself (tests/helpers/key-draws-scan.ts atBase), which is the whole branch.
  it('only a base the run was given by name is handed to the tests, never the one it worked out itself', () => {
    const found = () => 'HEAD'
    const none = parseArgs(['run', 'local'], {}, found)
    expect(none.base, 'the run\'s own diff still has a base').toBe('HEAD')
    expect(none.testBase, 'no base given: the tests are handed none').toBeNull()
    expect(parseArgs(['run', 'land', '--base', 'HEAD^'], {}, found)).toMatchObject({ base: 'HEAD^', testBase: 'HEAD^' })
    expect(parseArgs(['run', 'local'], { WALNUT_DIFF_BASE: 'abc123' }, found)).toMatchObject({ base: 'abc123', testBase: 'abc123' })
    expect(parseArgs(['run', 'local', '--base', 'HEAD^'], { WALNUT_DIFF_BASE: 'abc123' }, found).testBase, 'the flag wins').toBe('HEAD^')
    // A registration, read off the runner's source as text: both tiers of a run are handed that
    // base. Red when the line is reworded; what a tier does with it is the case above this one.
    const runner = fs.readFileSync(path.join(REPO, 'scripts/test-layers.mjs'), 'utf8')
    expect(runner.match(/runTier\([^\n]*, o\.testBase\)/g)?.length, 'scripts/test-layers.mjs run: both tiers are handed the base the run was given').toBe(2)
    expect(runner, 'and neither the one it worked out').not.toMatch(/runTier\([^\n]*, o\.base\)/)
  })

  it('judge: failing again is a failure, passing alone is flaky', () => {
    const first = { failed: ['a.test.ts :: x', 'b.test.ts :: y'], crashed: [], ms: 0, runError: null }
    const again = { failed: ['a.test.ts :: x'], crashed: [], ms: 0, runError: null }
    expect(judge(first, again)).toEqual({ fails: ['a.test.ts :: x'], flaky: ['b.test.ts :: y'] })
  })
})

describe('the duration reporter', () => {
  it("records a file's import time, not only its tests", () => {
    const out = path.join(dir, 'costs.json')
    const { cmd, args } = vitestCommand(['run', '--config', config, '--reporter=dot', `--reporter=${path.join(REPO, 'scripts/lib/duration-reporter.mjs')}`, 'slow-import.test.mjs', 'pass.test.mjs'])
    spawnSync(cmd, args, { cwd: REPO, env: { ...process.env, WALNUT_DURATIONS_OUT: out }, stdio: 'ignore' })
    const costs = JSON.parse(fs.readFileSync(out, 'utf8'))
    expect(costs['slow-import.test.mjs']).toBeGreaterThanOrEqual(850)
    expect(costs['pass.test.mjs']).toBeLessThan(costs['slow-import.test.mjs'])
  }, 60_000)
})
