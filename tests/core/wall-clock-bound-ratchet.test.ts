/**
 * No test holds elapsed wall clock under a fixed number of milliseconds.
 *
 * 2026-12-01: "the stop does not wait long" (stt-take-ahead.test.ts) checked
 * `Date.now() - started < 1000`; it passed alone and failed while the machine was busy.
 * The voice tests were cured first (80fcb7e9d); about 750 such lines in 420 other test
 * files were left. A busy machine makes every step slower, so a fixed bound fails on load,
 * not on a bug, and a larger number only moves the load at which it fails.
 *
 * A test proves what the bound meant another way (tests/helpers/wall-clock-bound.ts says
 * how): the wrong path outlasts the test, the result names the path taken, or the work is
 * compared with a pass timed on the same machine. A line whose clock is fake says so
 * (`// wall-clock-ok: <why>`).
 *
 * The files not cured yet are listed in wall-clock-bound-allowance.json with their count.
 * The count only falls: a file over its count, a file not listed, or a listed file whose
 * count dropped (lower it in the list) fails here.
 */
import { describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { wallClockBounds } from '../helpers/wall-clock-bound.js'
import allowance from './wall-clock-bound-allowance.json'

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
    // A pass timed on the same machine, a lower bound, a count, and a fake clock are fine.
    expect(seen('const found = performance.now() - t0\nexpect(found).toBeLessThan(40 * base)')).toBe(0)
    expect(seen('expect(Date.now() - t0).toBeGreaterThanOrEqual(400)')).toBe(0)
    expect(seen('expect(calls.length).toBeLessThan(3)')).toBe(0)
    expect(seen('expect(Date.now() - t0).toBeLessThan(1_000) // wall-clock-ok: vi.useFakeTimers drives Date.now here')).toBe(0)
  })

  const counts = new Map<string, number>()
  for (const f of testFiles()) {
    const n = wallClockBounds(readFileSync(path.join(ROOT, f), 'utf8')).length
    if (n > 0) counts.set(f, n)
  }
  const allowed = allowance as Record<string, number>

  it('no file holds more than the list allows, and no file outside it holds any', () => {
    const over = [...counts].filter(([f, n]) => n > (allowed[f] ?? 0))
      .map(([f, n]) => `${f}: ${n} (allowed ${allowed[f] ?? 0}): ${wallClockBounds(readFileSync(path.join(ROOT, f), 'utf8')).map((b) => `line ${b.line}`).join(', ')}`)
    expect(over, 'prove what the bound means without a number of milliseconds (tests/helpers/wall-clock-bound.ts)').toEqual([])
  })

  it('the list only falls: a file cured, even in part, lowers its count', () => {
    const stale = Object.entries(allowed).filter(([f, n]) => (counts.get(f) ?? 0) < n)
      .map(([f, n]) => `${f}: ${counts.get(f) ?? 0}, listed ${n}`)
    expect(stale, 'lower the count in tests/core/wall-clock-bound-allowance.json (remove a file at 0)').toEqual([])
  })
})
