/**
 * A deploy freeze holds every deploy of the Mac's production until its time (scripts/lib/deploy-queue.sh
 * dq_frozen, dq_hold_freeze; scripts/deploy-freeze.sh). 2026-12-04: a leader-switch drill on the Mac
 * that compares production's process every minute for about 30 minutes, agreed to run once, would be
 * spoiled by a deploy's restart, and the queue had no way to hold one. The freeze ends by itself, is
 * bounded (an hour at most), and a forced deploy passes it as it passes every other hold.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'

const ROOT = path.resolve(__dirname, '../..')
const LIB = path.join(ROOT, 'scripts/lib/deploy-queue.sh')
const SRC = fs.readFileSync(LIB, 'utf8')
const DEV_PROD = fs.readFileSync(path.join(ROOT, 'scripts/dev-prod.sh'), 'utf8')

function withQueue(fn: (q: string, run: (script: string, args?: string[]) => { out: string; code: number }) => void): void {
  const q = fs.mkdtempSync(path.join(os.tmpdir(), 'dq-freeze-'))
  const env = { PATH: process.env.PATH ?? '', HOME: q, WALNUT_DEPLOY_QUEUE_DIR: q, WALNUT_DEPLOY_MOVE_POLL_SECS: '1' }
  const run = (script: string, args: string[] = []) => {
    const r = spawnSync('bash', ['-c', script, 'x', ...args], { encoding: 'utf8', env, timeout: 20_000 })
    return { out: `${r.stdout}${r.stderr}`.trim(), code: r.status ?? -1 }
  }
  try { fn(q, run) } finally { fs.rmSync(q, { recursive: true, force: true }) }
}
const now = () => Math.floor(Date.now() / 1000)

describe('deploy freeze', () => {
  it('dq_frozen names a live freeze, and a past, too long or broken one holds nothing and goes', () => {
    withQueue((q, run) => {
      const f = path.join(q, 'freeze')
      const frozen = () => run(`source "${LIB}"; dq_frozen`).out
      expect(frozen()).toBe('')
      fs.writeFileSync(f, `${now() + 600} leader-switch drill\n`)
      expect(frozen()).toMatch(/^\d+ leader-switch drill$/)
      fs.writeFileSync(f, `${now() - 5} drill\n`)
      expect(frozen()).toBe('')
      expect(fs.existsSync(f)).toBe(false)
      fs.writeFileSync(f, `${now() + 7200} two hours\n`)
      expect(frozen(), 'no freeze past an hour from when it was written').toBe('')
      expect(fs.existsSync(f)).toBe(false)
      fs.writeFileSync(f, 'soon drill\n')
      expect(frozen()).toBe('')
    })
  })

  it('dq_hold_freeze holds the stop until the freeze ends, then returns', () => {
    withQueue((q, run) => {
      fs.writeFileSync(path.join(q, 'freeze'), `${now() + 2} drill\n`)
      const start = Date.now()
      const r = run(`source "${LIB}"; dq_hold_freeze`)
      expect(r.code).toBe(0)
      expect(Date.now() - start).toBeGreaterThanOrEqual(1_000)
      expect(r.out).toMatch(/deploys are frozen \(drill\): stopping production waits until/)
      expect(r.out).toMatch(/the freeze ended: production stops now/)
      expect(run(`source "${LIB}"; time_start=$SECONDS; dq_hold_freeze; echo $(( SECONDS - time_start ))`).out).toBe('0')
    })
  })

  it('deploy-freeze.sh starts, reports and ends a freeze, at most an hour, always with a reason', () => {
    withQueue((_q, run) => {
      const cmd = `bash "${path.join(ROOT, 'scripts/deploy-freeze.sh')}" "$@"`
      expect(run(cmd, ['status']).out).toBe('not frozen')
      expect(run(cmd, ['start', '30', 'leader-switch drill']).out).toMatch(/^frozen until \d\d:\d\dZ \(leader-switch drill\)$/)
      expect(run(cmd, ['status']).out).toMatch(/^frozen until .*\(leader-switch drill\)$/)
      expect(run(cmd, ['start', '61', 'too long']).code).toBe(2)
      expect(run(cmd, ['start', '10']).code).toBe(2)
      expect(run(cmd, ['end']).out).toBe('not frozen')
      expect(run(cmd, ['status']).out).toBe('not frozen')
    })
  })

  it('the runner checks the freeze before any deploy goes (a web swap too), and dev-prod.sh before it stops production', () => {
    const runner = SRC.slice(SRC.indexOf('dq_runner() {'))
    const freeze = runner.indexOf('frozen="$(dq_frozen)"')
    const web = runner.indexOf('A deploy that changes only the web app swaps it')
    expect(freeze).toBeGreaterThan(0)
    expect(freeze).toBeLessThan(web)
    expect(SRC).toMatch(/elif \[\[ -f "\$q\/next-at" && -f "\$q\/frozen" \]\]; then/)
    expect(DEV_PROD).toMatch(/if \[\[ "\$\{WALNUT_DEVPROD_FORCE:-0\}" != "1" \]\] && declare -F dq_hold_freeze >\/dev\/null; then dq_hold_freeze; fi/)
    expect(DEV_PROD.indexOf('then dq_hold_freeze; fi')).toBeGreaterThan(DEV_PROD.indexOf('then dq_hold_moves; fi'))
  })
})
