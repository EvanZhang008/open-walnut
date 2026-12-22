/**
 * The test layers (scripts/test-layers.mjs): which files each layer runs, and the import graph
 * the land layer reads (scripts/lib/import-graph.mjs).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
// @ts-expect-error plain .mjs without types
import * as layers from '../../scripts/test-layers.mjs'
// @ts-expect-error plain .mjs without types
import { buildImportGraph } from '../../scripts/lib/import-graph.mjs'
import { READS_CHANGED_OP, READS_EVERY_OP } from '../../scripts/lib/op-registry-reach.mjs'
import { QUARANTINED_TEST_FILES } from '../setup/quarantine.js'
import { SLOW_TEST_FILES } from '../setup/slow-tests.js'

/** A stand-in graph: `importers` maps a changed file to the tests that import it directly. */
const fakeGraph = (importers: Record<string, string[]>) => ({
  testsWithin: (changed: string[]) => new Map(changed.flatMap((c) => (importers[c] ?? []).map((t) => [t, 1] as const))),
})

describe('the fast files (test:local --all)', () => {
  it('keeps the quick files measured at most LOCAL_MAX_MS, and counts an unmeasured file as fast', () => {
    const universe = ['tests/a.test.ts', 'tests/b.test.ts', 'tests/new.test.ts']
    const durations = { 'tests/a.test.ts': 200, 'tests/b.test.ts': layers.LOCAL_MAX_MS + 1 }
    expect(layers.fastFiles(universe, durations)).toEqual(['tests/a.test.ts', 'tests/new.test.ts'])
  })
})

describe('the local layer', () => {
  it('is the land layer with fast files only: a slower importer goes to the push gate', () => {
    const universe = ['tests/x.test.ts', 'tests/mid.test.ts', 'tests/z-ratchet.test.ts']
    const durations = { 'tests/mid.test.ts': layers.LOCAL_MAX_MS + 1 }
    const opts = { universe, durations, namedBy: () => new Set<string>(), graph: fakeGraph({ 'src/m.ts': ['tests/x.test.ts', 'tests/mid.test.ts'] }) }
    expect(layers.localLayer(['src/m.ts'], opts).files).toEqual(['tests/x.test.ts', 'tests/z-ratchet.test.ts'])
    expect(layers.landLayer(['src/m.ts'], opts).files).toEqual(['tests/mid.test.ts', 'tests/x.test.ts', 'tests/z-ratchet.test.ts'])
  })

  // 2026-12-21: a branch of 62 changed files chose 396 to 525 local files and ran 504 s after
  // every edit; each file costs about a second of wall time whatever its measured test time.
  it('runs at most LOCAL_MAX_FILES files beside the change\'s own tests, namers first, and leaves the rest to the land', () => {
    const own = Array.from({ length: 5 }, (_, i) => `tests/own-${i}.test.ts`)
    const namers = Array.from({ length: 70 }, (_, i) => `tests/namer-${String(i).padStart(3, '0')}.test.ts`)
    const importers = Array.from({ length: 70 }, (_, i) => `tests/imp-${String(i).padStart(3, '0')}.test.ts`)
    const opts = {
      universe: [...own, ...namers, ...importers], durations: {}, read: () => '', opReaders: () => new Map(),
      namedBy: () => new Set(namers), graph: fakeGraph({ 'src/m.ts': importers }), limits: { maxReached: Infinity },
    }
    const plan = layers.localLayer(['src/m.ts', ...own], opts)
    expect(plan.files).toHaveLength(layers.LOCAL_MAX_FILES + own.length)
    for (const f of [...own, ...namers]) expect(plan.files).toContain(f)
    expect(plan.leftToGate).toHaveLength(namers.length + importers.length - layers.LOCAL_MAX_FILES)
    expect(plan.leftToGate.every((f: string) => f.startsWith('tests/imp-'))).toBe(true)
    // The land layer has no such cap.
    expect(layers.landLayer(['src/m.ts', ...own], { ...opts, exists: () => true }).files).toHaveLength(own.length + namers.length + importers.length)
  })

  it('keeps the local cap small enough for one to two minutes of wall time', () => {
    expect(layers.LOCAL_MAX_FILES).toBeLessThanOrEqual(120)
    expect(layers.LIMITS.local.maxFiles).toBe(layers.LOCAL_MAX_FILES)
    expect(layers.LIMITS.land.maxFiles).toBeUndefined()
  })
})

