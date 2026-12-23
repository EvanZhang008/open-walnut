/**
 * Several sessions of one machine on the same error are ONE fault: one letter, one fix task, and that task
 * runs where turns still work (2026-12-22: a Mac's Claude Code was too old for its new default model;
 * 32 sessions stopped for nine hours, nobody told the user, and three fix tasks each started on that
 * same machine and model and stopped too).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
vi.hoisted(() => { process.env.WALNUT_LEADER_PLATFORM = 'darwin' })
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-machine-stop'))
const starts = vi.hoisted(() => ({ quick: [] as Array<Record<string, unknown>>, task: [] as Array<Record<string, unknown>>, tasks: [] as Array<Record<string, unknown>> }))
vi.mock('../../../src/core/sessions/quick-start.js', () => ({ quickStartSession: async (o: Record<string, unknown>) => { starts.quick.push(o); return { id: `fix-${starts.quick.length}` } } }))
vi.mock('../../../src/core/sessions/task-start.js', () => ({ startSessionForTask: async (o: Record<string, unknown>) => { starts.task.push(o); return { started: true } } }))
vi.mock('../../../src/core/self-repair/walnut-source.js', () => ({ ensureWalnutSource: async () => ({ source: { dir: '/src/walnut' }, cloned: false }) }))
vi.mock('../../../src/core/self-repair/fix-briefing.js', () => ({ whereSection: () => [] }))
vi.mock('../../../src/core/task-manager.js', () => ({ listTasksByIds: async (ids: string[]) => starts.tasks.filter((t) => ids.includes(t.id as string)) }))
vi.mock('../../../src/core/session-tracker.js', () => ({ getSessionsForTask: async () => [] }))

import {
  __setMachineStopsForTesting, CLOSE_AFTER_MS, HOLDS_INVESTIGATIONS_MS, MachineStops, MAX_FIX_PLACES, ownMachineStop, placeForFix, RETURN_TOLD_AFTER_MS, reportChainStopped, type MachineStopDeps,
} from '../../../src/core/sessions/machine-stop.js'
import { pickFixPlace, sessionErrorStop, stopSignature, PASSING_GRACE_MS } from '../../../src/core/sessions/machine-stop-model.js'
import { openFixTask, tellTask } from '../../../src/core/health-monitor/fix-task.js'
import type { SessionRecord } from '../../../src/core/types.js'

const TOO_OLD = "API Error: 400 bedrock: Claude Code 2.1.322 does not support this model; version 2.1.323 or newer is required. Run 'claude update', or update the Claude desktop app, then try again."
const REFUSED = 'API Error: Connection refused (ECONNREFUSED)'
const MIN = 60_000
const T0 = Date.parse('2026-12-22T07:49:38Z')
const MENU = [
  { id: 'opus', resolvedModel: 'claude-opus-5-6' }, { id: 'fable', resolvedModel: 'claude-fable-5-2' },
  { id: 'gpt-6.2-sol', resolvedModel: 'gpt-6.2-sol' },
]

let dir: string
beforeEach(async () => { dir = await fs.mkdtemp(path.join(os.tmpdir(), 'machine-stop-')); starts.quick.length = starts.task.length = starts.tasks.length = 0 })
afterEach(async () => { __setMachineStopsForTesting(null); await fs.rm(dir, { recursive: true, force: true }) })

function rig(over: Partial<MachineStopDeps> = {}) {
  let now = T0
  const recs = new Map<string, SessionRecord>()
  const letters: Array<{ subject: string; markdown: string; opKey: string }> = []
  const archived: string[] = []
  const opened: Array<{ place: { host: string; model?: string }; brief: string }> = []
  const closed: string[] = []
  const deps: MachineStopDeps = {
    now: () => now,
    errorSessions: async () => [...recs.values()].filter((r) => r.process_status === 'error'),
    getSession: async (sid) => recs.get(sid) ?? null,
    ownError: async (r) => !!(r as { own?: boolean }).own,
    taskSessions: async (id) => [...recs.values()].filter((r) => r.taskId === id),
    connected: async () => ['devbox'],
    menus: async () => ({ __local__: MENU, devbox: MENU }),
    fixMode: async () => 'start',
    openFixTask: async ({ place, brief }) => { opened.push({ place, brief }); return `task-fix-${opened.length}` },
    tellFixTask: async () => false,
    closeFixTask: async (id) => { closed.push(id) },
    send: async (l) => { letters.push(l); return `letter-${letters.length}` },
    archive: async ({ letterId }) => { archived.push(letterId ?? '') },
    language: async () => 'en',
    statePath: path.join(dir, 'machine-stops.json'),
    ...over,
  }
  const fail = (sid: string, text = TOO_OLD, o: Partial<SessionRecord> = {}) => {
    recs.set(sid, {
      claudeSessionId: sid, taskId: `t-${sid}`, host: '__local__', process_status: 'error', errorMessage: text,
      modelMaxWindowModel: 'claude-opus-5-6', statusUpdatedAt: new Date(now).toISOString(), ...o,
    } as unknown as SessionRecord)
  }
  const run = async (sid: string, model: string, host = '__local__') => {
    recs.set(sid, { claudeSessionId: sid, host, process_status: 'idle', modelMaxWindowModel: model } as unknown as SessionRecord)
    await m.noteClean(sid)
  }
  const m = new MachineStops(deps)
  return { m, deps, recs, letters, archived, opened, closed, fail, run, pass: (ms: number) => { now += ms } }
}

describe('one fault of a machine', () => {
  it('is told once at the third session, with the machine, since when, how many and what to do', async () => {
    const r = rig()
    await r.run('ok', 'claude-fable-5-2')
    r.fail('a'); await r.m.look()
    r.pass(3 * MIN); r.fail('b'); await r.m.look()
    expect(r.letters).toEqual([])
    r.pass(3 * MIN); r.fail('c'); await r.m.look()
    expect(r.letters).toHaveLength(1)
    expect(r.letters[0]!.subject).toBe('3 sessions on this Mac stopped: Claude Code is too old')
    expect(r.letters[0]!.markdown).toMatch(/At least 3 sessions/)
    expect(r.letters[0]!.markdown).toContain('claude update')
    expect(r.letters[0]!.markdown).toContain('2.1.323')
    expect(r.letters[0]!.markdown).toContain('task-fix-1')
    for (let i = 0; i < 29; i++) { r.pass(MIN); r.fail(`s${i}`); await r.m.look() }
    expect(r.letters).toHaveLength(1)
    expect(r.opened).toHaveLength(1)
  })

  it('starts its fix task on a model that still ends turns there, never the one that stopped', async () => {
    const r = rig()
    await r.run('ok', 'claude-fable-5-2'); await r.run('old', 'claude-opus-5-5')
    for (const s of ['a', 'b', 'c']) r.fail(s)
    await r.m.look()
    expect(r.opened[0]!.place).toMatchObject({ host: '__local__', model: 'fable' })
  })

  it('goes to another machine when nothing works on this one, and says so when nothing works anywhere', async () => {
    const r = rig()
    await r.run('there', 'claude-opus-5-5', 'devbox')
    for (const s of ['a', 'b', 'c']) r.fail(s)
    await r.m.look()
    expect(r.opened[0]!.place).toMatchObject({ host: 'devbox', model: 'opus' })

    const none = rig({ statePath: path.join(dir, 'none.json') })
    for (const s of ['a', 'b', 'c']) none.fail(s)
    await none.m.look()
    expect(none.opened).toEqual([])
    expect(none.letters[0]!.markdown).toContain('No task is working on it.')
    // A model that works there later gets the task then.
    none.pass(MIN); await none.run('ok', 'claude-fable-5-2'); await none.m.look()
    expect(none.opened[0]!.place).toMatchObject({ model: 'fable' })
  })

  it('moves the fix task on when it stops the same way, a few times only', async () => {
    const r = rig()
    await r.run('f', 'claude-fable-5-2'); await r.run('s', 'gpt-6.2-sol'); await r.run('d', 'claude-opus-5-5', 'devbox')
    for (const s of ['a', 'b', 'c']) r.fail(s)
    await r.m.look()
    for (let i = 1; i <= 5; i++) {
      r.fail(`fix-session-${i}`, TOO_OLD, { taskId: `task-fix-${i}`, modelMaxWindowModel: undefined } as Partial<SessionRecord>)
      r.pass(MIN); await r.m.look()
    }
    expect(r.opened.map((o) => `${o.place.host}:${o.place.model}`)).toEqual(['__local__:fable', '__local__:gpt-6.2-sol', 'devbox:opus'])
    expect(r.opened).toHaveLength(MAX_FIX_PLACES)
    expect(r.closed).toEqual(['task-fix-1', 'task-fix-2'])
  })

  it('is over once no session stands on it, or a turn of that model ran there again: the letter archives itself', async () => {
    const r = rig()
    for (const s of ['a', 'b', 'c']) r.fail(s)
    await r.m.look()
    // A message tried again leaves the error for a moment: not over yet.
    for (const s of ['a', 'b', 'c']) r.recs.get(s)!.process_status = 'running'
    await r.m.look(); r.pass(MIN); await r.m.look()
    expect(r.archived).toEqual([])
    r.pass(CLOSE_AFTER_MS); await r.m.look()
    expect(r.archived).toEqual(['letter-1'])

    const again = rig({ statePath: path.join(dir, 'again.json') })
    for (const s of ['a', 'b', 'c']) again.fail(s)
    await again.m.look()
    // An older model of the family still runs there: that says nothing of the one that stopped.
    again.pass(MIN); await again.run('x', 'claude-opus-5-5'); await again.m.look()
    expect(again.archived).toEqual([])
    again.pass(MIN); await again.run('a', 'claude-opus-5-6'); await again.m.look()
    expect(again.archived).toEqual(['letter-1'])
    // The sessions nobody wrote to since still read error (2026-12-22's replay: a second letter and seven more fix tasks).
    for (let i = 0; i < 600; i += 30) { again.pass(30 * MIN); await again.m.look() }
    expect(again.letters).toHaveLength(1)
    expect(again.opened).toHaveLength(0)
  })

  it('a restart keeps the fault and sends no second letter', async () => {
    const r = rig()
    for (const s of ['a', 'b', 'c']) r.fail(s)
    await r.m.look()
    const next = new MachineStops(r.deps)
    await next.look()
    expect(r.letters).toHaveLength(1)
    expect(await next.holdsLetter({ id: 'letter-1' })).toBe(true)
  })

  it('an error that may pass by itself is told only after it lasted', async () => {
    const r = rig()
    for (const s of ['a', 'b', 'c']) r.fail(s, REFUSED)
    await r.m.look()
    expect(r.letters).toEqual([])
    r.pass(PASSING_GRACE_MS); await r.m.look()
    expect(r.letters[0]!.subject).toContain('the model cannot be reached')
  })

  it('sessions stopped by something of their own, on different errors, or long ago are no fault of the machine', async () => {
    const r = rig()
    for (const s of ['a', 'b', 'c']) r.fail(s, 'API Error: 403 denied', { own: true } as unknown as Partial<SessionRecord>)
    for (const s of ['d', 'e', 'f']) r.fail(s, 'Prompt is too long')
    r.fail('g', 'API Error: 403 denied'); r.fail('h', 'API Error: 404 no such model'); r.fail('i', TOO_OLD)
    r.fail('j', TOO_OLD, { host: 'devbox' }); r.fail('k', TOO_OLD, { host: 'devbox' })
    for (const s of ['l', 'm', 'n']) r.fail(s, 'API Error: 401 old', { statusUpdatedAt: new Date(T0 - 7 * 86_400_000).toISOString() })
    await r.m.look()
    expect(r.letters).toEqual([])
  })
})

describe('a fault that flaps', () => {
  it('back within hours sends no second letter and opens no second task', async () => {
    const r = rig()
    await r.run('ok', 'claude-fable-5-2')
    for (let i = 0; i < 4; i++) {
      for (const s of ['a', 'b', 'c']) r.fail(s)
      await r.m.look()
      r.pass(MIN)
      for (const s of ['a', 'b', 'c']) await r.run(s, 'claude-opus-5-6')
      r.pass(CLOSE_AFTER_MS); await r.m.look(); r.pass(CLOSE_AFTER_MS); await r.m.look()
    }
    expect(r.letters).toHaveLength(1)
    expect(r.opened).toHaveLength(1)
  })
})

describe('what a fault never does for good', () => {
  it('back and standing for 15 minutes, it is told and worked on like a new one', async () => {
    const r = rig()
    await r.run('ok', 'claude-fable-5-2')
    for (const s of ['a', 'b', 'c']) r.fail(s)
    await r.m.look()
    r.pass(MIN); await r.run('a', 'claude-opus-5-6'); await r.m.look()
    expect(r.archived).toEqual(['letter-1'])
    r.pass(30 * MIN)
    for (const s of ['a', 'b', 'c']) r.fail(s)
    await r.m.look()
    expect(r.letters).toHaveLength(1)
    r.pass(RETURN_TOLD_AFTER_MS); await r.m.look()
    expect(r.letters).toHaveLength(2)
    expect(r.opened).toHaveLength(2)
  })

  it('a fault that came back goes on in its open fix task, never a second one, and an unreadable one is asked again', async () => {
    const told: string[] = []
    let broken = true
    const r = rig({ tellFixTask: async (id) => { if (broken) throw new Error('store'); told.push(id); return true } })
    await r.run('ok', 'claude-fable-5-2')
    for (const s of ['a', 'b', 'c']) r.fail(s)
    await r.m.look()
    r.pass(MIN); await r.run('a', 'claude-opus-5-6'); await r.m.look()
    r.pass(30 * MIN)
    for (const s of ['a', 'b', 'c']) r.fail(s)
    await r.m.look()
    r.pass(RETURN_TOLD_AFTER_MS); await r.m.look()
    expect(told).toEqual([])
    broken = false
    r.pass(MIN); await r.m.look(); r.pass(MIN); await r.m.look()
    expect(told).toEqual(['task-fix-1'])
    expect(r.opened).toHaveLength(1)
  })

  it('a turn told late counts from when it ran, never as a turn since the failures', async () => {
    const r = rig()
    for (const s of ['a', 'b', 'c']) r.fail(s)
    await r.m.look()
    r.pass(10 * MIN)
    r.recs.set('z', { claudeSessionId: 'z', host: '__local__', process_status: 'idle' } as unknown as SessionRecord)
    await r.m.noteClean('z', 'claude-opus-5-6', T0 - MIN)
    await r.m.look()
    expect(r.archived).toEqual([])
    await r.m.noteClean('z', 'claude-opus-5-6', T0 + 9 * MIN)
    await r.m.look()
    expect(r.archived).toEqual(['letter-1'])
  })

  it('a fault that came back and ended again before it was told stays untold', async () => {
    const r = rig()
    await r.run('ok', 'claude-fable-5-2')
    for (const s of ['a', 'b', 'c']) r.fail(s)
    await r.m.look()
    r.pass(MIN); await r.run('a', 'claude-opus-5-6'); await r.m.look()
    r.pass(30 * MIN)
    for (const s of ['a', 'b', 'c']) r.fail(s)
    await r.m.look()
    r.pass(RETURN_TOLD_AFTER_MS - MIN)
    for (const s of ['a', 'b', 'c']) r.recs.get(s)!.process_status = 'idle'
    await r.m.look(); r.pass(MIN); await r.m.look()
    expect(r.letters).toHaveLength(1)
    expect(r.opened).toHaveLength(1)
  })

  it('is over when the model runs again, whatever spelling of it a record keeps', async () => {
    const r = rig()
    for (const s of ['a', 'b', 'c']) r.fail(s, TOO_OLD, { modelMaxWindowModel: 'global.anthropic.claude-opus-5-6[1m]' })
    await r.m.look()
    r.pass(MIN)
    r.recs.set('z', { claudeSessionId: 'z', host: '__local__', process_status: 'idle' } as unknown as SessionRecord)
    await r.m.noteClean('z', 'claude-opus-5-6')
    await r.m.look()
    expect(r.archived).toEqual(['letter-1'])
  })

  it('stops ruling this machine out for other fix tasks after hours', async () => {
    const r = rig()
    for (const s of ['a', 'b', 'c']) r.fail(s)
    await r.m.look()
    expect(await r.m.fixPlace()).toBeNull()
    expect(await r.m.holdsInvestigations()).not.toBeNull()
    r.pass(HOLDS_INVESTIGATIONS_MS)
    expect(await r.m.fixPlace()).toBeUndefined()
    expect(await r.m.holdsInvestigations()).toBeNull()
  })
})

describe('no session up the line can take a request', () => {
  it('stays open while a session it named still stands on an error of its own', async () => {
    const r = rig()
    __setMachineStopsForTesting(r.m)
    r.fail('lead', 'You have hit your limit', { own: true } as unknown as Partial<SessionRecord>)
    expect((await reportChainStopped({ sessionIds: ['lead'], request: { id: 'rq-1', toTaskId: 't-lead' } })).told).toBe(true)
    // Another session's clean turn on the same model says nothing about this one's own error.
    r.pass(MIN); await r.run('x', 'claude-opus-5-6')
    r.pass(10 * MIN); await r.m.look(); r.pass(10 * MIN); await r.m.look()
    expect(r.archived).toEqual([])
    r.recs.get('lead')!.process_status = 'idle'
    await r.m.look(); r.pass(CLOSE_AFTER_MS); await r.m.look()
    expect(r.archived).toEqual(['letter-1'])
  })

  it('a session whose model runs again since is no stop, and a letter that did not go out is not told', async () => {
    const r = rig()
    __setMachineStopsForTesting(r.m)
    r.fail('old'); r.pass(MIN); await r.run('x', 'claude-opus-5-6')
    expect((await reportChainStopped({ sessionIds: ['old'], request: { id: 'rq-1', toTaskId: 't' } })).told).toBe(false)
    const broken = rig({ send: async () => { throw new Error('store') }, statePath: path.join(dir, 'broken.json') })
    __setMachineStopsForTesting(broken.m)
    broken.fail('a')
    expect((await reportChainStopped({ sessionIds: ['a'], request: { id: 'rq-2', toTaskId: 't' } })).told).toBe(false)
  })

  it('tells the user at once however few stopped, and one letter covers every such request', async () => {
    const r = rig()
    __setMachineStopsForTesting(r.m)
    r.fail('worker'); r.fail('lead')
    const first = await reportChainStopped({ sessionIds: ['worker', 'lead'], request: { id: 'rq-1', toTaskId: 't-worker' } })
    expect(first.told).toBe(true)
    expect(r.letters).toHaveLength(1)
    const second = await reportChainStopped({ sessionIds: ['worker', 'lead'], request: { id: 'rq-2', toTaskId: 't-worker' } })
    expect(second).toEqual(first)
    expect(r.letters).toHaveLength(1)
    r.recs.get('worker')!.process_status = 'idle'
    expect(await reportChainStopped({ sessionIds: ['worker'], request: { id: 'rq-3', toTaskId: 't-worker' } })).toEqual({ told: false, stopIds: [] })
  })

  it('without a watcher here nothing is claimed as told', async () => {
    expect(await reportChainStopped({ sessionIds: ['x'], request: { id: 'rq-1', toTaskId: 't' } })).toEqual({ told: false, stopIds: [] })
  })
})

describe('every fix task starts where turns work', () => {
  const alarm = { alarmId: 'disk.free', title: 'Fix: disk', brief: 'brief', mode: 'start' as const }

  it('a health fix task leaves the machine and model that stopped alone', async () => {
    const r = rig()
    __setMachineStopsForTesting(r.m)
    await openFixTask(alarm)
    expect(starts.quick[0]).not.toHaveProperty('model')
    await r.run('ok', 'claude-fable-5-2')
    for (const s of ['a', 'b', 'c']) r.fail(s)
    await r.m.look()
    expect(await ownMachineStop()).toMatchObject({ taskId: 'task-fix-1' })
    await openFixTask(alarm)
    expect(starts.quick[1]).toMatchObject({ model: 'fable', cwd: '/src/walnut' })
    starts.tasks.push({ id: 'recorded', title: 'R', phase: 'TODO' })
    await tellTask({ taskId: 'recorded', text: 'x', start: true })
    expect(starts.task[0]).toMatchObject({ model: 'fable' })
  })

  it('on another machine it starts in that home and is told how to reach this one', async () => {
    const r = rig()
    __setMachineStopsForTesting(r.m)
    await r.run('there', 'claude-opus-5-5', 'devbox')
    for (const s of ['a', 'b', 'c']) r.fail(s)
    await r.m.look()
    await openFixTask(alarm)
    expect(starts.quick[0]).toMatchObject({ host: 'devbox', cwd: '~' })
    expect(starts.quick[0]!.message).toContain('host_exec')
  })

  it('with no place known to work it does not start at all', async () => {
    const r = rig()
    __setMachineStopsForTesting(r.m)
    for (const s of ['a', 'b', 'c']) r.fail(s)
    await r.m.look()
    expect(await placeForFix()).toBeNull()
    await expect(openFixTask(alarm)).rejects.toThrow(/no other machine or model/)
    expect(starts.quick).toEqual([])
  })

  it('every session start of a health fix task takes its place from startPlace', async () => {
    const src = await fs.readFile(path.join(__dirname, '../../../src/core/health-monitor/fix-task.ts'), 'utf8')
    const calls = [...src.matchAll(/await (?:quickStartSession|startSessionForTask)\(\{[\s\S]*?\n\s*\}\)/g)].map((m) => m[0])
    expect(calls.length).toBeGreaterThanOrEqual(2)
    for (const c of calls) expect(c, 'start a fix task with `...at` from startPlace()').toContain('...at')
    expect((src.match(/\b(?:quickStartSession|startSessionForTask)\(/g) ?? []).length).toBe(calls.length)
  })
})

describe('what counts', () => {
  it('a stopped, running or archived session stands on no error', () => {
    const base = { process_status: 'error', errorMessage: TOO_OLD, statusUpdatedAt: '2026-12-22T07:49:38Z' } as unknown as SessionRecord
    expect(sessionErrorStop(base)).toMatchObject({ host: '__local__', cause: 'cli_outdated', since: '2026-12-22T07:49:38Z' })
    expect(sessionErrorStop({ ...base, process_status: 'stopped' })).toBeNull()
    expect(sessionErrorStop({ ...base, archived: true })).toBeNull()
    // The error text cleared as a message is written to it, the row still in error (2026-12-23).
    const moved = { timestamp: '2026-12-22T07:49:38Z', process_status: 'error' as const, reason: 'api_error' as const, changed_by: 'session-runner' as const, message: base.errorMessage }
    expect(sessionErrorStop({ ...base, errorMessage: undefined, status_history: [moved] })).toMatchObject({ cause: 'cli_outdated', reason: base.errorMessage })
    expect(sessionErrorStop({ ...base, errorMessage: undefined, status_history: [{ ...moved, process_status: 'running' as const }, moved] })).toMatchObject({ cause: 'error', reason: '' })
    expect(sessionErrorStop({ ...base, endpointWait: { state: 'waiting', since: '2026-12-22T07:00:00Z', host: '__local__', where: 'this Mac', resumes: 0 } })!.since).toBe('2026-12-22T07:00:00Z')
  })

  it('the same error of two sessions has one key, whatever ids it names', () => {
    const k = (reason: string) => stopSignature({ reason, cause: 'error' }, false)
    expect(k('API Error: 403 denied (request 11111111-2222-4333-8444-555555555555)')).toBe(k('API Error: 403 denied (request 99999999-2222-4333-8444-555555555555)'))
  })

  it('a clean turn older than a day proves nothing', () => {
    const input = { own: '__local__', now: T0, stopped: [], tried: [], connected: [], menus: { __local__: MENU } }
    expect(pickFixPlace({ ...input, clean: [{ host: '__local__', model: 'claude-fable-5-2', family: 'fable', at: T0 - 25 * 3_600_000 }] })).toBeNull()
    expect(pickFixPlace({ ...input, clean: [{ host: '__local__', model: 'claude-fable-5-2', family: 'fable', at: T0 - 3_600_000 }] })).toMatchObject({ model: 'fable' })
  })
})
