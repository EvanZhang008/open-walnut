/**
 * A claim of its own work with nothing to wake the session is no Working, and Walnut tells the
 * session (2026-12-05: a session ended its turn saying its simulator test was queued, with no
 * Monitor, trigger or background command; its task read Working until the idle reap ended it).
 *
 *   the rule     user-status.ts claimsWorkNothingWakes, and deriveUserStatus agrees with it over a
 *                matrix of every fact it reads: whenever the rule holds the status is not Working, and
 *                a claim of own work that something carries on (outliving work, a watch, a clock)
 *                reads Working. A new carrier added to one side only fails here.
 *                Not judged while someone is due to write to it (a task it asked, its workers) or while
 *                its outliving work is unknown here (an ACP session absent until its first use).
 *   the note     sessions/nothing-wakes.ts: sent through the queue, not again within its window, only
 *                of a fresh report, and small (bytes measured)
 *   the wiring   decided in the status pass itself (user-status-sync.ts derivePass) on its own facts,
 *                only where the status is derived (the leader), so a host-run session is told once
 */
import { describe, it, expect, beforeEach } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { claimsWorkNothingWakes, deriveUserStatus, MACHINE_WAIT_SOURCES, OWN_TASK_WAIT_SOURCES, type StatusReport, type UserStatusInput } from '../../../src/core/user-status.js'
import {
  NOTHING_WAKES_BODY, NOTHING_WAKES_FRESH_MS, NOTHING_WAKES_REPEAT_MS, NOTHING_WAKES_SOURCE, noteNothingWakes, nothingWakesKey, _resetNothingWakesForTesting,
} from '../../../src/core/sessions/nothing-wakes.js'
import { BOOT_POLICY } from '../../../src/core/boot-policy.js'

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

  it('not while a task it asked or its own workers are due to write to it: the status reads Waiting on them', () => {
    const base: UserStatusInput = { phase: 'IN_PROGRESS', hasSession: true, processStatus: 'idle', phaseChangedAt: MOVED, outliving: [] }
    for (const report of Object.values(REPORTS)) {
      // Every own task wait source the status names (a new one joins the rule by this list).
      for (const k of OWN_TASK_WAIT_SOURCES) {
        const input = { ...base, report, [k]: ['Review the change'] }
        expect(claimsWorkNothingWakes(input, report, NOW)).toBe(false)
        expect(deriveUserStatus(input, NOW)).toMatchObject({ state: 'waiting', kind: 'task' })
      }
      expect(claimsWorkNothingWakes({ ...base, report, openWorkers: 2 }, report, NOW)).toBe(false)
    }
  })

  it('never while the machine stopped it and Walnut brings it back: a usage limit, the endpoint, a restart, its retry, a host down', () => {
    const base: UserStatusInput = { phase: 'IN_PROGRESS', hasSession: true, processStatus: 'idle', phaseChangedAt: MOVED, outliving: [] }
    const LATER_ISO = LATER
    const waits: Record<(typeof MACHINE_WAIT_SOURCES)[number], Partial<UserStatusInput>> = {
      usageLimit: { usageLimit: { state: 'waiting', engine: 'claude', window: 'five_hour', resetsAt: LATER_ISO, dueAt: LATER_ISO } as UserStatusInput['usageLimit'] },
      endpointWait: { endpointWait: { state: 'waiting', url: 'https://model.example', since: AT } as UserStatusInput['endpointWait'] },
      restartLoss: { restartLoss: { state: 'queued', cause: 'host_restart' } as UserStatusInput['restartLoss'] },
      autoRetryAt: { autoRetryAt: LATER_ISO },
      hostDown: { hostDown: 'devbox' },
      podWaking: { podWaking: 'It is starting.' },
    }
    for (const report of Object.values(REPORTS)) {
      expect(claimsWorkNothingWakes({ ...base, report }, report, NOW)).toBe(true)
      for (const [k, facts] of Object.entries(waits)) expect(claimsWorkNothingWakes({ ...base, report, ...facts }, report, NOW), k).toBe(false)
    }
  })

  it('guard: every field the machine-stop reading takes is a listed machine wait, or named as none', () => {
    const src = fs.readFileSync(path.join(ROOT, 'src/core/user-status.ts'), 'utf8')
    const body = (fn: string) => { const i = src.indexOf(fn); expect(i, fn).toBeGreaterThan(0); return src.slice(i, src.indexOf('\n}\n', i)) }
    // hostDownWhy: the words of a hostDown, never one without it.
    const NOT_A_WAIT = new Set(['phase', 'processStatus', 'statusSince', 'hostDownWhy'])
    const read = new Set([...`${body('function machineStop(')}${body('function hostDownOver(')}`.matchAll(/input\.(\w+)/g)].map((m) => m[1]))
    const listed = new Set<string>(MACHINE_WAIT_SOURCES)
    expect([...read].filter((k) => !listed.has(k) && !NOT_A_WAIT.has(k)), 'add it to MACHINE_WAIT_SOURCES (user-status.ts), or to NOT_A_WAIT here with why').toEqual([])
    // The turn's own waits (user-status-sync.ts turnWaitFacts) are machine waits too.
    const sync = fs.readFileSync(path.join(ROOT, 'src/core/user-status-sync.ts'), 'utf8')
    const turn = sync.slice(sync.indexOf('export function turnWaitFacts('), sync.indexOf('\n}\n', sync.indexOf('export function turnWaitFacts(')))
    const set = [...turn.matchAll(/out\.(\w+) \?\?=/g)].map((m) => m[1])
    expect(set.length).toBeGreaterThan(2)
    expect(set.filter((k) => !listed.has(k))).toEqual([])
    expect(body('export function claimsWorkNothingWakes(')).toContain('MACHINE_WAIT_SOURCES.some(')
  })

  it('unknown outliving work is no answer: never judged, and its live CLI still carries it', () => {
    const base: UserStatusInput = { phase: 'IN_PROGRESS', hasSession: true, processStatus: 'idle', phaseChangedAt: MOVED, outliving: [], outlivingUnknown: true }
    for (const report of Object.values(REPORTS)) {
      const input = { ...base, report }
      expect(claimsWorkNothingWakes(input, report, NOW)).toBe(false)
      expect(deriveUserStatus(input, NOW)).toMatchObject({ state: 'working', carriesOn: 'process' })
    }
  })

  it('not while the turn that just ended has its own report on the way: the stored one is the turn before\'s', () => {
    // 2026-12-10: the note went on the earlier turn's "working" at a turn end, and its send cancelled
    // the status question of the turn that had just ended (tests/e2e/reply-card-turn-end-once.test.ts MF1).
    const base: UserStatusInput = { phase: 'IN_PROGRESS', hasSession: true, processStatus: 'idle', phaseChangedAt: MOVED, outliving: [], reportPending: true }
    for (const report of Object.values(REPORTS)) {
      const input = { ...base, report }
      expect(claimsWorkNothingWakes(input, report, NOW)).toBe(false)
      expect(claimsWorkNothingWakes({ ...input, reportPending: false }, report, NOW)).toBe(true)
    }
    // A report going on its way after the pass read its facts: nothing-wakes-armed-now.test.ts.
  })
})