describe('the readers of a changed op through the op registry', () => {
  // 2026-11-25: src/ops/host-exec.ts broke tests/mcp/answer-shapes.test.ts (slow tier) and
  // src/ops/org-threads.ts two quick tests that read the op through src/ops/index, which no layer
  // ran (scripts/lib/op-registry-reach.mjs; the guard over the real tree:
  // tests/scripts/op-registry-selection-guard.test.ts).
  const universe = ['tests/names-op.test.ts', 'tests/every-op.test.ts', 'tests/costly-reader.test.ts']
  const slow = ['tests/mcp/names-op.test.ts', 'tests/mcp/every-op.test.ts']
  const durations = { 'tests/costly-reader.test.ts': layers.LOCAL_MAX_MS + 1 }
  const reach = new Map([
    ['tests/names-op.test.ts', READS_CHANGED_OP], ['tests/every-op.test.ts', READS_EVERY_OP], ['tests/costly-reader.test.ts', READS_CHANGED_OP],
    ['tests/mcp/names-op.test.ts', READS_CHANGED_OP], ['tests/mcp/every-op.test.ts', READS_EVERY_OP],
  ])
  const opts = { universe, slow, durations, namedBy: () => new Set<string>(), read: () => '', graph: fakeGraph({}), opReaders: () => reach, exists: () => true, limits: { maxReached: 0 } }

  it('the land layer runs every one, of both tiers', () => {
    const plan = layers.landLayer(['src/ops/x.ts'], opts)
    expect(plan.files).toEqual(['tests/costly-reader.test.ts', 'tests/every-op.test.ts', 'tests/names-op.test.ts'])
    expect(plan.slowFiles).toEqual(['tests/mcp/every-op.test.ts', 'tests/mcp/names-op.test.ts'])
    expect(plan.why.get('tests/mcp/names-op.test.ts')).toBe(`${READS_CHANGED_OP} (slow tier)`)
  })

  it('the local layer runs the fast quick ones past its count cap, and of the slow tier the ones naming the op', () => {
    const plan = layers.localLayer(['src/ops/x.ts'], opts)
    expect(plan.files).toEqual(['tests/every-op.test.ts', 'tests/names-op.test.ts'])
    expect(plan.leftToGate).toEqual(['tests/costly-reader.test.ts'])
    expect(plan.slowFiles).toEqual(['tests/mcp/names-op.test.ts'])
  })

  it('a reader that is also a scan test keeps that reason: land-guards picks the land layer\'s scan tests by it', () => {
    const scanOpts = { ...opts, universe: [...universe, 'tests/op-ratchet.test.ts'], read: () => '', opReaders: () => new Map([['tests/op-ratchet.test.ts', READS_EVERY_OP]]) }
    expect(layers.landLayer(['src/ops/x.ts'], scanOpts).why.get('tests/op-ratchet.test.ts')).toBe('scan test')
  })
})

