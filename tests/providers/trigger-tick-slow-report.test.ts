/**
 * A slow tick of the trigger clock names the step that held the loop (daemon-trigger-runs.ts
 * slowTickReport). 2026-12-08 02:14:35Z on clouddev one tick held the daemon's loop 10.1 s; its
 * clients' liveness probes went unanswered, and the only line said "daemon callback held the loop"
 * with label tickTriggers, so which step held it could not be told.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { newTickTimes, noteStart, slowTickReport, SLOW_TICK_MS } from '../../src/providers/daemon-trigger-runs.js'

describe('a slow trigger tick names its step', () => {
  it('the 12-08 shape: one check start held the loop 10 s', () => {
    const t = newTickTimes()
    noteStart(t, 'mx81iua5-3626', 10_050)
    noteStart(t, 'mwu7swcl-01e5', 30)
    t.persists = 2
    const r = slowTickReport(t, { start: 10_080, deliver: 4, replay: 1, settle: 33 })
    expect(r).toEqual({
      heldMs: 10_118, slowestStep: 'start', startMs: 10_080, deliverMs: 4, replayMs: 1, settleMs: 33,
      spawns: 2, persists: 2, slowestStartId: 'mx81iua5-3626', slowestStartMs: 10_050,
    })
  })

  it('a tick held by its settle writes says settle, with no start named when none ran', () => {
    const t = newTickTimes()
    t.persists = 40
    const r = slowTickReport(t, { start: 0, deliver: 2, replay: 3, settle: 5_400 })
    expect(r).toMatchObject({ slowestStep: 'settle', settleMs: 5_400, spawns: 0, persists: 40 })
    expect(r).not.toHaveProperty('slowestStartId')
  })

  it('a usual tick logs nothing', () => {
    expect(slowTickReport(newTickTimes(), { start: 200, deliver: 10, replay: 10, settle: 30 })).toBeNull()
    expect(slowTickReport(newTickTimes(), { start: SLOW_TICK_MS - 1, deliver: 0, replay: 0, settle: 0 })).toBeNull()
  })

  it('the tick times every step and logs the report', () => {
    const src = fs.readFileSync(path.resolve(__dirname, '../../src/providers/daemon-trigger-runs.ts'), 'utf8')
    const bodyOf = (name: string) => { const at = src.indexOf(`function ${name}(`); expect(at, name).toBeGreaterThan(-1); return src.slice(at, src.indexOf('\n  }\n', at)) }
    const body = bodyOf('tickTriggers')
    // Its checks start through startDue (also what a check that is over refills with), timed per start there.
    for (const step of ['startDue(now, tick)', 'deliverUnclaimedFires(now)', 'replayPendingFires(now)', 'settleChecks(entry)']) expect(body).toContain(step)
    const startDue = bodyOf('startDue')
    expect(startDue).toContain('startDueChecks(')
    expect(startDue).toMatch(/noteStart\(tick, entry\.def\.id, performance\.now\(\) - s\)/)
    expect(body).toMatch(/tick\.persists\+\+/)
    expect(body).toMatch(/if \(slow\) logMsg\('warn', 'trigger tick slow', slow\)/)
  })
})
