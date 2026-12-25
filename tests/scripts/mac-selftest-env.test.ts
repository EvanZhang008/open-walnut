/**
 * The Mac's S5 (scripts/leader-switch/real/mac/prepare.sh) tries the sandbox with the agent's own clean environment, never with the
 * operator's shell's: a host_exec job tells every bun and node to load a file of the account first (BUN_OPTIONS, NODE_OPTIONS: the kill
 * guard), the profile denies that file, and no bun started (run 6aeaf8: three checks failed on it, and "connect to the decoy port is
 * denied" passed on a bun that never ran). Here prepare.sh's own lines run, with a stand-in for sandbox-exec (Linux has none).
 */
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { agentEnvFor } from '../../scripts/leader-switch/mac-dial.js'

const REPO = path.resolve(import.meta.dirname, '../..')
const TEXT = fs.readFileSync(path.join(REPO, 'scripts/leader-switch/real/mac/prepare.sh'), 'utf8')
const SBX = /^SBX\(\) \{[\s\S]*?^\}$/m.exec(TEXT)?.[0] ?? ''
const DECOY_PORT = /^MET=[\s\S]*?ok "connect to the decoy port is denied"[^\n]*$/m.exec(TEXT)?.[0] ?? ''
const bun = spawnSync('sh', ['-c', 'command -v bun'], { encoding: 'utf8' }).stdout.trim()

describe('S5 runs what it tries in the agent\'s environment', () => {
  let R = ''
  beforeAll(() => {
    R = fs.mkdtempSync(path.join(os.tmpdir(), 'wrb-s5-'))
    fs.writeFileSync(path.join(R, 'sandbox-exec'), '#!/bin/sh\nshift 2\nexec "$@"\n', { mode: 0o755 })
  })
  afterAll(() => { fs.rmSync(R, { recursive: true, force: true }) })
  const starts = /^starts\(\) .*$/m.exec(TEXT)?.[0] ?? ''
  const run = (body: string, env: Record<string, string> = {}, program = bun) => {
    const fn = SBX.replace('/usr/bin/sandbox-exec', path.join(R, 'sandbox-exec'))
    const r = spawnSync('sh', ['-c', `ROOT='${R}'; SB=none; BUN='${program}'; fail=0\nok() { echo "PASS $1"; }; no() { echo "FAIL $1"; fail=1; }\n${fn}\n${starts}\n${body}`], { encoding: 'utf8', env: { ...process.env, ...env } })
    return { out: r.stdout.trim(), err: r.stderr }
  }
  const missing = () => path.join(R, 'not-readable.cjs')

  it('a file the shell tells every bun to load first, and the sandbox denies, stops no bun of the self test', () => {
    // The control: the same option in its environment does stop a bun.
    expect(spawnSync(bun, ['-e', 'console.log("ran")'], { encoding: 'utf8', env: { ...process.env, BUN_OPTIONS: `--preload=${missing()}` } }).status).not.toBe(0)
    expect(run('SBX "$BUN" -e \'console.log("ran")\'', { BUN_OPTIONS: `--preload=${missing()}` }).out).toBe('ran')
  })

  it('nothing of the operator\'s shell reaches a sandboxed try, and what does has the agent\'s own value', () => {
    const lines = run('SBX /usr/bin/env', { BUN_OPTIONS: '--smol', NODE_OPTIONS: '--no-warnings', BASH_ENV: '/x', WALNUT_TASK_DIR: '/x', SOME_NEW_VARIABLE: 'x' }).out.split('\n').map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)] as const)
    const got = Object.fromEntries(lines.filter(([n]) => !['PWD', 'SHLVL', '_', 'OLDPWD'].includes(n)))
    expect(Object.keys(got).length).toBeGreaterThan(5)
    expect(agentEnvFor(R, true)).toMatchObject(got)
  })

  it('every sandboxed try goes through that one function', () => {
    const others = TEXT.split('\n').filter((l) => !/^\s*#/.test(l) && l.includes('sandbox-exec'))
    expect(others).toEqual(['    /usr/bin/sandbox-exec -f "$SB" "$@"'])
  })

  it('the decoy port is denied only when the try ran, was refused, and its listener still answers after it', () => {
    const verdict = (program: string, answers: boolean) => run(`PORT=1\nanswers() { ${answers}; }\n${DECOY_PORT}`, {}, program).out.split('\n').at(-1)
    expect(verdict(bun, true)).toBe('PASS connect to the decoy port is denied')
    expect(verdict('/bin/false', true)).toBe('FAIL connect to the decoy port is denied')
    expect(verdict(bun, false)).toBe('FAIL connect to the decoy port is denied')
  })

  it('a sandbox that does not start passes no denial', () => {
    const denials = TEXT.split('\n').filter((l) => /^if .*\bok "[^"]* is denied/.test(l) && !l.includes('$MET') && !l.includes('${MET'))
    expect(denials).toHaveLength(3)
    const stub = path.join(R, 'sandbox-exec')
    const good = fs.readFileSync(stub, 'utf8')
    fs.writeFileSync(stub, '#!/bin/sh\nexit 71\n')
    try { expect(run(denials.join('\n')).out.split('\n').map((l) => l.slice(0, 4))).toEqual(['FAIL', 'FAIL', 'FAIL']) } finally { fs.writeFileSync(stub, good) }
  })
})

describe('the load check opens a database file, as B does', () => {
  it('writes, reads beside the writer and after reopening, says so, and leaves no file', () => {
    const t = fs.mkdtempSync(path.join(os.tmpdir(), 'wrb-lc-'))
    try {
      const r = spawnSync(bun, [path.join(REPO, 'scripts/leader-switch/mac-load-check.ts')], { encoding: 'utf8', cwd: REPO, env: { ...process.env, TMPDIR: t } })
      expect(r.stdout.split('\n')).toContain('sqlite file: ok')
      expect(fs.readdirSync(t).filter((f) => f.startsWith('sqlite-check-'))).toEqual([])
      // A temp folder no file can be made in: a failure, never the line.
      const bad = spawnSync(bun, [path.join(REPO, 'scripts/leader-switch/mac-load-check.ts')], { encoding: 'utf8', cwd: REPO, env: { ...process.env, TMPDIR: path.join(t, 'none') } })
      expect(bad.status).not.toBe(0)
      expect(bad.stdout).not.toContain('sqlite file: ok')
    } finally { fs.rmSync(t, { recursive: true, force: true }) }
  }, 60_000)
})