describe('the land layer', () => {
  const universe = ['tests/x.test.ts', 'tests/y.test.ts', 'tests/slow-importer.test.ts', 'tests/z-ratchet.test.ts', 'tests/heavy-guard.test.ts', 'tests/other.test.ts']
  const durations = { 'tests/slow-importer.test.ts': 600_000, 'tests/heavy-guard.test.ts': layers.LAND_SCAN_MAX_MS + 1, 'tests/other.test.ts': 100 }

  it('runs the changed tests, every direct importer whatever it costs, and the scan tests: no cut-off', () => {
    const plan = layers.landLayer(['src/m.ts', 'tests/x.test.ts'], { universe, durations, namedBy: () => new Set<string>(), graph: fakeGraph({ 'src/m.ts': ['tests/y.test.ts', 'tests/slow-importer.test.ts'] }) })
    expect(plan.files).toEqual(['tests/slow-importer.test.ts', 'tests/x.test.ts', 'tests/y.test.ts', 'tests/z-ratchet.test.ts'])
    expect(plan.why.get('tests/x.test.ts')).toBe('changed')
    expect(plan.why.get('tests/y.test.ts')).toBe('imports a changed file')
    expect(plan.why.get('tests/z-ratchet.test.ts')).toBe('scan test')
    expect(plan.leftToGate).toEqual([])
  })

  it("the change's own test in the slow tier runs too, with the slow config", () => {
    const plan = layers.landLayer(['tests/own-slow.test.ts', 'src/m.ts'], { universe, slow: ['tests/own-slow.test.ts'], durations, namedBy: () => new Set<string>(), graph: fakeGraph({}), exists: () => true })
    expect(plan.slowFiles).toEqual(['tests/own-slow.test.ts'])
    expect(plan.files).not.toContain('tests/own-slow.test.ts')
  })

  it("the change's own e2e test runs under the e2e config, never the slow tier's, which does not include it", () => {
    // 2026-11-09: 22 changed e2e files ran under vitest.slow.config.ts, all "failed outside their
    // tests", and their rerun alone found "No test files found": a whole land layer red for nothing.
    const exists = (f: string) => f !== 'tests/e2e/deleted.test.ts'
    const plan = layers.landLayer(['tests/e2e/flow.test.ts', 'tests/web/markdown/m.test.ts', 'tests/e2e/x.live.test.ts', 'tests/e2e/deleted.test.ts'], { universe, durations, namedBy: () => new Set<string>(), graph: fakeGraph({}), exists })
    // A test file the change deleted is not run: vitest answers "No test files found".
    expect(plan.slowFiles).toEqual(['tests/e2e/flow.test.ts', 'tests/web/markdown/m.test.ts'])
    expect(layers.configOf('tests/e2e/flow.test.ts')).toBe('vitest.e2e.config.ts')
    expect(layers.configOf('tests/web/markdown/m.test.ts')).toBe('vitest.markdown.config.ts')
    expect(layers.configOf('tests/own-slow.test.ts')).toBe('vitest.slow.config.ts')
    expect(layers.slowUniverse().filter((f: string) => f.startsWith('tests/e2e/'))).toEqual([])
  })

  it('every slow-tier file runs with a config that includes it: tests/e2e with the e2e config', async () => {
    const { default: slowConfig } = await import('../../vitest.slow.config.ts')
    const slowInclude = new Set(slowConfig.test!.include as string[])
    // `tests/commands/**/*.test.ts` and the like: any file under the directory.
    const slowGlobs = [...slowInclude].filter((g) => g.includes('*')).map((g) => g.slice(0, g.indexOf('*')))
    for (const f of layers.slowUniverse()) {
      const config = layers.slowTierConfig(f)
      if (config === 'vitest.e2e.config.ts') expect(f.startsWith('tests/e2e/'), f).toBe(true)
      else expect(slowInclude.has(f) || slowGlobs.some((d) => f.startsWith(d)), f).toBe(true)
    }
    expect(layers.slowTierConfig('tests/e2e/queued-ask-restart-e2e.test.ts')).toBe('vitest.e2e.config.ts')
  })

  it('never runs a file outside the quick tier (slow, quarantined, e2e), even one the change edits', () => {
    const plan = layers.landLayer(['tests/e2e/flow.test.ts', 'src/m.ts'], { universe, durations, namedBy: () => new Set<string>(), graph: fakeGraph({ 'src/m.ts': ['tests/not-in-tier.test.ts'] }) })
    expect(plan.files).not.toContain('tests/e2e/flow.test.ts')
    // Nor with the slow config, which does not include e2e files (vitest answers "No test files found").
    expect(layers.landLayer(['tests/e2e/flow.test.ts'], { universe, slow: layers.slowUniverse(), durations, namedBy: () => new Set<string>(), graph: fakeGraph({}) }).slowFiles).toEqual([])
    expect(plan.files).not.toContain('tests/not-in-tier.test.ts')
  })

  it('a hub module: the land layer runs all of its importers; the local layer the cheapest 60', () => {
    const many = Array.from({ length: 250 }, (_, i) => `tests/imp-${String(i).padStart(3, '0')}.test.ts`)
    const d: Record<string, number> = Object.fromEntries(many.map((f, i) => [f, 100 + i]))
    const opts = { universe: many, durations: d, namedBy: () => new Set<string>(), read: () => '', graph: fakeGraph({ 'src/hub.ts': [...many].reverse() }) }
    expect(layers.landLayer(['src/hub.ts'], opts).files).toEqual(many)
    expect(layers.localLayer(['src/hub.ts'], opts).files).toEqual(many.slice(0, 60))
  })

  it("a change to the test setup adds the setup's own tests, never the whole tier", () => {
    const u = [...universe, 'tests/setup/quick-tier.test.ts']
    const plan = layers.landLayer(['vitest.quick.config.ts'], { universe: u, durations, namedBy: () => new Set<string>(), graph: fakeGraph({}) })
    expect(plan.files).toContain('tests/setup/quick-tier.test.ts')
    expect(plan.files).not.toContain('tests/other.test.ts')
  })
})

