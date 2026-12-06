/**
 * A claim of its own work with nothing to wake the session is no Working, and Walnut tells the
 * session once (2026-12-05: a session ended its turn saying its simulator test was queued, with no
 * Monitor, trigger or background command; its task read Working until the idle reap ended it).
 *
 *   the rule     user-status.ts claimsWorkNothingWakes, and deriveUserStatus agrees with it over a
 *                matrix of every fact it reads: whenever the rule holds the status is not Working, and
 *                a claim of own work that something carries on (outliving work, a watch, a clock)
 *                reads Working. A new carrier added to one side only fails here.
 *   the note     sessions/nothing-wakes.ts: sent once through the queue, not again within its window,
 *                never when the rule says no, and small (bytes measured)
 *   the wiring   a turn-end report (status-question.ts) asks it after its phase is applied
 */
import { describe, it, expect, beforeEach } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { claimsWorkNothingWakes, deriveUserStatus, type StatusReport, type UserStatusInput } from '../../../src/core/user-status.js'
import {
  NOTHING_WAKES_BODY, NOTHING_WAKES_REPEAT_MS, NOTHING_WAKES_SOURCE, noteNothingWakes, _resetNothingWakesForTesting,
} from '../../../src/core/sessions/nothing-wakes.js'

const ROOT = path.resolve(import.meta.dirname, '..', '..', '..')
const NOW = Date.parse('2026-12-05T12:00:00Z')
const AT = new Date(NOW - 30_000).toISOString()
const MOVED = new Date(NOW - 600_000).toISOString()
const LATER = new Date(NOW + 3_600_000).toISOString()

const REPORTS: Record<string, StatusReport> = {
  working: { state: 'working', at: AT, now: 'The simulator test is queued' } as StatusReport,
  'waiting own': { state: 'waiting', waiting_kind: 'own', waiting_on: 'my test run', at: AT } as StatusReport,
}

describe('the status and the rule agree: a claim of own work reads Working only while something brings it back', () => {
  const carriers: Record<string, Partial<UserStatusInput>> = {
    none: {},
    outliving: { outliving: ['background'] },
    watch: { triggers: ['test-run watch'] },
    'own watch': { ownWorkTriggers: ['test-run watch'], triggers: ['test-run watch'] },
    clock: { waitUntil: LATER },
  }
  for (const [name, report] of Object.entries(REPORTS)) {
    for (const phase of ['IN_PROGRESS', 'WAITING', 'NEED_ACTION'] as const) {
      for (const [how, facts] of Object.entries(carriers)) {
        it(`${name}, ${phase}, idle CLI, carried by ${how}`, () => {
          const input: UserStatusInput = { phase, hasSession: true, processStatus: 'idle', phaseChangedAt: MOVED, report, outliving: [], ...facts }
          const rule = claimsWorkNothingWakes(input, report, NOW)
          const status = deriveUserStatus(input, NOW)
          // A clock only carries a parked task.
          const carried = how !== 'none' && !(how === 'clock' && phase !== 'WAITING')
          expect(rule).toBe(!carried)
          if (rule) expect(status.state).not.toBe('working')
          else expect(status.state).toBe('working')
        })
      }
    }
  }

  it('never for Main, a lead, a program\'s run, a snoozed task, a running or a stopped CLI, or a report that asks', () => {
    const base: UserStatusInput = { phase: 'IN_PROGRESS', hasSession: true, processStatus: 'idle', phaseChangedAt: MOVED, outliving: [] }
    const w = REPORTS.working
    expect(claimsWorkNothingWakes(base, w, NOW)).toBe(true)
    expect(claimsWorkNothingWakes({ ...base, isMain: true }, w, NOW)).toBe(false)
    expect(claimsWorkNothingWakes({ ...base, isLead: true }, w, NOW)).toBe(false)
    expect(claimsWorkNothingWakes({ ...base, programRun: true }, w, NOW)).toBe(false)
    expect(claimsWorkNothingWakes({ ...base, snoozedUntil: LATER }, w, NOW)).toBe(false)
    expect(claimsWorkNothingWakes({ ...base, processStatus: 'running' }, w, NOW)).toBe(false)
    expect(claimsWorkNothingWakes({ ...base, processStatus: 'stopped' }, w, NOW)).toBe(false)
    expect(claimsWorkNothingWakes(base, { state: 'needs', ask: 'Pick one', at: AT } as StatusReport, NOW)).toBe(false)
    expect(claimsWorkNothingWakes(base, { state: 'waiting', waiting_kind: 'outside', waiting_on: 'a review', at: AT } as StatusReport, NOW)).toBe(false)
    expect(claimsWorkNothingWakes(base, null, NOW)).toBe(false)
  })
})

