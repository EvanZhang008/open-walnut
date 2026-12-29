#!/usr/bin/env bun
/**
 * Deals the browser spec files out to CI's browser legs (.github/workflows/ci.yml, job browser),
 * by the time each file took on CI, so every leg ends inside its limit.
 *
 * Until 2026-11-26 each leg ran Playwright's own `--shard=N/16`, which splits by test count in
 * the order the projects are defined. The host fixture specs run one at a time (project
 * chromium-host-fixture, playwright.config.ts: about 187 tests, about 70 minutes on one worker)
 * and come last, so they all fell in shard 16, which ran out of time on every run (run
 * 45707758565: 112 tests never finished there, and 6 other shards also ran over). Now each leg
 * runs an explicit list of spec files from this script:
 *
 *   - every `*.spec.ts` in tests/e2e/browser the main config runs: not a side config's
 *     (side-config-specs.ts), not a `*.local.spec.ts`;
 *   - in the group playwright.config.ts gives it: the host fixture specs and the sign-in specs
 *     each run one at a time (one-at-a-time-specs.ts), every other spec on WORKERS workers;
 *   - weighed by the seconds it took on CI (tests/e2e/browser/ci-spec-times.json, from the
 *     legs' JSON reports), else by its tests (a count of `test(` calls) times the group's
 *     DEFAULT_SECONDS_PER_TEST;
 *   - dealt heaviest first to the leg it lengthens least, a leg lasting as long as the longest
 *     of its one-at-a-time chains and its share of the parallel work (ties: by name, then the
 *     lowest leg), so the split is the same on every machine.
 *
 *   bun scripts/browser-legs.mjs files <leg> <legs>     the leg's spec files, one per line, as
 *                                                       tests/e2e/browser/<file> (exit 1 if none)
 *   bun scripts/browser-legs.mjs plan <legs>            the whole split as JSON
 *   bun scripts/browser-legs.mjs legs                   how many legs CI runs: the fewest whose
 *                                                       longest planned leg fits LEG_BUDGET_SECONDS
 *                                                       (exit 1 with an ::error line when not even
 *                                                       MAX_LEGS do)
 *   bun scripts/browser-legs.mjs matrix                 the same count as ci.yml's matrix list,
 *                                                       [1, ..., legs] in JSON
 *   bun scripts/browser-legs.mjs check <list.json> <legs>
 *       fails unless the spec files of `playwright test --list --reporter=json` (the projects CI
 *       runs) are exactly the ones the split deals, and the split of <legs> can be made
 *   bun scripts/browser-legs.mjs record [--out <file>] <report.json | dir>...
 *       updates the times from the legs' Playwright JSON reports (the Browser baseline job
 *       uploads them merged as artifact browser-spec-times); a file a report did not finish
 *       keeps its old time.
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { HOST_FIXTURE_CALL, SIGN_IN_CALL } from '../tests/e2e/browser/one-at-a-time-specs.ts'
import { sideConfigSpecs } from '../tests/e2e/browser/side-config-specs.ts'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
export const TEST_DIR = 'tests/e2e/browser'
export const TIMES_FILE = 'tests/e2e/browser/ci-spec-times.json'
/** Workers a CI leg runs (tests/e2e/browser/pw-concurrency.ts gives CI 4). */
export const WORKERS = 4
/**
 * Seconds a test takes on a CI runner when its file has no measured time, by group, from run
 * 45707758565: the measured files averaged 26.9 s of a worker's time per `test(` call (4,371 of
 * them, retries included) and the sign-in specs 24.6 s. The host fixture's 79 measured tests
 * averaged 14.8 s, but 112 of its tests never ran there; 22 s is that project's whole time on
 * one worker (about 70 minutes for 187 tests). A recorded time replaces these.
 */
export const DEFAULT_SECONDS_PER_TEST = { host: 22, signIn: 25, parallel: 27 }
/**
 * A leg's wall time over its worker time divided by the workers (the fixture server's boot, the
 * last worker's tail): 1.19 over the nine shards of run 45707758565 that finished (286.7 minutes
 * against 240.8).
 */