describe('the note: once per window, through the queue, small', () => {
  // The rule still holds on the triggers read now (nothing-wakes-armed-now.test.ts covers that read).
  const holds = async () => ({ holds: true, unwaking: [] })
  beforeEach(() => _resetNothingWakesForTesting())

  it('tells the session when nothing wakes it, and not again within its window', async () => {
    let now = NOW
    const sent: Array<{ sid: string; text: string; taskId: string; key: string }> = []
    const deps = {
      now: () => now,
      send: async (sid: string, text: string, taskId: string, key: string) => { sent.push({ sid, text, taskId, key }) },
    }
    expect(await noteNothingWakes('task-1', 'sid-1', REPORTS.working, holds, deps)).toBe(true)
    expect(sent).toHaveLength(1)
    // Keyed by the session and the report: a restart that tells the same report again goes onto the
    // note still queued (2026-12-14, 6 copies of one wake on a sleeping host); a later report is new.
    expect(sent[0]).toMatchObject({ sid: 'sid-1', taskId: 'task-1', key: nothingWakesKey('sid-1', REPORTS.working) })
    expect(sent[0].text).toContain(NOTHING_WAKES_BODY)
    expect(sent[0].text).toContain('walnut-trigger')
    // The turn the note started ends the same way: no loop.
    now += 60_000
    expect(await noteNothingWakes('task-1', 'sid-1', REPORTS.working, holds, deps)).toBe(false)
    expect(sent).toHaveLength(1)
    // A later stop, past the window, is told again.
    now += NOTHING_WAKES_REPEAT_MS
    const later = { ...REPORTS['waiting own'], at: new Date(now - 30_000).toISOString() } as StatusReport
    expect(await noteNothingWakes('task-1', 'sid-1', later, holds, deps)).toBe(true)
    expect(sent).toHaveLength(2)
    expect(sent[1].key).toBe(nothingWakesKey('sid-1', later))
    expect(sent[1].key).not.toBe(sent[0].key)
    expect(nothingWakesKey('sid-2', REPORTS.working)).not.toBe(sent[0].key)
  })

  it('says nothing of a report that claims no work of its own, or of an old one', async () => {
    const sent: string[] = []
    const deps = { now: () => NOW, send: async (sid: string) => { sent.push(sid) } }
    expect(await noteNothingWakes('task-2', 'sid-2', { state: 'needs', ask: 'x', at: AT } as StatusReport, holds, deps)).toBe(false)
    expect(await noteNothingWakes('task-2', 'sid-2', { state: 'done', at: AT } as StatusReport, holds, deps)).toBe(false)
    // A stop a restart finds hours later is not told at once with every other.
    const old = { ...REPORTS.working, at: new Date(NOW - NOTHING_WAKES_FRESH_MS - 1_000).toISOString() } as StatusReport
    expect(await noteNothingWakes('task-2', 'sid-2', old, holds, deps)).toBe(false)
    expect(sent).toEqual([])
  })

  it('a report gone on its way during its own waits stops it right before the send, and gives the window back', async () => {
    let pending = true
    const read = async () => ({ holds: true, unwaking: [], pendingNow: () => pending })
    const sent: string[] = []
    const deps = { now: () => NOW, send: async (sid: string) => { sent.push(sid) } }
    expect(await noteNothingWakes('task-5', 'sid-5', REPORTS.working, read, deps)).toBe(false)
    expect(sent).toEqual([])
    // The report came: the pass after it is told at once, not two hours later.
    pending = false
    expect(await noteNothingWakes('task-5', 'sid-5', REPORTS.working, read, deps)).toBe(true)
    expect(sent).toEqual(['sid-5'])
  })

  it('passes that race tell it once', async () => {
    const sent: string[] = []
    const deps = { now: () => NOW, send: async (sid: string) => { sent.push(sid) } }
    const both = await Promise.all([noteNothingWakes('task-4', 'sid-4', REPORTS.working, holds, deps), noteNothingWakes('task-4', 'sid-4', REPORTS.working, holds, deps)])
    expect(both.filter(Boolean)).toHaveLength(1)
    expect(sent).toEqual(['sid-4'])
  })

  it('says how often it repeats, as it does', () => {
    expect(NOTHING_WAKES_REPEAT_MS).toBe(2 * 3_600_000)
    expect(NOTHING_WAKES_BODY).toContain('at most once every two hours')
    expect(NOTHING_WAKES_BODY).not.toMatch(/says this once\./)
  })

  it('a failed send never throws and is not retried in a loop', async () => {
    let tries = 0
    const deps = { now: () => NOW, send: async () => { tries++; throw new Error('queue down') } }
    expect(await noteNothingWakes('task-3', 'sid-3', REPORTS.working, holds, deps)).toBe(false)
    expect(await noteNothingWakes('task-3', 'sid-3', REPORTS.working, holds, deps)).toBe(false)
    expect(tries).toBe(1)
  })

  it('costs a few hundred bytes, once per such stop', () => {
    expect(Buffer.byteLength(NOTHING_WAKES_BODY, 'utf8')).toBeLessThanOrEqual(400)
  })
})

