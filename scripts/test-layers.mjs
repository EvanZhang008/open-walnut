#!/usr/bin/env bun
/**
 * The three test layers, chosen by cost and by what a change touches.
 *
 *   L0 local  `bun run test` (test:local) while coding: the change's own tests, the fast tests (under
 *                                          1.5 s each) importing or naming a changed file, and the
 *                                          cheapest scan tests (ratchets, guards), at most
 *                                          LOCAL_MAX_FILES files in all; one to two minutes.
 *                                          `--all`: every fast file of the quick tier
 *   L1 land   `bun run test:land`         before a land: every test the change needs, run to the end:
 *                                          its own tests (quick and slow tier), every quick test
 *                                          importing or naming a changed file, the scan tests up to
 *                                          6 s and the listed ones over it that the change reaches
 *                                          (LAND_LISTED_SCANS); no timer, no budget. A few minutes
 *   L2 deep   push gate + CI              the whole quick, slow, e2e, frontend and browser tiers,
 *                                          on GitHub's runners, after the land (unchanged)
 *
 *   bun scripts/test-layers.mjs list local|land [--base <ref> | --changed-from <file>]   print the chosen files
 *   bun scripts/test-layers.mjs plan local|land [--base <ref>]   counts, predicted time, why
 *   bun scripts/test-layers.mjs run  local|land [--base <ref>] [--json <file>] [--part <i>/<n>]
 *     --part i/n: only part i of n, the files dealt by measured time so each part costs about the
 *     same (the push gate's land jobs); the change's own slow-tier files go to part 1
 *   bun scripts/test-layers.mjs report                           quarantine and timing upkeep
 *   bun scripts/test-layers.mjs measure [vitest options]        rewrite tests/setup/test-durations.json
 *
 * Why: a land ran 1,000 to 2,000 quick files on a shared host (median 93 min, 2026-11-05 to 07),
 * and of its 61 refusals for tests, 31 were tests failing at random or under load; 25 of the 29
 * real ones came from scan tests that take milliseconds. docs/reference/testing-pipeline.md.
 *
 * A failing land run is judged once, not eight times: the failing files run again alone; a test
 * that fails again fails the run, one that passes alone is reported as flaky and does not.
 * Machine safety: workers come from tests/setup/worker-budget.ts unless --maxWorkers is given.
 */
import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { vitestCommand } from './bun-vitest.mjs'
import { judgeRun, offenderText, record as recordFlaky, standingText } from './flaky-log.mjs'
import { buildImportGraph, isTestFile } from './lib/import-graph.mjs'
import { opRegistryReach, READS_EVERY_OP } from './lib/op-registry-reach.mjs'
import { fileIndex, listCode, namedPaths } from './test-changed-refs.mjs'
import { SLOW_GUARD_SOURCES, SLOW_TEST_DIRS, SLOW_TEST_FILES } from '../tests/setup/slow-tests.ts'
import { QUARANTINE, QUARANTINED_TEST_FILES } from '../tests/setup/quarantine.ts'

const ROOT = path.resolve(import.meta.dirname, '..')
const DURATIONS = path.join(ROOT, 'tests/setup/test-durations.json')

/** A file of the local layer takes at most this long in the measured run. */
export const LOCAL_MAX_MS = 1500
/**
 * The local layer runs the scan tests (ratchet, guard, tree rules) of at most this cost. A cost
 * counts the file's worker start and imports, about 0.3 s for the smallest file on a busy host,
 * so this keeps the cheapest third of them and the local run near a minute.
 */
export const SCAN_MAX_MS = 500
/**
 * The local layer's scan tests are the ones a change reaches: a test that names a changed file, or
 * a directory holding one below the top level (`web/src/components/sessions`). A scan test over a
 * whole top directory (`src`, `web/src`, the repo) reaches every change, so those run cheapest
 * first up to this much measured cost (an unmeasured one counts UNMEASURED_SCAN_MS), and the rest
 * wait for the land layer and the deep test. 2026-11-12: every local run took all 626 fast scan
 * tests whatever the change, and at a Mac load of 140 to 280 one run of one worker took 30 to 100
 * minutes.
 */
export const LOCAL_BROAD_SCAN_MS = 15_000
/**
 * The local layer runs at most this many files beside the change's own tests and the op registry's
 * readers of a changed op, in the order of scopedLayer (tests naming a changed file, those quoting
 * its whole path first, then the cheapest importers, the scan tests over the changed files, the
 * whole-tree ones); the rest wait for the land and
 * the deep test. A file costs about a second of wall time on a dev host whatever its measured test
 * time (worker start, transform, collect), which the measured times leave out: 2026-12-21, a branch
 * of 62 changed files chose 396 to 525 files "of 32 s measured" and ran 504 s, again after every
 * edit. Local development has to stay fast, so this layer runs only the tests it cannot do without.
 */
