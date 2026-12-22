/**
 * The list of slow guards a land runs first (tests/setup/land-guards-first.txt) names test files
 * that are there, each once.
 *
 * The land tool reads that list to order the slow guards a change reaches. It takes a line as it
 * is: a path that names no file (a guard renamed or removed, a typing slip) orders nothing and
 * says nothing, so the guard it meant goes back to the end of the line, where the land's hold can
 * end before it (2026-12-20: the count of a chat panel's draws was the sixth slow guard of a land
 * and was never started). Read here as the tool reads it.
 *
 * And each is a guard a land runs in its slow lane, one at a time. A test the land runs with its
 * quick guards, or does not run at all, is ordered by nothing here: its line would say that it
 * gets a verdict first and do nothing. Two kinds are slow guards:
 *  - a slow-tier test that is the guard of some source file (tests/setup/slow-tests.ts
 *    SLOW_GUARD_SOURCES);
 *  - a quick-tier ratchet or guard whose recorded cost (tests/setup/test-durations.json) is over
 *    the land's limit for its quick lane and within its limit for a slow one. So a later
 *    measurement that moves a work ratchet out of that window, into the quick lane or out of
 *    the land altogether, fails here and is seen. One on the list of scans a land takes whatever
 *    they are recorded at (scripts/test-layers.mjs LAND_LISTED_SCANS) is in the quick lane too.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { LAND_LISTED_SCANS, LAND_SCAN_MAX_MS, isScanTest, quickUniverse, readDurations, slowUniverse } from '../../scripts/test-layers.mjs'
import { SLOW_GUARD_SOURCES } from './slow-tests.js'

const REPO = path.resolve(import.meta.dirname, '../..')
const LIST = 'tests/setup/land-guards-first.txt'
/** Every test file lives under this tree: a rename anywhere in it can leave a listed path behind, so a land that changes any of it runs this file. */
const TESTS = 'tests'

