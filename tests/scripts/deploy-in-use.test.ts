/**
 * While a person uses Walnut, production restarts at most once per in-use gap
 * (scripts/lib/deploy-in-use.sh). 2026-12-10: 34 restarts on 12-09, one about every 20 minutes,
 * each costing every open window a reconnect and a full reload while the new server warmed up.
 * The runner's waits are walked in tests/scripts/deploy-queue.test.ts; this file reads the
 * reading itself (time tracking on disk), the urgent trailer, the defaults and dev-prod.sh's order.
 */
import { afterEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync, spawnSync } from 'node:child_process'
import { gitChildEnv } from '../../src/lib/git-env.js'

const SCRIPTS = path.join(import.meta.dirname, '..', '..', 'scripts')
const LIB = path.join(SCRIPTS, 'lib', 'deploy-queue.sh')
const roots: string[] = []
afterEach(() => { for (const r of roots.splice(0)) fs.rmSync(r, { recursive: true, force: true }) })

function home(): string {
  const r = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dq-in-use-')))
  roots.push(r)
  fs.mkdirSync(path.join(r, 'time-tracking'))
  return r
}
/** The local date of `ms` in the zone both sides run in (TZ=UTC), as the server names its day files. */
const day = (ms: number) => new Date(ms).toISOString().slice(0, 10)
const line = (r: Record<string, unknown>) => `${JSON.stringify(r)}\n`
function inUse(dataDir: string, env: Record<string, string> = {}): string {
  const out = spawnSync('bash', ['-c', `source "${LIB}"; dq_in_use`], {
    encoding: 'utf8', env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: dataDir, TZ: 'UTC', WALNUT_DEPLOY_DATA_DIR_TEST: dataDir, ...env },
  })
  expect(out.stderr).toBe('')
  return out.stdout.trim()
}