describe('scan tests', () => {
  it('a rule check over the source tree is a scan test whatever its name; one that starts a server is not', () => {
    expect(layers.isScanTest('tests/x-ratchet.test.ts', '')).toBe(true)
    expect(layers.isScanTest('tests/rules.test.ts', "const src = fs.readFileSync(path.join(ROOT, 'src/a.ts'), 'utf8')")).toBe(true)
    expect(layers.isScanTest('tests/wf.test.ts', "fs.readdirSync(path.join(REPO, '.github', 'workflows'))")).toBe(true)
    expect(layers.isScanTest('tests/flow.test.ts', "fs.readFileSync('src/a.ts'); await startServer({ port: 0 })")).toBe(false)
    expect(layers.isScanTest('tests/pure.test.ts', "import { f } from '../src/f.js'")).toBe(false)
  })

  it('the land layer runs the scan tests within its own cost limit, the local layer within a tighter one', () => {
    const universe = ['tests/a-guard.test.ts', 'tests/b-guard.test.ts']
    const durations = { 'tests/a-guard.test.ts': 100, 'tests/b-guard.test.ts': layers.SCAN_MAX_MS + 1 }
    const opts = { universe, durations, namedBy: () => new Set<string>(), graph: fakeGraph({}), read: () => '' }
    expect(layers.localLayer(['src/m.ts'], opts).files).toEqual(['tests/a-guard.test.ts'])
    expect(layers.landLayer(['src/m.ts'], opts).files).toEqual(['tests/a-guard.test.ts', 'tests/b-guard.test.ts'])
  })

  it('the land layer takes a listed scan over its limit for a change that reaches it, and no other layer or change does', () => {
    // 2026-12-22: a guard recorded at 12 s was left out of the land layer, so the land tool ran it
    // as a slow guard, and for one land on top of other commits in neither of its lanes.
    const heavy = 'tests/heavy-guard.test.ts'
    const universe = ['tests/a-guard.test.ts', heavy]
    const durations = { 'tests/a-guard.test.ts': 100, [heavy]: layers.LAND_SCAN_MAX_MS + 1 }
    const read = (f: string) => (f === heavy ? "const TREE = 'web/src'\nconst SCAN_FILES = ['tests/helpers/heavy-scan.ts']" : '')
    const opts = { universe, durations, namedBy: () => new Set<string>(), graph: fakeGraph({}), read }
    const listed = { ...opts, listedScans: [heavy] }
    // Not listed: over the limit, so left out.
    expect(layers.landLayer(['web/src/a.tsx'], opts).files).toEqual(['tests/a-guard.test.ts'])
    // Listed: taken for a change under the tree it names and for one to a file it names, as a scan test.
    const plan = layers.landLayer(['web/src/a.tsx'], listed)
    expect(plan.files).toEqual(['tests/a-guard.test.ts', heavy])
    expect(plan.why.get(heavy)).toBe('scan test')
    expect(layers.landLayer(['tests/helpers/heavy-scan.ts'], listed).why.get(heavy)).toBe('scan test')
    // One an earlier pass took keeps that pass's reason. It is among the layer's files either
    // way, and that is what the land tool goes by (with isScanTest of the file's own source).
    const imported = layers.landLayer(['tests/helpers/heavy-scan.ts'], { ...listed, graph: fakeGraph({ 'tests/helpers/heavy-scan.ts': [heavy] }) })
    expect(imported.files).toContain(heavy)
    expect(imported.why.get(heavy)).toBe('imports a changed file')
    const named = layers.landLayer(['tests/helpers/heavy-scan.ts'], { ...listed, namedBy: () => new Set([heavy]) })
    expect(named.files).toContain(heavy)
    expect(named.why.get(heavy)).toBe('names a changed file')
    // A change it does not reach pays nothing for it.
    expect(layers.landLayer(['src/core/m.ts'], listed).files).toEqual(['tests/a-guard.test.ts'])
    // The local layer keeps its own limit.
    expect(layers.localLayer(['web/src/a.tsx'], listed).files).toEqual(['tests/a-guard.test.ts'])
    // One that is not in the quick tier is no file of the layer.
    expect(layers.landLayer(['web/src/a.tsx'], { ...listed, universe: ['tests/a-guard.test.ts'] }).files).toEqual(['tests/a-guard.test.ts'])
  })
})

