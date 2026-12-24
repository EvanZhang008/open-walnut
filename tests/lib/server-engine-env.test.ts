/**
 * The engine settings a Walnut server starts with (src/lib/server-engine-env.ts): the engine of this
 * repo's own runtime accepts each one, a program that cannot say gets none (an engine refuses to
 * start on a name it does not know), and nothing the server starts inherits them.
 */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { InstallInfo } from '../../src/core/self-update/install-kind.js'
import { reexecSelf } from '../../src/core/self-update/startup-relaunch.js'
import { askEngineEnv, engineEnvLines, SERVER_ENGINE_ENV, takeServerEngineEnv } from '../../src/lib/server-engine-env.js'

const REPO = path.join(import.meta.dirname, '..', '..')
const LINES = Object.entries(SERVER_ENGINE_ENV).map(([k, v]) => `${k}=${v}`)
let dir: string
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'engine-env-')) })
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }) })

const program = (name: string, body: string) => {
  const file = path.join(dir, name)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, `#!/bin/sh\n${body}\n`, { mode: 0o755 })
  return file
}
const env = { PATH: process.env.PATH }

describe('server engine settings', () => {
  it('this repo\'s runtime starts with every setting', () => {
    const out = execFileSync(process.execPath, ['-e', 'console.log("up")'], { encoding: 'utf8', env: { ...env, ...SERVER_ENGINE_ENV }, stdio: ['ignore', 'pipe', 'pipe'] })
    expect(out).toContain('up')
  })

  it('an unknown setting stops the runtime, which is why the program is asked first', () => {
    expect(() => execFileSync(process.execPath, ['-e', '0'], { env: { ...env, BUN_JSC_walnutNoSuchOption: '1' }, stdio: 'ignore' })).toThrow()
  })

  it('a file prints its settings only when it starts with them', async () => {
    expect(await engineEnvLines(program('ok', 'echo 1.0'), env)).toEqual(LINES)
    expect(await engineEnvLines(program('refuses', `[ -z "$${Object.keys(SERVER_ENGINE_ENV)[0]}" ] || exit 1; echo 1.0`), env)).toEqual([])
  })

  it('a version without the command, or one that prints other words, gets none', async () => {
    expect(await askEngineEnv(program('old', 'echo "unknown command" >&2; exit 1'), [], env)).toEqual({})
    expect(await askEngineEnv(program('talks', 'echo "Usage: walnut"; echo "PATH=/evil"'), [], env)).toEqual({})
    expect(await askEngineEnv(program('new', `[ "$2" = __engine-env ] && echo ${LINES[0]}`), ['first'], env)).toEqual(SERVER_ENGINE_ENV)
  })

  it('the server drops them, and a child then sees none', () => {
    const own: Record<string, string | undefined> = { ...SERVER_ENGINE_ENV, LANG: 'C' }
    takeServerEngineEnv(own)
    expect(own).toEqual({ LANG: 'C' })
    const web = fs.readFileSync(path.join(REPO, 'src/commands/web.ts'), 'utf8')
    const body = web.slice(web.indexOf('export async function runWeb('))
    for (const starts of ['runTrialChild', 'runEphemeralChild', 'runHostReplica(', 'runStartupUpdate(readConfigAuto']) {
      expect(body.indexOf('takeServerEngineEnv()')).toBeLessThan(body.indexOf(starts))
    }
  })

  it('no code starts a child with Bun.spawn\'s own copy of the environment, which keeps what was deleted', () => {
    // Each of these hands its child an env (its caller's option, or the one it builds).
    const giveEnv = ['src/core/plugins/placed-code-guard.ts', 'src/providers/daemon-child-spawn.ts', 'src/providers/daemon-standalone.ts', 'src/lib/pty.ts']
    const hits = execFileSync('git', ['grep', '-nE', String.raw`(Bun\.|bunGlobal.*\.)spawn(Sync)?\b`, '--', 'src'], { cwd: REPO, encoding: 'utf8' })
      .split('\n').filter((l) => l && !/^[^:]+:\d+:\s*(\*|\/\/|\/\*)/.test(l) && !giveEnv.some((f) => l.startsWith(`${f}:`)))
    expect(hits).toEqual([])
  })

  it('a relaunch starts its server with what that version asked for, whatever this one had', async () => {
    const seen = path.join(dir, 'seen')
    const key = Object.keys(SERVER_ENGINE_ENV)[0]!
    const file = program('relaunch', `if [ "$1" = __engine-env ]; then echo ${LINES[0]}; else echo "$${key}" >> '${seen}'; fi`)
    const install = { relaunch: [file] } as unknown as InstallInfo
    const argv = process.argv
    process.argv = argv.slice(0, 2)
    try {
      await reexecSelf(env, install, { askEngine: askEngineEnv })
      await reexecSelf({ ...env, [key]: '9' }, install, { askEngine: askEngineEnv })
      await reexecSelf(env, install, { askEngine: async () => { throw new Error('no answer') } })
    } finally { process.argv = argv }
    expect(fs.readFileSync(seen, 'utf8').split('\n').slice(0, -1)).toEqual([SERVER_ENGINE_ENV[key], SERVER_ENGINE_ENV[key], ''])
  })

  it('a stop signal while the version is asked starts nothing', async () => {
    const seen = path.join(dir, 'started')
    const install = { relaunch: [program('stopped', `: > '${seen}'`)] } as unknown as InstallInfo
    const r = await reexecSelf(env, install, { askEngine: async () => { process.emit('SIGTERM', 'SIGTERM'); return {} } })
    expect(r).toMatchObject({ exitCode: 143, stopped: true, served: false })
    expect(fs.existsSync(seen)).toBe(false)
  })

  it.each([
    ['a build that names its settings', `[ "$1" = __engine-env ] && printf '%s\\n' ${LINES.join(' ')}`, LINES],
    ['an older build', 'echo "unknown command" >&2; exit 1', []],
  ])('dev-prod.sh starts %s with them and no others', (_name, body, want) => {
    const file = program('stage dir/dist-bin/walnut-x', body)
    const script = fs.readFileSync(path.join(REPO, 'scripts/dev-prod.sh'), 'utf8')
    const fn = (name: string) => new RegExp(`^${name}\\(\\) \\{\\n[\\s\\S]*?\\n\\}`, 'm').exec(script)![0]
    const out = execFileSync('/bin/bash', ['-c', `set -euo pipefail\nREHEARSAL=0\n${fn('ask_engine_env')}\n${fn('set_server_argv')}\nask_engine_env '${file}'\nset_server_argv '${file}'\nprintf '%s\\n' "\${server_argv[@]}"\nset_server_argv /other/dist-bin/walnut-x\nprintf '%s\\n' "\${server_argv[@]}"`], { encoding: 'utf8' })
    expect(out.trimEnd().split('\n')).toEqual([`WALNUT_RUNTIME_DIR=${dir}/stage dir/runtime`, ...want, file,
      // Another file (a rollback) is never asked, and starts without them.
      'WALNUT_RUNTIME_DIR=/other/runtime', '/other/dist-bin/walnut-x'])
    expect(script).toMatch(/^ask_engine_env "\$SERVER_FILE"\nif \[\[ "\$\{WALNUT_DEVPROD_SKIP_SMOKE/m)
  })
})