describe('Walnut in use holds restarts apart', () => {
  it('reads a person\'s input of the last 10 minutes from time tracking; an agent\'s turn, an old window or a folded day is nobody\'s', () => {
    const h = home()
    const now = Date.now()
    const file = path.join(h, 'time-tracking', `${day(now)}.jsonl`)
    expect(inUse(h)).toBe('')
    // A folded day alone: its lines sit at midnight with the whole day's total, and are no window.
    fs.writeFileSync(file, line({ date: day(now), ts: `${day(now)}T00:00:00.000Z`, durationMs: 86_400_000, kind: 'session', taskId: 't1' }))
    expect(inUse(h)).toBe('')
    // A window counts at most 5 minutes past its start, whatever its length says.
    fs.writeFileSync(file, line({ date: day(now), ts: new Date(now - 30 * 60_000).toISOString(), durationMs: 30 * 60_000, kind: 'session' }))
    expect(inUse(h)).toBe('')
    // A person 11 minutes ago, an agent's turn just now: nobody in use.
    fs.writeFileSync(file, line({ date: day(now), ts: new Date(now - 11 * 60_000).toISOString(), durationMs: 30_000, kind: 'session', taskId: 't1' })
      + line({ date: day(now), ts: new Date(now - 10_000).toISOString(), durationMs: 5000, kind: 'agent', taskId: 't1' })
      + line({ date: day(now), ts: `${day(now)}T00:00:00.000Z`, durationMs: 99_000_000, kind: 'session', taskId: 't1' }))
    expect(inUse(h)).toBe('')
    // A click 3 minutes ago in the console.
    fs.appendFileSync(file, line({ date: day(now), ts: new Date(now - 3 * 60_000 - 30_000).toISOString(), durationMs: 30_000, kind: 'session', view: 'chat' }))
    expect(inUse(h)).toMatch(/^input in the web console or the Mac app, [23] min ago$/)
    // The phone app, newer still; the newest window names where.
    fs.appendFileSync(file, line({ date: day(now), ts: new Date(now - 60_000).toISOString(), durationMs: 2000, kind: 'triage', source: 'ios' }))
    expect(inUse(h)).toMatch(/^input in the phone app, [01] min ago$/)
    // The idle time is a setting.
    expect(inUse(h, { WALNUT_DEPLOY_IN_USE_IDLE_SECS: '30' })).toBe('')
  })

  it('reads yesterday\'s file too: a window that began before local midnight', () => {
    const h = home()
    const now = Date.now()
    const yday = day(now - 24 * 3600_000)
    fs.writeFileSync(path.join(h, 'time-tracking', `${yday}.jsonl`), line({ date: yday, ts: new Date(now - 2 * 60_000).toISOString(), durationMs: 20_000, kind: 'session' }))
    expect(inUse(h)).toMatch(/^input in the web console or the Mac app, [12] min ago$/)
  })

  it('the test reading stands in for the files: idle, a text, or a file holding one', () => {
    const h = home()
    expect(inUse(h, { WALNUT_DEPLOY_IN_USE_TEST: 'idle' })).toBe('')
    expect(inUse(h, { WALNUT_DEPLOY_IN_USE_TEST: 'someone' })).toBe('someone')
    const f = path.join(h, 'reading')
    fs.writeFileSync(f, 'idle')
    expect(inUse(h, { WALNUT_DEPLOY_IN_USE_TEST: f })).toBe('')
    fs.writeFileSync(f, 'input in the phone app, 0 min ago')
    expect(inUse(h, { WALNUT_DEPLOY_IN_USE_TEST: f })).toBe('input in the phone app, 0 min ago')
  })

  it('an urgent commit is one with a Deploy-Urgent trailer between what production serves and the target', () => {
    const r = home()
    const git = (...a: string[]) => execFileSync('git', a, { cwd: r, env: gitChildEnv(), stdio: 'pipe' }).toString().trim()
    const commit = (...m: string[]) => git('-c', 'user.email=t@example.com', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', ...m.flatMap((x) => ['-m', x]))
    git('init', '-q', '-b', 'main')
    commit('base')
    const base = git('rev-parse', 'HEAD')
    commit('fix(threads): a card')
    const plain = git('rev-parse', 'HEAD')
    commit('fix(store): keep the rows', 'Deploy-Urgent: a data fix')
    const fix = git('rev-parse', 'HEAD')
    commit('fix(threads): another card', 'Refs: nothing urgent')
    const urgent = (from: string, to: string) => spawnSync('bash', ['-c', `source "${LIB}"; dq_urgent "$1" "$2"`, 'x', from, to], {
      encoding: 'utf8', env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: r, SERVE_ROOT: r },
    }).stdout.trim()
    expect(urgent(base, plain)).toBe('')
    expect(urgent(base, 'HEAD')).toBe(`${git('rev-parse', '--short', fix)} a data fix`)
    expect(urgent(fix, 'HEAD')).toBe('')
    expect(urgent('', 'HEAD')).toBe('')
  })

  it('defaults: one restart per hour while in use, each commit waiting 15 minutes to an hour for it, 10 minutes without input is out of use; dev-prod.sh checks again right before its stop (2026-12-11)', () => {
    const src = fs.readFileSync(path.join(SCRIPTS, 'lib', 'deploy-in-use.sh'), 'utf8')
    expect(src).toMatch(/^DQ_USE_GAP="\$\{WALNUT_DEPLOY_IN_USE_GAP_SECS:-3600\}"$/m)
    expect(src).toMatch(/\|\| DQ_USE_GAP=3600$/m)
    expect(src).toMatch(/^DQ_USE_IDLE="\$\{WALNUT_DEPLOY_IN_USE_IDLE_SECS:-600\}"$/m)
    expect(src).toMatch(/\|\| DQ_USE_IDLE=600$/m)
    const out = spawnSync('bash', ['-c', `source "${LIB}"; echo "$DQ_USE_GAP $DQ_USE_IDLE $DQ_GAP $DQ_USE_FLOOR $DQ_USE_MAX"`], {
      encoding: 'utf8', env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: os.tmpdir() },
    })
    const [gap, idle, base, floor, max] = out.stdout.trim().split(' ').map(Number)
    expect([gap, idle, floor, max]).toEqual([3600, 600, 900, 3600])
    expect(gap).toBeGreaterThan(base)
    // Right after the gap's hold and before the server is stopped, never on a forced deploy.
    const dp = fs.readFileSync(path.join(SCRIPTS, 'dev-prod.sh'), 'utf8')
    // The last wait before the stop: after the gap, the moves, the freeze and the wait for a full wake.
    const lastWait = Math.max(...['then dq_hold_gap; fi', 'then dq_hold_moves; fi', 'then dq_hold_freeze; fi', '\nwait_for_full_wake\n'].map((m) => dp.indexOf(m)))
    const useAt = dp.indexOf('declare -F dq_hold_in_use >/dev/null; then dq_hold_in_use; fi')
    const stopAt = dp.indexOf("# ── The checkout's dist is the new build BEFORE the stop")
    expect(dp.indexOf('then dq_hold_gap; fi')).toBeGreaterThan(0)
    expect(useAt).toBeGreaterThan(lastWait)
    expect(stopAt).toBeGreaterThan(useAt)
    expect(dp.match(/dq_hold_in_use; fi/g)).toHaveLength(1)
    expect(dp.slice(lastWait, useAt + 80)).toMatch(/if \[\[ "\$\{WALNUT_DEVPROD_FORCE:-0\}" != "1" \]\] && declare -F dq_hold_in_use/)
  })
})