export const LOCAL_MAX_FILES = 100
/** Where the local layer's left-over files run: never a reason to run more here. */
export const LEFT_TO_LAND = 'the land runs the guards among them that are likely to turn red (scripts/land-shallow.mjs), and the deep test runs them all after it; no need to run them here'
export const UNMEASURED_SCAN_MS = 400
/** The land layer runs scan tests up to this long. */
export const LAND_SCAN_MAX_MS = 6000
/**
 * Scan tests recorded over LAND_SCAN_MAX_MS that the land layer takes all the same, for a change
 * that reaches them (scanReach over the paths each one's own text names).
 *
 * The land layer leaves out a scan over its limit, and the land tool runs the ones a change
 * reaches as slow guards, one at a time for as long as the land's hold lasts: one the hold ends
 * before gives no verdict, and the land goes on. A guard a land should not go on without is
 * named here instead: it is in the land layer for every change that reaches it, so it runs with
 * the land's quick guards, which run first and together. (2026-12-22: the label read-scope
 * guard, a slow guard for a change under web/src, was in neither list of the check a land ran
 * together with the commits of main under it. The tool then counted a guard for the two only
 * when both had it in the same lane, and that land's own change had it as a quick one.)
 *
 * Every land that reaches one pays for its whole run: tests/setup/land-listed-scans-guard.test.ts
 * holds each to a quick-tier scan test with a recorded cost that names what it reads, and the
 * sum of those costs under LAND_LISTED_SCANS_MAX_MS, so that one more here is a decision.
 */
export const LAND_LISTED_SCANS = ['tests/web/entity-label-read-scope-guard.test.ts']
/** The recorded costs of LAND_LISTED_SCANS add up to at most this: what a land that reaches them all pays over its other guards. */
export const LAND_LISTED_SCANS_MAX_MS = 20_000
/** These paths change how every test runs: the land layer adds the whole local layer for them. */
const SETUP_PATH = /^(vitest[^/]*\.config\.ts|tests\/setup\/[^/]+\.ts|bun\.lock|package\.json)$/
// Directories with a vitest config of their own: never in the quick or the slow tier.
const OWN_CONFIG = [
  ['tests/e2e/', 'vitest.e2e.config.ts'],
  ['tests/web/notes-roundtrip/', 'vitest.notes-roundtrip.config.ts'],
  ['tests/web/diff-view/', 'vitest.diff-view.config.ts'],
  ['tests/web/markdown/', 'vitest.markdown.config.ts'],
  ['tests/web/workflow-graph/', 'vitest.workflow-graph.config.ts'],
]
const FOREIGN = OWN_CONFIG.map(([d]) => d)
/** The config a test file outside the quick tier runs under: its directory's own, else the slow tier's. */
export const configOf = (f) => OWN_CONFIG.find(([d]) => f.startsWith(d))?.[1] ?? 'vitest.slow.config.ts'
const SCAN_NAME = /(ratchet|guard)[^/]*\.test\.ts$/

function walk(dir, out) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) { if (e.name !== 'node_modules') walk(p, out) } else if (e.name.endsWith('.test.ts')) out.push(path.relative(ROOT, p))
  }
}

/** The quick tier's files, as vitest.quick.config.ts selects them (quick-tier.test.ts pins it). */
export function quickUniverse() {
  const all = []
  walk(path.join(ROOT, 'tests'), all)
  const slow = new Set([...SLOW_TEST_FILES, ...QUARANTINED_TEST_FILES])
  const slowDirs = SLOW_TEST_DIRS.map((d) => d.replace(/\*\*$/, ''))
  return all.filter((f) => !f.endsWith('.live.test.ts') && !slow.has(f) && !slowDirs.some((d) => f.startsWith(d)) && !FOREIGN.some((d) => f.startsWith(d))).sort()
}

/** The slow tier's files (vitest.slow.config.ts): the slow list, the quarantine, the slow dirs. */
export function slowUniverse() {
  const all = []
  walk(path.join(ROOT, 'tests'), all)
  const slow = new Set([...SLOW_TEST_FILES, ...QUARANTINED_TEST_FILES])
  // As vitest.slow.config.ts includes them: tests/e2e has a config of its own, and a file the slow
  // config does not include answers "No test files found" (2026-11-09: every land that edited an
  // e2e test was refused that way).
  const slowDirs = SLOW_TEST_DIRS.filter((d) => d !== 'tests/e2e/**').map((d) => d.replace(/\*\*$/, ''))
  return all.filter((f) => !f.endsWith('.live.test.ts') && !FOREIGN.some((d) => f.startsWith(d)) && (slow.has(f) || slowDirs.some((d) => f.startsWith(d)))).sort()
}

export function readDurations(file = DURATIONS) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')).files ?? {} } catch { return {} }
}

/** Unmeasured (new) files count as fast: a new slow file shows in the next measurement. */
const cost = (durations, f) => durations[f] ?? 0

/** Every fast file of the quick tier (`test:local --all`): about 9 minutes at 8 workers. */
export function fastFiles(universe = quickUniverse(), durations = readDurations()) {
  return universe.filter((f) => cost(durations, f) <= LOCAL_MAX_MS)
}

