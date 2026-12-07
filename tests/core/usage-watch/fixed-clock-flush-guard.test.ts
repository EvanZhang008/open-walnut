/**
 * A test that records usage at a fixed past time also flushes it at that time.
 *
 * `flushUsage()` with no clock prunes the store against the real one (`pruneStore`, 14 days of
 * tool errors). A test that recorded rows at `Date.parse('2026-11-23T08:00:00Z')` and then flushed
 * with no clock lost them once that date was 14 days old: tests/core/usage-watch/short-tool-list.test.ts
 * went red on main on 2026-12-07 with no change of its own, and no-answer.test.ts was a day from it.
 *
 * The class: inside one test (`it(...)`), a fixed date (`Date.parse('20..')`) and a flush that
 * names no clock (`flushUsage()`, or a helper of the file that calls it bare, called with no
 * arguments). A new one fails here until its flush is given the test's clock.
 */
import { describe, expect, it } from 'vitest'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'

const ROOT = join(__dirname, '..', '..', '..')
const TESTS = join(ROOT, 'tests')

function testFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) testFiles(p, out)
    else if (name.endsWith('.test.ts')) out.push(p)
  }
  return out
}

/** The bodies of each `it(` in a file, from its line to the next `it(` or the end. */
function itBodies(src: string): string[] {
  const starts = [...src.matchAll(/^\s*it\(/gm)].map((m) => m.index!)
  return starts.map((s, i) => src.slice(s, starts[i + 1] ?? src.length))
}

/** Helpers of the file that flush with no clock: `const rows = () => { flushUsage(); ... }`. */
function bareFlushHelpers(src: string): string[] {
  return [...src.matchAll(/const (\w+) = \(([^)]*)\) => \{[^\n]*flushUsage\(\)/g)].map((m) => m[1])
}

describe('a test that records at a fixed time flushes at that time', () => {
  it('no test names a fixed date and then flushes with the real clock', () => {
    const offenders: string[] = []
    for (const file of testFiles(TESTS)) {
      const src = readFileSync(file, 'utf8')
      // This file's own example of the shape is not a test that flushes.
      if (file === __filename || !src.includes('flushUsage')) continue
      const helpers = bareFlushHelpers(src)
      for (const body of itBodies(src)) {
        if (!/Date\.parse\('20\d\d-/.test(body)) continue
        const bare = /\bflushUsage\(\)/.test(body) || helpers.some((h) => new RegExp(`\\b${h}\\(\\)`).test(body))
        if (bare) offenders.push(`${relative(ROOT, file)}: ${body.split('\n')[0].trim().slice(0, 100)}`)
      }
    }
    expect(offenders, 'pass the test\'s clock: flushUsage(now)').toEqual([])
  })

  it('finds the shape it guards', () => {
    const src = "const rows = () => { flushUsage(); return [] }\nit('a', () => {\n  const now = Date.parse('2026-11-23T08:00:00Z')\n  rows()\n})\n"
    expect(bareFlushHelpers(src)).toEqual(['rows'])
    expect(itBodies(src)).toHaveLength(1)
  })
})
