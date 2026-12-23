/**
 * One cap over every wait between a ready build and production's stop (scripts/lib/deploy-queue.sh
 * dq_stop_clock, dq_stop_left). 2026-12-23: a pause in the input (18 min), the Mac's load (15 min) and a
 * dictation (up to 30 min) each waited within a bound of its own, one after another.
 */
import { describe, it, expect } from 'vitest'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const ROOT = path.resolve(import.meta.dirname, '../..')

function run(body: string): { out: string; secs: number } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stop-cap-'))
  try {
    fs.mkdirSync(path.join(dir, 'moves'))
    fs.writeFileSync(path.join(dir, 'moves', 'm'), `${process.pid} ${Math.floor(Date.now() / 1000)} take-1 tok a dictation\n`)
    const t0 = Date.now()
    const out = execFileSync('bash', ['-c', `SERVE_ROOT=${ROOT} JS_RUN=true DQ_SCRIPT=x; . scripts/lib/deploy-queue.sh; set -euo pipefail; exec 2>&1; ${body}`], {
      cwd: ROOT, encoding: 'utf8', timeout: 30_000,
      env: {
        PATH: process.env.PATH, HOME: dir, TMPDIR: dir, WALNUT_DEPLOY_QUEUE_DIR: path.join(dir, 'q'), WALNUT_DEPLOY_MOVES_DIR_TEST: path.join(dir, 'moves'),
        WALNUT_DEPLOY_STOP_MAX_SECS: '4', WALNUT_DEPLOY_STOP_BUSY_SECS: '900', WALNUT_DEPLOY_IN_USE_TEST: '0 web', WALNUT_DEPLOY_LOAD_TEST: '9999',
        WALNUT_DEPLOY_QUIET_POLL_SECS: '1', WALNUT_DEPLOY_STOP_BUSY_POLL_SECS: '1', WALNUT_DEPLOY_MOVE_POLL_SECS: '1',
      },
    })
    return { out, secs: (Date.now() - t0) / 1000 }
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
}

describe('one cap over every wait before the stop', () => {
  it('someone typing, a busy Mac and a dictation that never end: all of them together wait no longer than the cap', () => {
    const { out, secs } = run('dq_stop_clock; dq_wait_quiet; dq_hold_busy; dq_hold_moves; dq_quiet_recheck; dq_hold_moves; echo STOPS')
    expect(out).toContain('STOPS')
    expect(secs).toBeLessThan(12)   // 4 s of cap; each wait alone may last 180, 900 and 1800 s
    expect(out).toContain('it goes now')
    expect(out).toContain('the move runs again after the restart')
  })

  it('a wait keeps its own bound when that is shorter, or when no clock runs (the runner, an older caller)', () => {
    expect(run('DQ_STOP_BY=$(( $(date +%s) + 100 )); dq_stop_left 7').out).toBe('7')
    expect(run('dq_stop_left 1800').out).toBe('1800')
    expect(run('DQ_STOP_BY=1; dq_stop_left 1800').out).toBe('0')
  })

  it('dev-prod.sh starts the clock after the gap and before the first wait, and every wait of the library reads it', () => {
    const dev = fs.readFileSync(path.join(ROOT, 'scripts/dev-prod.sh'), 'utf8')
    const at = (s: string) => { const i = dev.indexOf(s); expect(i, s).toBeGreaterThan(0); return i }
    expect(at('then dq_hold_gap; fi')).toBeLessThan(at('then dq_stop_clock; fi'))
    expect(at('then dq_stop_clock; fi')).toBeLessThan(at('then dq_hold_moves; fi'))
    const lib = ['deploy-queue.sh', 'deploy-in-use.sh'].map((f) => fs.readFileSync(path.join(ROOT, 'scripts/lib', f), 'utf8')).join('\n')
    // Not under the cap, each for its reason: the gap (it ends before the clock starts), a freeze (a person
    // set it) and the in-use defer (it never waits, it exits). A new hold before the stop joins one side.
    const free = new Set(['dq_hold_gap', 'dq_hold_freeze', 'dq_hold_in_use', 'dq_hold_set', 'dq_hold_clear', 'dq_hold_note'])
    const holds = [...lib.matchAll(/^(dq_hold_\w+|dq_wait_\w+)\(\) \{([\s\S]*?)^\}/gm)].filter((m) => !free.has(m[1]) && m[1] !== 'dq_wait_quiet_for')
    expect(holds.map((m) => m[1]).sort()).toEqual(expect.arrayContaining(['dq_hold_busy', 'dq_hold_moves', 'dq_wait_quiet']))
    for (const [, name, body] of holds) expect(body, name).toContain('dq_stop_left')
  })
})
