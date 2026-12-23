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
import { switchedModel } from '../../../src/core/sessions/machine-stop-model.js'
import { EventNames, type BusEvent } from '../../../src/core/event-bus.js'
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
  /** Sessions whose endpoint wait Walnut gave up on. */
  const gaveUp = new Set<string>()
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
    const plan = await planStoppedTarget({ target: recs.get('target')!, targetTaskId: 't-target', sender: 't-sender', moves: true }, {
      tasks: async () => tasks, sessionOf: async (t) => recs.get(t.id.slice(2)) ?? null,
      turnOf: async (r) => ({ waits: [], stops: gaveUp.has(r.claudeSessionId) ? [{ reason: 'endpoint_wait' }] : [] }), faultOf: (r) => m.faultFor(r), ranSince: (r, at) => m.ranThereSince(r, at), ownStop: (r, s) => m.ownStop(r, s),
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
  return { m, recs, letters, gaveUp, put, fail, send, machineDown, told: () => told, pass: (ms: number) => { now += ms } }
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

describe('a session that works again is no stopped one', () => {
  it('its model ran there since: the message stays, though its own wait gave up', async () => {
    const r = rig()
    r.fail('target', REFUSED); r.gaveUp.add('target'); r.put('lead', { host: 'devbox' })
    r.pass(60 * MIN)
    expect((await r.send()).kind).toBe('hand_up')
    await r.m.noteClean('lead')
    expect((await r.send()).kind, 'a clean turn on another machine proves nothing').toBe('hand_up')
    r.put('other', {})
    await r.m.noteClean('other')
    const plan = await r.send()
    expect(plan).toMatchObject({ kind: 'told', stopped: { over: true } })
    if (plan.kind !== 'none') expect(stoppedTargetAnswerLine({ ...plan.stopped, outcome: 'told' })).toMatch(/What stopped it is past/)
    // The same for a lead: it takes what its worker cannot.
    r.fail('target', TOO_OLD); r.fail('lead', REFUSED); r.gaveUp.add('lead')
    r.pass(MIN)
    await r.m.noteClean('other')
    r.fail('target', TOO_OLD, { modelMaxWindowModel: 'claude-fable-5-2' })
    const up = await r.send()
    expect(up.kind === 'hand_up' && up.to.taskId).toBe('t-lead')
  })

  it('an error of its own is not past because its model answers others', async () => {
    const r = rig()
    const own = ['Prompt is too long', 'You have hit your usage limit']
    for (const words of own) {
      r.fail('target', words); r.put('lead', {})
      r.pass(MIN)
      r.put('other', {}); await r.m.noteClean('other')
      const plan = await r.send()
      expect(plan.kind === 'told' && plan.stopped.over, words).toBeFalsy()
      r.pass(MIN)
    }
  })

  it('a Codex turn someone stopped, or whose worker went away, proves nothing', async () => {
    for (const stopReason of ['cancelled', 'interrupted', 'end_turn']) {
      const r = rig()
      r.fail('target', DROPPED, { engine: 'codex' }); r.put('other', { engine: 'codex', modelMaxWindowModel: 'gpt-6-sol' })
      const failedAt = T0
      r.pass(MIN)
      r.m.handleEvent({ name: EventNames.SESSION_RESULT, data: { sessionId: 'other', isError: false, stopReason }, timestamp: T0 + MIN } as unknown as BusEvent)
      if (stopReason === 'end_turn') await vi.waitFor(async () => expect(await r.m.ranThereSince(r.recs.get('target')!, failedAt)).toBe(true))
      else { await new Promise((ok) => setImmediate(ok)); expect(await r.m.ranThereSince(r.recs.get('target')!, failedAt), stopReason).toBe(false) }
      r.m.stop()
    }
  })

  it('a release date in the name is no other model', () => {
    expect(switchedModel({ cliModel: 'claude-haiku-4-5', modelMaxWindowModel: 'claude-haiku-4-5-20251001' })).toBe(false)
    expect(switchedModel({ cliModel: 'claude-haiku-5-5', modelMaxWindowModel: 'claude-haiku-4-5-20251001' })).toBe(true)
  })

  it('given another model since, with no process yet to say so: judged by the model it runs next', async () => {
    const r = rig()
    await r.machineDown()
    r.fail('target', TOO_OLD, { cliModel: 'claude-opus-5-5[1m]' })
    expect(await r.send()).toMatchObject({ kind: 'told', stopped: { over: true } })
    // The alias of the family it ran names no other model.
    r.fail('target', TOO_OLD, { cliModel: 'opus[1m]' }); r.put('lead', { cliModel: 'claude-opus-5-5' })
    const plan = await r.send()
    expect(plan.kind === 'hand_up' && plan.to.taskId).toBe('t-lead')
  })

  it('another engine has its own endpoint and its own CLI', async () => {
    const r = rig()
    for (const s of ['a', 'b', 'c']) r.fail(s, REFUSED)
    await r.m.look(); r.pass(20 * MIN); await r.m.look()
    r.put('target', { engine: 'codex', modelMaxWindowModel: 'gpt-5-codex' })
    expect((await r.send()).kind).toBe('none')
    r.fail('target', REFUSED); r.put('lead', { engine: 'codex', modelMaxWindowModel: 'gpt-5-codex' })
    const plan = await r.send()
    expect(plan.kind === 'hand_up' && plan.to.taskId).toBe('t-lead')
    // Its own endpoint down, then one clean turn of it, whatever name the turn's end gives its model.
    for (const s of ['x', 'y', 'z']) r.fail(s, REFUSED, { engine: 'codex', modelMaxWindowModel: 'gpt-5-codex' })
    r.put('target', { engine: 'codex', modelMaxWindowModel: 'gpt-5-codex' })
    expect((await r.send()).kind).not.toBe('none')
    r.pass(MIN)
    await r.m.noteClean('target', 'gpt-5.1-codex-max')
    expect((await r.send()).kind).toBe('none')
  })

  it('a lead in a turn now is answering: it takes the message', async () => {
    const r = rig()
    await r.machineDown()
    r.fail('target'); r.put('lead', { process_status: 'running' })
    const plan = await r.send()
    expect(plan.kind === 'hand_up' && plan.to.taskId).toBe('t-lead')
  })

  it('error text cleared as a message is written: no fault forms from what its last failure said', async () => {
    const r = rig()
    // Three sessions at their own usage limit, a message on its way into each: the wait and the text that named the limit are gone.
    for (const s of ['a', 'b', 'c']) {
      const at = new Date(T0).toISOString()
      r.fail(s, undefined as never, { errorMessage: undefined, status_history: [{ timestamp: at, process_status: 'error', reason: 'api_error', changed_by: 'session-runner', message: 'API Error: 400 something of its own' }] })
    }
    await r.m.look()
    expect(r.letters).toEqual([])
    // Alone, such a session gets the next message too, right behind the first.
    r.fail('target', undefined as never, { errorMessage: undefined, status_history: [{ timestamp: new Date(T0).toISOString(), process_status: 'error', reason: 'api_error', changed_by: 'session-runner', message: TOO_OLD }] })
    r.put('lead', { host: 'devbox' })
    expect(await r.send()).toMatchObject({ kind: 'told', stopped: { starting: true, cause: 'cli_outdated' } })
  })
})
