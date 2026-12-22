/**
 * The scans a land takes whatever they are recorded at (scripts/test-layers.mjs
 * LAND_LISTED_SCANS) are ones it can run with its quick guards, and the land layer does hold each.
 *
 * A scan test recorded over the land layer's limit (LAND_SCAN_MAX_MS) is left out of the layer,
 * and the land tool runs it as a slow guard, one at a time for as long as the land's hold lasts:
 * one the hold ends before gives no verdict, and the land goes on. A guard a land should not go
 * on without is named on that list instead, and the layer takes it for every change that reaches
 * it, so it runs with the land's quick guards (2026-12-22: the label read-scope guard was a
 * quick guard for a land's own change and a slow one for the commits of main under it, and the
 * check of the two together, which then took the two lanes one by one, ran it in neither).
 *
 * The land tool takes a file of the land layer for a quick guard when its source is a scan test
 * (isScanTest), whatever reason the layer gives for it. So what is held of a member is those two
 * facts, and not the reason: for a change to a file the member imports or names, an earlier pass
 * of the layer takes it first, with that pass's reason (tests/scripts/test-layers.test.ts shows
 * both).
 *
 * Held here, on the tree as it is:
 *  - each is a test file that is there, named once, in the quick tier, and a scan test;
 *  - each has a recorded cost (tests/setup/test-durations.json), and the costs add up to at most
 *    LAND_LISTED_SCANS_MAX_MS. Every land that reaches a listed scan pays for its whole run, so
 *    one more on the list is a decision, made where that number is;
 *  - each names what it reads. One that names no path reaches every change, and every land would
 *    pay for it;
 *  - each is among the land layer's files for a change to each path it names. One the layer
 *    leaves out is a slow guard to the tool again.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { LAND_LISTED_SCANS, LAND_LISTED_SCANS_MAX_MS, isScanTest, landLayer, quickUniverse, readDurations, scanPaths } from '../../scripts/test-layers.mjs'

const REPO = path.resolve(import.meta.dirname, '../..')
/** Every test file lives under this tree, and so does the record of what each costs: a land that changes any of it runs this file. */
const TESTS = 'tests'

/** What the tree says of a listed test. */
interface Facts {
  isFile: (rel: string) => boolean
  quickTier: (rel: string) => boolean
  scanTest: (rel: string) => boolean
  costMs: (rel: string) => number | undefined
  /** The repo paths its own text names: what a change is compared with to say whether it reaches the test. */
  reads: (rel: string) => string[]
  /** Whether the land layer holds it for a change to this one file. */
  landTakes: (rel: string, changed: string) => boolean
}

/** A file a change to which reaches a test that names `p`: `p` itself when it is a file, else one under it. */
const fileAt = (p: string, isFile: (rel: string) => boolean): string => (isFile(p) ? p : `${p}/a-file.ts`)

/** What is wrong with the list. */
function faults(listed: readonly string[], maxMs: number, facts: Facts): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  const costs: string[] = []
  let sum = 0
  for (const f of listed) {
    if (seen.has(f)) { out.push(`${f}: named twice`); continue }
    seen.add(f)
    if (!f.startsWith(`${TESTS}/`) || !f.endsWith('.test.ts')) { out.push(`${f}: not a test file's path from the repo root`); continue }
    if (!facts.isFile(f)) { out.push(`${f}: no such file (renamed or removed: follow it in the list)`); continue }
    if (!facts.quickTier(f)) { out.push(`${f}: not in the quick tier, where a land takes its quick guards from`); continue }
    if (!facts.scanTest(f)) { out.push(`${f}: no scan test (a ratchet or guard by its name, or a reader of the tree), which is what the land tool takes the layer's quick guards by`); continue }
    const cost = facts.costMs(f)
    if (cost === undefined) out.push(`${f}: no recorded cost, so what every land that reaches it pays is not known: measure it and record it`)
    else { sum += cost; costs.push(`${f} ${cost}`) }
    const reads = facts.reads(f)
    if (!reads.length) { out.push(`${f}: names no path it reads, so it reaches every change and every land pays for it`); continue }
    for (const p of reads) {
      const changed = fileAt(p, facts.isFile)
      if (!facts.landTakes(f, changed)) out.push(`${f}: the land layer leaves it out for a change to ${changed}, which it reads: the land tool then runs it as a slow guard, which a land's hold can end before`)
    }
  }
  if (sum > maxMs) out.push(`the listed scans are recorded at ${sum} ms together (${costs.join(', ')}), over the ${maxMs} ms a land pays for them: take one off, make one cheaper, or raise the number on purpose`)
  return out
}

const isFile = (rel: string): boolean => { try { return fs.statSync(path.join(REPO, rel)).isFile() } catch { return false } }
const textOf = (rel: string): string => { try { return fs.readFileSync(path.join(REPO, rel), 'utf8') } catch { return '' } }