/** The paths of the list, as the land tool takes them: a line's text before any #, trimmed; an empty one is no path. */
function pathsOf(text: string): string[] {
  return text.split('\n').map((line) => line.replace(/#.*/, '').trim()).filter(Boolean)
}

/** What is wrong with the list: a path that is no test file of the tree, or one named again. */
function faults(text: string, isFile: (rel: string) => boolean): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  for (const p of pathsOf(text)) {
    if (seen.has(p)) { out.push(`${p}: named twice (the first place counts)`); continue }
    seen.add(p)
    if (!p.startsWith(`${TESTS}/`) || !p.endsWith('.test.ts')) out.push(`${p}: not a test file's path from the repo root`)
    else if (!isFile(p)) out.push(`${p}: no such file (renamed or removed: follow it here)`)
  }
  return out
}

/**
 * The most a quick-tier scan may be recorded at for a land to still run it, as a slow guard: the
 * land tool's own limit (OVER_LIMIT_MAX_MS in its land-guards.mjs). The tool is not in this tree,
 * so the number is written here again; one recorded over it is left to the deep test.
 */
const LAND_SLOW_SCAN_MAX_MS = 60_000

/** What the tree says of a listed test: its tier, whether it guards a source file, whether it is a scan test, whether the land layer takes it whatever it costs, its recorded cost. */
interface Facts {
  slowTier: (rel: string) => boolean
  guardsASource: (rel: string) => boolean
  quickTier: (rel: string) => boolean
  scanTest: (rel: string) => boolean
  landListed: (rel: string) => boolean
  costMs: (rel: string) => number | undefined
}

/** The listed tests no land runs as a slow guard, each with why. */
function notSlowGuards(paths: readonly string[], facts: Facts): string[] {
  const nothing = 'its place here orders nothing'
  return paths.flatMap((p) => {
    if (facts.slowTier(p)) return facts.guardsASource(p) ? [] : [`${p}: a slow-tier test that is the guard of no source file, so no land selects it: ${nothing}`]
    if (!facts.quickTier(p)) return [`${p}: in neither tier a land takes guards from: ${nothing}`]
    if (!facts.scanTest(p)) return [`${p}: a quick-tier test that is no ratchet or guard, so a land runs it only with its quick tests: ${nothing}`]
    if (facts.landListed(p)) return [`${p}: on the list of scans a land takes whatever they are recorded at (LAND_LISTED_SCANS), so it runs with the quick guards: ${nothing}`]
    const cost = facts.costMs(p)
    if (cost === undefined) return [`${p}: no recorded cost, so a land takes it for a quick guard: ${nothing}`]
    if (cost <= LAND_SCAN_MAX_MS) return [`${p}: recorded at ${cost} ms, within the land's quick lane (${LAND_SCAN_MAX_MS} ms), where it runs with the quick guards: ${nothing}`]
    if (cost > LAND_SLOW_SCAN_MAX_MS) return [`${p}: recorded at ${cost} ms, over what a land still runs as a slow guard (${LAND_SLOW_SCAN_MAX_MS} ms): no land runs it`]
    return []
  })
}

const isFile = (rel: string): boolean => { try { return fs.statSync(path.join(REPO, rel)).isFile() } catch { return false } }
const text = fs.readFileSync(path.join(REPO, LIST), 'utf8')

describe('the slow guards a land runs first', () => {
  it('are test files that exist, each named once', () => {
    expect(faults(text, isFile)).toEqual([])
  })

  it('are each a guard a land runs in its slow lane', () => {
    const slow = new Set(slowUniverse())
    const quick = new Set(quickUniverse())
    const durations = readDurations() as Record<string, number>
    expect(notSlowGuards(pathsOf(text).filter(isFile), {
      slowTier: (rel) => slow.has(rel),
      guardsASource: (rel) => (SLOW_GUARD_SOURCES[rel]?.length ?? 0) > 0,
      quickTier: (rel) => quick.has(rel),
      scanTest: (rel) => isScanTest(rel, fs.readFileSync(path.join(REPO, rel), 'utf8')),
      landListed: (rel) => LAND_LISTED_SCANS.includes(rel),
      costMs: (rel) => durations[rel],
    })).toEqual([])
  })

  it('hold the draw counts of a chat panel', () => {
    const paths = pathsOf(text)
    expect(paths).toContain('tests/web/session-panel-draws.test.ts')
    expect(paths).toContain('tests/web/session-panel-draws-random.test.ts')
  })

  it('the list is read as the land tool reads it', () => {
    expect(pathsOf('# a note\n\ntests/a.test.ts  # why\n   tests/b.test.ts\n#tests/c.test.ts\n')).toEqual(['tests/a.test.ts', 'tests/b.test.ts'])
  })

  it('a path that is gone, is no test file, or is named twice is said', () => {
    const there = (rel: string) => rel === 'tests/a.test.ts'
    expect(faults('tests/a.test.ts\n', there)).toEqual([])
    expect(faults('tests/a.test.ts\ntests/gone.test.ts\nsrc/core/a.ts\ntests/helpers/a.ts\ntests/a.test.ts # again\n/abs/tests/a.test.ts\n', there)).toEqual([
      'tests/gone.test.ts: no such file (renamed or removed: follow it here)',
      "src/core/a.ts: not a test file's path from the repo root",
      "tests/helpers/a.ts: not a test file's path from the repo root",
      'tests/a.test.ts: named twice (the first place counts)',
      "/abs/tests/a.test.ts: not a test file's path from the repo root",
    ])
  })

  it('a listed test that no land runs as a slow guard is said, with why', () => {
    const cost: Record<string, number> = { 'tests/work-ratchet.test.ts': 17_000, 'tests/listed-guard.test.ts': 12_000, 'tests/cheap-ratchet.test.ts': 900, 'tests/at-the-limit-ratchet.test.ts': LAND_SCAN_MAX_MS, 'tests/dear-ratchet.test.ts': LAND_SLOW_SCAN_MAX_MS + 1, 'tests/plain.test.ts': 9_000 }
    const facts: Facts = {
      slowTier: (rel) => rel.includes('/slow-'),
      guardsASource: (rel) => rel === 'tests/slow-panel-draws.test.ts',
      quickTier: (rel) => !rel.includes('/browser/'),
      scanTest: (rel) => rel.endsWith('-ratchet.test.ts') || rel.endsWith('-guard.test.ts'),
      landListed: (rel) => rel === 'tests/listed-guard.test.ts',
      costMs: (rel) => cost[rel],
    }
    expect(notSlowGuards(['tests/slow-panel-draws.test.ts', 'tests/work-ratchet.test.ts'], facts)).toEqual([])
    expect(notSlowGuards(['tests/slow-server-boot.test.ts', 'tests/browser/a.test.ts', 'tests/plain.test.ts', 'tests/listed-guard.test.ts', 'tests/new-ratchet.test.ts', 'tests/cheap-ratchet.test.ts', 'tests/at-the-limit-ratchet.test.ts', 'tests/dear-ratchet.test.ts'], facts)).toEqual([
      'tests/slow-server-boot.test.ts: a slow-tier test that is the guard of no source file, so no land selects it: its place here orders nothing',
      'tests/browser/a.test.ts: in neither tier a land takes guards from: its place here orders nothing',
      'tests/plain.test.ts: a quick-tier test that is no ratchet or guard, so a land runs it only with its quick tests: its place here orders nothing',
      'tests/listed-guard.test.ts: on the list of scans a land takes whatever they are recorded at (LAND_LISTED_SCANS), so it runs with the quick guards: its place here orders nothing',
      'tests/new-ratchet.test.ts: no recorded cost, so a land takes it for a quick guard: its place here orders nothing',
      `tests/cheap-ratchet.test.ts: recorded at 900 ms, within the land's quick lane (${LAND_SCAN_MAX_MS} ms), where it runs with the quick guards: its place here orders nothing`,
      `tests/at-the-limit-ratchet.test.ts: recorded at ${LAND_SCAN_MAX_MS} ms, within the land's quick lane (${LAND_SCAN_MAX_MS} ms), where it runs with the quick guards: its place here orders nothing`,
      `tests/dear-ratchet.test.ts: recorded at ${LAND_SLOW_SCAN_MAX_MS + 1} ms, over what a land still runs as a slow guard (${LAND_SLOW_SCAN_MAX_MS} ms): no land runs it`,
    ])
  })
})
