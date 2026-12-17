/**
 * On a Mac, with its own /bin/sh (bash 3.2): the gate in front of a detached plugin script's
 * wrapper (src/providers/detached-run.ts GATE).
 *
 * A detached script starts only once its process manager wrote its wrapper's pid and told the
 * wrapper to go, on a pipe that is the wrapper's stdin until then. The unit tests
 * (tests/providers/host-script-gate.test.ts) run the wrapper under dash and bash 5 on Linux. What
 * only a Mac shows is checked here: the same wrapper text under bash 3.2 as /bin/sh, in front of
 * zsh as the login shell, and a starter killed on macOS.
 *
 * No page and no browser: the test runs detached-gate-check.ts with bun and reads its one line.
 * Counts go to gate-numbers.json; nothing of the machine is in them but its shells' count and
 * the version of the bash that is its /bin/sh.
 *
 * Run it on the user's Mac from clouddev:
 *   walnut-dev mac-test --engine chromium tests/e2e/browser/detached-gate-mac.spec.ts
 */
import { execFile } from 'node:child_process'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { test, expect } from '@playwright/test'
import { bunRuntime } from '../../helpers/bun-runtime'

const SCRIPT = fileURLToPath(new URL('./detached-gate-check.ts', import.meta.url))

interface GateRun { code: number | null; signal: string | null; status: string | null; profile: string | null; line: string | null; script: string | null; stdout: string }
interface GateProbe { wrapperShell: string; loginShell: string; plain: GateRun; told: GateRun; closed: GateRun; other: GateRun; killed: { wrapperGone: boolean; ran: boolean } }
interface Checked { platform: string; shIsBash: string; probes: GateProbe[] }

test.skip(process.platform !== 'darwin', 'the Mac\'s own /bin/sh (bash 3.2) and zsh')

let checked: Promise<Checked> | null = null
/** One run of the check script for every test here. */
function check(): Promise<Checked> {
  checked ??= promisify(execFile)(bunRuntime(), [SCRIPT], { timeout: 150_000, maxBuffer: 1024 * 1024 }).then(({ stdout }) => {
    const line = stdout.split('\n').find((l) => l.startsWith('DETACHED_GATE '))
    if (!line) throw new Error('the check script did not print its line')
    return JSON.parse(line.slice('DETACHED_GATE '.length)) as Checked
  })
  return checked
}
const pair = (p: GateProbe) => `${p.wrapperShell} in front of ${p.loginShell} -l`
/** /dev/null: a character device, no terminal, and a read of it ends at once. */
const DEV_NULL = 'chardev=yes tty=no read=eof fd0=-'
const NOTHING: GateRun = { code: 0, signal: null, status: null, profile: null, line: null, script: null, stdout: '' }

test('told to go, the login profile, the line and the script see the stdin they see with no gate, and it is /dev/null', async ({}, testInfo) => {
  test.setTimeout(180_000)
  const seen = await check()
  const [major, minor] = seen.shIsBash.split('.').map((n) => parseInt(n, 10))
  fs.writeFileSync(testInfo.outputPath('gate-numbers.json'), `${JSON.stringify({
    shellPairs: seen.probes.length,
    binShBashMajor: Number.isFinite(major) ? major : 0,
    binShBashMinor: Number.isFinite(minor) ? minor : 0,
    toldSameAsNoGate: seen.probes.filter((p) => JSON.stringify(p.told) === JSON.stringify(p.plain)).length,
    profileSawDevNull: seen.probes.filter((p) => p.told.profile === DEV_NULL).length,
    closedPipeNothingRan: seen.probes.filter((p) => JSON.stringify(p.closed) === JSON.stringify(NOTHING)).length,
    otherWordNothingRan: seen.probes.filter((p) => JSON.stringify(p.other) === JSON.stringify(NOTHING)).length,
    starterKilledWrapperGone: seen.probes.filter((p) => p.killed.wrapperGone && !p.killed.ran).length,
  }, null, 2)}\n`)
  // The shells a Mac has: /bin/sh (bash), /bin/bash, /bin/dash, and /bin/sh in front of zsh.
  expect(seen.probes.map((p) => p.wrapperShell)).toContain('/bin/sh')
  expect(seen.probes.map((p) => p.loginShell)).toContain('/bin/zsh')
  expect(seen.shIsBash, '/bin/sh on a Mac is bash').toMatch(/^\d+\.\d+/)
  for (const p of seen.probes) {
    expect(p.plain, pair(p)).toMatchObject({ code: 0, signal: null, status: '7', profile: DEV_NULL, line: DEV_NULL, script: 'chardev=no tty=no file=yes' })
    expect(p.plain.stdout, pair(p)).toMatch(/^walnut-gate-probe-mark\nout-1$/)
    expect(p.told, pair(p)).toEqual(p.plain)
  }
})

test('its pipe closed with no word, or with another word: the wrapper ends and nothing runs', async () => {
  test.setTimeout(180_000)
  const seen = await check()
  for (const p of seen.probes) {
    expect(p.closed, pair(p)).toEqual(NOTHING)
    expect(p.other, pair(p)).toEqual(NOTHING)
  }
})

test('its starter killed while it waits: the wrapper ends and nothing runs', async () => {
  test.setTimeout(180_000)
  const seen = await check()
  for (const p of seen.probes) expect(p.killed, pair(p)).toEqual({ wrapperGone: true, ran: false })
})
