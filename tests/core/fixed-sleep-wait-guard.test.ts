/**
 * A quick-tier test never sleeps a fixed number of ms and then asserts what the
 * work it waited for produced. On a loaded host the work is not done yet, and the
 * test fails for no reason in the code (2026-11-07: the voice archive copies and
 * the plugin-load push failed 3 of 3 runs on clean main under load, which refused
 * lands). Wait on the work instead: the promise or event the code exposes, or
 * `vi.waitFor` on the state it leaves.
 *
 * The scan finds a standalone sleep statement (`await new Promise(r => setTimeout(r, N))`,
 * `await sleep(N)`, `await delay(N)`, `await setTimeout(N)`, or a call of any helper the
 * file defines or imports whose body is such a sleep, like `await settle(N)`; N a number or a
 * CONSTANT expression, not 0 or 1) with an `expect(` in the 3 code lines after it. A
 * sleep that only lets time pass for a negative check ("nothing happened within
 * X"), one where the time itself is under test, and one under fake timers are
 * legitimate: they are listed in fixed-sleep-wait-allowlist.ts with a reason. A helper the file
 * defines to advance fake timers (even one named `wait`) is no sleep at all (fakeAdvanceNames). The
 * list only shrinks: an entry that no longer matches a site must go.
 *
 * The reader of those shapes is tests/core/fixed-sleep-detect.ts; every shape has a case below.
 *
 * A fixed sleep before a deadline race (`Promise.race` against a timer that rejects) is the same
 * wait: the race's reject is the assertion. That shape is read in every tier, the slow ones too, and
 * has no allowlist (2026-12-15: an e2e test slept 200 ms, then raced a session's exit against 1.5 s,
 * and failed with no change of ours; its expect was past the 3-line window, in a tier this scan skips).
 *
 * tests/helpers/fake-child.test.ts guards the narrower case of a fake child's exit
 * emitted right after a fixed sleep; this one covers every expect.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { SLOW_TEST_DIRS, SLOW_TEST_FILES } from '../setup/slow-tests.js'
import { FIXED_SLEEP_ALLOWLIST } from './fixed-sleep-wait-allowlist.js'
import { deadlineRaceSites, exportedSleepNames, fakeAdvanceNames, fixedSleepArg, fixedSleepSites, sleepEndingHelperNames, sleepHelperNames } from './fixed-sleep-detect.js'

/** Frontend-rooted suites the quick config leaves to their own configs (vitest.quick.config.ts). */
const FRONTEND_DIRS = ['tests/web/notes-roundtrip/', 'tests/web/diff-view/', 'tests/web/markdown/', 'tests/web/workflow-graph/']

/**
 * The text of every source file under tests/ by its repo path, read once: the scan reads each file
 * for the sleep helpers it exports, then the quick tier's for their sites (2026-12-12: two walks
 * read the tree twice, part of what held the worker's loop 16 s on a loaded host).
 */
function testSources(repo: string): Map<string, string> {
  const out = new Map<string, string>()
  const walk = (dir: string): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) { walk(full); continue }
      if (!/\.(ts|tsx|mts)$/.test(entry.name)) continue
      out.set(path.relative(repo, full).split(path.sep).join('/'), fs.readFileSync(full, 'utf8'))
    }
  }
  walk(path.join(repo, 'tests'))
  return out
}

function quickTierFiles(sources: ReadonlyMap<string, string>): string[] {
  const skipDirs = [...SLOW_TEST_DIRS.map((dir) => dir.replace(/\*\*$/, '')), ...FRONTEND_DIRS]
  const slowFiles = new Set<string>(SLOW_TEST_FILES)
  return [...sources.keys()]
    .filter((rel) => rel.endsWith('.test.ts') && !rel.endsWith('.live.test.ts'))
    .filter((rel) => !slowFiles.has(rel) && !skipDirs.some((dir) => rel.startsWith(dir)))
    .sort()
}

/** Every test file of every tier (quick, slow and frontend; not the live ones). */
function allTierFiles(sources: ReadonlyMap<string, string>): string[] {
  return [...sources.keys()].filter((rel) => rel.endsWith('.test.ts') && !rel.endsWith('.live.test.ts')).sort()
}

/** The sleep helpers a file under tests/ exports (SLEEP_DEF), by name. */
function exportedSleepHelpers(sources: ReadonlyMap<string, string>): Set<string> {
  const out = new Set<string>()
  for (const text of sources.values()) for (const name of exportedSleepNames(text)) out.add(name)
  return out
}

