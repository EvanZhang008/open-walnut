/**
 * A worker handed back while it waits on another task of its own reads Waiting on that task, never
 * on its lead (src/core/user-status.ts awaitedTask). 2026-11-07: at least four workers ended a turn
 * while their own review subtask ran, each read "Its lead, to look at it: its turn ended without
 * asking you anything", and filled their lead's "Waiting on you" list (org/lead-waits.ts) with
 * notices.
 *
 * Every wait source a status input has is listed here with what it reads as; a new input field
 * that says it wakes the task or that the task waits on it fails the ratchet until it is listed.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { deriveUserStatus, OWN_TASK_WAIT_SOURCES, type UserStatusInput } from '../../src/core/user-status.js'
import { completeStatusFacts, type StatusFacts } from '../../src/core/user-status-sync.js'
import type { Task } from '../../src/core/types.js'

const NOW = Date.parse('2026-11-07T01:00:00Z')

/** Every wait source of UserStatusInput, and how a handed-back worker reads with only it set. */
const WAIT_SOURCES: Record<string, { input: Partial<UserStatusInput>; reads: 'task' | 'watch' | 'machine' | 'time' | 'not a wait of a hand-back' }> = {
  waitingOnTasks: { input: { waitingOnTasks: ['Review: the diff'] }, reads: 'task' },
  workersAtWork: { input: { workersAtWork: ['Review: the diff'] }, reads: 'task' },
  triggers: { input: { triggers: ['CI on main'] }, reads: 'watch' },
  // A watch of its own work (watches:"own"): that work goes on, so it reads Working, never a wait.
  ownWorkTriggers: { input: { ownWorkTriggers: ['Results of my test run'] }, reads: 'not a wait of a hand-back' },
  // Its start waits for room on a host: read before any phase, a hand-back included.
  startQueue: { input: { startQueue: { host: 'clouddev', reason: 'no free start slot' } }, reads: 'machine' },
  // A routine's next run wakes a task in progress; a handed-back one is not parked on it (wakeSource(..., false)).
  schedules: { input: { schedules: [{ name: 'Nightly digest', nextAt: '2026-11-07T06:00:00Z' }] }, reads: 'not a wait of a hand-back' },
  // The end of a snooze it set on a thread wakes it, a handed-back one too.
  threadSnoozeUntil: { input: { threadSnoozeUntil: '2026-11-07T06:00:00Z' }, reads: 'time' },
  // A count of every open subtask, handed back ones too: the hand-back reads workersAtWork.
  openWorkers: { input: { openWorkers: 2 }, reads: 'not a wait of a hand-back' },
  // A usage limit stopped its turn: Walnut continues it at the reset, so it waits on that time.
  usageLimit: { input: { usageLimit: { state: 'waiting', engine: 'claude', window: 'five_hour', resetsAt: '2026-11-07T03:00:00Z', dueAt: '2026-11-07T03:01:00Z' } }, reads: 'time' },
  // A model endpoint Walnut retries on its own: a machine wait, read before any of these.
  endpointWait: { input: {}, reads: 'not a wait of a hand-back' },
  // Main's and a lead's own wait (the user's next message), never a worker's.
  isMain: { input: {}, reads: 'not a wait of a hand-back' },
  // An imported program's run waits on its program only when no leader looks at it first: one a
  // person filed under a leader is that leader's (tests/core/program-run-imports.test.ts).
  programRun: { input: {}, reads: 'not a wait of a hand-back' },
}

const handedBack = (over: Partial<UserStatusInput>, processStatus: 'idle' | 'stopped'): UserStatusInput => ({
  phase: 'NEED_ACTION', hasSession: true, hasLeader: true, processStatus, ...over,
})

