/**
 * No test needs a call to be in a loop driver's tally.
 *
 * A loop driver (tests/helpers/loop-sqlite-verdict.ts) keeps a call only from a quarter of the loop
 * budget, on CPU time and bytes read: what it holds depends on the machine. An assertion that reads
 * the tally and expects something in it (a label, a length, a member) passes on a slow or loaded
 * machine and fails on a fast one. 2026-12-18: tests/core/loop-sqlite-budget.test.ts expected the
 * strip's kept write sections to be exactly ['prompt-jobs.pass-batch']; it held on a loaded dev host
 * and failed in main CI, where no batch reached a quarter of the budget.
 *
 * So an `expect(` that reads a tally on its own line either expects it empty (`.toEqual([])`), or
 * goes through a helper that never asks for an entry: loopVerdict (BASELINE names what must be
 * there, and says so itself), sectionsNotNamed (labels of what was kept). A tally read into a name
 * first and asserted later is not seen here: write it through the helpers too.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.join(import.meta.dirname, '..', '..')
const SELF = 'tests/core/loop-tally-presence-guard.test.ts'

function testFiles(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    const rel = `${dir}/${e.name}`
    if (e.isDirectory()) { if (e.name !== 'node_modules' && e.name !== 'fixtures') testFiles(rel, out) }
    else if (/\.tsx?$/.test(e.name) && rel !== SELF) out.push(rel)
  }
  return out
}

/** A read of a driver's tally: its `seen` or `seenByFile` map, or the calls kept on one file. */
const TALLY_READ = /\bseen\.(?:get|values|entries|keys|size|has)\b|\.seen\b|\bseenByFile\b|\bcallsOnFile\(/
/** Helpers that judge a tally without asking for an entry. */
const THROUGH_HELPER = /\b(?:loopVerdict|sectionsNotNamed)\(/

/** The lines of `src` that assert on a tally and need something in it. */
export function tallyPresenceAsserts(src: string): { at: number; line: string }[] {
  const out: { at: number; line: string }[] = []
  src.split('\n').forEach((line, i) => {
    if (!/\bexpect\(/.test(line) || !TALLY_READ.test(line)) return
    if (THROUGH_HELPER.test(line) || /\.toEqual\(\[\]\)\s*;?\s*$/.test(line)) return
    out.push({ at: i + 1, line: line.trim().slice(0, 160) })
  })
  return out
}

describe('no test needs a call to be in a loop driver\'s tally', () => {
  it('tells an assertion that needs an entry from one that does not', () => {
    const needs = [
      'expect([...strip.seen.values()].filter((o) => o.site.startsWith(\'runLocked \')).map((o) => o.label)).toEqual([\'a.label\'])',
      'expect(seen.get(\'runLocked session-db.ts\')?.label).toBe(\'a.label\')',
      'expect(seen.size).toBeGreaterThan(0)',
      'expect(callsOnFile(driver.seenByFile, file).size).toBe(2)',
    ]
    for (const line of needs) expect(tallyPresenceAsserts(line), line).toHaveLength(1)
    const fine = [
      'expect(sectionsNotNamed(strip.seen, \'runLocked \', \'a.label\')).toEqual([])',
      'expect([...strip.seen.values()].filter((o) => o.n > 0).map((o) => o.site)).toEqual([])',
      'const { problems } = loopVerdict(seen, BASELINE)',
      'expect(loopVerdict(seen, BASELINE).problems).toEqual([])',
      // Not a tally: a list of events a test collected under the same name.
      'expect(seen).toEqual([\'deadline\'])',
    ]
    for (const line of fine) expect(tallyPresenceAsserts(line), line).toEqual([])
  })

  it('every test that uses a loop driver asserts on its tally through the helpers, or expects it empty', () => {
    const bad: string[] = []
    let users = 0
    for (const f of testFiles('tests')) {
      const src = fs.readFileSync(path.join(ROOT, f), 'utf8')
      if (!/loop-sqlite-verdict/.test(src) || f === 'tests/helpers/loop-sqlite-verdict.ts') continue
      users++
      for (const { at, line } of tallyPresenceAsserts(src)) bad.push(`${f}:${at}: ${line}`)
    }
    // The scan read the tests it is for (a moved helper would leave it reading none).
    expect(users).toBeGreaterThanOrEqual(5)
    expect(bad, `an assertion that needs a call in the tally passes only on a machine slow enough to keep it:\n${bad.join('\n')}`).toEqual([])
  })
})
