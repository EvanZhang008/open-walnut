/**
 * The agent's process list on a Mac under the sandbox (scripts/leader-switch/mac-proc.ts darwinProvider), run here under the fake
 * Mac's stand-in of it (real/fake-mac/sandbox.sh): `/bin/ps` is setuid root on macOS, and the sandbox refuses it
 * (`forbidden-exec-sugid`, five of them in Mac run 312589). A refused ps must be an error, never an empty process list (an empty list
 * made the run's recorded start keys null, so C0 followed none of its pids); the root's own ps (WALNUT_PS_PROGRAM, the ps broker's
 * client script prepare.sh writes; the broker runs /bin/ps outside the stand-in) lists this account's processes under the same sandbox. Whether such a copy runs on macOS is the Mac's self test's.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync, spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { guardedPath } from '../setup/exec-guard.js'
import { standInKnownMissing, standInSkipTitle, standInSupport } from '../helpers/fake-mac-stand-in.js'
import { psSocketOf } from '../../scripts/leader-switch/mac-ps-broker.js'

const REPO = path.resolve(import.meta.dirname, '../..')
const FAKE = path.join(REPO, 'scripts/leader-switch/real/fake-mac')
const support = standInSupport()
const canUnshare = support.ok

let base = ''
let R = ''
let K = ''
let broker: ChildProcess | null = null
beforeAll(async () => {
  if (!canUnshare) return
  base = fs.mkdtempSync(path.join(os.tmpdir(), 'sugid-'))
  R = path.join(base, 'b2b-real')
  K = path.join(base, 'fake-kernel')
  fs.mkdirSync(path.join(R, 'bin'), { recursive: true })
  fs.mkdirSync(path.join(R, 'run'), { recursive: true })
  fs.symlinkSync(process.execPath, path.join(R, 'bin', 'bun'))
  fs.symlinkSync(REPO, path.join(R, 'code'))
  // The broker outside the stand-in, its own process, as the driver starts it before the fake Mac's S5 (the Mac's S4b).
  broker = spawn(process.execPath, [path.join(REPO, 'scripts/leader-switch/real/mac/ps-broker.ts'), R], { cwd: path.join(R, 'run'), stdio: 'ignore' })
  await new Promise<void>((resolve, reject) => {
    broker!.once('exit', (c) => reject(new Error(`the ps broker exited ${c}`)))
    const look = () => (fs.existsSync(psSocketOf(R)) ? resolve() : setTimeout(look, 50))
    look()
  })
  const out = execFileSync('sh', [path.join(FAKE, 'prepare.sh'), R, K], { encoding: 'utf8' })
  prepareOut = out
  expect(out).toMatch(/^prepare: all passed$/m)
})
let prepareOut = ''
afterAll(() => { broker?.kill('SIGTERM'); if (base) fs.rmSync(base, { recursive: true, force: true }) })

/** darwinProvider().list() in a bun under the stand-in: its row count and own row, or its error. */
function listUnderStandIn(env: Record<string, string> = {}): { rows?: number; self?: boolean; error?: string } {
  const code = `import { darwinProvider } from ${JSON.stringify(path.join(REPO, 'scripts/leader-switch/mac-proc.ts'))}
try { const r = darwinProvider().list(); console.log(JSON.stringify({ rows: r.length, self: r.some((x) => x.pid === process.pid && x.uid === process.getuid()) })) }
catch (e) { console.log(JSON.stringify({ error: String(e && e.message) })) }`
  const r = spawnSync('sh', [path.join(FAKE, 'sandbox.sh'), K, process.execPath, '-e', code], { encoding: 'utf8', env: { ...process.env, ...env }, timeout: 60_000 })
  return JSON.parse(r.stdout.trim().split('\n').pop() || '{}')
}
const sugidLines = () => fs.readFileSync(path.join(K, 'kernel.log'), 'utf8').split('\n').filter((l) => /Sandbox: bun\(\d+\) deny\(1\) forbidden-exec-sugid$/.test(l)).length

describe('mac-proc under the sandbox stand-in (a setuid ps is refused)', () => {
  // Never a silent skip (tests/helpers/fake-mac-stand-in.ts): a named skip where it is known not to run, else a failure with the reason.
  if (!support.ok) {
    if (standInKnownMissing()) { console.warn(standInSkipTitle(support.why)); it.skip(standInSkipTitle(support.why), () => {}) }
    else it('this computer runs the sandbox stand-in', () => { throw new Error(support.why) })
    return
  }
  it('a refused /bin/ps is an error that names ps, never an empty list', () => {
    const before = sugidLines()
    const r = listUnderStandIn({ WALNUT_PS_PROGRAM: '' })
    // The stand-in refused bun's exec of ps, as the Mac's kernel did for the agent (bun(37205) in run 312589).
    expect(sugidLines()).toBeGreaterThan(before)
    expect(r.rows, `the provider answered ${JSON.stringify(r)}`).toBeUndefined()
    expect(r.error).toMatch(/\/bin\/ps/)
  })
  it('red: a write outside the root is refused under the stand-in, as the Mac\'s profile refuses it (deny file-write* but the root); the root and the stand-in\'s log stay writable', () => {
    const outside = path.join(base, 'outside-the-root')
    const homeFile = path.join(os.homedir(), `.sugid-write-probe-${process.pid}`)
    const script = `echo a > '${R}/run/w' && echo b >> '${K}/kernel.log' && echo in-ok; (echo c > '${outside}') 2>/dev/null || echo out-refused; (echo d > '${homeFile}') 2>/dev/null || echo home-refused`
    // The probe is in the account's home (the stand-in's read-only part under test): removed whatever the outcome.
    try {
      const r = spawnSync('sh', [path.join(FAKE, 'sandbox.sh'), K, '/bin/sh', '-c', script], { encoding: 'utf8', timeout: 60_000 })
      expect(r.stdout.split('\n').filter(Boolean)).toEqual(['in-ok', 'out-refused', 'home-refused'])
      // The driver's transport runs it with no HOME (FakeTransport's env is PATH only): the same, the home by its passwd entry.
      const bare = spawnSync('sh', [path.join(FAKE, 'sandbox.sh'), K, '/bin/sh', '-c', script], { encoding: 'utf8', timeout: 60_000, env: { PATH: guardedPath([], '/usr/local/bin:/usr/bin:/bin') } })
      expect(bare.stdout.split('\n').filter(Boolean), bare.stderr).toEqual(['in-ok', 'out-refused', 'home-refused'])
      expect(fs.existsSync(outside)).toBe(false)
      expect(fs.existsSync(homeFile)).toBe(false)
    } finally {
      fs.rmSync(homeFile, { force: true })
    }
    // The self test says so, with its control, and removed its decoy.
    expect(prepareOut).toMatch(/^selftest: PASS control: a file outside the root can be written outside the sandbox$/m)
    expect(prepareOut).toMatch(/^selftest: PASS a file outside the root cannot be written$/m)
    expect(fs.existsSync(`${R}-decoy-w`)).toBe(false)
  })
  it('the root\'s ps (WALNUT_PS_PROGRAM, the broker\'s client) lists this account\'s processes under the stand-in', () => {
    const before = sugidLines()
    const r = listUnderStandIn({ WALNUT_PS_PROGRAM: path.join(R, 'bin', 'ps') })
    expect(r.error).toBeUndefined()
    expect(r.rows).toBeGreaterThan(1)
    expect(r.self).toBe(true)
    expect(sugidLines()).toBe(before)
  })
})