export const WALL_FACTOR = 1.2
/**
 * How long a leg may run by the plan, wall time: its run ends at 45 minutes (ci.yml,
 * --global-timeout). The slowest finished shard of run 45707758565 took 1.39 times its work over
 * the workers. Leg 1 of run 46327693909 (2026-11-30), planned at 32 minutes, had run 386 of its
 * 425 tests when its 45 ran out: about 1.55 times its plan, as its files' times on that run were
 * a quarter over the recorded ones (a file's time moves with its failures and their retries).
 * 28 minutes leaves 60% for that.
 */
export const LEG_BUDGET_SECONDS = 28 * 60
/**
 * The most legs `legs` may plan. A pull request runs every browser leg at once (ci.yml's
 * max-parallel gives it 32, and tests/scripts/ci-runner-share.test.ts holds a pull request at
 * full width), so more legs than that would wait for each other there; on main they run four at
 * a time (CI_RUNNER_SHARE) whatever the count. A plan that needs more fails instead of running
 * a leg over its budget: then the cap and the PR's max-parallel rise together.
 */
export const MAX_LEGS = 32

const TEST_CALL = /^\s*test(?:\.(?:only|fixme|fail|slow))?\(\s*['"`]/gm

/** The spec files the main config runs, each with its group and test count. */
export function specFiles(root = ROOT) {
  const dir = path.join(root, TEST_DIR)
  const side = new Set(sideConfigSpecs(dir).map((g) => g.replace(/^\*\*\//, '')))
  return fs.readdirSync(dir)
    .filter((f) => f.endsWith('.spec.ts') && !f.endsWith('.local.spec.ts') && !side.has(f))
    .sort()
    .map((file) => {
      const src = fs.readFileSync(path.join(dir, file), 'utf8')
      // As playwright.config.ts decides: a host fixture spec is never in the sign-in group.
      const group = HOST_FIXTURE_CALL.test(src) ? 'host' : SIGN_IN_CALL.test(src) ? 'signIn' : 'parallel'
      return { file, group, tests: Math.max(1, (src.match(TEST_CALL) ?? []).length) }
    })
}

export function readTimes(root = ROOT) {
  try { return JSON.parse(fs.readFileSync(path.join(root, TIMES_FILE), 'utf8')).files ?? {} } catch { return {} }
}

/** A file's weight in seconds of one worker's time. */
export function weigh(spec, times) {
  const measured = times[spec.file]
  return Number.isFinite(measured) && measured > 0 ? measured : spec.tests * DEFAULT_SECONDS_PER_TEST[spec.group]
}

/** How long a leg lasts: its longest one-at-a-time chain, or its parallel share, whichever is longer. */
export function legSeconds(leg, workers = WORKERS) {
  return Math.max(leg.host, leg.signIn, (leg.host + leg.signIn + leg.parallel) / workers)
}

/** Deal `specs` ({file, group, seconds}) to `legs` legs. */
export function deal(specs, legs, workers = WORKERS) {
  const out = Array.from({ length: legs }, (_, i) => ({ leg: i + 1, files: [], host: 0, signIn: 0, parallel: 0 }))
  const sorted = [...specs].sort((a, b) => b.seconds - a.seconds || a.file.localeCompare(b.file))
  for (const s of sorted) {
    let best = null
    let bestCost = Infinity
    for (const leg of out) {
      const cost = legSeconds({ ...leg, [s.group]: leg[s.group] + s.seconds }, workers)
      if (cost < bestCost) { best = leg; bestCost = cost }
    }
    best.files.push(s.file)
    best[s.group] += s.seconds
  }
  for (const leg of out) { leg.files.sort(); leg.seconds = Math.round(WALL_FACTOR * legSeconds(leg, workers)) }
  return out
}

export function weighed(root = ROOT) {
  const times = readTimes(root)
  return specFiles(root).map((s) => ({ ...s, seconds: weigh(s, times) }))
}

export function plan(legs, root = ROOT) {
  return deal(weighed(root), legs)
}

/**
 * The fewest legs whose longest planned leg fits LEG_BUDGET_SECONDS, none empty, up to `max`:
 * `{ legs, seconds }` (seconds: the longest leg), or `{ legs: null, seconds }` with the longest
 * leg of `max` legs when not even those fit. CI reads its matrix from this on every run
 * (ci.yml, job browser-legs), so a new spec adds a leg instead of running one over.
 */
export function legsNeeded(root = ROOT, max = MAX_LEGS) {
  const specs = weighed(root)
  let seconds = Infinity
  for (let n = 1; n <= max; n++) {
    const split = deal(specs, n)
    seconds = Math.max(...split.map((l) => l.seconds))
    if (seconds <= LEG_BUDGET_SECONDS && split.every((l) => l.files.length)) return { legs: n, seconds }
  }
  return { legs: null, seconds }
}

/**
 * Seconds per spec file from Playwright JSON reports: every result's duration, retries
 * included (a worker spent them). A file with a test any report never finished (the run's
 * time ran out) is left out: its time would read short.
 */
export function timesFromReports(reports) {
  const sum = new Map()
  const unfinished = new Set()
  for (const report of reports) {
    const files = new Map()
    const walk = (suite, root) => {
      for (const spec of suite.specs ?? []) {
        for (const t of spec.tests ?? []) {
          const f = files.get(root) ?? { seconds: 0, unfinished: false }
          const results = t.results ?? []
          if (!results.length || results.some((r) => r.status === 'interrupted')) f.unfinished = true
          for (const r of results) f.seconds += (r.duration ?? 0) / 1000
          files.set(root, f)
        }
      }
      for (const child of suite.suites ?? []) walk(child, root)
    }
    for (const s of report.suites ?? []) walk(s, s.file)
    for (const [file, f] of files) {
      if (f.unfinished) unfinished.add(file)
      sum.set(file, (sum.get(file) ?? 0) + f.seconds)
    }
  }
  // A file split over shards (Playwright's --shard splits by test) and cut off in one of them
  // would read short from the others: it counts only when every report finished its part.
  return Object.fromEntries([...sum].filter(([f, s]) => !unfinished.has(f) && s > 0).map(([f, s]) => [f, Math.round(s)]))
}

/**
 * The argument that names `file` to `playwright test`. Playwright reads each argument as a
 * regular expression over the file's whole path, so the directory in front keeps it to that one
 * file (never `my-board.spec.ts` for `board.spec.ts`): a file two legs' arguments matched would
 * run twice.
 */
export function fileArg(file) {
  return `${TEST_DIR}/${file}`
}

/** The spec files a Playwright JSON report (or `--list --reporter=json`) holds a test of. */
export function listedFiles(report) {
  const out = new Set()
  const has = (suite) => (suite.specs ?? []).some((sp) => (sp.tests ?? []).length) || (suite.suites ?? []).some(has)
  for (const s of report.suites ?? []) if (has(s)) out.add(s.file)
  return [...out].sort()
}

/** What differs between the files Playwright runs and the files the split deals. */
export function compareWithList(report, files) {
  const listed = new Set(listedFiles(report))
  const dealt = new Set(files)
  return { onlyListed: [...listed].filter((f) => !dealt.has(f)).sort(), onlyDealt: [...dealt].filter((f) => !listed.has(f)).sort() }
}

function reportFiles(args) {
  return args.flatMap((a) => (fs.statSync(a).isDirectory()
    ? fs.readdirSync(a).filter((f) => f.endsWith('.json')).sort().map((f) => path.join(a, f))
    : [a]))
}

function main(argv) {
  const [mode, ...rest] = argv
  if (mode === 'files' || mode === 'plan') {
    const legs = Number(mode === 'files' ? rest[1] : rest[0])
    const leg = Number(rest[0])
    if (!Number.isInteger(legs) || legs < 1 || (mode === 'files' && !(leg >= 1 && leg <= legs))) {
      process.stderr.write('usage: browser-legs.mjs files <leg> <legs> | plan <legs>\n')
      process.exit(2)
    }
    const split = plan(legs)
    if (mode === 'plan') { process.stdout.write(`${JSON.stringify(split, null, 1)}\n`); return }
    const files = split[leg - 1].files
    // No file would make Playwright run every spec: refuse instead.
    if (!files.length) { process.stderr.write(`browser leg ${leg} of ${legs} has no spec file\n`); process.exit(1) }
    process.stdout.write(files.map((f) => `${fileArg(f)}\n`).join(''))
    return
  }
  if (mode === 'legs' || mode === 'matrix') {
    // --max <n> stands in for MAX_LEGS (the tests' way to reach the failure).
    const at = rest.indexOf('--max')
    const max = at >= 0 ? Number(rest[at + 1]) : MAX_LEGS
    if (!Number.isInteger(max) || max < 1) { process.stderr.write(`usage: browser-legs.mjs ${mode} [--max <legs>]\n`); process.exit(2) }
    const { legs, seconds } = legsNeeded(ROOT, max)
    if (legs === null) {
      // On stderr: CI reads stdout into the matrix, and GitHub reads ::error from either stream.
      process.stderr.write(`::error::even ${max} browser legs plan the longest at ${Math.round(seconds / 60)} min, over the ${LEG_BUDGET_SECONDS / 60} min budget (scripts/browser-legs.mjs MAX_LEGS): raise MAX_LEGS with the browser job's max-parallel for a pull request\n`)
      process.exit(1)
    }
    process.stdout.write(mode === 'legs' ? `${legs}\n` : `${JSON.stringify(Array.from({ length: legs }, (_, i) => i + 1))}\n`)
    return
  }
  if (mode === 'check') {
    const [list, legs] = [rest[0], Number(rest[1])]
    if (!list || !Number.isInteger(legs) || legs < 1) { process.stderr.write('usage: browser-legs.mjs check <list.json> <legs>\n'); process.exit(2) }
    const { onlyListed, onlyDealt } = compareWithList(JSON.parse(fs.readFileSync(list, 'utf8')), specFiles().map((s) => s.file))
    for (const f of onlyListed) console.log(`::error::${TEST_DIR}/${f}: Playwright runs it, but no browser leg would (scripts/browser-legs.mjs specFiles)`)
    for (const f of onlyDealt) console.log(`::error::${TEST_DIR}/${f}: a browser leg would run it, but Playwright lists no test of it`)
    const empty = plan(legs).filter((l) => !l.files.length).map((l) => l.leg)
    if (empty.length) console.log(`::error::browser legs ${empty.join(', ')} of ${legs} have no spec file`)
    if (onlyListed.length || onlyDealt.length || empty.length) process.exit(1)
    console.log(`the ${legs} browser legs deal the same ${specFiles().length} spec files Playwright lists`)
    return
  }
  if (mode === 'record') {
    const at = rest.indexOf('--out')
    const out = at >= 0 ? rest[at + 1] : path.join(ROOT, TIMES_FILE)
    const inputs = at >= 0 ? rest.filter((_, i) => i !== at && i !== at + 1) : rest
    const reports = reportFiles(inputs).map((f) => JSON.parse(fs.readFileSync(f, 'utf8')))
    const fresh = timesFromReports(reports)
    const files = Object.fromEntries(Object.entries({ ...readTimes(), ...fresh }).sort(([a], [b]) => a.localeCompare(b)))
    const doc = {
      note: 'seconds of worker time per browser spec file on a CI leg, retries included (scripts/browser-legs.mjs record)',
      measuredAt: new Date().toISOString(),
      files,
    }
    fs.writeFileSync(out, `${JSON.stringify(doc, null, 1)}\n`)
    process.stdout.write(`recorded ${Object.keys(fresh).length} spec files from ${reports.length} reports into ${out}\n`)
    return
  }
  process.stderr.write('usage: browser-legs.mjs files <leg> <legs> | plan <legs> | legs | matrix [--max <legs>] | check <list.json> <legs> | record [--out <file>] <reports>...\n')
  process.exit(2)
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2))