// A scan test reads the source tree as text and checks a rule over it (a ratchet, a guard, a
// partition): it starts nothing, so it costs milliseconds to seconds, and it is what caught most
// real problems in the land history. By name, or by what it does: reads files of the tree and
// starts no server; the cost limit keeps out the slow ones.
const SCAN_READS = /readFileSync|readdirSync|ls-files|globSync|new Bun\.Glob|walk\(/
const SCAN_TREE = /['"`](?:\.\.\/)*(?:src|web\/src|tests|scripts|ios-native|docs|\.github|web)\/|\bROOT\b|\bREPO\b|REPO_ROOT|repoRoot/
const SCAN_SERVER = /startServer\(|createServer\(|new WebSocket\(/
export function isScanTest(file, text) {
  return SCAN_NAME.test(file) || (SCAN_READS.test(text) && SCAN_TREE.test(text) && !SCAN_SERVER.test(text))
}

// The repo paths a scan test names: its quoted path literals and the quoted pieces of one join().
const TOP_DIR = /^(?:src|web|tests|scripts|ios-native|docs|\.github|\.husky|packages|desktop|plugins|examples|infra|site)(?:\/|$)/
const tidy = (p) => p.replace(/^(?:\.\.?\/)+/, '').replace(/\/+$/, '')
// `git ls-files` with flags only (an argv array or a command string): it lists the whole tree, so
// the test reads every file whatever paths it names (2026-12-06: the wall-clock ratchet listed
// every test with `['ls-files', '-z']` but named only its own path, so a land changing a test
// elsewhere skipped it and main turned red).
const WHOLE_TREE_LIST = /\[\s*['"]ls-files['"](?:\s*,\s*['"]-[^'"]*['"])*\s*\]|\bgit ls-files(?:\s+-{1,2}[\w=-]+)*\s*['"`]/
// A glob, or a git pathspec with magic, in quotes: ':(glob)web/src/**/*.ts', 'src/core/*.ts'. What it
// lists is under its leading fixed directories (the part before the first segment with a wildcard),
// so that directory is a path the test reads (2026-12-19: corner-stack-guard listed every .ts and
// .tsx under web/src with `git ls-files ':(glob)web/src/**/*.ts'` and named 35 single files too;
// read as those files only, a land that changed another file of web/src skipped it and the deep
// test turned red).
const GLOB_LITERAL = /['"`](?::\([\w,-]+\))?((?:\.\.?\/)*[\w.@-][\w.@/-]*)\/[^'"`\s]*[*?[{][^'"`\s]*['"`]/g
// A path after a folder a template puts first: `${process.cwd()}/web/src/pages/${f}` reads web/src/pages.
const TEMPLATE_PATH = /`\$\{[^}`]*\}\/([\w.@-][\w.@/-]*)/g
export function scanPaths(text) {
  if (WHOLE_TREE_LIST.test(text)) return []
  const out = new Set()
  for (const m of text.matchAll(/['"`]((?:\.\.?\/)*[\w.@-][\w.@/-]*)['"`]/g)) { const p = tidy(m[1]); if (TOP_DIR.test(p)) out.add(p) }
  for (const m of text.matchAll(TEMPLATE_PATH)) { const p = tidy(m[1]); if (TOP_DIR.test(p)) out.add(p) }
  for (const m of text.matchAll(/join\(([^()]*)\)/g)) {
    const p = [...m[1].matchAll(/['"`]([\w.@/-]+)['"`]/g)].map((x) => tidy(x[1])).filter(Boolean).join('/')
    if (TOP_DIR.test(p)) out.add(p)
  }
  // Only beside a path the test names: a test that names none reaches every change already, and a
  // directory read from a glob never narrows that (the test may read files no literal names).
  if (out.size) for (const m of text.matchAll(GLOB_LITERAL)) { const p = tidy(m[1]); if (TOP_DIR.test(p)) out.add(p) }
  return [...out]
}
/** What a module declares as `name`, whole, with the capital-letter constants it uses (`walk(SRC)`). */
function declared(text, name, depth = 1) {
  const at = text.search(new RegExp(`^(?:export )?(?:async )?(?:const|let|function) ${name.replace(/\$/g, '\\$')}\\b`, 'm'))
  if (at < 0) return ''
  const rest = text.slice(at), end = rest.slice(1).search(/^(?:export |const |let |function |async |\/\*\*|\/\/)/m)
  const own = end < 0 ? rest : rest.slice(0, end + 1)
  return depth ? own + [...new Set(own.match(/\b[A-Z][A-Z0-9_]{2,}\b/g) ?? [])].filter((n) => n !== name).map((n) => declared(text, n, depth - 1)).join('\n') : own
}
/**
 * The paths a scan test reads: those its own text names, and those behind what it imports from the test
 * helpers. One that walks web/src as `walk(WEB_SRC)` names that folder in the helper only.
 */
export function readsOf(file, text, read) {
  const own = scanPaths(text)
  if (!own.length) return own
  const out = new Set(own)
  for (const m of text.matchAll(/^import \{([^}]*)\} from ['"](\.\.?\/[^'"]+)['"]/gm)) {
    const at = path.join(path.dirname(file), m[2]).replace(/\.js$/, '')
    if (!at.startsWith('tests/')) continue
    let t = ''
    try { t = read(`${at}.ts`) } catch { continue }
    for (const n of m[1].split(',')) for (const p of scanPaths(declared(t, n.trim().split(' ')[0]))) out.add(p)
  }
  return [...out]
}
// A top directory, or web/src: a scan test over one of these reaches every change under it.
const BROAD_DIR = (p) => !p.includes('/') || p === 'web/src'
/**
 * How a scan test reaches a change: 'near' when it names a changed file (with or without its
 * extension) or a directory holding one that is not a whole top directory; 'broad' when it names
 * no path, or only whole top directories holding one; null when it names paths none of which hold
 * a changed file.
 */
export function scanReach(changed, paths) {
  if (!paths.length) return 'broad'
  let broad = false
  for (const c of changed) {
    const stem = c.replace(/\.[^./]+$/, '')
    for (const p of paths) {
      if (p === c || p.replace(/\.js$/, '') === stem) return 'near'
      if (c.startsWith(p + '/')) { if (BROAD_DIR(p)) broad = true; else return 'near' }
    }
  }
  return broad ? 'broad' : null
}
const pathsCache = new Map()
const scanCache = new Map()
export function scanTests(universe = quickUniverse(), durations = readDurations(), maxMs = SCAN_MAX_MS, read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8')) {
  return universe.filter((f) => {
    if (cost(durations, f) > maxMs) return false
    if (!scanCache.has(f)) { let t = ''; try { t = read(f) } catch { /* gone */ } scanCache.set(f, isScanTest(f, t)) }
    return scanCache.get(f)
  })
}

function git(args) {
  try { return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }) } catch { return '' }
}

export function changedFiles(base) {
  const out = `${git(['diff', '--name-only', '--no-renames', base])}\n${git(['diff', '--cached', '--name-only', '--no-renames'])}\n${git(['ls-files', '--others', '--exclude-standard'])}`
  return [...new Set(out.split('\n').map((s) => s.trim()).filter(Boolean))]
}

/** The tests/ files that name one of `changed` by path in their text (a child they spawn, a file they read). */
function namers(changed) {
  const want = new Set(changed)
  const files = listCode(ROOT)
  const index = fileIndex([...files, ...changed])
  const out = new Set()
  for (const f of files) {
    if (!isTestFile(f)) continue
    let text
    try { text = fs.readFileSync(path.join(ROOT, f), 'utf8') } catch { continue }
    for (const p of namedPaths(f, text, index)) if (want.has(p)) { out.add(f); break }
  }
  return out
}

/**
 * The land layer follows every import chain from a changed file to a test, except through a module
 * this many files or more import directly: through one of those (61 files, 2026-11-10) nearly every
 * test reaches nearly every file, and the whole tier runs on every push of main. Depth 1 missed a
 * test two steps away (2026-11-10: a change to src/core/team-charter.ts left main red for 90
 * minutes on tests/core/sessions/session-context.test.ts, reached through session-context.ts,
 * and seven later lands were refused for it). Measured on 300 commits of main: every chain sends
 * 64 of 241 lands to the full gate, every chain short of these modules 1, depth 1 none.
 */
export const HUB_IMPORTERS = 60

/**
 * What each layer holds. The land layer runs every test the change needs to the end, whatever it
 * costs: its own tests (of any tier), every test importing a changed file by any chain short of
 * the shared modules (HUB_IMPORTERS) or naming one, and the scan
 * tests; it is fast because it holds only those (decided 2026-11-08: no timer, no budget).
 * The local layer is the quick look while
 * editing: the same, with only fast reached files.
 */
export const LIMITS = {
  local: { fileMaxMs: LOCAL_MAX_MS, maxReached: 60, maxFiles: LOCAL_MAX_FILES, scanMaxMs: SCAN_MAX_MS, depth: 1, broadScanMs: LOCAL_BROAD_SCAN_MS, slowEveryOpReaders: false },
  land: { fileMaxMs: Infinity, maxReached: Infinity, scanMaxMs: LAND_SCAN_MAX_MS, depth: Infinity, hubAt: HUB_IMPORTERS, slowEveryOpReaders: true },
}

/**
 * The files a layer runs for a change: { files, slowFiles, why, leftToGate, predictedMs }.
 *   the change's own test files (any cost; slowFiles: the ones outside the quick tier, each run with
 *     its own tier's config: configOf),
 *   the tests importing a changed file (the local layer: directly, within its cost per file and
 *     count, cheapest first, the rest left to the land; the land layer: by any import chain that
 *     does not pass through a shared module, HUB_IMPORTERS) and the tests naming one by path (the
 *     local layer: every one within its cost per file, no count cap),
 *   for a change to an op module (or a helper of a few: opModulesOf), the tests reading its ops
 *     through the op registry (scripts/lib/op-registry-reach.mjs: they reach it only through src/ops/index, two steps
 *     away, and three reds reached main that way in one night): those of the quick tier with no
 *     count cap (the local layer: within its cost per file), and those of the slow tier (tests/mcp)
 *     with the change's own slow-tier files: in the land layer all of them, in the local layer
 *     the ones naming a changed op (a slow reader of every op runs a minute: left to the land);
 *     the readers of every op judging the ops' words also for a change to any file of src/ an op
 *     module imports, however deep (2026-12-12: src/core/org/user-kind.ts holds part of an op's text),
 *   every fast scan test (ratchets, guards: they caught most real problems, in milliseconds),
 *   for the land layer, each scan test of LAND_LISTED_SCANS the change reaches, whatever it is
 *     recorded at,
 *   for the land layer, every slow-tier guard of a changed source file (tests/setup/slow-tests.ts
 *     SLOW_GUARD_SOURCES), with the change's own slow-tier files,
 *   and for a change to the test setup, the tests of the setup itself.
 */
export function scopedLayer(layer, changed, { universe = quickUniverse(), slow = slowUniverse(), durations = readDurations(), graph, namedBy = namers, opReaders, read, limits = {}, exists = (f) => fs.existsSync(path.join(ROOT, f)), guardSources = SLOW_GUARD_SOURCES, listedScans = LAND_LISTED_SCANS } = {}) {
  const { fileMaxMs, maxReached, maxFiles = Infinity, scanMaxMs, depth, hubAt, broadScanMs, slowEveryOpReaders } = { ...LIMITS[layer], ...limits }
  const inTier = new Set(universe)
  const why = new Map()
  const leftToGate = []
  // The change's own tests, the op registry's readers of a changed op (three reds reached main past
  // them in one night) and the setup's tests for a setup change always run; any other file only
  // while fewer than maxFiles others were taken, in the order added here: the rest go to the land.
  let others = 0
  const add = (f, r, always = false) => {
    if (!inTier.has(f) || why.has(f)) return
    if (always) { why.set(f, r); return }
    if (others >= maxFiles) { leftToGate.push(f); return }
    others++; why.set(f, r)
  }
  for (const f of changed) if (isTestFile(f)) add(f, 'changed', true)
  const g = graph ?? buildImportGraph(ROOT)
  const viaRegistry = (opReaders ?? ((c) => opRegistryReach(c, { root: ROOT, graph: g, files: () => listCode(ROOT) })))(changed)
  const direct = new Set(g.testsWithin(changed.filter((f) => !isTestFile(f)), depth, { hubAt }).keys())
  const affordable = (list) => list.filter((f) => inTier.has(f) && !why.has(f) && (cost(durations, f) <= fileMaxMs ? true : (leftToGate.push(f), false)))
  // A test naming a changed file by path (it reads it, spawns it) checks that very file: every fast
  // one runs, with no count cap. 2026-12-10: namers shared the importers' cap of 60, cheapest first,
  // so on one real branch (17 changed files) the cap left 29 fast tests naming a changed file to
  // the end of the land.
  // Under the local cap, a test quoting a changed file's whole path comes first, then the cheapest.
  const textOf = read ?? ((f) => { try { return fs.readFileSync(path.join(ROOT, f), 'utf8') } catch { return '' } })
  const quotes = (f) => { const t = textOf(f); return changed.some((c) => t.includes(`'${c}'`) || t.includes(`"${c}"`) || t.includes(`\`${c}\``)) }
  const namers = affordable([...namedBy(changed)])
  if (Number.isFinite(maxFiles) && namers.length > maxFiles) {
    const q = new Map(namers.map((f) => [f, quotes(f)]))
    namers.sort((a, b) => Number(q.get(b)) - Number(q.get(a)) || cost(durations, a) - cost(durations, b) || a.localeCompare(b))
  }
  for (const f of namers) add(f, 'names a changed file')
  const importers = affordable([...direct])
  importers.sort((a, b) => cost(durations, a) - cost(durations, b) || a.localeCompare(b))
  for (const f of importers.slice(0, maxReached)) add(f, 'imports a changed file')
  leftToGate.push(...importers.slice(maxReached))
  const scans = scanTests(universe, durations, scanMaxMs, read)
  if (broadScanMs === undefined) for (const f of scans) add(f, 'scan test')
  else {
    // Cached for the tree's own files only: a caller's reader (a test) may give a name other text.
    const cache = read ? new Map() : pathsCache
    const reader = read ?? ((f) => fs.readFileSync(path.join(ROOT, f), 'utf8'))
    const pathsOf = (f) => {
      if (!cache.has(f)) { let t = ''; try { t = reader(f) } catch { /* gone */ } cache.set(f, readsOf(f, t, reader)) }
      return cache.get(f)
    }
    const broad = []
    for (const f of scans) {
      const r = scanReach(changed, pathsOf(f))
      if (r === 'near') add(f, 'scan test over the changed files')
      else if (r === 'broad') broad.push(f)
    }
    const scanCost = (f) => durations[f] ?? UNMEASURED_SCAN_MS
    broad.sort((a, b) => scanCost(a) - scanCost(b) || a.localeCompare(b))
    let spent = 0
    for (const f of broad) { if (spent + scanCost(f) > broadScanMs) break; spent += scanCost(f); add(f, 'scan test over the whole tree') }
  }
  // A listed scan over the land's limit, for a change that reaches it: among the layer's files, so
  // it runs with the quick guards and not as a slow one. Being among them is what counts, not the
  // reason: one an earlier pass took (the change edits it, or a file it imports or names) keeps
  // that pass's reason, and land-guards takes a file of the land layer for a quick guard when its
  // source is a scan test (isScanTest), whatever reason stands here.
  if (layer === 'land') for (const f of listedScans) if (scanReach(changed, readsOf(f, textOf(f), textOf)) !== null) add(f, 'scan test')
  // After the scan tests: a reader that is a scan test keeps that reason (land-guards picks the
  // land layer's scan tests by it). No count cap: they reach the change only through the registry.
  for (const [f, r] of viaRegistry) if (inTier.has(f)) { if (cost(durations, f) <= fileMaxMs) add(f, r, true); else if (!why.has(f)) leftToGate.push(f) }
  if (changed.some((f) => SETUP_PATH.test(f))) for (const f of universe) if (f.startsWith('tests/setup/')) add(f, 'the change touches the test setup', true)
  const files = [...why.keys()].sort()
  const slowSet = new Set(slow)
  const own = (f) => !f.endsWith('.live.test.ts') && FOREIGN.some((d) => f.startsWith(d))
  // A test file the change deleted is no test to run (vitest: "No test files found").
  const slowFiles = [...new Set(changed)].filter((f) => isTestFile(f) && (slowSet.has(f) || own(f)) && exists(f)).sort()
  for (const f of slowFiles) why.set(f, `changed (${configOf(f) === 'vitest.slow.config.ts' ? 'slow tier' : configOf(f)})`)
  // An op's reader of the slow tier (tests/mcp) runs with the change's own slow-tier files.
  for (const [f, r] of viaRegistry) {
    if (!slowSet.has(f) || why.has(f) || !exists(f) || (r === READS_EVERY_OP && !slowEveryOpReaders)) continue
    slowFiles.push(f); why.set(f, `${r} (slow tier)`)
  }
  if (layer === 'land') {
    for (const [f, r] of slowGuardsOf(changed, { guardSources, slow: slowSet, exists })) {
      if (why.has(f)) continue
      slowFiles.push(f); why.set(f, r)
    }
  }
  slowFiles.sort()
  return { files, slowFiles, why, leftToGate: [...new Set(leftToGate)].filter((f) => !why.has(f)).sort(), predictedMs: files.reduce((s, f) => s + cost(durations, f), 0) }
}

/**
 * The slow-tier guards of a change (tests/setup/slow-tests.ts SLOW_GUARD_SOURCES): each guard one of
 * whose source files the change touches, with why. The land layer runs them with the change's own
 * slow-tier files; push-gate-plan.mjs carries them as a tier of their own when the land goes to the
 * full tiers, which run no slow file.
 */
export function slowGuardsOf(changed, { guardSources = SLOW_GUARD_SOURCES, slow = new Set(slowUniverse()), exists = (f) => fs.existsSync(path.join(ROOT, f)) } = {}) {
  const touched = new Set(changed)
  const out = new Map()
  for (const [f, sources] of Object.entries(guardSources)) {
    const hit = sources.find((src) => touched.has(src))
    if (hit && slow.has(f) && exists(f)) out.set(f, `guards ${hit} (slow tier)`)
  }
  return out
}

/** Guards that fail on their first failure: never run again alone (a guard over its budget one run in two is over it). */
export const RUN_ONCE_FILES = new Set(Object.keys(SLOW_GUARD_SOURCES))

/** The land layer (L1) for a change. */
export const landLayer = (changed, opts) => scopedLayer('land', changed, opts)
/** The local layer (L0) for a change: the same shape, only fast files. */
export const localLayer = (changed, opts) => scopedLayer('local', changed, opts)

// A branch further than this from the main line is no one change (a checkout whose main and
// its remote's carry the same work under other hashes): only its uncommitted edits count then.
export const MAX_BRANCH_COMMITS = 50

/**
 * Where a change starts when no --base or WALNUT_DIFF_BASE names it: where this branch left the
 * main line (upstream/main for a fork's clone, then origin/main, then a local main), else HEAD,
 * so `bun run test` in any clone judges the branch's commits and its uncommitted edits alike.
 */
export function defaultBase(run = git) {
  for (const ref of ['upstream/main', 'origin/main', 'main']) {
    const at = run(['merge-base', 'HEAD', ref]).trim()
    if (!at) continue
    const ahead = Number(run(['rev-list', '--count', `${at}..HEAD`]).trim() || 0)
    return ahead > MAX_BRANCH_COMMITS ? 'HEAD' : at
  }
  return 'HEAD'
}

/**
 * A run's arguments. `base`: where the change starts, for the run's own diff: the one it was given
 * (`--base`, else WALNUT_DIFF_BASE), else the one it works out (`findBase`). `testBase`: what the
 * tests are handed (testEnv): only the one it was given. The one it works out is for choosing
 * files; in a clone far from origin/main it is the word HEAD, which a ratchet reads as "HEAD's
 * first parent", so on a branch of several commits the ratchet compared the tip with the commit
 * before it (2026-12-18). Handed nothing, a ratchet finds where the branch left the main line.
 */
export function parseArgs(argv, env = process.env, findBase = defaultBase) {
  const o = { cmd: argv[0], layer: argv[1], base: env.WALNUT_DIFF_BASE || null, json: null, all: false, extra: [] }
  for (let i = 2; i < argv.length; i++) {
    if (argv[i] === '--base') o.base = argv[++i]
    else if (argv[i] === '--json') o.json = argv[++i]
    else if (argv[i] === '--changed-from') o.changedFrom = argv[++i]
    else if (argv[i] === '--all') o.all = true
    else if (argv[i] === '--part') o.part = argv[++i]
    else o.extra.push(argv[i])
  }
  o.testBase = o.base
  o.base ??= findBase()
  return o
}

/**
 * What a test run inherits: this process's own, and the base the run was given as WALNUT_DIFF_BASE
 * (parseArgs `testBase`: never one the runner worked out itself).
 * A ratchet test compares with the tree at that commit (tests/helpers/key-draws-scan.ts atBase);
 * until 2026-12-18 the runner knew the base (`--base HEAD^` in the land's gate) and the tests did
 * not, so in a checkout with no ref of the main line such a test compared nothing and passed.
 */
export function testEnv(base, env = process.env) {
  return base ? { ...env, WALNUT_DIFF_BASE: base } : env
}

/**
 * Runs vitest on `files` with a JSON report; returns { failed: ["file :: test"], crashed: [file], ms, runError }.
 * runError: vitest exited nonzero (an unhandled error or rejection, a crash) with no failing file
 * to explain it. The JSON report leaves those errors out, so only the exit status shows them.
 */
export function runVitest(files, extra, { config = 'vitest.quick.config.ts', root = ROOT, base = null } = {}) {
  const report = path.join(os.tmpdir(), `walnut-layer-${process.pid}-${Date.now()}.json`)
  const { cmd, args } = vitestCommand(['run', '--config', config, '--reporter=default', '--reporter=json', `--outputFile.json=${report}`, ...extra, ...files.map((f) => path.join(root, f))])
  const t0 = Date.now()
  const child = spawnSync(cmd, args, { cwd: ROOT, stdio: 'inherit', env: testEnv(base) })
  const ms = Date.now() - t0
  const exit = child.error ? `could not start: ${child.error.message}` : child.signal ? `killed by ${child.signal}` : child.status !== 0 ? `exited ${child.status}` : null
  let r = null
  try { r = JSON.parse(fs.readFileSync(report, 'utf8')) } catch { /* vitest died before writing */ }
  fs.rmSync(report, { force: true })
  if (!r) return { failed: [], crashed: files, ms, runError: null }
  const failed = [], crashed = [], seen = new Set()
  for (const tf of r.testResults ?? []) {
    const rel = path.relative(root, tf.name)
    seen.add(rel)
    const bad = (tf.assertionResults ?? []).filter((a) => a.status === 'failed')
    if (bad.length) for (const a of bad) failed.push(`${rel} :: ${a.fullName ?? a.title}`)
    else if (tf.status === 'failed') crashed.push(rel)
  }
  // A file asked for that reported nothing never ran (left the tier, or vitest died first): never a pass.
  for (const f of files) if (!seen.has(f)) crashed.push(f)
  const runError = exit && !failed.length && !crashed.length ? `vitest ${exit} with every file passing: an unhandled error or rejection (see its "Errors" block above)` : null
  return { failed, crashed, ms, runError }
}

/**
 * Part `i` of `n` (1-based) of a layer's files: the costliest first, each to the part with the
 * least measured time so far (ties to the lower part), so the parts cost about the same and every
 * file is in exactly one. The slow-tier files (real processes, run one at a time) go to part 1.
 */
export function partOf(files, slowFiles, part, durations = readDurations()) {
  const m = /^(\d+)\/(\d+)$/.exec(part ?? '')
  const i = m ? Number(m[1]) : 0, n = m ? Number(m[2]) : 0
  if (!(n >= 1 && i >= 1 && i <= n)) throw new Error(`--part wants <i>/<n> with 1 <= i <= n, not ${part}`)
  const load = Array(n).fill(0), bins = Array.from({ length: n }, () => [])
  for (const f of [...files].sort((a, b) => cost(durations, b) - cost(durations, a) || a.localeCompare(b))) {
    let k = 0
    for (let j = 1; j < n; j++) if (load[j] < load[k]) k = j
    bins[k].push(f); load[k] += cost(durations, f)
  }
  return { files: bins[i - 1].sort(), slowFiles: i === 1 ? slowFiles : [] }
}

/** The verdict of a first run and the rerun of its failing files alone; a file of `once` is never rerun, its first failure fails. */
export function judge(first, again, once = new Set()) {
  const againFiles = new Set([...again.failed.map((f) => f.split(' :: ')[0]), ...again.crashed])
  const fileOf = (t) => t.split(' :: ')[0]
  const firstFails = [...first.failed, ...first.crashed.map((f) => `${f} :: <file failed outside its tests>`)]
  // An unhandled error names no file, so it cannot be rerun alone: it fails the run (never a pass).
  const fails = [...firstFails.filter((t) => once.has(fileOf(t))), ...again.failed, ...again.crashed.map((f) => `${f} :: <file failed outside its tests>`), ...[first.runError, again.runError].filter(Boolean).map((e) => `<run> :: ${e}`)]
  const flaky = firstFails.filter((t) => !once.has(fileOf(t)) && !againFiles.has(fileOf(t)))
  return { fails, flaky }
}

/** One tier's run: the files, then the failing ones once more, alone. `base`: the run's, handed on to the tests. */
function runTier(files, extra, config, base) {
  const first = runVitest(files, extra, { config, base })
  const failing = [...new Set([...first.failed.map((f) => f.split(' :: ')[0]), ...first.crashed])].filter((f) => !RUN_ONCE_FILES.has(f))
  let again = { failed: [], crashed: [], ms: 0, runError: null }
  if (failing.length) {
    console.log(`[test-layers] ${failing.length} file(s) failed: running them once more, alone`)
    again = runVitest(failing, ['--maxWorkers=1', ...extra.filter((a) => !a.startsWith('--maxWorkers'))], { config, base })
  }
  return { ...judge(first, again, RUN_ONCE_FILES), ms: first.ms + again.ms }
}

/**
 * The config a file outside the quick tier runs with: tests/e2e and the other dirs with a config of
 * their own (OWN_CONFIG) run under it, every other one under vitest.slow.config.ts; a file run
 * under a config that does not include it found no file and read as a failure (2026-11-09).
 */
export const slowTierConfig = configOf

function run(o, files, slowFiles = [], left = []) {
  if (!files.length && !slowFiles.length) { console.log('[test-layers] nothing to run'); return 0 }
  console.log(`[test-layers] ${o.layer}: ${files.length} file(s)${slowFiles.length ? `, and ${slowFiles.length} of the change's own outside the quick tier` : ''}`)
  if (o.layer === 'local' && left.length) console.log(`[test-layers] ${left.length} more file(s) reach the change: ${LEFT_TO_LAND}`)
  const tiers = []
  if (files.length) tiers.push(runTier(files, o.extra, 'vitest.quick.config.ts', o.testBase))
  // Files outside the quick tier start real processes: one at a time, as CI runs them, each under
  // its own tier's config (a file a config does not include is "No test files found" there).
  const oneAtATime = ['--maxWorkers=1', ...o.extra.filter((a) => !a.startsWith('--maxWorkers'))]
  for (const [config, group] of Map.groupBy(slowFiles, slowTierConfig)) tiers.push(runTier(group, oneAtATime, config, o.testBase))
  const fails = tiers.flatMap((t) => t.fails), flaky = tiers.flatMap((t) => t.flaky)
  const n = files.length + slowFiles.length
  const verdict = { layer: o.layer, base: o.base, files: n, ms: tiers.reduce((s, t) => s + t.ms, 0), fails, flaky, ok: fails.length === 0 }
  if (flaky.length) console.log(`[test-layers] ${flaky.length} test(s) failed in the full run and passed alone (flaky, not counted):\n  ${flaky.join('\n  ')}`)
  // Each flake goes on the record; a file that flaked in this run and before within a week fails it,
  // one on the record whose tests all passed here is only named (scripts/flaky-log.mjs judgeRun).
  recordFlaky(flaky, `test-layers ${o.layer}`)
  const { failing, standing } = judgeRun(flaky, { only: new Set([...files, ...slowFiles]) })
  if (standing.length) console.log(standingText(standing))
  if (failing.length) { console.log(offenderText(failing)); verdict.ok = false }
  if (fails.length) console.log(`[test-layers] FAILED: ${fails.length} test(s) failed twice:\n  ${fails.join('\n  ')}`)
  if (o.json) fs.writeFileSync(o.json, JSON.stringify(verdict, null, 2))
  console.log(`[test-layers] ${verdict.ok ? 'passed' : 'failed'}: ${n} file(s) in ${Math.round(verdict.ms / 1000)} s`)
  return verdict.ok ? 0 : 1
}

/**
 * Writes tests/setup/test-durations.json: runs the whole quick tier (with `extra` vitest options)
 * through scripts/lib/duration-reporter.mjs, or reads that reporter's output from `costsFile`.
 * A file's cost is all of it: worker prepare, environment, setup files, collection (its imports)
 * and its tests.
 */
function measure(costsFile, extra = []) {
  let file = costsFile
  if (!file) {
    file = path.join(os.tmpdir(), `walnut-durations-${process.pid}.json`)
    const { cmd, args } = vitestCommand(['run', '--config', 'vitest.quick.config.ts', '--reporter=dot', '--reporter=./scripts/lib/duration-reporter.mjs', ...extra])
    spawnSync(cmd, args, { cwd: ROOT, stdio: 'inherit', env: { ...process.env, WALNUT_DURATIONS_OUT: file } })
  }
  const files = JSON.parse(fs.readFileSync(file, 'utf8'))
  if (!costsFile) fs.rmSync(file, { force: true })
  const sorted = Object.fromEntries(Object.entries(files).sort(([a], [b]) => a.localeCompare(b)))
  const out = { measuredAt: new Date().toISOString(), commit: git(['rev-parse', '--short=9', 'HEAD']).trim(), note: 'per-file ms of one quick-tier run: prepare, environment, setup, collection and tests (scripts/test-layers.mjs measure)', files: sorted }
  fs.writeFileSync(DURATIONS, JSON.stringify(out, null, 1) + '\n')
  console.log(`[test-layers] wrote ${Object.keys(sorted).length} file timings to ${path.relative(ROOT, DURATIONS)}`)
}

function report() {
  const today = Date.now()
  const old = QUARANTINE.filter((q) => (today - Date.parse(q.since)) / 86_400_000 > 21)
  let measured = null
  try { measured = JSON.parse(fs.readFileSync(DURATIONS, 'utf8')) } catch { /* none yet */ }
  const universe = quickUniverse(), d = readDurations()
  console.log(`quick tier: ${universe.length} files; fast (local --all): ${fastFiles(universe, d).length}; scan tests: ${scanTests(universe, d).length}`)
  console.log(`timings measured ${measured?.measuredAt ?? 'never'} at ${measured?.commit ?? '?'}; unmeasured quick files: ${universe.filter((f) => d[f] === undefined).length}`)
  console.log(`quarantine: ${QUARANTINE.length} file(s)${old.length ? `; over 21 days, fix or drop: ${old.map((q) => q.file).join(', ')}` : ''}`)
}

if (import.meta.main) {
  const o = parseArgs(process.argv.slice(2))
  if (o.cmd === 'report') { report(); process.exit(0) }
  if (o.cmd === 'measure') {
    const opt = (a) => a?.startsWith('-')
    measure(o.layer && !opt(o.layer) ? o.layer : null, opt(o.layer) ? [o.layer, ...o.extra] : o.extra); process.exit(0)
  }
  if (!['list', 'plan', 'run'].includes(o.cmd) || !['local', 'land'].includes(o.layer)) {
    console.error('usage: bun scripts/test-layers.mjs list|plan|run local|land [--base <ref>] [--changed-from <file>] [--json <file>] [--part <i>/<n>] [vitest options]\n       bun scripts/test-layers.mjs report\n       bun scripts/test-layers.mjs measure [<costs json>] [vitest options]')
    process.exit(2)
  }
  const universe = quickUniverse(), durations = readDurations()
  let files, slowFiles = [], plan = null
  if (o.all) files = fastFiles(universe, durations)
  else {
    // --changed-from <file>: the changed paths, one per line, instead of a diff (a replay of an old land).
    const changed = o.changedFrom ? fs.readFileSync(o.changedFrom, 'utf8').split('\n').filter(Boolean) : changedFiles(o.base)
    plan = scopedLayer(o.layer, changed, { universe, durations }); files = plan.files; slowFiles = plan.slowFiles
  }
  if (o.part) ({ files, slowFiles } = partOf(files, slowFiles, o.part, durations))
  if (o.cmd === 'list') { for (const f of [...files, ...slowFiles]) console.log(f); process.exit(0) }
  if (o.cmd === 'plan') {
    const ms = files.reduce((s, f) => s + cost(durations, f), 0)
    console.log(`${o.layer}: ${files.length} file(s), ${Math.round(ms / 1000)} s of measured test time`)
    if (plan) {
      const by = new Map()
      for (const r of plan.why.values()) by.set(r, (by.get(r) ?? 0) + 1)
      for (const [r, n] of by) console.log(`  ${n} ${r}`)
      if (plan.leftToGate.length) console.log(`  ${plan.leftToGate.length} reached but over the local layer's cost or count: ${LEFT_TO_LAND}`)
    }
    process.exit(0)
  }
  process.exit(run(o, files, slowFiles, plan?.leftToGate ?? []))
}
