/**
 * A test's whole-run timeout stretches by the share of a CPU this worker gets (tests/setup/
 * load-timeout-scale.ts, read by the patched @vitest/runner's withTimeout). Pins the patch (the
 * installed runner reads the factor, and a test given 1 ms runs 50 ms under a factor of 1,000), the
 * setup file (it set a factor within its bounds), and the shared reading (a recent one is reused;
 * an old, future, out-of-range or torn one is measured again).
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { loadScaled, loadTimeoutScale } from '../helpers/load-timeout-scale.js'

const g = globalThis as { __walnutTimeoutScale?: number }
const measured = g.__walnutTimeoutScale
// Set before the tests below are collected: their timeouts are wrapped as each is declared.
g.__walnutTimeoutScale = 1_000
afterAll(() => { g.__walnutTimeoutScale = measured })
const dir = mkdtempSync(join(tmpdir(), 'timeout-scale-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))

describe('timeouts stretch by the measured share of a CPU', () => {
  it('the installed runner is the patched one', () => {
    const runner = dirname(createRequire(import.meta.url).resolve('@vitest/runner'))
    expect(readFileSync(join(runner, 'chunk-hooks.js'), 'utf8')).toContain('globalThis.__walnutTimeoutScale')
  })

  it('the setup file measured a factor between 1 and the cap for this file', () => {
    expect(measured).toBeGreaterThanOrEqual(1)
    expect(measured).toBeLessThanOrEqual(10)
  })

  // Given 1 ms, it runs 50: unstretched it fails; stretched to a second, no stall of a busy machine reaches that.
  it('a test given 1 ms runs 50 ms and passes under a factor of 1,000', async () => {
    await new Promise((resolve) => setTimeout(resolve, 50))
  }, 1)

  it('a deadline the test hands the code stretches by the same factor', () => {
    expect(loadScaled(800)).toBe(800_000)
  })

  it('a recent reading is reused; an old, future, out-of-range or torn one is measured again', () => {
    const file = join(dir, 'scale.json')
    const at = 1_000_000
    const read = (contents: string, now: number) => {
      writeFileSync(file, contents)
      return loadTimeoutScale({ file, now: () => now, windowMs: 2 })
    }
    expect(read(JSON.stringify({ scale: 7.77, at }), at + 1_000)).toBe(7.77)
    for (const planted of [
      JSON.stringify({ scale: 7.77, at: at - 60_000 }), // old
      JSON.stringify({ scale: 7.77, at: at + 60_000 }), // ahead of now
      JSON.stringify({ scale: 1e9, at }), // past the cap
      JSON.stringify({ scale: 0, at }), // under 1
      '{"scale": 7.77, "at"', // torn
    ]) {
      // Measured again on this machine now (rounded to 0.1, so never the planted 7.77), within [1, 10].
      const got = read(planted, at)
      expect([7.77, 1e9, 0], planted).not.toContain(got)
      expect(got).toBeGreaterThanOrEqual(1)
      expect(got).toBeLessThanOrEqual(10)
      // What it measured is the reading now kept.
      expect(JSON.parse(readFileSync(file, 'utf8')).scale).toBe(got)
    }
  })
})
