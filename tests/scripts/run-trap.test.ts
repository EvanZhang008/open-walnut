/** The trap in every process of a rehearsal's machine B, run for real under bun, and the verdict on its file. */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { trapEnv, trapFile, trapVerdict } from '../../scripts/leader-switch/run-trap.js'
import { REHEARSAL_KEPT_ENV, rehearsalChildEnv, rehearsalOutside } from '../../src/utils/rehearsal-offline.js'
import { agentEnvFor, B_MAC_ENV } from '../../scripts/leader-switch/mac-dial.js'

const REPO = path.resolve(import.meta.dirname, '../..')
let R = ''
let home = ''
/** Runs `code` as one of B's bun processes: the trap loads from <root>/code, a link to this checkout. */
function asB(code: string, extra: Record<string, string> = {}): string {
  const file = path.join(R, 'run', 'probe.cjs')
  fs.writeFileSync(file, code)
  fs.rmSync(trapFile(R), { force: true })
  execFileSync('bun', [file], { env: { ...process.env, ...trapEnv(R, home), ...extra }, stdio: 'pipe' })
  return fs.readFileSync(trapFile(R), 'utf8')
}
beforeAll(() => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'run-trap-'))
  R = path.join(d, 'root'); home = path.join(d, 'account')
  fs.mkdirSync(path.join(R, 'run'), { recursive: true })
  fs.mkdirSync(path.join(home, '.open-walnut'), { recursive: true })
  fs.symlinkSync(REPO, path.join(R, 'code'))
})
afterAll(() => { fs.rmSync(path.dirname(R), { recursive: true, force: true }) })

describe('the trap of a rehearsal\'s machine B', () => {
  it('red: records a read of the account\'s data folder, a denied program and an outward connection, each with its line of code', () => {
    const text = asB(`const fs = require('node:fs'), cp = require('node:child_process')
      try { fs.readdirSync(${JSON.stringify(path.join(home, '.open-walnut'))}) } catch {}
      cp.spawnSync('/usr/bin/security', ['help'])
      fetch('https://walnut-rehearsal.invalid/x').catch(() => {}).finally(() => process.exit(0))`)
    const v = trapVerdict(text)
    expect(v.ok).toBe(false)
    for (const x of [/read \S+\/account\/\.open-walnut/, /run \/usr\/bin\/security/, /connect https:\/\/walnut-rehearsal\.invalid/]) expect(v.detail).toMatch(x)
    expect(v.detail).toContain('probe.cjs')
  })
  it('red: each common way to a refused folder, to a write outside the root and to a refused program is recorded, in a thread too (review: 13 of them were not)', () => {
    const d = JSON.stringify(path.join(home, '.open-walnut'))
    const out = JSON.stringify(path.join(path.dirname(R), 'elsewhere'))
    const cases: [string, RegExp][] = [
      [`fs.existsSync(${d})`, /look /], [`try { fs.statSync(${d}) } catch {}`, /look /], [`fs.lstatSync(${d})`, /look /], [`fs.realpathSync(${d})`, /look /], [`fs.realpathSync.native(${d})`, /look /],
      [`await fs.promises.stat(${d})`, /look /], [`await fs.promises.realpath(${d})`, /look /], [`await Bun.file(${d} + '/x').exists()`, /look /],
      [`fs.writeFileSync(${out}, 'x')`, /write /], [`fs.appendFileSync(${out}, 'x')`, /write /], [`fs.mkdirSync(${out} + '-d', { recursive: true })`, /write /], [`await Bun.write(${out}, 'x')`, /write /], [`fs.closeSync(fs.openSync(${out}, 'a'))`, /write /],
      [`cp.spawnSync('/bin/sh', ['-c', 'true; sudo -n true'])`, /run sh -c/], [`cp.spawnSync('/bin/sh', ['-c', 'echo sudo'])`, /^$/],
      [`await new Promise((ok) => { const w = new (require('node:worker_threads').Worker)("require('node:fs').readdirSync(" + ${JSON.stringify(d)} + "); require('node:child_process').spawnSync('/usr/bin/sudo', ['--version'])", { eval: true }); w.on('exit', ok); w.on('error', ok) })`, /(read .*run|run .*read) /],
      [`await new Promise((ok) => { const w = new Worker(URL.createObjectURL(new Blob(["require('node:child_process').spawnSync('/usr/bin/sudo', ['--version']); postMessage(1)"], { type: 'application/javascript' }))); w.onmessage = () => { w.terminate(); ok() } })`, /run \/usr\/bin\/sudo/],
    ]
    const missed = cases.filter(([code, want]) => {
      const v = trapVerdict(asB(`const fs = require('node:fs'), cp = require('node:child_process'); (async () => { ${code} })()`))
      return want.source === '^$' ? !v.ok : v.ok || !want.test(v.detail)
    })
    expect(missed.map(([c]) => c)).toEqual([])
  })
  it('a process that stays in its root passes, and a file nobody wrote does not', () => {
    expect(trapVerdict(asB(`require('node:fs').readdirSync(${JSON.stringify(R)})`)).ok).toBe(true)
    expect(trapVerdict(null).ok).toBe(false)
    expect(trapVerdict('').ok).toBe(false)
  })
  it('red: a child started with an environment made afresh fails, for nothing under it is watched; ps and lsof of the root pass', () => {
    const child = (cmd: string) => trapVerdict(asB(`require('node:child_process').spawnSync(${JSON.stringify(cmd)}, ['x'], { env: { HOME: '/x' } })`))
    expect(child('/bin/true').ok).toBe(false)
    expect(child(`${R}/psbin/ps`).ok).toBe(true)
  })
})

describe('a child of B whose environment is made afresh keeps the rehearsal', () => {
  it('red: every name of B\'s Mac shape is kept, and nothing outside a rehearsal', () => {
    expect([...B_MAC_ENV].filter((k) => !(REHEARSAL_KEPT_ENV as readonly string[]).includes(k))).toEqual([])
    const b = agentEnvFor('/private/tmp/wrb-1', true, true, '/Users/x')
    const kept = rehearsalChildEnv(b)
    for (const k of B_MAC_ENV) expect(kept[k], k).toBe(b[k])
    expect(rehearsalChildEnv({ BUN_OPTIONS: '--smol', WALNUT_PS_PROGRAM: '/x' })).toEqual({})
  })
  it('red: a path of the run\'s root is resolved on disk (a link there to a production data dir is still refused), the account\'s is not looked at', () => {
    const env = rehearsalChildEnv(agentEnvFor('/private/tmp/wrb-1', true, true, '/Users/x'))
    expect(rehearsalOutside('/private/tmp/wrb-1/machine/data', env)).toBe(false)
    expect(rehearsalOutside('/tmp/wrb-1/machine/data', env)).toBe(false)
    for (const p of ['/Users/x/.open-walnut', '/tmp/open-walnut', '/private/tmp/wrb-12']) expect(rehearsalOutside(p, env), p).toBe(true)
    expect(rehearsalOutside('/Users/x/.open-walnut', {})).toBe(false)
  })
  it('red: the daemon gives them to its host server and to the runs it starts', () => {
    const t = fs.readFileSync(path.join(REPO, 'src/providers/daemon-standalone.ts'), 'utf8')
    expect(t.match(/\.\.\.rehearsalChildEnv\(daemonEnv\)/g)).toHaveLength(2)
  })
})
