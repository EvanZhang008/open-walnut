/**
 * No test holds elapsed wall clock under a fixed number of milliseconds.
 *
 * 2026-12-01: "the stop does not wait long" (stt-take-ahead.test.ts) checked
 * `Date.now() - started < 1000`; it passed alone and failed while the machine was busy.
 * The voice tests were cured first (80fcb7e9d), then the 756 such lines in 424 other test
 * files (2026-12-02). A busy machine makes every step slower, so a fixed bound fails on load,
 * not on a bug, and a larger number only moves the load at which it fails.
 *
 * A test proves what the bound meant another way (tests/helpers/wall-clock-bound.ts says
 * how; tests/helpers/wall-clock-cures.ts has the helpers): the wrong path outlasts the test,
 * the result names the path taken, or the work is compared with a pass timed on the same
 * machine. A line whose clock is fake says so (`// wall-clock-ok: <why>`).
 */
import { describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { wallClockBounds } from '../helpers/wall-clock-bound.js'

const ROOT = path.resolve(__dirname, '../..')
const SELF = 'tests/core/wall-clock-bound-ratchet.test.ts'

function testFiles(): string[] {
  return execFileSync('git', ['ls-files', '-z'], { cwd: ROOT, encoding: 'utf8' })
    .split('\0').filter((f) => /\.(test|spec)\.(m?[jt]sx?)$/.test(f) && f !== SELF)
}

describe('no test holds wall clock under a fixed number', () => {
  it('the check sees each form, and none of the cures', () => {
    const seen = (src: string) => wallClockBounds(src).length
    expect(seen('expect(Date.now() - t0).toBeLessThan(1_000)')).toBe(1)
    expect(seen('expect(performance.now() - start, "slow").toBeLessThanOrEqual(LIMIT_MS + 500)')).toBe(1)
    expect(seen('const elapsed = Date.now() - t0;\nexpect(elapsed).toBeLessThan(5000);')).toBe(1)
    expect(seen('took = Math.round(performance.now() - t0)\nexpect(took).toBeLessThan(200)')).toBe(1)
    expect(seen('expect(r.waitedFor.ms).toBeLessThan(1_500)')).toBe(1)
    // The same number moved into a lowercase name, or written as a boolean, is the same bound.
    expect(seen('const budget = 2_000\nconst took = Date.now() - t0\nexpect(took).toBeLessThan(budget)')).toBe(1)
    expect(seen('expect(Date.now() - t0 < 1_000).toBe(true)')).toBe(1)
    // Two stamps subtracted, and a span read through a call, are the same bound.
    expect(seen('expect(firstDownAt - startedAt).toBeLessThan(1_000)')).toBe(1)
    expect(seen('expect(st.reportedAt - st.since).toBeLessThan(5_000)')).toBe(1)
    expect(seen('expect(link.ms()).toBeLessThan(1_000)')).toBe(1)
    // A bound of names, paths and calls with no pass timed on this machine is fixed too.
    expect(seen('const took = Date.now() - t0\nexpect(took).toBeLessThan(LONG.quietMs / 2)')).toBe(1)
    expect(seen('expect(Date.now() - t0).toBeLessThan(doneReadTimes().stopWaitMs + 1_000)')).toBe(1)
    expect(seen('expect(Date.now() - t0).toBeLessThan(SHUTDOWN_BAIL_MS - 1_000)')).toBe(1)
    // A deadline read off the clock, a multi-line or soft expect, a boolean assert, hrtime.
    expect(seen('const by = Date.now() + 5_000\nexpect(Date.now()).toBeLessThan(by)')).toBe(1)
    expect(seen('expect(\n  Date.now() - t0,\n  "quick",\n).toBeLessThan(1_000)')).toBe(1)
    expect(seen('expect.soft(Date.now() - t0).toBeLessThan(1_000)')).toBe(1)
    expect(seen('assert.ok(Date.now() - t0 < 1000)')).toBe(1)
    expect(seen('expect(process.hrtime.bigint() - t0).toBeLessThan(1_000_000n)')).toBe(1)
    expect(seen('const dt = end - start\nexpect(dt).toBeLessThan(500)')).toBe(1)
    // Through TypeScript's `!` and `as T`.
    expect(seen('expect(link.flows[0].daemonEndedAt! - gaveUpAt).toBeLessThan(2_000)')).toBe(1)
    expect(seen('expect(errored.durationMs as number).toBeLessThan(5_000)')).toBe(1)
    // Spans gathered in a list, and an event-loop delay histogram (wall clock between two turns).
    expect(seen('const t0 = performance.now()\ntimes.push(performance.now() - t0)\nexpect(Math.max(...times)).toBeLessThan(1_000)')).toBe(1)
    expect(seen('runs.push(performance.now() - t0)\nexpect(runs[2]).toBeLessThan(8)')).toBe(1)
    expect(seen('const h = monitorEventLoopDelay({ resolution: 5 })\nexpect(h.max / 1e6).toBeLessThan(50)')).toBe(1)
    expect(seen('const dials = (k) => calls.length\nexpect(dials(k)).toBeLessThanOrEqual(4)')).toBe(0)
    // A histogram beside another as its idle control: under bun both are one object, compared with itself.
    expect(seen('const h = monitorEventLoopDelay({})\nconst idle = monitorEventLoopDelay({})\nexpect(h.max / 1e6).toBeLessThan(idle.max / 1e6 + 50)')).toBe(1)
    expect(seen('const h = monitorEventLoopDelay({})\nconst base = await timeBase(work)\nexpect(h.max / 1e6).toBeLessThan(10 * base)')).toBe(1)
    // A pass timed on the same machine, a lower bound, a count, and a fake clock are fine.
    expect(seen('const base = await timeBase(work)\nconst found = performance.now() - t0\nexpect(found).toBeLessThan(40 * base)')).toBe(0)
    expect(seen('const base = await timeBase(work)\nconst limit = 40 * base\nconst took = Date.now() - t0\nexpect(took).toBeLessThan(limit)')).toBe(0)
    expect(seen('const idle = Date.now() - t1\nconst took = Date.now() - t0\nexpect(took).toBeLessThan(10 * idle)')).toBe(0)
    expect(seen('expect(Date.now() - t0).toBeGreaterThanOrEqual(400)')).toBe(0)
    expect(seen('expect(calls.length).toBeLessThan(3)')).toBe(0)
    expect(seen('expect(Math.abs(after.a - after.c)).toBeLessThan(3)')).toBe(0)
    expect(seen('expect(Date.now() - t0).toBeLessThan(1_000) // wall-clock-ok: vi.useFakeTimers drives Date.now here')).toBe(0)
  })

  it('every monitorEventLoopDelay() is one object under bun, so no histogram can be another\'s control', async () => {
    const { monitorEventLoopDelay } = await import('node:perf_hooks')
    // Node gives each call its own histogram; bun (1.4.4) one shared object. The check above flags
    // every bound on a histogram, so a test reads the loop's hold with loopHoldMs (wall-clock-cures.ts).
    if (process.versions.bun) expect(monitorEventLoopDelay({ resolution: 5 })).toBe(monitorEventLoopDelay({ resolution: 5 }))
  })

  it('no test file holds one', () => {
    const found = testFiles().flatMap((f) => wallClockBounds(readFileSync(path.join(ROOT, f), 'utf8')).map((b) => `${f}:${b.line}: ${b.text}`))
    expect(found, 'prove what the bound means without a number of milliseconds (tests/helpers/wall-clock-bound.ts)').toEqual([])
  })
})
