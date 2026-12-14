/**
 * Class rule: a test that moves Date never reads that move as the machine asleep.
 *
 * The sleep ledger (src/lib/sleep-ledger.ts) records the growth of wall minus monotonic time
 * between two looks as sleep, and awake time (awakeBetween, setAwakeTimeout, ...) leaves it out.
 * vi.setSystemTime, fake timers whose toFake leaves process.hrtime real, and a Date.now spy move
 * only the wall clock. 2026-12-14: tests/core/side-thread-manager.test.ts jumped from 10:00 to
 * 11:00; once an earlier test's session read looked at the ledger (a worker read's deadline), the
 * jump read as an hour asleep, the idle sweep left the thread alone and the deep test went red.
 *
 * tests/setup/sleep-ledger-date-clock.ts sets a globalThis key the ledger reads as it loads: every
 * copy of it then starts on clocks that both read Date. Held here:
 *   1. every config a test file runs under (scripts/test-layers.mjs configOf, the quick and focus
 *      tiers, the live tier) loads the setup, and so does every vitest config at the repo root;
 *   2. in this run a Date jump between two looks is no sleep, also in a copy of the ledger loaded
 *      after vi.resetModules, and the default the ledger resets to is the Date clocks;
 *   3. only the test setup sets the key: nothing outside tests/ names it but the ledger, which only
 *      reads it, and a process that did not run the setup is on the machine's clocks.
 * The files the rule is for (those that move Date and reach the ledger by their imports) are listed
 * by tests/helpers/sleep-ledger-members.mjs, run as its own process.
 */
