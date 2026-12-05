/**
 * A test that reads a reset time on screen accepts every form the product says it in.
 *
 * limitTimeWords (src/core/sessions/usage-limit-model.ts) says a reset later today as its clock
 * ("1:38 AM") and one after midnight as "tomorrow 1:38 AM". Specs once matched the day with
 * `(\w{3}\s)?`, a weekday form it never says, so each of them failed whenever the run's clock
 * put the reset past midnight (engine-fallback.spec.ts on main CI, run at 22:38 with a reset
 * 3 h away). This finds a new test that matches a clock behind that optional three-letter word.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { limitTimeWords } from '../../src/core/sessions/usage-limit-model.js'

const ROOT = join(__dirname, '..', '..')
const SELF = relative(ROOT, __filename)

function testFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name.startsWith('.')) continue
    const path = join(dir, name)
    if (statSync(path).isDirectory()) testFiles(path, out)
    else if (/\.(test|spec)\.(ts|tsx|mjs)$/.test(name)) out.push(path)
  }
  return out
}

/** `(\w{3}\s)?` right before a `\d{1,2}:\d{2}` clock, in a regex literal or a RegExp string. */
const WEEKDAY_BEFORE_CLOCK = /\(\\{1,2}w\{3\}\\{1,2}s\)\?\\{1,2}d\{1,2\}:/

/** The lines of `src` that match a clock behind the weekday form the product never says. */
function weekdayClockLines(src: string): number[] {
  return src.split('\n').flatMap((line, i) => (WEEKDAY_BEFORE_CLOCK.test(line) ? [i + 1] : []))
}

describe('a test reads a reset time in the words the product says', () => {
  it('the detector finds the weekday form and passes the forms the product says', () => {
    expect(weekdayClockLines(String.raw`toHaveText(/resets (\w{3}\s)?\d{1,2}:\d{2}\s[AP]M/)`)).toEqual([1])
    expect(weekdayClockLines(String.raw`new RegExp('at (\\w{3}\\s)?\\d{1,2}:\\d{2}')`)).toEqual([1])
    expect(weekdayClockLines(String.raw`toHaveText(/resets (tomorrow\s)?\d{1,2}:\d{2}\s[AP]M/)`)).toEqual([])
  })

  it('a reset after midnight is said as tomorrow, never a weekday', () => {
    const now = new Date(2026, 11, 4, 22, 38).getTime()
    expect(limitTimeWords(new Date(now + 3 * 3600_000).toISOString(), now)).toMatch(/^tomorrow\s1:38\sAM$/)
    expect(limitTimeWords(new Date(now + 3600_000).toISOString(), now)).toMatch(/^11:38\sPM$/)
  })

  it('no test matches a clock behind an optional three-letter weekday', () => {
    const found = testFiles(join(ROOT, 'tests'))
      .filter((path) => relative(ROOT, path) !== SELF)
      .flatMap((path) => weekdayClockLines(readFileSync(path, 'utf8')).map((line) => `${relative(ROOT, path)}:${line}`))
    expect(found, 'say the day as the product does: (tomorrow\\s)? before the clock').toEqual([])
  })
})