describe('the scans a land takes whatever they are recorded at', () => {
  it('are quick-tier scan tests with a recorded cost that name what they read, and the land layer holds each', () => {
    const quick = new Set(quickUniverse())
    const durations = readDurations() as Record<string, number>
    // The layer with the tree's own list, costs and files. Nothing imports or names the change
    // here, and the tier is the one test: what puts it in the layer is the list alone. The other
    // passes of the layer only add files, so one the list alone puts in is in with them too.
    const noImports = { testsWithin: () => new Map<string, number>() }
    const tree: Facts = {
      isFile,
      quickTier: (rel) => quick.has(rel),
      scanTest: (rel) => isScanTest(rel, textOf(rel)),
      costMs: (rel) => durations[rel],
      reads: (rel) => scanPaths(textOf(rel)),
      landTakes: (rel, changed) => landLayer([changed], { universe: [rel], slow: [], durations, graph: noImports, namedBy: () => new Set<string>(), opReaders: () => new Map<string, string>() }).files.includes(rel),
    }
    expect(faults(LAND_LISTED_SCANS, LAND_LISTED_SCANS_MAX_MS, tree)).toEqual([])
    console.log(`LAND-LISTED-SCANS ${LAND_LISTED_SCANS.map((f: string) => `${f} ${durations[f]} ms, reads ${scanPaths(textOf(f)).join(' ')}`).join('; ')}; cap ${LAND_LISTED_SCANS_MAX_MS} ms`)
  })

  it('a listed test a land cannot run with its quick guards, or one the layer leaves out, is said with why', () => {
    const cost: Record<string, number> = { 'tests/a-guard.test.ts': 12_000, 'tests/b-guard.test.ts': 9_000, 'tests/plain.test.ts': 7_000, 'tests/broad-guard.test.ts': 100, 'tests/left-guard.test.ts': 100 }
    // Made-up trees (app, lib): a real one named here would be a path this file reads, to a land.
    const reads: Record<string, string[]> = { 'tests/a-guard.test.ts': ['app/ui', 'tests/helpers/a-scan.ts'], 'tests/b-guard.test.ts': ['lib/core'], 'tests/new-guard.test.ts': ['lib'], 'tests/left-guard.test.ts': ['app/ui', 'tests/helpers/a-scan.ts'] }
    const facts: Facts = {
      isFile: (rel) => rel !== 'tests/gone-guard.test.ts' && /\.ts$/.test(rel),
      quickTier: (rel) => !rel.includes('/e2e/'),
      scanTest: (rel) => rel.endsWith('-guard.test.ts'),
      costMs: (rel) => cost[rel],
      reads: (rel) => reads[rel] ?? [],
      landTakes: (rel, changed) => !(rel === 'tests/left-guard.test.ts' && changed.startsWith('app/ui/')),
    }
    expect(faults(['tests/a-guard.test.ts'], 20_000, facts)).toEqual([])
    expect(faults(['tests/a-guard.test.ts', 'tests/a-guard.test.ts', 'lib/core/a.ts', 'tests/helpers/a-scan.ts', 'tests/gone-guard.test.ts', 'tests/e2e/flow-guard.test.ts', 'tests/plain.test.ts', 'tests/new-guard.test.ts', 'tests/broad-guard.test.ts', 'tests/left-guard.test.ts', 'tests/b-guard.test.ts'], 20_000, facts)).toEqual([
      'tests/a-guard.test.ts: named twice',
      "lib/core/a.ts: not a test file's path from the repo root",
      "tests/helpers/a-scan.ts: not a test file's path from the repo root",
      'tests/gone-guard.test.ts: no such file (renamed or removed: follow it in the list)',
      'tests/e2e/flow-guard.test.ts: not in the quick tier, where a land takes its quick guards from',
      "tests/plain.test.ts: no scan test (a ratchet or guard by its name, or a reader of the tree), which is what the land tool takes the layer's quick guards by",
      'tests/new-guard.test.ts: no recorded cost, so what every land that reaches it pays is not known: measure it and record it',
      'tests/broad-guard.test.ts: names no path it reads, so it reaches every change and every land pays for it',
      "tests/left-guard.test.ts: the land layer leaves it out for a change to app/ui/a-file.ts, which it reads: the land tool then runs it as a slow guard, which a land's hold can end before",
      'the listed scans are recorded at 21200 ms together (tests/a-guard.test.ts 12000, tests/broad-guard.test.ts 100, tests/left-guard.test.ts 100, tests/b-guard.test.ts 9000), over the 20000 ms a land pays for them: take one off, make one cheaper, or raise the number on purpose',
    ])
  })
})