import { execFile, execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { promisify } from 'node:util'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { __resetSleepLedgerForTest, noteSleepSinceLastLook, REAL_SLEEP_CLOCKS, sleepLedgerMonoNow, sleptBetween } from '../../src/lib/sleep-ledger.js'
import { movesDate } from '../helpers/sleep-ledger-members.mjs'

const ROOT = path.resolve(import.meta.dirname, '../..')
const SETUP = 'tests/setup/sleep-ledger-date-clock.ts'
const KEY = 'open-walnut.test.sleepLedgerOnDate'

/** A jump of fake Date between two looks of `ledger`, and the sleep it recorded. */
function sleptOverJump(ledger: { noteSleepSinceLastLook(): void; sleptBetween(a: number, b: number): number }): number {
  vi.useFakeTimers({ toFake: ['Date'] })
  ledger.noteSleepSinceLastLook()
  const t0 = Date.now()
  vi.setSystemTime(t0 + 3_600_000)
  const slept = ledger.sleptBetween(t0, Date.now())
  vi.useRealTimers()
  return slept
}

describe('the sleep ledger runs on Date in every test', () => {
  let facts: { members: string[]; configs: Record<string, string[]>; loads: Record<string, boolean> }
  beforeAll(async () => {
    const { stdout } = await promisify(execFile)(process.execPath, [path.join(ROOT, 'tests/helpers/sleep-ledger-members.mjs'), ROOT], { cwd: ROOT, maxBuffer: 64 * 1024 * 1024 })
    facts = JSON.parse(stdout)
  }, 120_000)
  afterEach(() => { vi.useRealTimers(); __resetSleepLedgerForTest(null) })

  it('every config a test file runs under, and every vitest config at the root, loads the setup', () => {
    expect(Object.keys(facts.configs)).toEqual(expect.arrayContaining(['vitest.quick.config.ts', 'vitest.slow.config.ts', 'vitest.focus.config.ts', 'vitest.e2e.config.ts']))
    expect(Object.keys(facts.loads).length).toBeGreaterThan(10)
    const missing = Object.entries(facts.loads).filter(([, ok]) => !ok).map(([rel]) => `${rel} (${facts.configs[rel]?.length ?? 0} test files, e.g. ${facts.configs[rel]?.[0] ?? 'none'})`)
    expect(missing, `configs that do not load ${SETUP}: a Date move in their tests reads as sleep`).toEqual([])
  })

  it('the files the rule is for are found: the 2026-12-14 one, a Date.now spy, an e2e one, a vi.resetModules one', () => {
    expect(facts.members).toEqual(expect.arrayContaining([
      'tests/core/side-thread-manager.test.ts',
      'tests/core/session-health-monitor-live-sessions.test.ts',
      'tests/e2e/locked-notes.test.ts',
      'tests/core/protected-reader.test.ts',
    ]))
    expect(facts.members.length).toBeGreaterThan(200)
  })

  it('in this run a Date jump between two looks is no sleep, also in a copy loaded after vi.resetModules', async () => {
    expect(sleptOverJump({ noteSleepSinceLastLook, sleptBetween })).toBe(0)
    // The default a test resets to is the Date clocks too: putting "the real ones back" cannot reopen it.
    __resetSleepLedgerForTest(null)
    expect(sleptOverJump({ noteSleepSinceLastLook, sleptBetween })).toBe(0)
    vi.resetModules()
    const fresh = await import('../../src/lib/sleep-ledger.js')
    expect(fresh.noteSleepSinceLastLook).not.toBe(noteSleepSinceLastLook)
    expect(sleptOverJump(fresh)).toBe(0)
    // On the machine's clocks, asked for by name, the same jump is an hour asleep: what the setup takes away.
    __resetSleepLedgerForTest(REAL_SLEEP_CLOCKS)
    expect(sleptOverJump({ noteSleepSinceLastLook, sleptBetween })).toBeGreaterThan(3_000_000)
  })

  it('only the test setup sets the key: the ledger only reads it, and a process without the setup runs on the machine\'s clocks', () => {
    const named = execFileSync('git', ['grep', '-l', KEY, '--', ':!tests/'], { cwd: ROOT, encoding: 'utf8' }).split('\n').filter(Boolean)
    expect(named).toEqual(['src/lib/sleep-ledger.ts'])
    const ledger = fs.readFileSync(path.join(ROOT, 'src/lib/sleep-ledger.ts'), 'utf8')
    expect(ledger).not.toMatch(/\[DATE_CLOCKS_KEY\]\s*=[^=]/)
    const setters = execFileSync('git', ['grep', '-l', KEY, '--', 'tests/'], { cwd: ROOT, encoding: 'utf8' }).split('\n').filter(Boolean)
    expect(setters.filter((f) => f !== SETUP && f !== 'tests/setup/sleep-ledger-date-clock.test.ts')).toEqual([])
    // A fresh process (as the server and the CLI are): its monotonic clock is process.hrtime, far from
    // the epoch milliseconds Date reads.
    const out = execFileSync(process.execPath, ['-e', `const l = await import(${JSON.stringify(path.join(ROOT, 'src/lib/sleep-ledger.ts'))}); console.log(Date.now() - l.sleepLedgerMonoNow())`], { cwd: ROOT, encoding: 'utf8' })
    expect(Math.abs(Number(out.trim()))).toBeGreaterThan(1_000_000_000)
    // This worker ran the setup: its ledger reads Date for both (Date held still, so the two reads are one).
    vi.useFakeTimers({ toFake: ['Date'] })
    expect(sleepLedgerMonoNow()).toBe(Date.now())
  })

  it('reads the shapes', () => {
    expect(movesDate('vi.setSystemTime(new Date(x))')).toBe(true)
    expect(movesDate("vi.spyOn(Date, 'now').mockReturnValue(5)")).toBe(true)
    expect(movesDate('vi.useFakeTimers({ now: T0 })')).toBe(true)
    expect(movesDate("vi.useFakeTimers({ toFake: ['setTimeout', 'Date'] })\nvi.advanceTimersByTime(10_000)")).toBe(true)
    // Default fake timers move hrtime with Date; a list without Date moves no Date.
    expect(movesDate('vi.useFakeTimers()\nvi.advanceTimersByTime(10_000)')).toBe(false)
    expect(movesDate("vi.useFakeTimers({ toFake: ['setTimeout'] })\nvi.advanceTimersByTime(10_000)")).toBe(false)
    expect(movesDate("vi.useFakeTimers({ toFake: ['Date', 'hrtime'] })\nvi.advanceTimersByTime(10_000)")).toBe(false)
    expect(movesDate('// vi.setSystemTime(x) once moved it')).toBe(false)
  })
})
