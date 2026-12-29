/**
 * No test holds elapsed wall clock under a fixed number of milliseconds.
 *
 * 2026-12-01: "the stop does not wait long" (stt-take-ahead.test.ts) checked
 * `Date.now() - started < 1000`; it passed alone and failed while the machine was busy.
 * The voice tests were cured first (80fcb7e9d), then the 756 such lines in 424 other test
 * files (2026-12-02). A busy machine makes every step slower, so a fixed bound fails on load,
 * not on a bug, and a larger number only moves the load at which it fails.
 *
 * A test proves what the bound meant another way (tests/helpers/wall-clock-bound.ts says
 * how; tests/helpers/wall-clock-cures.ts has the helpers): the wrong path outlasts the test,
 * the result names the path taken, the work is counted (tests/helpers/work-count.ts), or it is
 * compared with a pass a cure timed on the same machine. Only a file with something a span is made
 * of is read line by line (mayHoldBound), and a check counts how many are, so the scan stays cheap. Two spans the test timed itself, one
 * after the other, are no such pass (2026-12-18). A line whose clock is fake, or whose span lies
 * inside the one it is bounded by, says so (`// wall-clock-ok: <why>`).
 */
import { describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { hasUpperBound, importedTimers, mayHoldBound, spanHelpers, wallClockBounds } from '../helpers/wall-clock-bound.js'

const ROOT = path.resolve(__dirname, '../..')
const SELF = 'tests/core/wall-clock-bound-ratchet.test.ts'

function testFiles(): string[] {
  return execFileSync('git', ['ls-files', '-z'], { cwd: ROOT, encoding: 'utf8' })
    .split('\0').filter((f) => /\.(test|spec)\.(m?[jt]sx?)$/.test(f) && f !== SELF)
}

/** The helpers returning a span that the file an import names defines (`../helpers/timing.js`), looked up once each. */
const helperCache = new Map<string, ReadonlySet<string>>()
function helpersOf(fromFile: string, spec: string): ReadonlySet<string> {
  const base = path.resolve(ROOT, path.dirname(fromFile), spec).replace(/\.(m?js|jsx)$/, '')
  let known = helperCache.get(base)
  if (!known) {
    const file = ['.ts', '.tsx', '.mts', '.js', '.mjs', '/index.ts'].map((ext) => base + ext).find((f) => existsSync(f))
    known = file ? spanHelpers(readFileSync(file, 'utf8')) : new Set<string>()
    helperCache.set(base, known)
  }
  return known
}

/** A clock read, by its text: how many files the full read could have to look at. */
const READS_CLOCK = /\b(?:Date|performance)\.now\(\)|process\.hrtime|workClockMs\(\)|threadCpuMs\(\)/

interface FileScan { bounds: string[]; readInFull: boolean; readsClock: boolean }

/** Every bound `file` holds, with the span helpers it imports known, and whether it was read line by line. */
function scanOf(file: string): FileScan {
  const src = readFileSync(path.join(ROOT, file), 'utf8')
  // The span helpers it imports matter only to a file with an upper bound (most import many modules).
  const timers = hasUpperBound(src) ? importedTimers(src, (spec) => helpersOf(file, spec)) : new Set<string>()
  const readInFull = mayHoldBound(src, timers)
  const bounds = readInFull ? wallClockBounds(src, { timers }).map((b) => `${file}:${b.line}: ${b.text}`) : []
  return { bounds, readInFull, readsClock: READS_CLOCK.test(src) }
}

/**
 * The scan in parts, so no one test reads every file (they share the helper cache above); each part once.
 * A file's part comes from its own path, never from its place in the list: the search for the commit that
 * broke a test asks for it by name, and a new file moved every later one to another part (2026-12-29).
 */
const PARTS = 4
let files: string[] | undefined
const parts: FileScan[][] = []
const partOf = (file: string) => [...file].reduce((sum, c) => sum + c.charCodeAt(0), 0) % PARTS
const scanPart = (k: number) => (parts[k] ??= (files ??= testFiles()).filter((f) => partOf(f) === k).map(scanOf))
const scanAll = () => Array.from({ length: PARTS }, (_, k) => scanPart(k)).flat()

describe('no test holds wall clock under a fixed number', () => {
  it('the check sees each form, and none of the cures', () => {
    const seen = (src: string) => wallClockBounds(src).length
    expect(seen('expect(Date.now() - t0).toBeLessThan(1_000)')).toBe(1)
    expect(seen('expect(performance.now() - start, "slow").toBeLessThanOrEqual(LIMIT_MS + 500)')).toBe(1)
    expect(seen('const elapsed = Date.now() - t0;\nexpect(elapsed).toBeLessThan(5000);')).toBe(1)
    expect(seen('took = Math.round(performance.now() - t0)\nexpect(took).toBeLessThan(200)')).toBe(1)
    expect(seen('expect(r.waitedFor.ms).toBeLessThan(1_500)')).toBe(1)
    // The same number moved into a lowercase name, or written as a boolean, is the same bound.
    expect(seen('const budget = 2_000\nconst took = Date.now() - t0\nexpect(took).toBeLessThan(budget)')).toBe(1)
    expect(seen('expect(Date.now() - t0 < 1_000).toBe(true)')).toBe(1)
    // Two stamps subtracted, and a span read through a call, are the same bound.
    expect(seen('expect(firstDownAt - startedAt).toBeLessThan(1_000)')).toBe(1)
    expect(seen('expect(st.reportedAt - st.since).toBeLessThan(5_000)')).toBe(1)
    expect(seen('expect(link.ms()).toBeLessThan(1_000)')).toBe(1)
    // A bound of names, paths and calls with no pass timed on this machine is fixed too.
    expect(seen('const took = Date.now() - t0\nexpect(took).toBeLessThan(LONG.quietMs / 2)')).toBe(1)
    expect(seen('expect(Date.now() - t0).toBeLessThan(readTimes().stopWaitMs + 1_000)')).toBe(1)
    expect(seen('expect(Date.now() - t0).toBeLessThan(SHUTDOWN_BAIL_MS - 1_000)')).toBe(1)
    // A deadline read off the clock, a multi-line or soft expect, a boolean assert, hrtime.
    expect(seen('const by = Date.now() + 5_000\nexpect(Date.now()).toBeLessThan(by)')).toBe(1)
    expect(seen('expect(\n  Date.now() - t0,\n  "quick",\n).toBeLessThan(1_000)')).toBe(1)
    expect(seen('expect.soft(Date.now() - t0).toBeLessThan(1_000)')).toBe(1)
    expect(seen('assert.ok(Date.now() - t0 < 1000)')).toBe(1)
    expect(seen('expect(process.hrtime.bigint() - t0).toBeLessThan(1_000_000n)')).toBe(1)
    expect(seen('const dt = end - start\nexpect(dt).toBeLessThan(500)')).toBe(1)
    // Through TypeScript's `!` and `as T`.
    expect(seen('expect(link.flows[0].daemonEndedAt! - gaveUpAt).toBeLessThan(2_000)')).toBe(1)
    expect(seen('expect(errored.durationMs as number).toBeLessThan(5_000)')).toBe(1)
    // Spans gathered in a list, and an event-loop delay histogram (wall clock between two turns).
    expect(seen('const t0 = performance.now()\ntimes.push(performance.now() - t0)\nexpect(Math.max(...times)).toBeLessThan(1_000)')).toBe(1)
    expect(seen('runs.push(performance.now() - t0)\nexpect(runs[2]).toBeLessThan(8)')).toBe(1)
    expect(seen('const h = monitorEventLoopDelay({ resolution: 5 })\nexpect(h.max / 1e6).toBeLessThan(50)')).toBe(1)
    expect(seen('const dials = (k) => calls.length\nexpect(dials(k)).toBeLessThanOrEqual(4)')).toBe(0)
    // A histogram beside another as its idle control: under bun both are one object, compared with itself.
    expect(seen('const h = monitorEventLoopDelay({})\nconst idle = monitorEventLoopDelay({})\nexpect(h.max / 1e6).toBeLessThan(idle.max / 1e6 + 50)')).toBe(1)
    expect(seen('const h = monitorEventLoopDelay({})\nconst base = await timeBase(work)\nexpect(h.max / 1e6).toBeLessThan(10 * base)')).toBe(1)
    // A pass timed on the same machine, a lower bound, a count, and a fake clock are fine.
    expect(seen('const base = await timeBase(work)\nconst found = performance.now() - t0\nexpect(found).toBeLessThan(40 * base)')).toBe(0)
    expect(seen('const base = await timeBase(work)\nconst limit = 40 * base\nconst took = Date.now() - t0\nexpect(took).toBeLessThan(limit)')).toBe(0)
    expect(seen('expect(Date.now() - t0).toBeGreaterThanOrEqual(400)')).toBe(0)
    expect(seen('expect(calls.length).toBeLessThan(3)')).toBe(0)
    expect(seen('expect(Math.abs(after.a - after.c)).toBeLessThan(3)')).toBe(0)
    expect(seen('expect(Date.now() - t0).toBeLessThan(1_000) // wall-clock-ok: vi.useFakeTimers drives Date.now here')).toBe(0)
  })

  it('sees a span a helper times and returns, and a ratio of two such spans', () => {
    const seen = (src: string, timers?: string[]) => wallClockBounds(src, { timers: new Set(timers) }).map((b) => b.line)
    // The shape that went red at 25.08 under load (2026-12-18, thread-layers-one-level): best of five
    // timed in a helper, a ratio of two sizes, then the big size alone, both under a fixed number.
    const bestOfFive = [
      'const best = (threads: OrgThread[]) => {',
      '  let ms = Infinity',
      '  for (let i = 0; i < 5; i++) { const t0 = performance.now(); threadParents(threads); ms = Math.min(ms, performance.now() - t0) }',
      '  return ms',
      '}',
      "it('eight times the threads take far less than sixty-four times as long', () => {",
      '  best(small)',
      '  const ratio = best(big) / Math.max(best(small), 0.05)',
      '  expect(ratio).toBeLessThan(24)',
      '  expect(best(big)).toBeLessThan(100)',
      '})',
    ].join('\n')
    expect(seen(bestOfFive)).toEqual([9, 10])
    // Other helper shapes: a function, an arrow with an expression body, two stamps, and one imported.
    expect(seen('function timeIt(fn) {\n  const t0 = Date.now()\n  fn()\n  return Date.now() - t0\n}\nexpect(timeIt(work)).toBeLessThan(50)')).toEqual([6])
    expect(seen('const since = () => Date.now() - t0\nexpect(since()).toBeLessThan(1_000)')).toEqual([2])
    expect(seen('async function run() {\n  const a = performance.now(); await go(); const b = performance.now()\n  return b - a\n}\nexpect(await run()).toBeLessThan(200)')).toEqual([5])
    expect(seen('expect(await timeClose(server)).toBeLessThan(BOUND)', ['timeClose'])).toEqual([1])
    // A helper that keeps its spans in a list and returns one of them, their minimum or their median.
    const listed = (ret: string) => `function lap(fn) {\n  const runs = []\n  for (let i = 0; i < 5; i++) { const t0 = performance.now(); fn(); runs.push(performance.now() - t0) }\n  runs.sort((a, b) => a - b)\n  return ${ret}\n}\nexpect(lap(work)).toBeLessThan(8)`
    for (const ret of ['runs[2]', 'Math.min(...runs)', 'median(runs)']) {
      expect(seen(listed(ret)), ret).toEqual([7])
      expect([...spanHelpers(listed(ret))], ret).toEqual(['lap'])
    }
    // A span returned rounded, cut to fewer digits, or as a Number.
    expect(seen('const ms = () => Number((performance.now() - t0).toFixed(1))\nexpect(ms()).toBeLessThan(50)')).toEqual([2])
    expect(seen('function spent() { const t0 = Date.now(); go(); return Math.round(Date.now() - t0) }\nexpect(spent()).toBeLessThan(20)')).toEqual([2])
    // A helper called through a namespace import (`import * as timing`), and only through that one.
    expect(seen('expect(timing.best(big)).toBeLessThan(100)', ['timing.best'])).toEqual([1])
    expect(seen('expect(other.best(big)).toBeLessThan(100)', ['timing.best'])).toEqual([])
    expect(seen('const r = slow(big) / slow(small)\nexpect(r).toBeLessThan(3)', ['slow'])).toEqual([2])
    // A cure's own pass is a span under a fixed number too; its CPU clock grows on a slower machine.
    expect(seen('expect(await timePerCall(() => render(text))).toBeLessThan(5)')).toEqual([1])
    expect(seen('const t0 = workClockMs()\nwork()\nexpect(workClockMs() - t0).toBeLessThan(8)')).toEqual([3])
    // Not a bound: a helper that reads the clock for a log line, to stop a loop at a deadline, or to make
    // a timestamp; a call named for measuring that times nothing; and what the cures compare.
    expect(seen('const step = (what) => log(`${what} +${Date.now() - t0}ms`)\nexpect(step("a")).toBeLessThan(3)')).toEqual([])
    expect(seen('function waitUntil(ok, ms) {\n  const t0 = Date.now()\n  while (Date.now() - t0 < ms) if (ok()) return true\n  return false\n}\nexpect(waitUntil(ready, 500)).toBe(true)')).toEqual([])
    expect(seen('const ago = (min) => new Date(Date.now() - min * 60_000).toISOString()\nexpect(ago(5) < ago(1)).toBe(true)')).toEqual([])
    expect(seen('function best() { const t0 = Date.now(); work(); log(Date.now() - t0); return calls.length }\nexpect(best()).toBeLessThan(3)')).toEqual([])
    expect(seen('expect(measureLanguage(code).letters).toBeLessThan(20)')).toEqual([])
    // A helper that times something inside a function of its own returns what it returns, not that span.
    expect([...spanHelpers('export async function startCluster() {\n  return {\n    async waitAway(token, ms = 5) {\n      const t0 = Date.now()\n      await poll(token)\n      return Date.now() - t0\n    },\n  }\n}')]).toEqual([])
    expect(seen('async function start() {\n  const lap = () => { const t0 = Date.now(); go(); return Date.now() - t0 }\n  return cluster\n}\nconst c = await start()\nexpect(c.hosts.length).toBeLessThan(3)')).toEqual([])
    expect(seen('expect(await growth(input, render, 200)).toBeLessThan(3)\nexpect(await slowerBy(small, big)).toBeLessThan(1_000)')).toEqual([])
    expect(seen('const base = await timeBase(work)\nconst r = best(big) / base\nexpect(r).toBeLessThan(40)', ['best'])).toEqual([])
    // A helper file's span helpers, and only the ones a test imports from it.
    expect([...spanHelpers('export function lap() { const t0 = performance.now(); go(); return performance.now() - t0 }\nexport const at = (s) => new Date(Date.now() - s).toISOString()')]).toEqual(['lap'])
    expect([...importedTimers("import { lap as clock, other } from './timing.js'\nimport { lap } from 'pkg'", () => new Set(['lap', 'x']))]).toEqual(['clock'])
    expect([...importedTimers("import * as timing from './timing.js'\nimport * as pkg from 'pkg'", () => new Set(['lap']))]).toEqual(['timing.lap'])
  })

  it('sees a span through Math.min and Math.max, a loop, a list and a sort, and a bound that is a span itself', () => {
    const seen = (src: string) => wallClockBounds(src).map((b) => b.line)
    // The shape that went red at 33.54 under load (2026-12-18, thread-tree-rows): the best of five per
    // query kept by a name reassigned in the loop, pushed into a list, and the list's maximum bounded.
    const bestPerQuery = [
      'const best: number[] = []',
      'for (const query of queries) {',
      '  let fastest = Infinity',
      '  for (let run = 0; run < 5; run++) {',
      '    const t0 = performance.now()',
      '    flattenTree(tree, query)',
      '    fastest = Math.min(fastest, performance.now() - t0)',
      '  }',
      '  best.push(fastest)',
      '}',
      'expect(Math.max(...best)).toBeLessThan(16)',
    ].join('\n')
    expect(seen(bestPerQuery)).toEqual([11])
    // A name given a span by a later statement, a list given one at an index, and a sorted copy of a list.
    expect(seen('let worst = 0\nconst dt = performance.now() - t0\nworst = Math.max(worst, dt)\nexpect(worst).toBeLessThan(50)')).toEqual([4])
    expect(seen('laps[i] = Date.now() - t0\nexpect(Math.min(...laps)).toBeLessThan(5)')).toEqual([2])
    expect(seen('runs.push(performance.now() - t0)\nconst sorted = [...runs].sort((a, b) => a - b)\nexpect(sorted[2]).toBeLessThan(8)')).toEqual([3])
    expect(seen('runs.push(performance.now() - t0)\nconst order = runs.toSorted()\nexpect(order[0]).toBeLessThan(8)')).toEqual([3])
    // A bound made only of spans timed here and fixed numbers: a ratio of two passes written as a
    // product, a sum, through Math.max, as a boolean, or bare (one pass against another).
    const twoPasses = 'const idle = Date.now() - t1\nconst took = Date.now() - t0\n'
    expect(seen(`${twoPasses}expect(took).toBeLessThan(10 * idle)`)).toEqual([3])
    expect(seen(`${twoPasses}expect(took).toBeLessThan(idle + 50)`)).toEqual([3])
    expect(seen(`${twoPasses}expect(took).toBeLessThan(40 * Math.max(idle, 1))`)).toEqual([3])
    expect(seen(`${twoPasses}expect(took < 3 * idle).toBe(true)`)).toEqual([3])
    expect(seen(`${twoPasses}expect(took).toBeLessThan(idle)`)).toEqual([3])
    expect(seen(`${twoPasses}const limit = 30 * idle\nexpect(took).toBeLessThan(limit)`)).toEqual([4])
    expect(seen('const resumeMs = Date.now() - t0\nexpect(worstPingMs).toBeLessThan(resumeMs * MAX_SHARE)')).toEqual([2])
    expect(seen('const lap = () => { const t0 = Date.now(); go(); return Date.now() - t0 }\nexpect(lap()).toBeLessThan(30 * lap())')).toEqual([2])
    // Not a bound: a count kept the same ways, a list's length, a count against a count, a cure's pass
    // beside a span, and a span inside another timed around it, which says so on its line.
    expect(seen('let fewest = Infinity\nfewest = Math.min(fewest, calls.length)\nexpect(fewest).toBeLessThan(3)')).toEqual([])
    expect(seen('const counts = []\ncounts.push(rows.length)\nexpect(Math.max(...counts)).toBeLessThan(10)')).toEqual([])
    expect(seen('runs.push(performance.now() - t0)\nexpect(runs.length).toBeLessThan(6)')).toEqual([])
    expect(seen('const sorted = [...names].sort()\nexpect(sorted.length).toBeLessThan(3)')).toEqual([])
    expect(seen('expect(readsAt(500)).toBeLessThan(2.5 * readsAt(250))')).toEqual([])
    expect(seen('const base = await timeBase(work)\nconst took = Date.now() - t0\nexpect(took).toBeLessThan(40 * base)')).toEqual([])
    expect(seen('const t0 = Date.now()\nconst inner = stopwatch()\nexpect(inner.ms()).toBeLessThanOrEqual(Date.now() - t0 + 1) // wall-clock-ok: a span inside one timed around it')).toEqual([])
  })

  it('sees a field the code under test measured, kept in a list of samples and bounded through a statistic', () => {
    const seen = (src: string) => wallClockBounds(src).map((b) => b.line)
    // The shape that went red at 24 to 129 ms (2026-12-20, journal-v2-twins): a daemon's own timing of
    // each append pushed into a list, and the list's p99 under a number, fixed or a same-run pass.
    const sampled = [
      'const p = (xs: number[], q: number) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length * q)]',
      'for (const r of replies) { costs.push(r.appendMs as number); cpus.push(r.appendCpuMs) }',
      'expect(p(costs, 0.99)).toBeLessThan(2 + machine)',
      'expect(p(cpus, 0.99)).toBeLessThan(2)',
      'expect(Math.max(...costs)).toBeLessThan(50)',
    ].join('\n')
    expect(seen(sampled)).toEqual([3, 4, 5])
    expect(mayHoldBound('costs.push(r.appendMs)\nexpect(p(costs, 0.99)).toBeLessThan(2)')).toBe(true)
    expect(seen('waits.push(Number(r.waitedFor.ms))\nexpect(median(waits)).toBeLessThan(5)')).toEqual([2])
    // Not a bound: counts the code under test reported, kept and compared the same ways.
    expect(seen('const t0 = Date.now()\nflushes.push(r.appendIo.flushes)\nexpect(p(flushes, 0.5)).toBeLessThanOrEqual(1)')).toEqual([])
    expect(seen('costs.push(r.appendMs)\nblocks.push(io.blocks)\nexpect(p(blocks, 0.5)).toBeLessThanOrEqual(p(base, 0.5))')).toEqual([])
    // Not a bound: settings someone chose, kept in a list and bounded the same way.
    expect(seen('const t0 = Date.now()\nfor (const cfg of hosts) timeouts.push(cfg.timeoutMs)\nexpect(Math.max(...timeouts)).toBeLessThan(5_000)')).toEqual([])
    expect(seen('const t0 = Date.now()\nfor (const h of hosts) gaps.push(h.retryAfterMs)\nexpect(p(gaps, 0.5)).toBeLessThan(60_000)')).toEqual([])
    expect(seen('const t0 = Date.now()\nfor (const h of hosts) waits.push(opts.waitMs)\nexpect(Math.max(...waits)).toBeLessThan(500)')).toEqual([])
    // A one-letter call is a statistic only when handed a list and a quantile: `p(samples).width` is
    // some other helper's answer, a field of it no span.
    expect(seen('const t0 = Date.now()\nsamples.push(r.tookMs)\nconst w = p(samples).width\nexpect(w).toBeLessThan(10)')).toEqual([])
    expect(seen('const t0 = Date.now()\nsamples.push(r.tookMs)\nconst q = p(samples, 0.9)\nexpect(q).toBeLessThan(10)')).toEqual([4])
    // Still samples: a field named max, idle or window may be measured; a loop variable named spec
    // is no settings object; a percent is a quantile; a rounding keeps a sample a sample.
    expect(seen('lat.push(r.maxMs)\nexpect(p(lat, 0.99)).toBeLessThan(50)')).toEqual([2])
    expect(seen('for (const spec of report.specs) durs.push(spec.durationMs)\nexpect(Math.max(...durs)).toBeLessThan(500)')).toEqual([2])
    expect(seen('costs.push(r.tookMs)\nconst q = p(costs, 99)\nexpect(q).toBeLessThan(10)')).toEqual([3])
    expect(seen('waits.push(Math.round(r.waitedMs))\nexpect(Math.max(...waits)).toBeLessThan(500)')).toEqual([2])
  })

  it('reads line by line only a file that has something a span is made of', () => {
    // With no clock read in the file: a field the code under test measured, stamps it made, a loop
    // delay histogram, a cure's pass, a span helper imported, each in the bound's own lines.
    expect(mayHoldBound('expect(r.waitedFor.ms).toBeLessThan(1_500)')).toBe(true)
    expect(mayHoldBound('expect(\n  st.reportedAt - st.since,\n  "quick",\n).toBeLessThan(5_000)')).toBe(true)
    expect(mayHoldBound('expect(fire.atMs - slot).toBeLessThan(50)')).toBe(true)
    expect(mayHoldBound('const h = monitorEventLoopDelay({})\nexpect(h.max / 1e6).toBeLessThan(50)')).toBe(true)
    expect(mayHoldBound('expect(await timePerCall(fn)).toBeLessThan(5)')).toBe(true)
    expect(mayHoldBound('expect(best(big)).toBeLessThan(100)', new Set(['best']))).toBe(true)
    expect(mayHoldBound('expect(errored.durationMs as number).toBeLessThan(5_000)')).toBe(true)
    expect(mayHoldBound('const t0 = Date.now()\nexpect(calls.length).toBeLessThan(3)')).toBe(true)
    // Nothing a span is made of, or no upper bound at all.
    expect(mayHoldBound('expect(calls.length).toBeLessThan(3)\nexpect(r.status).toBe(200)')).toBe(false)
    expect(mayHoldBound('const took = Date.now() - t0\nexpect(took).toBeGreaterThan(5)')).toBe(false)
    expect(mayHoldBound('const ms = 5 // ms of slack\nexpect(list.length).toBeLessThan(4)')).toBe(false)
  })

  it('every monitorEventLoopDelay() is one object under bun, so no histogram can be another\'s control', async () => {
    const { monitorEventLoopDelay } = await import('node:perf_hooks')
    // Node gives each call its own histogram; bun (1.4.4) one shared object. The check above flags
    // every bound on a histogram, so a test reads the loop's hold with loopHoldMs (wall-clock-cures.ts).
    if (process.versions.bun) expect(monitorEventLoopDelay({ resolution: 5 })).toBe(monitorEventLoopDelay({ resolution: 5 }))
  })

  for (let k = 0; k < PARTS; k++) {
    it(`no test file holds one (part ${k + 1} of ${PARTS})`, () => {
      const found = scanPart(k).flatMap((f) => f.bounds)
      expect(found, 'prove what the bound means without a number of milliseconds (tests/helpers/wall-clock-bound.ts)').toEqual([])
    })
  }

  it('reads line by line fewer files than read a clock, so the scan stays cheap as the suite grows', () => {
    // The scan's cost is the files read line by line (mayHoldBound lets them through). 2026-12-18: a read
    // of every one of the 10,012 took 7 to 19 s on a loaded host, against vitest's 15 s; 1,309 now, of
    // 2,834 that read a clock. Counted, not timed, so a busy machine cannot tip it.
    const files = scanAll()
    const readInFull = files.filter((f) => f.readInFull).length
    expect(readInFull).toBeGreaterThan(0)
    expect(readInFull).toBeLessThan(files.filter((f) => f.readsClock).length)
  })
})
