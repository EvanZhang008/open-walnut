/**
 * Work a test holds on purpose (a read it hangs, a write it parks) is let go at that test's own end.
 *
 * tests/setup/kept-work-end.ts waits out every kind of kept work after EACH test (8 s at most). A
 * test that hangs a kept read and lets it go only in afterAll ends with the read still held, and the
 * teardown fails it: 2026-12-18, tests/e2e/reply-card-slow-answers.test.ts was red on main CI
 * (run 50195105042) and in 3 of 3 runs on trunk ("kept work still ran 8000 ms after this test
 * ended: turnEndReads x2") once the turn-end reads became kept work.
 *
 * So a test file that lets held work go by calling each entry of a list (`for (const go of
 * slow.release.splice(0)) go()`) does it in an afterEach, never only in an afterAll.
 */
import { describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(__dirname, '../..')

/** The bodies of every `<hook>(` call in `src`, by bracket count (strings and comments are rare enough here). */
function hookBodies(src: string, hook: 'afterEach' | 'afterAll'): string[] {
  const out: string[] = []
  const re = new RegExp(`\\b${hook}\\(`, 'g')
  for (const m of src.matchAll(re)) {
    let depth = 0
    let i = m.index + m[0].length - 1
    for (; i < src.length; i++) {
      if (src[i] === '(') depth++
      else if (src[i] === ')' && --depth === 0) break
    }
    out.push(src.slice(m.index, i + 1))
  }
  return out
}

/** The held-work lists a piece of code lets go: `for (const go of <list>.splice(0)) go()`. */
export function releasedLists(code: string): string[] {
  const out = new Set<string>()
  for (const m of code.matchAll(/for \(const (\w+) of ([\w.$]+)\.splice\(0\)\)\s*\{?\s*\1\(\)/g)) out.add(m[2])
  return [...out]
}

/** The lists `src` lets go in an afterAll and in no afterEach. */
export function heldPastTheTest(src: string): string[] {
  const each = new Set(hookBodies(src, 'afterEach').flatMap(releasedLists))
  return hookBodies(src, 'afterAll').flatMap(releasedLists).filter((l) => !each.has(l))
}

describe('held work is let go at its test\'s end', () => {
  it('the check sees the shape and its cure', () => {
    const held = 'const slow = { release: [] }\nafterAll(async () => {\n  slow.ms = 0\n  for (const go of slow.release.splice(0)) go()\n})\n'
    expect(heldPastTheTest(held)).toEqual(['slow.release'])
    const cured = 'afterEach(() => {\n  for (const go of slow.release.splice(0)) go()\n})\nafterAll(async () => {\n  for (const go of slow.release.splice(0)) go()\n})\n'
    expect(heldPastTheTest(cured)).toEqual([])
    expect(heldPastTheTest('afterEach(() => { for (const release of releases.splice(0)) release(); })')).toEqual([])
    // A list of directories removed in afterAll is cleanup, not held work: nothing is called.
    expect(heldPastTheTest('afterAll(() => { for (const d of dirs.splice(0)) fs.rmSync(d) })')).toEqual([])
  })

  it('no test file lets held work go only in an afterAll', () => {
    const files = execFileSync('git', ['ls-files', '-z', 'tests'], { cwd: ROOT, encoding: 'utf8' })
      .split('\0').filter((f) => /\.(test|spec)\.[cm]?[jt]sx?$/.test(f))
    const found = files.flatMap((f) => {
      const src = readFileSync(path.join(ROOT, f), 'utf8')
      return src.includes('afterAll(') && src.includes('.splice(0)') ? heldPastTheTest(src).map((l) => `${f}: ${l}`) : []
    })
    expect(found, 'let held work go in an afterEach: tests/setup/kept-work-end.ts waits out kept work after each test').toEqual([])
  })
})