describe('the note: once, through the queue, small', () => {
  beforeEach(() => _resetNothingWakesForTesting())

  it('tells the session once when nothing wakes it, and not again within its window', async () => {
    let now = NOW
    const sent: Array<{ sid: string; text: string; taskId: string }> = []
    const deps = {
      now: () => now,
      nothingWakes: async () => true,
      send: async (sid: string, text: string, taskId: string) => { sent.push({ sid, text, taskId }) },
    }
    expect(await noteNothingWakes('task-1', 'sid-1', REPORTS.working, deps)).toBe(true)
    expect(sent).toHaveLength(1)
    expect(sent[0]).toMatchObject({ sid: 'sid-1', taskId: 'task-1' })
    expect(sent[0].text).toContain(NOTHING_WAKES_BODY)
    expect(sent[0].text).toContain('walnut-trigger')
    // The turn the note started ends the same way: no loop.
    now += 60_000
    expect(await noteNothingWakes('task-1', 'sid-1', REPORTS.working, deps)).toBe(false)
    expect(sent).toHaveLength(1)
    // A later stop, past the window, is told again.
    now += NOTHING_WAKES_REPEAT_MS
    expect(await noteNothingWakes('task-1', 'sid-1', REPORTS['waiting own'], deps)).toBe(true)
    expect(sent).toHaveLength(2)
  })

  it('says nothing when something wakes the session, or the report claims no work of its own', async () => {
    const sent: string[] = []
    const send = async (sid: string) => { sent.push(sid) }
    expect(await noteNothingWakes('task-2', 'sid-2', REPORTS.working, { nothingWakes: async () => false, send })).toBe(false)
    let asked = 0
    const rule = async () => { asked++; return true }
    expect(await noteNothingWakes('task-2', 'sid-2', { state: 'needs', ask: 'x', at: AT } as StatusReport, { nothingWakes: rule, send })).toBe(false)
    expect(await noteNothingWakes('task-2', 'sid-2', { state: 'done', at: AT } as StatusReport, { nothingWakes: rule, send })).toBe(false)
    expect(asked).toBe(0)
    expect(sent).toEqual([])
  })

  it('a failed send never throws and is not retried in a loop', async () => {
    let tries = 0
    const deps = { now: () => NOW, nothingWakes: async () => true, send: async () => { tries++; throw new Error('queue down') } }
    expect(await noteNothingWakes('task-3', 'sid-3', REPORTS.working, deps)).toBe(false)
    expect(await noteNothingWakes('task-3', 'sid-3', REPORTS.working, deps)).toBe(false)
    expect(tries).toBe(1)
  })

  it('costs a few hundred bytes, once per such stop', () => {
    expect(Buffer.byteLength(NOTHING_WAKES_BODY, 'utf8')).toBeLessThanOrEqual(400)
  })
})

describe('wiring', () => {
  it('a turn-end report asks for the note after its phase is applied, through its own send source', () => {
    const src = fs.readFileSync(path.join(ROOT, 'src/core/sessions/status-question.ts'), 'utf8')
    const phase = src.indexOf('await applyReportPhase(taskId, sessionId, report, turnEndedMs)')
    const note = src.indexOf('noteNothingWakes(taskId, sessionId, report)')
    expect(phase).toBeGreaterThan(0)
    expect(note).toBeGreaterThan(phase)
    const mod = fs.readFileSync(path.join(ROOT, 'src/core/sessions/nothing-wakes.ts'), 'utf8')
    expect(mod).toContain('sendMessageToSession(sessionId, text, { source: NOTHING_WAKES_SOURCE, taskId })')
    expect(NOTHING_WAKES_SOURCE).toBe('nothing-wakes')
  })
})
