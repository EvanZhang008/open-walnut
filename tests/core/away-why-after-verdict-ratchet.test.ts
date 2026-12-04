/**
 * A browser case that holds the away answers' why (`x-walnut-offline-why`) to `away`, never
 * `suspect`, starts from the replica's own verdict that the Mac is away by its quiet window
 * (`mac-away`, src/replica/presence.ts), never from the away line alone. The line also comes from a
 * stream to the Mac that failed in the quiet window (`unreachable`), and the replica then answers
 * `suspect` until the window ends: 2026-12-04, the nightly's replica-away-read "5 loads" read 68
 * such answers and went red on a product that did as designed.
 *
 * Every `test(` in tests/e2e/browser whose body checks a why of `suspect` must call
 * untilJudgedAway( before that check.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = path.resolve(import.meta.dirname, '../..')
const DIR = path.join(ROOT, 'tests/e2e/browser')
const READS_SUSPECT = /why\s*===\s*['"]suspect['"]/
const VERDICT_FIRST = /\buntilJudgedAway\(/

/** The `test(` blocks of a spec (each from its `test(` to the next one) that read a `suspect` why with no verdict wait before. */
function suspectReadsWithoutVerdict(src: string): string[] {
  const out: string[] = []
  const starts = [...src.matchAll(/\btest(?:\.\w+)?\(\s*(['"`])((?:(?!\1).)*)\1/g)]
  starts.forEach((m, i) => {
    const body = src.slice(m.index!, starts[i + 1]?.index ?? src.length)
    const at = body.search(READS_SUSPECT)
    if (at >= 0 && !VERDICT_FIRST.test(body.slice(0, at))) out.push(m[2]!)
  })
  return out
}

describe('a case that reads the away answers\' why starts from the replica\'s mac-away verdict', () => {
  it('the detector sees a suspect check with no verdict wait before it, and passes one with it', () => {
    expect(suspectReadsWithoutVerdict("test('a', async () => {\n  expect(xs.filter((a) => a.why === 'suspect')).toEqual([])\n})\n")).toEqual(['a'])
    expect(suspectReadsWithoutVerdict("test('a', async () => {\n  await untilJudgedAway(whys)\n  expect(xs.filter((a) => a.why === 'suspect')).toEqual([])\n})\n")).toEqual([])
    expect(suspectReadsWithoutVerdict("test('a', async () => { await untilJudgedAway(w) })\ntest('b', async () => {\n  expect(xs.filter((a) => a.why === 'suspect')).toEqual([])\n})\n")).toEqual(['b'])
  })

  it('no browser spec reads a suspect why before the verdict', () => {
    const misses = fs.readdirSync(DIR).filter((f) => f.endsWith('.spec.ts')).flatMap((f) =>
      suspectReadsWithoutVerdict(fs.readFileSync(path.join(DIR, f), 'utf8')).map((name) => `${f}: ${name}`))
    expect(misses).toEqual([])
  })

  it('the repo has a member of the class, so the scan is not vacuous', () => {
    expect(READS_SUSPECT.test(fs.readFileSync(path.join(DIR, 'replica-away-read.spec.ts'), 'utf8'))).toBe(true)
  })
})
