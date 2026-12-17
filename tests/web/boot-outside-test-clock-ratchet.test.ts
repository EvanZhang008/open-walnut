/**
 * A test that names its own short clock does not boot a Walnut server inside it: the boot goes in
 * a hook, and the test's clock is for the behavior it checks.
 *
 * 2026-12-17: every test of tests/web/routes/api-v1-lane-activity.test.ts booted its server inside
 * a 20 s clock. A cold first boot took 19 to 27 s at load 110, so the first test ran out of time
 * while its body went on: it posted its turn into the next test's server, that server stopped with
 * the turn still running, and the turn kept the process-wide agent slot, so 13 more tests timed out
 * behind it. Its three sibling files of the same harness had the same shape.
 *
 * The scanner is tests/helpers/boot-in-test-clock-scan.ts (a member is a test with a clock under
 * BOOT_CLOCK_MS whose body calls startServer, directly or through its file's own functions).
 */
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { BOOT_CLOCK_MS, findBootsInsideTestClock, scanSource } from '../helpers/boot-in-test-clock-scan.js'

const ROOT = path.resolve(import.meta.dirname, '../..')

/**
 * Tests whose subject is a restart: the server they boot in the body is the second, warm one (its
 * first boot is in a hook), and what survives that restart is the behavior they check.
 */
const RESTART_IS_THE_SUBJECT = new Map([
  ['tests/e2e/routine-capacity-wait.test.ts > the same dispatched run is one persistent wait across simultaneous and later deliveries',
    'a queued routine start survives stopServer and startServer'],
])

describe('no test boots a server inside its own short clock', () => {
  it('the scanner finds a boot through a helper, and passes one in a hook or under a long clock', () => {
    const src = [
      "import { startServer } from '../src/web/server.js'",
      'async function inner() { await startServer({ port: 0 }) }',
      'const boot = async () => { await inner() }',
      "beforeEach(async () => { await boot() })",
      "it('boots in its clock', async () => { await boot() }, 20_000)",
      "it.only('boots directly', async () => { await startServer({ port: 0 }) }, 30000)",
      "it('boots under a long clock', async () => { await boot() }, 120_000)",
      "it('only says startServer( in a string', async () => { expect('startServer(').toBeTruthy() }, 20_000)",
      "it('boots with no clock of its own', async () => { await boot() })",
    ].join('\n')
    expect(scanSource('x.test.ts', src).map((m) => [m.title, m.clockMs])).toEqual([
      ['boots in its clock', 20_000],
      ['boots directly', 30_000],
    ])
  })

  it(`no test with a clock under ${BOOT_CLOCK_MS / 1000} s boots one in its body`, () => {
    const all = findBootsInsideTestClock(ROOT)
    const found = all
      .filter((m) => !RESTART_IS_THE_SUBJECT.has(`${m.file} > ${m.title}`))
      .map((m) => `${m.file}:${m.line} (${m.clockMs} ms) ${m.title}`)
    // Fix: boot in beforeEach (or beforeAll) and keep the clock for the test's own work.
    expect(found).toEqual([])
    // An exception whose test is gone or boots no more leaves the list.
    const seen = new Set(all.map((m) => `${m.file} > ${m.title}`))
    expect([...RESTART_IS_THE_SUBJECT.keys()].filter((k) => !seen.has(k))).toEqual([])
  })
})