describe('wiring', () => {
  const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8')

  it('the status pass decides it on its own facts, for every task it derives, before it skips an unchanged one', () => {
    const src = read('src/core/user-status-sync.ts')
    const body = src.slice(src.indexOf('async function derivePass('))
    const claimed = body.indexOf('derivedBy.set(task.id, pass);')
    const note = body.indexOf('noteIfNothingWakes(task, input, facts, nowMs);')
    const same = body.indexOf('if (sameStatus(task.user_status, next)) return { next: null, asks, close };')
    expect(claimed).toBeGreaterThan(0)
    expect(note).toBeGreaterThan(claimed)
    expect(same).toBeGreaterThan(note)
    const helper = src.slice(src.indexOf('function noteIfNothingWakes('), src.indexOf('async function derivePass('))
    expect(helper).toContain('!live')
    // Never an imported task the importer still owns: the note's send would adopt it.
    expect(helper).toContain('isExternalImportTask(task)')
    expect(helper).toContain('reportIsCurrent(input)')
    expect(helper).toContain('claimsWorkNothingWakes(input, report, nowMs)')
    expect(read('src/core/sessions/nothing-wakes.ts')).toContain('sendMessageToSession(sessionId, text, { source: NOTHING_WAKES_SOURCE, taskId, messageId: await wakeRowId(sessionId, key) })')
    expect(NOTHING_WAKES_SOURCE).toBe('nothing-wakes')
  })

  it('only where the status is derived: the leader, never a host too (one note per stop)', () => {
    const row = BOOT_POLICY.find((r) => r.job === 'user-status')
    expect(row).toMatchObject({ leader: true, replica: false })
    expect(read('src/core/user-status-sync.ts')).toMatch(/if \(!bootPolicy\('user-status'\) \|\| live\) return;\n\s*live = true;/)
    // No other place sends it (a second caller could tell a host-run session from its host as well).
    const callers: string[] = []
    const walk = (dir: string) => {
      for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
        const rel = `${dir}/${e.name}`
        if (e.isDirectory()) walk(rel)
        else if (/\.tsx?$/.test(e.name) && rel !== 'src/core/sessions/nothing-wakes.ts' && /\bnoteNothingWakes\(/.test(read(rel))) callers.push(rel)
      }
    }
    walk('src')
    expect(callers).toEqual(['src/core/user-status-sync.ts'])
  })
})

describe('the note naming its uncounted triggers stays small', () => {
  it('five long non-ASCII names and the advice fit in 3 KB', async () => {
    const { nothingWakesBody, UNWAKING_MAX } = await import('../../../src/core/sessions/nothing-wakes.js')
    const name = '\u76d1\u63a7'.repeat(60)
    const many = Array.from({ length: UNWAKING_MAX + 3 }, (_, i) => ({ id: `mx${i}abcde-0000`, name, why: 'it watches your own work, and its last check after your work ended said nothing is in flight ("idle": true)', advice: true }))
    const body = nothingWakesBody(many)
    expect(Buffer.byteLength(body)).toBeLessThan(3_000)
    expect(body).toContain('- And 3 more (trigger_list).')
    expect(nothingWakesBody([])).toBe(NOTHING_WAKES_BODY)
  })
})
