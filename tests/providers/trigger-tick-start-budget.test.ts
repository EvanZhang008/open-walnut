/**
 * One tick of the trigger clock starts checks only within its budget (daemon-trigger-runs.ts
 * startDueChecks). Each check start is a child spawn the event loop waits on; 2026-12-03 on a dev
 * host, every one of 117 armed triggers was due at once after a daemon restart and one tick held the
 * host service's loop 4.6 to 8.1 s, so every session read of that host waited behind it.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { startDueChecks, TRIGGER_TICK_START_BUDGET_MS } from '../../src/providers/daemon-trigger-runs.js'

interface Entry { id: number; running?: boolean; nextRunAtMs: number }

/** A start that holds the loop like a spawn does, on a clock the test moves. */
function spawnLike(clock: { t: number }, ms: number, started: number[]) {
  return (e: Entry) => { clock.t += ms; e.running = true; started.push(e.id) }
}

describe('a trigger tick starts checks within its budget', () => {
  it('117 triggers due at once after a restart: one tick holds the loop about its budget, not 117 spawns', () => {
    const clock = { t: 0 }
    const entries: Entry[] = Array.from({ length: 117 }, (_, id) => ({ id, nextRunAtMs: 0 }))
    const started: number[] = []
    const n = startDueChecks(entries, 1_000, spawnLike(clock, 40, started), TRIGGER_TICK_START_BUDGET_MS, () => clock.t)
    expect(n).toBeGreaterThan(0)
    expect(clock.t).toBeLessThanOrEqual(TRIGGER_TICK_START_BUDGET_MS + 40)
  })

  it('the ones left over start on the next ticks, the longest overdue first, until every one has run', () => {
    const clock = { t: 0 }
    const entries: Entry[] = Array.from({ length: 117 }, (_, id) => ({ id, nextRunAtMs: 1_000 - id }))
    const started: number[] = []
    let ticks = 0
    while (started.length < entries.length && ticks < 200) {
      startDueChecks(entries, 5_000 + ticks * 5_000, spawnLike(clock, 40, started), TRIGGER_TICK_START_BUDGET_MS, () => clock.t)
      ticks++
    }
    expect(new Set(started).size).toBe(117)
    // Each was more overdue than the next one started.
    expect(started).toEqual([...started].sort((a, b) => b - a))
    expect(ticks).toBeLessThan(40)
  })

  it('a clock routine due in a busy tick starts anyway: its slot spawns nothing', () => {
    const clock = { t: 0 }
    const entries: Array<Entry & { clock?: boolean }> = [...Array.from({ length: 50 }, (_, id) => ({ id, nextRunAtMs: 0 })), { id: 99, nextRunAtMs: 500, clock: true }]
    const started: number[] = []
    startDueChecks(entries, 1_000, (e) => { if (!e.clock) clock.t += 40; e.running = true; started.push(e.id) }, TRIGGER_TICK_START_BUDGET_MS, () => clock.t, (e) => !!e.clock)
    expect(started).toContain(99)
    expect(started.length).toBeLessThan(entries.length)
  })

  it('a check still running or not due is never started', () => {
    const started: number[] = []
    startDueChecks([{ id: 1, running: true, nextRunAtMs: 0 }, { id: 2, nextRunAtMs: 9_999 }, { id: 3, nextRunAtMs: 0 }], 5_000, (e) => started.push(e.id))
    expect(started).toEqual([3])
  })

  it('the clock\'s tick starts its checks only through startDueChecks', () => {
    const src = fs.readFileSync(path.resolve(__dirname, '../../src/providers/daemon-trigger-runs.ts'), 'utf8')
    const bodyOf = (name: string) => { const at = src.indexOf(`function ${name}(`); expect(at, name).toBeGreaterThan(-1); return src.slice(at, src.indexOf('\n  }\n', at)) }
    // The tick starts them through startDue (also what a check that is over refills with).
    const tick = bodyOf('tickTriggers')
    expect(tick).toMatch(/startDue\(now, tick\)/)
    const startDue = bodyOf('startDue')
    expect(startDue).toMatch(/startDueChecks\(armedTriggers\.values\(\)/)
    // A loop over the armed triggers that starts runs itself would hold the loop for every due one again.
    expect(tick).not.toMatch(/runTrigger\(/)
    expect(`${startDue}\n`.replace(/startDueChecks\([\s\S]*?\n    \}[^\n]*\)\n/, '')).not.toMatch(/runTrigger\(/)
  })
})
