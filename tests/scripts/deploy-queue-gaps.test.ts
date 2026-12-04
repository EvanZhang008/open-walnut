/**
 * The deploy queue's stretches for a busy Mac and tight memory reach past its base gap
 * (scripts/lib/deploy-queue.sh DQ_BUSY_GAP, DQ_MEM_GAP). 2026-11-26 the gap went to 1200 s while
 * they stayed at 1200 and 600, so neither stretched anything until 11-30: a busy Mac restarted
 * production on the base gap like an idle one. Each default is read from the script itself.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'

const SRC = fs.readFileSync(path.resolve(__dirname, '../../scripts/lib/deploy-queue.sh'), 'utf8')
function defaultOf(name: string, env: string): number {
  const m = SRC.match(new RegExp(`^${name}="\\$\\{${env}:-(\\d+)\\}"$`, 'm'))
  if (!m) throw new Error(`no default for ${name} (${env}) in deploy-queue.sh`)
  const fallback = SRC.match(new RegExp(`\\|\\| ${name}=(\\d+)$`, 'm'))
  expect(fallback?.[1], `${name}'s fallback matches its default`).toBe(m[1])
  return Number(m[1])
}

describe('deploy queue gaps', () => {
  it('a busy Mac and tight memory each stretch the gap past its base', () => {
    const gap = defaultOf('DQ_GAP', 'WALNUT_DEPLOY_MIN_GAP_SECS')
    const busy = defaultOf('DQ_BUSY_GAP', 'WALNUT_DEPLOY_BUSY_GAP_SECS')
    const mem = defaultOf('DQ_MEM_GAP', 'WALNUT_DEPLOY_MEM_GAP_SECS')
    expect(busy).toBeGreaterThan(gap)
    expect(mem).toBeGreaterThan(gap)
    expect(mem).toBeLessThanOrEqual(busy)
  })

  it('the gap counts from the last planned server start too: an app update restarts with no deploy', () => {
    // 2026-12-04 06:27Z a deploy restarted production, 06:33Z the Mac app's update restarted it again
    // (no deploy), and the next deploy went at 06:48Z, 15.1 minutes after it: last-restart knew only deploys.
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dq-planned-'))
    try {
      fs.mkdirSync(path.join(home, 'local'))
      const read = () => spawnSync('bash', ['-c', `source "${path.resolve(__dirname, '../../scripts/lib/deploy-queue.sh')}"; dq_last_planned_stop`],
        { encoding: 'utf8', env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: home, WALNUT_DEPLOY_DATA_DIR_TEST: home } }).stdout.trim()
      expect(read()).toBe('0')
      fs.writeFileSync(path.join(home, 'local', 'last-planned-stop.json'), JSON.stringify({ reason: 'app-update', pid: 0, takenAt: 1796366023412 }))
      expect(read()).toBe('1796366023')
      fs.writeFileSync(path.join(home, 'local', 'last-planned-stop.json'), '{"reason":"deploy","takenAt":"soon"}')
      expect(read()).toBe('0')
      // A deploy already waiting for its stop time: a planned stop after that time was written moves it later.
      fs.writeFileSync(path.join(home, 'local', 'last-planned-stop.json'), JSON.stringify({ reason: 'app-update', pid: 0, takenAt: 1_796_366_000_000 }))
      const stopAt = (at: number, now: number) => spawnSync('bash', ['-c', `source "${path.resolve(__dirname, '../../scripts/lib/deploy-queue.sh')}"; dq_planned_stop_at ${at} ${now}`],
        { encoding: 'utf8', env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: home, WALNUT_DEPLOY_DATA_DIR_TEST: home } }).stdout.trim()
      const gap = defaultOf('DQ_GAP', 'WALNUT_DEPLOY_MIN_GAP_SECS')
      expect(stopAt(1_796_365_900, 1_796_366_100)).toBe(String(1_796_366_000 + gap))
      // One the stop time already covers, or one still to come, changes nothing.
      expect(stopAt(1_796_366_000 + gap + 60, 1_796_366_100)).toBe(String(1_796_366_000 + gap + 60))
      expect(stopAt(1_796_365_900, 1_796_365_950)).toBe('1796365900')
    } finally {
      fs.rmSync(home, { recursive: true, force: true })
    }
    // The runner's gap reads it beside last-restart, and never a time still to come.
    expect(SRC).toMatch(/last="\$\(dq_num "\$q\/last-restart"\)"\n\s+at="\$\(dq_last_planned_stop\)"; \(\( at > last && at <= \$\(date \+%s\) \)\) && last=\$at/)
    // And the wait before the stop reads it again each poll.
    const hold = SRC.slice(SRC.indexOf('dq_hold_gap() {'), SRC.indexOf('\n}\n', SRC.indexOf('dq_hold_gap() {')))
    expect(hold.match(/dq_planned_stop_at "\$at" "\$now"/g)).toHaveLength(2)
  })
})
