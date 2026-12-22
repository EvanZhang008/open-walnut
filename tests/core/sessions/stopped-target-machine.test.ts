/**
 * The stopped-target plan with the real machine-stop watch (machine-stop.ts), on made-up records: which
 * stop is the machine's, which leads can still take a request, and which letters go out. The two were
 * each right alone and wrong together: while a fault was open, any session's own small error read as
 * the machine's, and each sent the user a letter of its own.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-stopped-target-machine'))

import { MachineStops, type MachineStopDeps } from '../../../src/core/sessions/machine-stop.js'
import { chainSessionIds, planStoppedTarget, stoppedTargetAnswerLine, type StoppedPlan } from '../../../src/core/sessions/stopped-target.js'
import type { SessionRecord, Task } from '../../../src/core/types.js'

const TOO_OLD = 'API Error: 400 Claude Code 2.1.322 does not support this model; version 2.1.323 or newer is required.'
const DROPPED = 'API Error: Connection dropped (ECONNRESET)'
const REFUSED = 'API Error: Connection refused (ECONNREFUSED)'
const MIN = 60_000
const T0 = Date.parse('2026-12-22T07:34:48Z')
const OPUS = 'claude-opus-5-6'

let dir: string
beforeEach(async () => { dir = await fs.mkdtemp(path.join(os.tmpdir(), 'stopped-machine-')) })
afterEach(async () => { await fs.rm(dir, { recursive: true, force: true }) })

/** A target under a lead under Main, every session on this machine unless a test says otherwise. */
function rig() {
  let now = T0
  let told: boolean | undefined
  const recs = new Map<string, SessionRecord>()
  const letters: string[] = []
  const m = new MachineStops({
    now: () => now,
    errorSessions: async () => [...recs.values()].filter((r) => r.process_status === 'error'),
    getSession: async (sid) => recs.get(sid) ?? null,
    ownError: async (r) => /usage limit/.test(r.errorMessage ?? ''),
    taskSessions: async () => [], connected: async () => [], menus: async () => ({}), fixMode: async () => 'off',
    openFixTask: async () => 'task-fix', tellFixTask: async () => false, closeFixTask: async () => {},
    send: async (l) => { letters.push(l.subject); return `letter-${letters.length}` },
    archive: async () => {}, language: async () => 'en', statePath: path.join(dir, 'machine-stops.json'),
  } satisfies MachineStopDeps)
  const put = (sid: string, over: Partial<SessionRecord>) => {
    recs.set(sid, { claudeSessionId: sid, taskId: `t-${sid}`, host: '__local__', process_status: 'idle', modelMaxWindowModel: OPUS, statusUpdatedAt: new Date(now).toISOString(), ...over } as unknown as SessionRecord)
  }
  const fail = (sid: string, errorMessage = TOO_OLD, over: Partial<SessionRecord> = {}) => put(sid, { process_status: 'error', errorMessage, ...over })
  const tasks = [
    { id: 't-target', title: 'Target', parent_task_id: 't-lead', phase: 'IN_PROGRESS' },
    { id: 't-lead', title: 'Lead', phase: 'IN_PROGRESS' },
    { id: 't-main', title: 'Main', phase: 'IN_PROGRESS', org_role: 'main' },
  ] as Task[]
  /** The send's own two steps: the plan, then the watch told of a stopped chain (session-send-core.ts). */
  const send = async (id = 'rq-1'): Promise<StoppedPlan> => {
    const plan = await planStoppedTarget({ target: recs.get('target')!, targetTaskId: 't-target', senders: ['t-sender'], moves: true }, {
      tasks: async () => tasks, sessionOf: async (t) => recs.get(t.id.slice(2)) ?? null,
      turnOf: async () => ({ waits: [], stops: [] }), faultOf: (r) => m.faultFor(r),
      admits: async () => true, switchOn: async () => true,
    }, now)
    if (plan.kind === 'all_stopped') {
      told = (await m.reportChain({
        sessionIds: chainSessionIds(plan),
        request: { id, toTaskId: 't-target' },
      })).told
    }
    return plan
  }
  /** Three sessions on one error: the machine's fault, its letter out. */
  const machineDown = async (error = TOO_OLD) => { for (const s of ['a', 'b', 'c']) fail(s, error); await m.look() }
  return { m, recs, letters, put, fail, send, machineDown, told: () => told, pass: (ms: number) => { now += ms } }
}

