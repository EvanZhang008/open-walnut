/**
 * The rehearsal's own processes on the Mac (the agent, and S5's load check of the server module) never look at the production's
 * runtime dir /tmp/open-walnut. Run 312589 (2026-12-06): with no WALNUT_DAEMON_DIR in their environment, the module-level choice of
 * the daemon and log dirs (src/lib/daemon-dir.ts chooseLocalDaemonDir, chooseLocalLogDir) stats /tmp/open-walnut and reads its
 * daemon.pid, which the Mac's sandbox denied five times (bun, file-read-metadata /private/tmp/open-walnut), and which on clouddev
 * reads the production daemon's own pid file. Their environment names a dir of the run's root, so the choice is made with no look.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { agentEnvFor } from '../../scripts/leader-switch/mac-dial.js'

const REPO = path.resolve(import.meta.dirname, '../..')

/** A preload that reports every synchronous fs call on a path under /tmp/open-walnut (the production's runtime dir). */
const SPY = `import fs from 'node:fs'
for (const n of ['lstatSync', 'statSync', 'existsSync', 'accessSync', 'readdirSync', 'readFileSync', 'realpathSync', 'mkdirSync', 'openSync', 'writeFileSync', 'appendFileSync']) {
  const o = fs[n]
  fs[n] = function (p, ...a) { if (typeof p === 'string' && /^\\/(private\\/)?tmp\\/open-walnut(\\/|$)/.test(p)) process.stderr.write('PRODUCTION-DIR ' + n + ' ' + p + '\\n'); return o.call(this, p, ...a) }
}
`

describe('the run\'s own environment keeps its processes off the production\'s runtime dir', () => {
  it('names a WALNUT_DAEMON_DIR under the run\'s root, for a Mac and for the fake', () => {
    for (const mac of [true, false]) {
      const env = agentEnvFor('/private/tmp/wrb-ab12cd', mac)
      expect(env.WALNUT_DAEMON_DIR?.startsWith('/private/tmp/wrb-ab12cd/')).toBe(true)
    }
  })

  it('S5\'s load check names the same dir (prepare.sh)', () => {
    const prep = fs.readFileSync(path.join(REPO, 'scripts/leader-switch/real/mac/prepare.sh'), 'utf8')
    const line = prep.split('\n').find((l) => l.includes('XDG_CACHE_HOME="$ROOT/machine/.cache"') && l.includes('WALNUT_REHEARSAL_ROOT="$ROOT"'))
    expect(line, 'the load check\'s env -i line').toBeTruthy()
    const dir = agentEnvFor('$ROOT', true).WALNUT_DAEMON_DIR!
    expect(line).toContain(`WALNUT_DAEMON_DIR="${dir}"`)
  })

  it('loading the server module with that environment looks at nothing under /tmp/open-walnut (red without it)', () => {
    const R = fs.mkdtempSync(path.join(os.tmpdir(), 'wrb-env-'))
    try {
      for (const d of ['machine', 'tmp', 'bin', 'run']) fs.mkdirSync(path.join(R, d), { recursive: true })
      fs.writeFileSync(path.join(R, 'spy.mjs'), SPY)
      const load = (env: Record<string, string>) => spawnSync(process.execPath, ['--preload', path.join(R, 'spy.mjs'), '-e', "await import('./scripts/leader-switch/mac-load-check.ts')"], { cwd: REPO, env, encoding: 'utf8', timeout: 120_000 })
      // Code given with -e in a git checkout names its data folder (src/lib/unnamed-home.ts): the run's own, the one its HOME gives.
      const run = agentEnvFor(R, false)
      const env = { ...run, PATH: process.env.PATH ?? '', OPEN_WALNUT_HOME: path.join(run.HOME!, '.open-walnut') }
      const with_ = load(env)
      expect(with_.status, with_.stderr.slice(-1500)).toBe(0)
      expect(with_.stderr.split('\n').filter((l) => l.startsWith('PRODUCTION-DIR '))).toEqual([])
      // The control: the same load with no WALNUT_DAEMON_DIR does look there (what the Mac's sandbox denied in run 312589).
      const { WALNUT_DAEMON_DIR: _d, ...bare } = env
      const without = load(bare)
      expect(without.stderr).toMatch(/^PRODUCTION-DIR lstatSync \/tmp\/open-walnut$/m)
    } finally {
      fs.rmSync(R, { recursive: true, force: true })
    }
  }, 240_000)
})