describe('a handed-back worker that waits on a task of its own reads Waiting on that task', () => {
  it('lists every wait source of the status input (ratchet)', () => {
    const src = fs.readFileSync(path.join(__dirname, '../../src/core/user-status.ts'), 'utf-8')
    const start = src.indexOf('export interface UserStatusInput')
    const body = src.slice(start, src.indexOf('\n}\n', start))
    const waits = [...body.matchAll(/\/\*\*((?:(?!\*\/)[\s\S])*)\*\/\s*\n\s*(\w+)\??:/g)]
      .filter((m) => /wakes? it|waits? (?:on|for)/i.test(m[1]!.replace(/\s+/g, ' ')))
      .map((m) => m[2]!)
    for (const key of waits) expect(Object.keys(WAIT_SOURCES), `${key} is a wait source: list it here and say what a hand-back reads`).toContain(key)
    for (const key of OWN_TASK_WAIT_SOURCES) expect(WAIT_SOURCES[key]?.reads).toBe('task')
  })

  for (const [key, { input, reads }] of Object.entries(WAIT_SOURCES)) {
    if (reads === 'not a wait of a hand-back') continue
    for (const processStatus of ['idle', 'stopped'] as const) {
      it(`${key}, session ${processStatus}: never its lead's`, () => {
        const s = deriveUserStatus(handedBack(input, processStatus), NOW)
        expect(s.state).toBe('waiting')
        expect(s.kind).not.toBe('lead')
        if (reads === 'task') {
          expect(s.kind).toBe('task')
          expect(s.waitingOn).toContain('Review: the diff')
        }
      })
    }
  }

  it('with none of them, it is its lead to look at, as before; and its own ask or done report still speaks', () => {
    expect(deriveUserStatus(handedBack({}, 'idle'), NOW)).toMatchObject({ state: 'waiting', kind: 'lead' })
    expect(deriveUserStatus(handedBack({}, 'stopped'), NOW)).toMatchObject({ state: 'waiting', kind: 'lead' })
    const at = new Date(NOW).toISOString()
    expect(deriveUserStatus(handedBack({ workersAtWork: ['Review'], report: { state: 'needs', ask: 'Approve the spend', at } as never }, 'idle'), NOW).state).toBe('needs')
    expect(deriveUserStatus(handedBack({ workersAtWork: ['Review'], report: { state: 'done', at } as never }, 'idle'), NOW)).toMatchObject({ kind: 'lead' })
    // A turn still running, or its report still to come, is not read as a wait yet.
    expect(deriveUserStatus(handedBack({ workersAtWork: ['Review'], reportPending: true }, 'idle'), NOW).kind).not.toBe('task')
  })

  it('a subtask counts as at work only in progress or parked on its own wait; handed back or not started it is its parent to look at', () => {
    const task = (id: string, phase: Task['phase'], parent?: string): Task => ({ id, title: `T ${id}`, phase, ...(parent ? { parent_task_id: parent } : {}) } as Task)
    const facts = { titles: new Map() } as unknown as StatusFacts
    completeStatusFacts(facts, [
      task('p', 'NEED_ACTION'),
      task('a', 'IN_PROGRESS', 'p'), task('b', 'WAITING', 'p'), task('c', 'NEED_ACTION', 'p'), task('d', 'TODO', 'p'), task('e', 'COMPLETE', 'p'),
    ])
    expect(facts.workersAtWork?.get('p')).toEqual(['T a', 'T b'])
    expect(facts.openWorkers?.get('p')).toBe(4)
  })
})

// 2026-11-23: the status did not show whether a task was really working or had stopped. A task whose
// own CLI sat idle read Working ("its own work goes on") only because its report said working while
// its subtasks ran: the work going on is its team's. It reads Waiting on them, the same with its CLI
// idle or stopped, in progress or parked; with no subtask at work, only work outliving its turn carries it.
describe('a task whose own session is idle while its subtasks work reads Waiting on them, never Working', () => {
  const at = new Date(NOW - 60_000).toISOString()
  const working = { state: 'working', at, now: 'Driving the team' } as never
  const base = (over: Partial<UserStatusInput>): UserStatusInput => ({
    hasSession: true, processStatus: 'idle', phaseChangedAt: new Date(NOW - 600_000).toISOString(),
    report: working, openWorkers: 3, workersAtWork: ['A', 'B', 'C'], ...over,
  })
  it('in progress or parked, its CLI idle or stopped: waiting on its subtasks, its own words kept', () => {
    for (const phase of ['IN_PROGRESS', 'WAITING', 'NEED_ACTION'] as const) {
      for (const processStatus of ['idle', 'stopped'] as const) {
        const s = deriveUserStatus(base({ phase, processStatus }), NOW)
        expect(s, `${phase} ${processStatus}`).toMatchObject({ state: 'waiting', kind: 'task', now: 'Driving the team' })
        expect(s.carriesOn, `${phase} ${processStatus}`).toBeUndefined()
        expect(s.waitingOn, `${phase} ${processStatus}`).toMatch(/Its workers \(3 open\)|Its subtasks at work: A, B, C/)
      }
    }
  })
  it('parked with no report, it names its subtasks at work, not "a message"', () => {
    expect(deriveUserStatus(base({ phase: 'WAITING', report: null }), NOW)).toMatchObject({ state: 'waiting', kind: 'task', waitingOn: 'Its subtasks at work: A, B, C' })
  })
  it('with no subtask at work, its working report reads Working only while its own work outlives the turn', () => {
    expect(deriveUserStatus(base({ phase: 'IN_PROGRESS', openWorkers: 0, workersAtWork: [], outliving: ['background'] }), NOW)).toMatchObject({ state: 'working', carriesOn: 'process' })
    // 2026-12-05: an idle CLI with nothing armed carries nothing on.
    expect(deriveUserStatus(base({ phase: 'IN_PROGRESS', openWorkers: 0, workersAtWork: [] }), NOW).state).not.toBe('working')
    // A turn running is Working whatever its team does.
    expect(deriveUserStatus(base({ phase: 'IN_PROGRESS', processStatus: 'running' }), NOW).state).toBe('working')
  })
})
