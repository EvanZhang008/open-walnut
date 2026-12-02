/**
 * A voice test never holds a number of milliseconds of wall clock.
 *
 * 2026-12-01: "the stop does not wait long" (stt-take-ahead.test.ts) checked
 * `Date.now() - started < 1000`; it passed alone and failed while the machine
 * was busy, and five more voice tests held such numbers. How long a step takes
 * on a loaded machine says nothing about whether it waited for the wrong thing.
 * Each now makes the wrong thing take longer than any test may run (a draft
 * never closed, a retry a minute away, a ten-minute generate), checks which
 * path was taken (the error that names it), or compares the work with a plain
 * pass over the same samples timed on the same machine.
 *
 * Fails when a voice test compares elapsed wall clock with a fixed number.
 */
import { describe, expect, it } from 'vitest'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const ROOT = join(__dirname, '..')
const VOICE = /^(stt|voice|tts|dictation|mic)[-.].*\.test\.tsx?$|[-.](stt|voice|dictation)[-.].*\.test\.tsx?$/

function voiceTests(): string[] {
  return ['core', 'web'].flatMap((dir) => {
    try {
      // This file names the forms it refuses, as examples.
      return readdirSync(join(ROOT, dir)).filter((f) => VOICE.test(f) && f !== 'stt-test-timing-ratchet.test.ts').map((f) => join(dir, f))
    } catch { return [] }
  })
}

const CLOCK = /(Date\.now\(\)|performance\.now\(\))\s*-\s*\w+/
const FIXED = /\.toBeLessThan(OrEqual)?\(\s*[\d_]+\s*\)/

/** Lines that compare elapsed wall clock with a fixed number, directly or through a variable. */
function fixedWallClockChecks(src: string): string[] {
  const lines = src.split('\n')
  const measured = new Set<string>()
  for (const line of lines) {
    const m = /(?:const|let)\s+(\w+)\s*=\s*(Date\.now\(\)|performance\.now\(\))\s*-\s*\w+/.exec(line)
    if (m) measured.add(m[1])
  }
  return lines.filter((line) => {
    if (!FIXED.test(line)) return false
    const subject = /expect\((.*)\)\.toBeLessThan/.exec(line)?.[1] ?? ''
    return CLOCK.test(subject) || measured.has(subject.trim())
  }).map((l) => l.trim())
}

describe('voice tests hold no number of milliseconds', () => {
  it('finds the voice tests', () => {
    expect(voiceTests().length).toBeGreaterThan(20)
  })

  it('the check sees both forms', () => {
    expect(fixedWallClockChecks('expect(Date.now() - t0).toBeLessThan(1_000)')).toHaveLength(1)
    expect(fixedWallClockChecks('const elapsed = Date.now() - t0;\nexpect(elapsed).toBeLessThan(5000);')).toHaveLength(1)
    expect(fixedWallClockChecks('const found = performance.now() - t0\nexpect(found).toBeLessThan(40 * base)')).toHaveLength(0)
  })

  for (const file of voiceTests()) {
    it(file, () => {
      expect(fixedWallClockChecks(readFileSync(join(ROOT, file), 'utf8')),
        'compare with a pass timed on the same machine, or make the wrong path outlast the test').toEqual([])
    })
  }
})