describe("the local layer's scan tests: the ones the change reaches", () => {
  // 2026-11-12: every local run took all 626 fast scan tests whatever the change; at a Mac load of
  // 140 to 280 one such run of one worker took 30 to 100 minutes.
  it('reads the repo paths a scan test names, from quoted literals and the pieces of a join()', () => {
    const text = "fs.readFileSync(path.join(ROOT, 'web', 'src/components'), 'utf8'); walk('../src/core/'); x('not/a/path'); y('docs/a.md')"
    // Each quoted piece of a join counts on its own too ('web'): a test may name more, never less.
    const got = layers.scanPaths(text)
    for (const p of ['docs/a.md', 'src/core', 'web/src/components']) expect(got).toContain(p)
    expect(got).not.toContain('not/a/path')
  })

  it('a scan test that lists the whole tree with git ls-files names no path, whatever literals it holds, so it is broad', () => {
    // 2026-12-06: tests/core/wall-clock-bound-ratchet.test.ts lists every test with ['ls-files', '-z']
    // and names only its own path (its SELF); read as that one path, a land changing another test skipped it.
    const ratchet = "const SELF = 'tests/core/wall-clock-bound-ratchet.test.ts'\nexecFileSync('git', ['ls-files', '-z'], { cwd: ROOT })"
    expect(layers.scanPaths(ratchet)).toEqual([])
    expect(layers.scanReach(['tests/scripts/org-faults-watch.test.ts'], layers.scanPaths(ratchet))).toBe('broad')
    expect(layers.scanPaths("execSync(`git ls-files -z --cached`, { cwd: ROOT }); readFileSync('src/a.ts')")).toEqual([])
    // A pathspec keeps the scope: the listed paths are what it reads.
    expect(layers.scanPaths("execFileSync('git', ['ls-files', '-z', 'src/core'])")).toContain('src/core')
    expect(layers.scanPaths("execSync('git ls-files src/core'); readFileSync('src/core/a.ts')")).toContain('src/core/a.ts')
  })

  it('every scan test of the tree that lists the whole tree with git ls-files is broad (class guard)', () => {
    const REPO = path.resolve(__dirname, '../..')
    const files = execFileSync('git', ['ls-files', '-z', '--', 'tests'], { cwd: REPO, encoding: 'utf8' }).split('\0').filter((f) => /\.(test|spec)\.[mc]?[jt]sx?$/.test(f))
    const whole = files.filter((f) => { const t = fs.readFileSync(path.join(REPO, f), 'utf8'); return layers.isScanTest(f, t) && /\[\s*['"]ls-files['"]\s*,\s*['"]-z['"]\s*\]/.test(t) })
    expect(whole).toContain('tests/core/wall-clock-bound-ratchet.test.ts')
    const far = ['examples/nothing-reads-this.md']
    expect(whole.filter((f) => layers.scanReach(far, layers.scanPaths(fs.readFileSync(path.join(REPO, f), 'utf8'))) !== 'broad')).toEqual([])
  })

  it('a glob or a git pathspec with magic is read as the directory it lists', () => {
    // 2026-12-19: tests/web/corner-stack-guard.test.ts lists every .ts and .tsx under web/src with
    // git ls-files and ':(glob)web/src/**/*.ts', and names 35 single files too. Read as those files
    // only, a land that changed web/src/boot-guard-inline.ts skipped it, and the deep test turned red.
    const guard = "listed([':(glob)web/src/**/*.ts', ':(glob)web/src/**/*.tsx']); read('web/src/App.tsx')"
    expect(layers.scanPaths(guard)).toContain('web/src')
    expect(layers.scanReach(['web/src/boot-guard-inline.ts'], layers.scanPaths(guard))).toBe('broad')
    expect(layers.scanReach(['web/src/boot-guard-inline.ts'], layers.scanPaths("read('web/src/App.tsx')"))).toBe(null)
    // Without magic, and below the top: the directory before the first wildcard.
    expect(layers.scanPaths("globSync('src/core/sessions/*.ts'); read('src/core/x.ts')")).toContain('src/core/sessions')
    expect(layers.scanReach(['src/core/sessions/a.ts'], layers.scanPaths("globSync('src/core/sessions/*.ts'); read('src/core/x.ts')"))).toBe('near')
    expect(layers.scanPaths("listed(['web/src/**/*.css']); read('web/src/styles/globals.css')")).toContain('web/src')
    // A glob that is not under a directory of the repo names none.
    expect(layers.scanPaths("glob('node_modules/**/*.js'); read('src/a.ts')")).toEqual(['src/a.ts'])
  })

  it('a glob never narrows a scan test that names no path: it stays broad', () => {
    // Such a test reaches every change already. Read as its glob's directory only, a land that
    // changed a file the test reads without naming it (a dotfile, a config at the top) skipped it.
    const text = "for (const f of globSync('tests/e2e/browser/*.spec.ts')) check(f, readFileSync(IGNORE_FILE))"
    expect(layers.scanPaths(text)).toEqual([])
    expect(layers.scanReach(['.gitignore'], layers.scanPaths(text))).toBe('broad')
    expect(layers.scanReach(['tests/e2e/browser/a.spec.ts'], layers.scanPaths(text))).toBe('broad')
  })

  it('every scan test of the tree that lists files by a glob reaches a new file under that glob (class guard)', () => {
    const REPO = path.resolve(__dirname, '../..')
    const files = execFileSync('git', ['ls-files', '-z', '--', 'tests'], { cwd: REPO, encoding: 'utf8' }).split('\0').filter((f) => /\.(test|spec)\.[mc]?[jt]sx?$/.test(f))
    // A top directory the layers know: one whose path they read from a literal.
    const known = (dir: string) => layers.scanPaths(`'${dir.split('/')[0]}/x'`).length > 0
    const misses: string[] = []
    let globs = 0
    for (const f of files) {
      const text = fs.readFileSync(path.join(REPO, f), 'utf8')
      if (!layers.isScanTest(f, text) || !/ls-files|globSync|new Bun\.Glob/.test(text)) continue
      // Each quoted glob, split here by hand (not with the layers' own pattern).
      for (const m of text.matchAll(/['"`]([^'"`\n$\\]*\*[^'"`\n$\\]*)['"`]/g)) {
        const fixed: string[] = []
        for (const seg of m[1]!.replace(/^:\([^)]*\)/, '').split('/')) { if (/[*?[{]/.test(seg)) break; fixed.push(seg) }
        const dir = fixed.join('/').replace(/^(?:\.\.?\/)+/, '')
        if (!dir || !known(dir)) continue
        let isDir = false
        try { isDir = fs.statSync(path.join(REPO, dir)).isDirectory() } catch { /* not a path of the tree */ }
        if (!isDir) continue
        globs++
        if (layers.scanReach([`${dir}/a-file-a-land-adds.ts`], layers.scanPaths(text)) === null) misses.push(`${f}: ${m[1]}`)
      }
    }
    expect(globs).toBeGreaterThan(0)
    expect(layers.scanReach(['web/src/boot-guard-inline.ts'], layers.scanPaths(fs.readFileSync(path.join(REPO, 'tests/web/corner-stack-guard.test.ts'), 'utf8')))).not.toBe(null)
    expect(misses).toEqual([])
  })

  it('a test naming the file or a directory below the top is near; a whole top directory or no path is broad; elsewhere is none', () => {
    const c = ['web/src/components/sessions/Note.tsx']
    expect(layers.scanReach(c, ['web/src/components/sessions/Note.tsx'])).toBe('near')
    expect(layers.scanReach(c, ['web/src/components/sessions/Note'])).toBe('near')
    expect(layers.scanReach(c, ['web/src/components'])).toBe('near')
    expect(layers.scanReach(c, ['web/src'])).toBe('broad')
    expect(layers.scanReach(c, ['web'])).toBe('broad')
    expect(layers.scanReach(c, [])).toBe('broad')
    expect(layers.scanReach(c, ['src/core', 'web/src/pages'])).toBe(null)
    expect(layers.scanReach(['scripts/x.sh'], ['scripts'])).toBe('broad')
  })

  it('runs every near one, the broad ones cheapest first within LOCAL_BROAD_SCAN_MS, none elsewhere; the land layer runs them all', () => {
    const universe = ['tests/near-guard.test.ts', 'tests/far-guard.test.ts', 'tests/cheap-ratchet.test.ts', 'tests/dear-ratchet.test.ts', 'tests/new-ratchet.test.ts']
    const texts: Record<string, string> = {
      'tests/near-guard.test.ts': "readdirSync('src/core/sessions')",
      'tests/far-guard.test.ts': "readdirSync('web/src/pages')",
      'tests/cheap-ratchet.test.ts': "walk('src')",
      'tests/dear-ratchet.test.ts': "walk('src')",
      'tests/new-ratchet.test.ts': '',
    }
    const durations = { 'tests/near-guard.test.ts': 450, 'tests/cheap-ratchet.test.ts': 100, 'tests/dear-ratchet.test.ts': 450, 'tests/far-guard.test.ts': 10 }
    const opts = { universe, durations, namedBy: () => new Set<string>(), graph: fakeGraph({}), read: (f: string) => texts[f] ?? '', limits: { broadScanMs: 100 + layers.UNMEASURED_SCAN_MS } }
    const local = layers.localLayer(['src/core/sessions/brief.ts'], opts)
    expect(local.files).toEqual(['tests/cheap-ratchet.test.ts', 'tests/near-guard.test.ts', 'tests/new-ratchet.test.ts'])
    expect(local.why.get('tests/near-guard.test.ts')).toBe('scan test over the changed files')
    expect(local.why.get('tests/cheap-ratchet.test.ts')).toBe('scan test over the whole tree')
    const { limits: _local, ...landOpts } = opts
    expect(layers.landLayer(['src/core/sessions/brief.ts'], landOpts).files).toEqual([...universe].sort())
  })
})

describe('the quick universe', () => {
  it('leaves out the slow and the quarantined files', () => {
    const u = new Set(layers.quickUniverse())
    expect([...SLOW_TEST_FILES, ...QUARANTINED_TEST_FILES].filter((f) => u.has(f))).toEqual([])
    expect(u.has('tests/scripts/test-layers.test.ts')).toBe(true)
  })
})

describe('the import graph', () => {
  let root: string
  beforeAll(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'import-graph-'))
    const w = (p: string, s: string) => { fs.mkdirSync(path.dirname(path.join(root, p)), { recursive: true }); fs.writeFileSync(path.join(root, p), s) }
    w('vitest.quick.config.ts', "alias: { '@': path.resolve(import.meta.dirname, 'web/src') }")
    w('src/a.ts', 'export const a = 1')
    w('src/b.ts', "import { a } from './a.js'\nexport const b = a")
    w('web/src/c.ts', 'export const c = 1')
    w('tests/a.test.ts', "import { a } from '../src/a.js'")
    w('tests/b.test.ts', "import { b } from '../src/b'")
    w('tests/c.test.ts', "vi.mock('@/c')\nimport { c } from '@/c'")
  })
  afterAll(() => fs.rmSync(root, { recursive: true, force: true }))

  it('depth 1 is the tests importing a changed file directly; depth 2 one step further', () => {
    const g = buildImportGraph(root)
    expect([...g.testsWithin(['src/a.ts'], 1).keys()]).toEqual(['tests/a.test.ts'])
    expect([...g.testsWithin(['src/a.ts'], 2).keys()].sort()).toEqual(['tests/a.test.ts', 'tests/b.test.ts'])
  })

  it('a chain is followed to its end, but not through a module that many files import', () => {
    const r = fs.mkdtempSync(path.join(os.tmpdir(), 'import-graph-hub-'))
    const w = (p: string, s: string) => { fs.mkdirSync(path.dirname(path.join(r, p)), { recursive: true }); fs.writeFileSync(path.join(r, p), s) }
    w('src/leaf.ts', 'export const l = 1')
    w('src/mid.ts', "import { l } from './leaf.js'\nexport const m = l")
    w('src/hub.ts', "import { m } from './mid.js'\nexport const h = m")
    for (const i of [1, 2, 3]) w(`src/user${i}.ts`, "import { h } from './hub.js'")
    w('tests/far.test.ts', "import { m } from '../src/mid.js'")
    w('tests/hub.test.ts', "import { h } from '../src/hub.js'")
    w('tests/beyond.test.ts', "import '../src/user1.js'")
    try {
      const g = buildImportGraph(r)
      expect([...g.testsWithin(['src/leaf.ts'], Infinity).keys()].sort()).toEqual(['tests/beyond.test.ts', 'tests/far.test.ts', 'tests/hub.test.ts'])
      // src/hub.ts has 4 importers: the walk stops there, so none of them (its own test included) is reached.
      expect([...g.testsWithin(['src/leaf.ts'], Infinity, { hubAt: 4 }).keys()]).toEqual(['tests/far.test.ts'])
      // A hub importing the changed file directly still brings its own tests, never its other importers.
      expect([...g.testsWithin(['src/mid.ts'], Infinity, { hubAt: 4 }).keys()].sort()).toEqual(['tests/far.test.ts', 'tests/hub.test.ts'])
      // A changed hub is still walked from: its own importers are the change's.
      expect([...g.testsWithin(['src/hub.ts'], Infinity, { hubAt: 4 }).keys()].sort()).toEqual(['tests/beyond.test.ts', 'tests/hub.test.ts'])
    } finally { fs.rmSync(r, { recursive: true, force: true }) }
  })

  it('the land layer reaches a test two imports away (2026-11-10: team-charter.ts, session-context.test.ts)', () => {
    const plan = layers.landLayer(['src/core/team-charter.ts'], { namedBy: () => new Set<string>(), read: () => '' })
    expect(plan.files).toContain('tests/core/sessions/session-context.test.ts')
    expect(plan.why.get('tests/core/sessions/session-context.test.ts')).toBe('imports a changed file')
  })

  it('a deleted or renamed module still selects the tests that import it', () => {
    const r = fs.mkdtempSync(path.join(os.tmpdir(), 'import-graph-gone-'))
    const w = (p: string, s: string) => { fs.mkdirSync(path.dirname(path.join(r, p)), { recursive: true }); fs.writeFileSync(path.join(r, p), s) }
    w('src/kept.ts', 'export const k = 1')
    w('tests/gone.test.ts', "import { g } from '../src/gone.js'")
    w('tests/gone-dir.test.ts', "import { d } from '../src/pkg'")
    w('tests/via-kept.test.ts', "import { k } from '../src/kept.js'")
    try {
      const g = buildImportGraph(r)
      expect([...g.testsWithin(['src/gone.ts'], 1).keys()]).toEqual(['tests/gone.test.ts'])
      expect([...g.testsWithin(['src/pkg/index.ts'], 1).keys()]).toEqual(['tests/gone-dir.test.ts'])
      expect([...g.testsWithin(['src/never-imported.ts'], 1).keys()]).toEqual([])
    } finally { fs.rmSync(r, { recursive: true, force: true }) }
  })

  it('follows the @/ alias of the quick config', () => {
    expect([...buildImportGraph(root).testsWithin(['web/src/c.ts'], 1).keys()]).toEqual(['tests/c.test.ts'])
  })
})

describe('the default base', () => {
  const fake = (bases: Record<string, string>, ahead: number) => (args: string[]) =>
    args[0] === 'merge-base' ? (bases[args[2]!] ?? '') : args[0] === 'rev-list' ? String(ahead) : ''

  it("is where the branch left the main line, a fork's upstream first", () => {
    expect(layers.defaultBase(fake({ 'upstream/main': 'u1', 'origin/main': 'o1' }, 3))).toBe('u1')
    expect(layers.defaultBase(fake({ 'origin/main': 'o1' }, 3))).toBe('o1')
    expect(layers.defaultBase(fake({ main: 'm1' }, 0))).toBe('m1')
  })

  it('is HEAD with no main line, or one too far behind to be one change', () => {
    expect(layers.defaultBase(fake({}, 0))).toBe('HEAD')
    expect(layers.defaultBase(fake({ 'origin/main': 'o1' }, layers.MAX_BRANCH_COMMITS + 1))).toBe('HEAD')
  })
})

describe('the slow-tier guards of a changed source file', () => {
  const REPO = path.resolve(import.meta.dirname, '../..')
  const guard = 'tests/core/session-store-boot-budget.test.ts'
  const opts = { universe: ['tests/x.test.ts'], slow: [guard, 'tests/other-slow.test.ts'], durations: {}, namedBy: () => new Set<string>(), read: () => '', graph: fakeGraph({}), opReaders: () => new Map(), exists: () => true }

  it('a land that changes a file a guard guards runs that guard', () => {
    const plan = layers.landLayer(['src/core/session-db.ts'], opts)
    expect(plan.slowFiles).toEqual([guard])
    expect(plan.why.get(guard)).toBe('guards src/core/session-db.ts (slow tier)')
  })

  it('a land that changes only another file runs none', () => {
    expect(layers.landLayer(['web/src/components/sessions/SessionList.tsx'], opts).slowFiles).toEqual([])
  })

  it('the local layer leaves them to the land', () => {
    expect(layers.localLayer(['src/core/session-db.ts'], opts).slowFiles).toEqual([])
  })

  it('the chat panel draw guards run for a change to any module a mounted panel reaches, or their rig loads', async () => {
    const draws = ['tests/web/session-panel-draws-random.test.ts', 'tests/web/session-panel-draws.test.ts']
    const guardsOf = (file: string) => [...layers.slowGuardsOf([file]).keys()].filter((f) => draws.includes(f)).sort()
    for (const file of [
      // The panel and its history, a message row, the phone layout's store, the counter the guards read.
      'web/src/components/sessions/SessionPanel.tsx', 'web/src/components/sessions/SessionChatHistory.tsx', 'web/src/components/sessions/SessionMessage.tsx',
      'web/src/hooks/useSessionHistory.ts', 'web/src/hooks/usePhoneLayout.ts', 'web/src/utils/render-count.ts', 'web/src/hooks/useMenuPlacement.ts',
      // What stands above the panels in the rig: the providers and the stores a page starts.
      'web/src/contexts/TasksContext.tsx', 'web/src/contexts/notifications/NotificationProvider.tsx', 'web/src/utils/drafts.ts', 'web/src/utils/view-memory.ts',
      // The rig itself.
      'tests/web/helpers/panel-rig.ts', 'tests/web/helpers/panel-actions.ts', 'tests/web/helpers/panel-clock.ts', 'tests/web/helpers/draw-cause.ts',
      // The commit reader the rig counts with.
      'tests/web/helpers/commit-read.ts',
    ]) expect(guardsOf(file), file).toEqual(draws)
    // Not for the server's files, nor for a page no panel reaches.
    for (const file of ['src/core/session-db.ts', 'web/src/main.tsx']) expect(guardsOf(file), file).toEqual([])
    // Read from the imports: as many as the readers ratchet walks, and more (the rig's side).
    const { SLOW_GUARD_SOURCES } = await import('../setup/slow-tests.js')
    expect(SLOW_GUARD_SOURCES[draws[0]!]!.length).toBeGreaterThan(1_000)
    expect(SLOW_GUARD_SOURCES[draws[0]!]).toBe(SLOW_GUARD_SOURCES[draws[1]!])
  })

  it('each guard listed is a slow-tier file, and each source it lists exists', async () => {
    const { SLOW_GUARD_SOURCES } = await import('../setup/slow-tests.js')
    const slow = new Set(layers.slowUniverse())
    for (const [f, sources] of Object.entries(SLOW_GUARD_SOURCES)) {
      expect(slow.has(f), f).toBe(true)
      for (const src of sources) expect(fs.existsSync(path.join(REPO, src)), `${f}: ${src}`).toBe(true)
    }
  })
})

describe('a slow guard\'s failure', () => {
  const run = (failed: string[]) => ({ failed, crashed: [], ms: 0, runError: null })
  it('fails the run at once: a guard is never run again alone', () => {
    const guard = 'tests/core/session-store-boot-budget.test.ts'
    expect(layers.RUN_ONCE_FILES.has(guard)).toBe(true)
    const v = layers.judge(run([`${guard} :: over the budget`, 'tests/x.test.ts :: flaked']), run([]), layers.RUN_ONCE_FILES)
    expect(v.fails).toEqual([`${guard} :: over the budget`])
    expect(v.flaky).toEqual(['tests/x.test.ts :: flaked'])
  })
})

describe('the slow tier as the land layer sees it', () => {
  it('holds only files vitest.slow.config.ts includes: none under tests/e2e', () => {
    const slow = layers.slowUniverse()
    expect(slow.length).toBeGreaterThan(0)
    expect(slow.filter((f: string) => f.startsWith('tests/e2e/'))).toEqual([])
  })
})

describe('slowTierConfig', () => {
  it('runs every slow dir under a config that includes it', () => {
    for (const dir of ['tests/e2e/**', 'tests/commands/**', 'tests/mcp/**']) {
      const file = `${dir.replace(/\*\*$/, '')}x.test.ts`
      const config = fs.readFileSync(path.join(__dirname, '../..', layers.slowTierConfig(file)), 'utf8')
      expect(config, file).toMatch(file.startsWith('tests/e2e/') ? /tests\/e2e\/\*\*\/\*\.test\.ts/ : /SLOW_DIR_GLOBS/)
    }
    expect(layers.slowTierConfig('tests/e2e/op-call-gateway-e2e.test.ts')).toBe('vitest.e2e.config.ts')
    expect(layers.slowTierConfig('tests/mcp/x.test.ts')).toBe('vitest.slow.config.ts')
  })
})