describe('a machine at fault', () => {
  it('the whole line on it: the request waits, and the one letter already out speaks for it', async () => {
    const r = rig()
    await r.machineDown()
    r.fail('target'); r.put('lead', {}); r.fail('main')
    expect((await r.send()).kind).toBe('all_stopped')
    expect((await r.send('rq-2')).kind).toBe('all_stopped')
    expect(r.letters).toHaveLength(1)
  })

  it('an idle session there is as good as stopped: the message would be the one it fails on', async () => {
    const r = rig()
    await r.machineDown()
    r.pass(MIN)
    r.put('target', {}); r.put('lead', {}); r.put('main', {})
    const plan = await r.send()
    expect(plan).toMatchObject({ kind: 'all_stopped', stopped: { expected: true, cause: 'cli_outdated', since: '2026-12-22T07:34:48.000Z' } })
    expect(r.told(), 'the letter already out speaks for it').toBe(true)
    expect(r.letters).toHaveLength(1)
    if (plan.kind !== 'none') expect(stoppedTargetAnswerLine({ ...plan.stopped, outcome: 'told' })).toMatch(/It has not failed yet, but its next turn meets the same error/)
    // One in a turn now is being served, and one on another model is not met by it.
    r.put('target', { process_status: 'running' })
    expect((await r.send()).kind).toBe('none')
    r.put('target', { modelMaxWindowModel: 'claude-opus-5-5' })
    expect((await r.send()).kind).toBe('none')
  })

  it('another session that only dropped its connection is no part of it: no second letter', async () => {
    const r = rig()
    await r.machineDown()
    r.fail('target', DROPPED); r.put('lead', { modelMaxWindowModel: 'claude-sonnet-5-6' }); r.put('main', {})
    r.pass(MIN)
    expect((await r.send()).kind).toBe('told')
    expect(r.letters).toHaveLength(1)
  })

  it('a lead on an error of its own adds no letter about that error', async () => {
    const r = rig()
    await r.machineDown()
    r.fail('target'); r.fail('lead', 'You have hit your usage limit'); r.put('main', {})
    await r.send()
    expect(r.letters).toHaveLength(1)
  })

  it('a lead there on another model still takes the request, one version apart too', async () => {
    const r = rig()
    await r.machineDown()
    r.fail('target'); r.put('lead', { modelMaxWindowModel: 'claude-opus-5-5' })
    const plan = await r.send()
    expect(plan.kind === 'hand_up' && plan.to.taskId).toBe('t-lead')
  })

  it('an endpoint down stops every model, until one ends a turn cleanly there', async () => {
    const r = rig()
    for (const s of ['a', 'b', 'c']) r.fail(s, REFUSED)
    await r.m.look(); r.pass(20 * MIN); await r.m.look()
    r.fail('target', REFUSED); r.put('lead', { modelMaxWindowModel: 'claude-sonnet-5-6' }); r.put('main', {})
    expect((await r.send()).kind).toBe('all_stopped')
    r.pass(MIN)
    await r.m.noteClean('lead')
    const after = await r.send('rq-2')
    expect(after.kind === 'hand_up' && after.to.taskId).toBe('t-lead')
  })
})

describe('no fault of the machine yet', () => {
  it('a fault one request opened never counts as the machine\'s for the next session', async () => {
    const r = rig()
    r.fail('target'); r.put('lead', {}); r.put('main', {})
    expect((await r.send()).kind).toBe('all_stopped')
    expect(r.letters).toHaveLength(1)
    // Another session there, on another model, whose turn failed once.
    r.fail('target', 'API Error: 500 Internal server error', { modelMaxWindowModel: 'claude-sonnet-5-6' })
    expect((await r.send('rq-2')).kind).toBe('told')
    expect(r.letters).toHaveLength(1)
  })

  it('one dropped connection and idle leads: no letter at all', async () => {
    const r = rig()
    r.fail('target', DROPPED); r.put('lead', {}); r.put('main', {})
    r.pass(MIN)
    expect((await r.send()).kind).toBe('told')
    expect(r.letters).toEqual([])
  })
})
