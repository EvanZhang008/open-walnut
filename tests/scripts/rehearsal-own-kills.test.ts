/**
 * The rehearsal's programs and a session's kill guard (docs/reference/agent-guards.md). A rehearsal's servers start detached with a
 * clean env, so the guard takes them for no session's own and refuses to signal them unless the program that stops them says it checks
 * each one itself (own-kills.ts). 2026-12-23: the driver did not, and waited for good on a server it could not stop.
 */
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { killGuardNodePreload, killGuardScript, KILL_GUARD_SCRIPT, KILL_OWN_CHECK_ENV } from '../../src/providers/kill-guard-core.js'

const REPO = path.resolve(__dirname, '../..')
const DIR = path.join(REPO, 'scripts/leader-switch')
const read = (f: string) => fs.readFileSync(f, 'utf8')

const signals = (f: string) => /\bprocess\.kill\((?![^)\n]*,\s*0\))|\bstopPid\(/.test(read(f))

/** The programs that stop a process, themselves or through what they import. */
const STOPS = ['scripts/leader-switch-rehearsal.ts', 'scripts/leader-switch/machine-agent.ts', 'scripts/leader-switch/real/mac/cleanup.ts']
/** The programs that stop none, and the servers under test, which stop what a Walnut server stops itself. */
const STOPS_NONE = [
  'scripts/leader-switch/machine-server.ts', 'scripts/leader-switch/rehearsal-server.ts', 'scripts/leader-switch/measure-home-scale.ts',
  ...['gate-facts', 'home-processes-check', 'judge-evidence', 'make-mac-stage', 'pref-probe', 'ps-broker', 'ps-client', 'step-report'].map((n) => `scripts/leader-switch/real/mac/${n}.ts`),
]

describe('every program of the rehearsal that stops a process says it checks it', () => {
  const entries = [path.join(REPO, 'scripts/leader-switch-rehearsal.ts'), ...fs.readdirSync(DIR, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.ts')).map((f) => path.join(DIR, f))]
    .filter((f) => /import\.meta\.main|process\.argv/.test(read(f)))
    .map((f) => path.relative(REPO, f))

  it('each program is in one of the two lists above (a new one is added to the one it belongs to)', () => {
    expect(entries.sort()).toEqual([...STOPS, ...STOPS_NONE].sort())
  })
  it.each(STOPS)('%s declares it', (f) => {
    expect(read(path.join(REPO, f))).toMatch(/^\s*declareOwnKills\(\)$/m)
  })
  it.each(STOPS_NONE)('%s sends no signal', (f) => {
    expect(signals(path.join(REPO, f))).toBe(false)
  })
})

describe.skipIf(process.platform !== 'linux')('a server no session started, stopped under the real guard', () => {
  let root: string
  beforeAll(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'own-kills-'))
    fs.writeFileSync(path.join(root, KILL_GUARD_SCRIPT), killGuardScript())
    fs.writeFileSync(path.join(root, 'node.cjs'), killGuardNodePreload(root))
  })
  afterAll(() => { fs.rmSync(root, { recursive: true, force: true }) })

  /** A program under the guard that starts a detached process with a clean env and stops it with stopPid. */
  const run = (declare: boolean) => {
    const file = path.join(root, `stop-${declare}.ts`)
    fs.writeFileSync(file, `
import { spawnSync } from 'node:child_process'
import { stopPid, alive } from ${JSON.stringify(path.join(REPO, 'src/core/trial-start/process.ts'))}
import { declareOwnKills } from ${JSON.stringify(path.join(DIR, 'own-kills.ts'))}
const pid = Number(spawnSync('setsid', ['sh', '-c', 'sleep 60 >/dev/null 2>&1 & echo $!'], { env: { PATH: process.env.PATH }, encoding: 'utf8' }).stdout)
if (${declare}) declareOwnKills()
const r = await stopPid(pid, 5_000).then(() => 'stopped', (e) => String(e.message))
console.log(JSON.stringify({ r, left: alive(pid) }))
if (alive(pid)) (process.kill as unknown as { walnutGuard: typeof process.kill }).walnutGuard.call(process, pid, 'SIGKILL')
`)
    const env: Record<string, string | undefined> = { ...process.env, HOME: root, WALNUT_TASK_DIR: path.join(root, 'task'), NODE_OPTIONS: '', BUN_OPTIONS: `--preload=${path.join(root, 'node.cjs')}` }
    delete env[KILL_OWN_CHECK_ENV]
    const p = spawnSync('bun', [file], { env: env as NodeJS.ProcessEnv, encoding: 'utf8', timeout: 30_000 })
    return JSON.parse(p.stdout.trim().split('\n').at(-1) || JSON.stringify({ error: p.stderr })) as { r: string; left: boolean }
  }

  it('is refused at once when the program does not say so', () => {
    const r = run(false)
    expect(r.r).toMatch(/could not be stopped \(SIGTERM\): kill EPERM: Walnut refused this kill/)
    expect(r.left).toBe(true)
  })
  it('is stopped once the program declares its own check', () => {
    expect(run(true)).toEqual({ r: 'stopped', left: false })
  })
})
