/**
 * A busy Mac holds a deploy's stop of production, not only its build (2026-12-18 17:00Z to 12-19
 * 07:36Z: 9 of 21 server starts logged "machine heavily overloaded at server start", at a load of
 * 34 to 112 on 14 cores; after the one at 19:33:11Z, load 86, 110 of the user's 143 keys in Chrome
 * took over 50 ms for four minutes). The queue's busy wait ends when the build starts, and the
 * restart came minutes later at whatever load the Mac then had. scripts/dev-prod.sh calls
 * dq_hold_busy (scripts/lib/deploy-queue.sh) right before the stop: it waits while the load is over
 * the busy line, at most WALNUT_DEPLOY_STOP_BUSY_SECS, and goes once it eases. A Deploy-Urgent
 * commit and a forced deploy do not wait. The waiting runs in the Mac's own bash 3.2 where there is one.
 */
import { afterAll, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'

const REPO = path.join(import.meta.dirname, '..', '..')
const LIB = path.join(REPO, 'scripts', 'lib', 'deploy-queue.sh')
const script = fs.readFileSync(path.join(REPO, 'scripts', 'dev-prod.sh'), 'utf-8')
const BASH = fs.existsSync('/bin/bash') ? '/bin/bash' : 'bash'
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-devprod-busy-hold-'))
afterAll(() => { if (root.includes('walnut-devprod-busy-hold-')) fs.rmSync(root, { recursive: true, force: true }) })

let n = 0
/** A load file the hold reads each time it looks (WALNUT_DEPLOY_LOAD_TEST as a path). */
function loadFile(load: string): string {
  const f = path.join(root, `load-${++n}`)
  fs.writeFileSync(f, load)
  return f
}
/** `cmd` in bash with the queue library sourced, as dev-prod.sh sources it (set -euo pipefail). */
function bash(cmd: string, env: Record<string, string>): Promise<{ code: number; out: string; ms: number }> {
  const t0 = Date.now()
  const q = path.join(root, `q${++n}`)
  fs.mkdirSync(q, { recursive: true })
  return new Promise((resolve) => {
    const p = spawn(BASH, ['-c', `set -euo pipefail\n. "${LIB}"\n${cmd}`], {
      env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: root, WALNUT_DEPLOY_QUEUE_DIR: q, WALNUT_DEPLOY_STOP_BUSY_POLL_SECS: '1', ...env },
    })
    let out = ''
    p.stdout.on('data', (d) => { out += d })
    p.stderr.on('data', (d) => { out += d })
    p.on('close', (code) => resolve({ code: code ?? -1, out, ms: Date.now() - t0 }))
  })
}