describe('fixed sleep then expect', () => {
  it('finds the shapes a test writes', () => {
    expect(fixedSleepArg('    await new Promise((r) => setTimeout(r, 50))')).toBe('50')
    expect(fixedSleepArg('await new Promise<void>((resolve) => setTimeout(resolve, 1_500));')).toBe('1_500')
    expect(fixedSleepArg('  await new Promise(r => { setTimeout(r, 20) })')).toBe('20')
    expect(fixedSleepArg('  await sleep(WINDOW_MS + 10) // past the window')).toBe('WINDOW_MS + 10')
    expect(fixedSleepArg('  await setTimeout(30)')).toBe('30')
    // A turn yield, a computed wait and a sleep inside a fake are not this shape.
    expect(fixedSleepArg('  await new Promise((r) => setTimeout(r, 0))')).toBeNull()
    expect(fixedSleepArg('  await sleep(ms)')).toBeNull()
    expect(fixedSleepArg("  if (op === 'x') await new Promise((r) => setTimeout(r, 6_000))")).toBeNull()
    expect(fixedSleepSites('await sleep(50)\nfoo()\n\nexpect(x).toBe(1)')).toEqual([{ line: 1, sleep: 'await sleep(50)' }])
    expect(fixedSleepSites('await sleep(50)\na()\nb()\nc()\nexpect(x).toBe(1)')).toEqual([])
    // A sleep by another name: the file's own helper, or one it imports from a helper that exports it.
    expect(sleepHelperNames('const settle = (ms: number) => new Promise((r) => setTimeout(r, ms))')).toEqual(['settle'])
    expect(sleepHelperNames('async function tick(ms = 10): Promise<void> { return new Promise<void>((resolve) => setTimeout(resolve, ms)) }')).toEqual(['tick'])
    expect(sleepHelperNames('const later = (fn: () => void) => setTimeout(fn, 10)')).toEqual([])
    const own = 'const settle = (ms: number) => new Promise((r) => setTimeout(r, ms))\nit(() => {\n  await settle(50)\n  expect(x).toBe(1)'
    expect(fixedSleepSites(own)).toEqual([{ line: 3, sleep: 'await settle(50)' }])
    const imported = "import { nap } from '../helpers/time.js'\n  await nap(40)\n  expect(x).toBe(1)"
    expect(fixedSleepSites(imported, new Set(['nap']))).toEqual([{ line: 2, sleep: 'await nap(40)' }])
    expect(fixedSleepSites(imported)).toEqual([])
    // A helper that waits for something and then sleeps a fixed time: its call ends in that sleep.
    const ending = [
      'async function settled(file: string) {',
      '  await vi.waitFor(() => { expect(fs.existsSync(file)).toBe(true) })',
      '  // give the last write its turn',
      '  await new Promise((r) => setTimeout(r, 50))',
      '}',
      'it(async () => {',
      '  await settled(file)',
      '  expect(x).toBe(1)',
    ].join('\n')
    expect(sleepEndingHelperNames(ending)).toEqual(['settled'])
    expect(fixedSleepSites(ending)).toEqual([{ line: 7, sleep: 'await settled(file)' }])
    expect(sleepEndingHelperNames('const flush = async () => {\n  await sleep(20)\n}')).toEqual(['flush'])
    // One that sleeps first and then waits on the work is not this shape.
    expect(sleepEndingHelperNames('async function ready() {\n  await sleep(20)\n  await vi.waitFor(() => expect(x).toBe(1))\n}')).toEqual([])
    const exported = "import { flushWrites } from '../helpers/io.js'\n  await flushWrites(dir)\n  expect(x).toBe(1)"
    expect(fixedSleepSites(exported, new Set(['flushWrites']))).toEqual([{ line: 2, sleep: 'await flushWrites(dir)' }])
    // A helper that ends in a turn yield (0 or 1 ms) does not end in a fixed sleep.
    expect(sleepEndingHelperNames('async function turn() {\n  await vi.waitFor(() => expect(x).toBe(1))\n  await new Promise((r) => setTimeout(r, 0))\n}')).toEqual([])
    expect(sleepEndingHelperNames('const yieldOnce = async () => {\n  await sleep(1)\n}')).toEqual([])
    // A `wait` that advances fake timers is no sleep, nor is a helper that ends in it.
    const fake = [
      'async function wait(ms: number) { await act(async () => { await vi.advanceTimersByTimeAsync(ms) }) }',
      'async function remount(h: H) {',
      '  await h.render()',
      '  await wait(10)',
      '}',
      'it(async () => {',
      '  await wait(1_500)',
      '  expect(x).toBe(1)',
      '  await remount(h)',
      '  expect(x).toBe(2)',
    ].join('\n')
    expect(fakeAdvanceNames(fake)).toEqual(['wait'])
    expect(sleepEndingHelperNames(fake)).toEqual([])
    expect(fixedSleepSites(fake)).toEqual([])
    expect(fakeAdvanceNames('const tick = (ms: number) => vi.advanceTimersByTime(ms)')).toEqual(['tick'])
    // A real `wait` in another file still counts.
    expect(fixedSleepSites('const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))\n  await wait(40)\n  expect(x).toBe(1)')).toEqual([{ line: 2, sleep: 'await wait(40)' }])
  })

  it('reads the helper shapes a sleep hides in (2026-12-11 review: some 400 sites the first reader missed)', () => {
    const site = (defs: string[], call: string) => fixedSleepSites([...defs, 'it(async () => {', `  ${call}`, '  expect(x).toBe(1)'].join('\n'))
    const at = (defs: string[], call: string) => [{ line: defs.length + 2, sleep: call }]
    // A zero-argument sleep, as an expression arrow or a block that returns the promise.
    expect(site(['const settle = () => new Promise((r) => setTimeout(r, 150))'], 'await settle()')).toEqual(at(['x'], 'await settle()'))
    expect(site(['function nap(): Promise<void> {', '  return new Promise((resolve) => setTimeout(resolve, 40))', '}'], 'await nap()'))
      .toEqual(at(['x', 'x', 'x'], 'await nap()'))
    expect(site(['const later = async () => sleep(SETTLE_MS)'], 'await later()')).toEqual(at(['x'], 'await later()'))
    // A default ms called with no argument sleeps the default; a computed argument is not fixed.
    const dflt = 'const settle = (ms = 150) => new Promise((r) => setTimeout(r, ms))'
    expect(site([dflt], 'await settle()')).toEqual(at(['x'], 'await settle()'))
    expect(site([dflt], 'await settle(ms)')).toEqual([])
    expect(site(['const settle = (ms: number) => new Promise((r) => setTimeout(r, ms))'], 'await settle()')).toEqual([])
    // A one-line block: its last statement, not the next line's.
    expect(site(['async function idle() { await current?.idle(); await sleep(10) }'], 'await idle()')).toEqual(at(['x'], 'await idle()'))
    expect(sleepEndingHelperNames('async function idle() { await sleep(10); await current?.idle() }\nawait sleep(50)')).toEqual([])
    // A method, called on its receiver; the same name called bare is something else.
    const method = ['const h = {', '  async settle() {', '    await flush()', '    await sleep(30)', '  },', '}']
    expect(site(method, 'await h.settle()')).toEqual(at(method, 'await h.settle()'))
    expect(site(method, 'await settle()')).toEqual([])
    expect(site(['class H {', '  private settle = async () => { await sleep(30) }', '}'], 'await this.settle()'))
      .toEqual(at(['x', 'x', 'x'], 'await this.settle()'))
    // A sleep at the end of a React act callback, inside a try (2026-12-20, phone-layer-keep-on-breakpoint.test.ts):
    // the act and the try end where their last statement does.
    const settle = 'const settle = () => new Promise((r) => setTimeout(r, 20))'
    const step = 'async function step(fn: () => void): Promise<void> {\n  try { await act(async () => { fn(); await settle() }) } catch (e) { errors.push(e) }\n}'
    expect(site([settle, ...step.split('\n')], 'await step(() => open())')).toEqual(at(['x', 'x', 'x', 'x'], 'await step(() => open())'))
    expect(site([settle, 'const unmount = () => act(async () => { root.unmount(); await settle() })'], 'await unmount()')).toEqual(at(['x', 'x'], 'await unmount()'))
    expect(site([settle, 'const flush = () => act(async () => settle())'], 'await flush()')).toEqual(at(['x', 'x'], 'await flush()'))
    // One whose act waits on the work, or whose sleep comes before it, ends in no sleep.
    expect(site([settle, 'async function step(fn: () => void) {', '  try { await act(async () => { await settle(); await idle() }) } catch (e) { errors.push(e) }', '}'], 'await step(() => open())')).toEqual([])
    expect(site(['async function step(fn: () => void) {', '  await act(async () => { fn() })', '  while (busy()) await act(async () => { await nextTimerTurn() })', '}'], 'await step(() => open())')).toEqual([])
    const fake = ['function fake() {', '  return {', '    settle: () => new Promise((r) => setTimeout(r, 20)),', '  }', '}']
    expect(site(fake, 'await f.settle()')).toEqual(at(fake, 'await f.settle()'))
    // A helper ending in a call of another one ends in its sleep too.
    expect(site(['const settle = () => sleep(50)', 'async function remount() {', '  render()', '  await settle()', '}'], 'await remount()'))
      .toEqual(at(['x', 'x', 'x', 'x', 'x'], 'await remount()'))
    // A typed const arrow, a method that is not async, and a `.then(...)` after the sleep.
    expect(site(['const settle: () => Promise<void> = () => new Promise((r) => setTimeout(r, 30))'], 'await settle()'))
      .toEqual(at(['x'], 'await settle()'))
    const sync = ['class H {', '  settle(): Promise<void> {', '    return sleep(30)', '  }', '}']
    expect(site(sync, 'await h.settle()')).toEqual(at(sync, 'await h.settle()'))
    expect(site(['const settle = () => sleep(30).then(() => undefined)'], 'await settle()')).toEqual(at(['x'], 'await settle()'))
    expect(site(['if (x) {', '  await sleep(30)', '}'], 'await h.if()')).toEqual([])
    // A member constant is a fixed ms; a member that is not a CONSTANT is not.
    expect(fixedSleepArg('  await new Promise((r) => setTimeout(r, cur.AGENT_INPUT_MS + 100))')).toBe('cur.AGENT_INPUT_MS + 100')
    expect(fixedSleepArg('  await sleep(opts.ms)')).toBeNull()
    // The window is 3 code lines: blank and comment lines between a sleep and its expect do not hide it.
    expect(fixedSleepSites('await sleep(50)\n\n// why\n/* more */\n * doc\na()\nexpect(x).toBe(1)')).toEqual([{ line: 1, sleep: 'await sleep(50)' }])
    expect(fixedSleepSites('await sleep(50)\na()\n// c\nb()\nc()\nexpect(x).toBe(1)')).toEqual([])
    // A turn yield and a computed sleep at the end are no fixed sleep, in any shape.
    expect(site(['const turn = () => new Promise((r) => setTimeout(r, 0))'], 'await turn()')).toEqual([])
    expect(site(['async function waitFor(ms: number) { await sleep(ms) }'], 'await waitFor(5)')).toEqual([])
  })

  it('skips a text only where no site can be (the prefilters that keep the scan fast never hide one)', () => {
    const site = (defs: string[], call: string, after = '  expect(x).toBe(1)') => fixedSleepSites([...defs, 'it(async () => {', `  ${call}`, after].join('\n'))
    const at = (defs: string[], call: string) => [{ line: defs.length + 2, sleep: call }]
    // An expect with a space before its bracket, and a sleep whose last line is followed by a comment.
    expect(fixedSleepSites('await sleep(50)\nexpect (x).toBe(1)')).toEqual([{ line: 1, sleep: 'await sleep(50)' }])
    const commented = ['async function nap() {', '  await sleep(50)', '  // the store settles', '}']
    expect(site(commented, 'await nap()')).toEqual(at(commented, 'await nap()'))
    // A chain whose only sleep is a defaulted helper's bare call, and one through a fake-timer file.
    const bare = ['const settle = (ms = 30) => new Promise((r) => setTimeout(r, ms))', 'async function twice() { await settle() }']
    expect(site(bare, 'await twice()')).toEqual(at(bare, 'await twice()'))
    const timers = ['vi.useFakeTimers()', 'async function nap() { await new Promise((r) => setTimeout(r, 40)) }']
    expect(site(timers, 'await nap()')).toEqual(at(timers, 'await nap()'))
    // No expect, or no sleep by any name: nothing to find.
    expect(site(['async function nap() { await sleep(50) }'], 'await nap()', '  done()')).toEqual([])
    expect(site(['async function nap() { await settleStore() }'], 'await nap()')).toEqual([])
    // An imported helper with no sleep in this file at all.
    expect(fixedSleepSites("import { nap } from './h.js'\nawait nap(40)\nexpect(x).toBe(1)", new Set(['nap']))).toEqual([{ line: 2, sleep: 'await nap(40)' }])
    expect(exportedSleepNames('export async function nap() {\n  await sleep(50)\n}')).toEqual(['nap'])
    expect(exportedSleepNames('async function nap() {\n  await sleep(50)\n}')).toEqual([])
  })

  it('no quick-tier test waits a fixed time and then asserts the work it waited for', () => {
    const repo = path.resolve(__dirname, '../..')
    const allowed = new Map<string, number>()
    const key = (file: string, sleep: string) => `${file}\t${sleep}`
    for (const entry of FIXED_SLEEP_ALLOWLIST) {
      expect(entry.reason.trim().length, `reason for ${entry.file}: ${entry.sleep}`).toBeGreaterThanOrEqual(10)
      allowed.set(key(entry.file, entry.sleep), (allowed.get(key(entry.file, entry.sleep)) ?? 0) + 1)
    }
    const offenders: string[] = []
    const sources = testSources(repo)
    const shared = exportedSleepHelpers(sources)
    for (const file of quickTierFiles(sources)) {
      if (file === 'tests/core/fixed-sleep-wait-guard.test.ts') continue
      for (const site of fixedSleepSites(sources.get(file)!, shared)) {
        const k = key(file, site.sleep)
        const left = allowed.get(k) ?? 0
        if (left > 0) allowed.set(k, left - 1)
        else offenders.push(`${file}:${site.line}  ${site.sleep}`)
      }
    }
    expect(offenders, 'wait on the work (its promise or event, or vi.waitFor on its state), not on a clock; '
      + 'a legitimate negative or time-under-test wait goes in fixed-sleep-wait-allowlist.ts with its reason').toEqual([])
    const stale = [...allowed].filter(([, n]) => n > 0).map(([k, n]) => `${k.replace('\t', ': ')} (x${n})`)
    expect(stale, 'these allowlist entries match no site any more: remove them').toEqual([])
  })

  it('finds a fixed sleep before a deadline race, the race being the assertion', () => {
    const t1 = [
      "it('dies', async () => {",
      '  await new Promise((r) => setTimeout(r, 200))',
      '  daemon.simulateDeath(id, 137)',
      '  const code = await Promise.race([',
      '    exitPromise,',
      '    new Promise<number>((_, reject) =>',
      "      setTimeout(() => reject(new Error('onExit did not fire')), 1500),",
      '    ),',
      '  ])',
      '  a()',
      '  b()',
      '  expect(code).toBe(137)',
    ].join('\n')
    expect(fixedSleepSites(t1)).toEqual([])
    expect(deadlineRaceSites(t1)).toEqual([{ line: 2, sleep: 'await new Promise((r) => setTimeout(r, 200))' }])
    // A timer that throws, on one line, after a helper's sleep.
    const own = 'const settle = (ms: number) => new Promise((r) => setTimeout(r, ms))\n  await settle(50)\n  await Promise.race([p, new Promise((_, rej) => setTimeout(() => { throw new Error(\'late\') }, 9))])'
    expect(deadlineRaceSites(own)).toEqual([{ line: 2, sleep: 'await settle(50)' }])
    // The wait on the work itself, a race with no failing timer, and a race past 3 code lines are not this shape.
    expect(deadlineRaceSites(t1.replace('await new Promise((r) => setTimeout(r, 200))', 'await started'))).toEqual([])
    expect(deadlineRaceSites('  await sleep(50)\n  const v = await Promise.race([a, b])\n  expect(v).toBe(1)')).toEqual([])
    expect(deadlineRaceSites('  await sleep(50)\n  a()\n  b()\n  c()\n  await Promise.race([p, new Promise((_, reject) => setTimeout(() => reject(new Error(\'x\')), 9))])')).toEqual([])
  })

  it('no test of any tier waits a fixed time before a deadline race', () => {
    const repo = path.resolve(__dirname, '../..')
    const sources = testSources(repo)
    const shared = exportedSleepHelpers(sources)
    const offenders: string[] = []
    for (const file of allTierFiles(sources)) {
      if (file === 'tests/core/fixed-sleep-wait-guard.test.ts') continue
      for (const site of deadlineRaceSites(sources.get(file)!, shared)) offenders.push(`${file}:${site.line}  ${site.sleep}`)
    }
    expect(offenders, 'wait on the work the sleep stood in for (its promise or event, or vi.waitFor on its state), then race the deadline').toEqual([])
  })
})