describe('dev-prod.sh holds the stop while the Mac is busy', () => {
  it('a busy Mac holds the stop until its load eases (2026-12-18 19:33Z: load 86 on 14 cores)', async () => {
    const f = loadFile('9999')
    // A hold of ten minutes, longer than the test may run: only the load easing lets the stop go.
    const held = bash('dq_hold_busy; echo "STOPS held=$DQ_BUSY_HELD"', { WALNUT_DEPLOY_LOAD_TEST: f, WALNUT_DEPLOY_STOP_BUSY_SECS: '600' })
    setTimeout(() => fs.writeFileSync(f, '0'), 2_500)
    const r = await held
    expect(r.code, r.out).toBe(0)
    expect(r.ms).toBeGreaterThanOrEqual(2_400)
    expect(r.out).toMatch(/the Mac is busy \(load 9999, over 3 per CPU\): stopping production waits for it to ease, until .* at the latest/)
    expect(r.out).toMatch(/the Mac's load eased: the deploy goes on\nSTOPS held=1\n$/)
  }, 60_000)

  it('the hold is bounded, counted from when the stop began to wait', async () => {
    const r = await bash('dq_hold_busy; echo STOPS', { WALNUT_DEPLOY_LOAD_TEST: '9999', WALNUT_DEPLOY_STOP_BUSY_SECS: '3' })
    expect(r.code, r.out).toBe(0)
    expect(r.ms).toBeGreaterThanOrEqual((3 - 1) * 1_000) // date +%s counts whole seconds
    expect(r.out).toMatch(/the Mac is still busy \(load 9999\) at the end of its 3s hold: the deploy goes on\nSTOPS\n$/)
    // It never sleeps past its bound: with a poll of ten minutes, a sleep of the whole poll outlasts the test.
    const long = await bash('dq_hold_busy; echo STOPS', { WALNUT_DEPLOY_LOAD_TEST: '9999', WALNUT_DEPLOY_STOP_BUSY_SECS: '2', WALNUT_DEPLOY_STOP_BUSY_POLL_SECS: '600' })
    expect(long.out).toMatch(/at the end of its 2s hold: the deploy goes on\nSTOPS\n$/)
  }, 60_000)

  it('a calm Mac, a Deploy-Urgent commit or a hold set to 0 waits for nothing and says nothing', async () => {
    for (const env of [
      { WALNUT_DEPLOY_LOAD_TEST: '0' },
      { WALNUT_DEPLOY_LOAD_TEST: '9999', WALNUT_DEPLOY_URGENT: 'abc123 security fix' },
      { WALNUT_DEPLOY_LOAD_TEST: '9999', WALNUT_DEPLOY_STOP_BUSY_SECS: '0' },
    ]) {
      // No hold line: a hold says so first, and its 900 s would outlast the test.
      const r = await bash('dq_hold_busy; echo "STOPS held=$DQ_BUSY_HELD"', env)
      expect(r.out, JSON.stringify(env)).toBe('STOPS held=0\n')
    }
  })

  it('dev-prod.sh holds for a busy Mac after every other long wait (the pause in the input last), before the urgency is dropped, never forced', () => {
    const at = script.indexOf('if [[ "${WALNUT_DEVPROD_FORCE:-0}" != "1" ]]; then\n  dq_hold_busy\n')
    expect(at).toBeGreaterThan(-1)
    expect(script.match(/^\s*dq_hold_busy$/gm)).toHaveLength(1)
    for (const before of ['then dq_hold_gap; fi', 'then dq_hold_moves; fi', 'then dq_hold_freeze; fi', '\nwait_for_full_wake\n', 'then dq_hold_in_use; fi', '\n  dq_wait_quiet\n']) {
      expect(script.indexOf(before), before).toBeGreaterThan(-1)
      expect(script.indexOf(before), before).toBeLessThan(at)
    }
    // It reads WALNUT_DEPLOY_URGENT, which is dropped right after it, and comes before the publish and the stop.
    expect(script.indexOf('unset WALNUT_DEPLOY_URGENT')).toBeGreaterThan(at)
    expect(script.indexOf("# ── The checkout's dist is the new build BEFORE the stop")).toBeGreaterThan(at)
    // The caller's default wait covers this hold and the move hold read again after it.
    expect(fs.readFileSync(LIB, 'utf8')).toMatch(/\$\{DQ_QUIET_MAX:-0\}\) \+ DQ_STOP_BUSY \+ DQ_MOVE_HOLD/)
    // A hold that waited reads the move and freeze holds again.
    expect(script.slice(at, at + 300)).toMatch(/if \[\[ "\$\{DQ_BUSY_HELD:-0\}" == "1" \]\]; then\n    dq_hold_moves\n    if declare -F dq_hold_freeze >\/dev\/null; then dq_hold_freeze; fi\n  fi/)
  })

  // macOS counts a booted simulator's threads as load: 405 with 40% of the CPU idle held builds for nothing.
  it('a high load with enough of the CPU idle is not a busy Mac', async () => {
    const read = (idle: string) => bash('echo "[$(dq_busy_load 3)]"', { WALNUT_DEPLOY_LOAD_TEST: '9999', WALNUT_DEPLOY_IDLE_TEST: idle })
    expect((await read('40')).out).toContain('[]')
    expect((await read('20')).out).toContain('[]')
    expect((await read('19')).out).toContain('[9999]')
    expect((await read('')).out).toContain('[9999]') // not known: the load alone decides
    expect((await read('junk')).out).toContain('[9999]')
  })
})
