/**
 * The cloud companion keeps a session's start of a task it made while it leads for the Mac
 * (src/core/leader/start-kept.ts, journal kind `start-asked`), and the op tells the caller the Mac
 * starts it when it is back (src/ops/task-execution.ts startTask, src/ops/tasks.ts task_create).
 *
 * 2026-12-03: such a create answered "start it with task_start once your Mac answers"; its caller cut
 * the answer, never did, and the task sat not started after the Mac was back.
 *
 * Pinned:
 *   - a session's start of a task whose create is in this box's journal is journaled as `start-asked`
 *     with task_start's own arguments (the route's body turned back into the op's input) and the
 *     session as its actor; a retry with the same op id is the same record;
 *   - never for a Mac that does not drain the kind (an older Mac: the caller hears the old words), a
 *     task this box did not make, or a call no session made;
 *   - the op reads the route's 202 `kept_for_mac` as a start the Mac runs later: task_create's answer
 *     says so first, is no error, and never asks the caller to call task_start.
 */
import fs from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => ({ ...createMockConstants('walnut-start-kept'), CLOUD_MODE: true }))

import { WALNUT_HOME } from '../../../src/constants.js'
import { _resetCompanionJournalForTesting, companionJournalDir, companionJournalDue, companionJournalRecords, companionJournalTaskIds, journalTaskCreate } from '../../../src/core/companion-journal.js'
import { addTask } from '../../../src/core/task-manager.js'
import { dropKeptStartForMac, journalStartAsked, keepStartForMac, keptStartAnswer, madeWhileAway } from '../../../src/core/leader/start-kept.js'
import { getOp } from '../../../src/ops/index.js'

const SID = '5d4c3b2a-1f0e-4d9c-8b7a-6f5e4d3c2b1a'

function macDrainsKinds(kinds: string[]): void {
  fs.mkdirSync(companionJournalDir(), { recursive: true })
  fs.writeFileSync(path.join(companionJournalDir(), 'drains.json'), JSON.stringify({ v: 1, kinds, at: Date.now() }))
  _resetCompanionJournalForTesting()
}

async function madeHere(title: string): Promise<string> {
  const id = (await addTask({ title, project: 'Marina' } as never)).task.id
  expect(journalTaskCreate({ opId: `op-sk-${id}`, taskId: id, fields: { title }, placement: { project: 'Marina' } })).toMatchObject({ ok: true })
  return id
}

beforeAll(() => {
  fs.rmSync(WALNUT_HOME, { recursive: true, force: true })
  fs.mkdirSync(WALNUT_HOME, { recursive: true })
  macDrainsKinds(['task-fields', 'task-create', 'start-asked'])
})

afterAll(() => {
  _resetCompanionJournalForTesting()
  fs.rmSync(WALNUT_HOME, { recursive: true, force: true })
})

describe('a session\'s start of a task the companion made while it leads', () => {
  it('is journaled as start-asked with task_start\'s own arguments; its retry is the same record', async () => {
    const id = await madeHere('Marina sync fix')
    expect(await madeWhileAway(id)).toBe(true)
    const body = { message: 'Fix the sync', cwd: '/work/marina', cwd_chosen: true, host: 'devbox', no_workspace: true, thread_handed: true, start_attempt_id: '7c1e2d3f-4a5b-4c6d-8e7f-9a0b1c2d3e4f' }
    expect(await keepStartForMac({ ref: id, body, callerSid: SID, opId: 'oc-abc123def456-r1-1' })).toEqual({ id, title: 'Marina sync fix' })
    expect(await keepStartForMac({ ref: id, body, callerSid: SID, opId: 'oc-abc123def456-r1-1' })).toEqual({ id, title: 'Marina sync fix' })
    const kept = companionJournalRecords().filter((r) => r.kind === 'start-asked' && r.taskId === id)
    expect(kept).toHaveLength(1)
    expect(kept[0]).toMatchObject({
      taskId: id, opId: 'oc-abc123def456-r1-1', actor: { kind: 'session', sid: SID },
      args: { message: 'Fix the sync', cwd: '/work/marina', host: 'devbox', workspace: false },
    })
    expect(Object.keys(kept[0]!.args as object).sort()).toEqual(['cwd', 'host', 'message', 'workspace'])
  })

  it('carries the caller\'s unproven mark, its host and the create\'s thread; holds neither the task\'s row nor the Mac\'s nudges', async () => {
    const id = await madeHere('Marina trust')
    expect(await keepStartForMac({ ref: id, body: { message: 'go', create_thread: 'th-0123456789ab' }, callerSid: SID, unproven: true, callerHost: 'devbox-7', opId: 'oc-trust000001-r1-1' })).not.toBeNull()
    const kept = companionJournalRecords().find((r) => r.kind === 'start-asked' && r.taskId === id)!
    expect(kept).toMatchObject({ unproven: true, callerHost: 'devbox-7', args: { message: 'go', thread: 'th-0123456789ab' } })
    // The Mac's own name is never a record's asking host.
    const local = await madeHere('Marina local claim')
    expect(await keepStartForMac({ ref: local, body: { message: 'go' }, callerSid: SID, callerHost: '__local__' })).not.toBeNull()
    expect(companionJournalRecords().find((r) => r.kind === 'start-asked' && r.taskId === local)!.callerHost).toBeUndefined()
    // Its create still holds the task's row; the start alone would not.
    expect(companionJournalTaskIds().has(id)).toBe(true)
    const startOnly = 'mstart00-0001'
    expect(await journalStartAsked({ taskId: startOnly, args: { message: 'go' }, sid: SID })).toMatchObject({ ok: true })
    expect(companionJournalRecords().some((r) => r.taskId === startOnly)).toBe(true)
    expect(companionJournalTaskIds().has(startOnly)).toBe(false)
    // A Mac taken back to a release that drains none of what waits here is not asked to drain for it.
    expect(companionJournalDue()).toBe(true)
    macDrainsKinds(['task-fields'])
    expect(companionJournalDue()).toBe(false)
    macDrainsKinds(['task-fields', 'task-create', 'start-asked'])
    expect(companionJournalDue()).toBe(true)
  })

  it('never for an older Mac, a task this box did not make, or a call no session made', async () => {
    const id = await madeHere('Marina docs')
    const before = companionJournalRecords().length
    expect(await keepStartForMac({ ref: id, body: { message: 'go' } })).toBeNull()
    expect(await keepStartForMac({ ref: id, body: { message: 'go' }, callerSid: 'external' })).toBeNull()
    const theMacs = (await addTask({ title: 'Made on the Mac', project: 'Marina' } as never)).task.id
    expect(await madeWhileAway(theMacs)).toBe(false)
    expect(await keepStartForMac({ ref: theMacs, body: { message: 'go' }, callerSid: SID })).toBeNull()
    macDrainsKinds(['task-fields', 'task-create'])
    expect(await keepStartForMac({ ref: id, body: { message: 'go' }, callerSid: SID })).toBeNull()
    expect(companionJournalRecords().length).toBe(before)
    macDrainsKinds(['task-fields', 'task-create', 'start-asked'])
  })
})

describe('the op reads a kept start as one the Mac runs later', () => {
  type Call = (method: string, p: string, body?: unknown) => Promise<unknown>
  const call = (answers: Record<string, unknown>): Call => async (method, p) => {
    const hit = Object.entries(answers).find(([k]) => `${method} ${p}`.startsWith(k))
    if (!hit) throw new Error(`unexpected ${method} ${p}`)
    return hit[1]
  }

  it('a close of a task whose start it kept calls that start off, only for a Mac that drains the kind', async () => {
    macDrainsKinds(['task-fields', 'task-create', 'start-asked', 'start-dropped'])
    const id = await madeHere('Marina review')
    expect((await journalStartAsked({ taskId: id, args: { message: 'Review it' }, sid: SID }))?.ok).toBe(true)
    expect(await dropKeptStartForMac(id)).toBe(true)
    expect(companionJournalRecords().filter((r) => r.taskId === id).map((r) => r.kind)).toEqual(['task-create', 'start-asked', 'start-dropped'])
    // A task this box did not make and kept no start for: nothing is written.
    const other = (await addTask({ title: 'Marina other', project: 'Marina' } as never)).task.id
    expect(await dropKeptStartForMac(other)).toBe(false)
    // An older Mac that does not drain the kind gets no record (it would not know it).
    macDrainsKinds(['task-fields', 'task-create', 'start-asked'])
    const old = await madeHere('Marina older Mac')
    expect((await journalStartAsked({ taskId: old, args: { message: 'Review it' }, sid: SID }))?.ok).toBe(true)
    expect(await dropKeptStartForMac(old)).toBe(false)
    expect(companionJournalRecords().filter((r) => r.taskId === old).map((r) => r.kind)).toEqual(['task-create', 'start-asked'])
  })

  it('a second close after a reopen and a new kept start calls that start off too; a repeat close writes none', async () => {
    macDrainsKinds(['task-fields', 'task-create', 'start-asked', 'start-dropped'])
    const id = await madeHere('Marina reopened review')
    expect((await journalStartAsked({ taskId: id, args: { message: 'Review it' }, sid: SID }))?.ok).toBe(true)
    expect(await dropKeptStartForMac(id)).toBe(true)
    // The same close again: the waiting call-off covers it.
    expect(await dropKeptStartForMac(id)).toBe(false)
    // Reopened, started again, closed again: the new start gets its own call-off after it.
    expect((await journalStartAsked({ taskId: id, args: { message: 'Review it again' }, sid: SID }))?.ok).toBe(true)
    expect(await dropKeptStartForMac(id)).toBe(true)
    expect(companionJournalRecords().filter((r) => r.taskId === id).map((r) => r.kind)).toEqual(['task-create', 'start-asked', 'start-dropped', 'start-asked', 'start-dropped'])
    // Each call-off names its close's time, so the Mac spares a start asked after it.
    expect(companionJournalRecords().filter((r) => r.kind === 'start-dropped' && r.taskId === id).every((r) => typeof (r as { closedAt?: unknown }).closedAt === 'number')).toBe(true)
  })

  it('task_create: the answer says first that the Mac starts it, is no error, and never asks for a task_start', async () => {
    const op = getOp('task_create')!
    const id = 'mkept000-0001'
    const result = await op.handler!({ title: 'Marina sync fix', message: 'Fix the sync', host: 'devbox', cwd: '/work/marina' } as never, call({
      'POST /tasks/': keptStartAnswer(id),
      'POST /tasks': { task: { id, title: 'Marina sync fix', phase: 'TODO', status: 'todo' } },
    }) as never, {} as never) as Record<string, any>
    expect(String(result.outcome).slice(0, 200)).toContain(`Task ${id} was created. Task ${id} did not start yet: your Mac is away`)
    expect(String(result.outcome).slice(0, 200)).toContain('Your Mac starts it when it is back')
    expect(result.next).toContain('Do not start it again')
    expect(result.next).not.toContain('task_start')
    expect(result.execution).toMatchObject({ state: 'not_started', kept_for_mac: true })
    expect(result.start_error).toBeUndefined()
    expect(op.resultError?.(result)).toBeUndefined()
  })

  it('task_create: a thread its create could not hand on (this box reads no Threads) rides the start as create_thread', async () => {
    const op = getOp('task_create')!
    const id = 'mkept000-0003'
    const bodies: Array<Record<string, unknown>> = []
    await op.handler!({ title: 'Marina thread', message: 'go', thread: 'th-0123456789ab' } as never, (async (method: string, p: string, body?: unknown) => {
      if (method === 'POST' && p.startsWith('/tasks/')) { bodies.push(body as Record<string, unknown>); return keptStartAnswer(id) }
      if (method === 'POST' && p === '/tasks') return { task: { id, title: 'Marina thread', phase: 'TODO', status: 'todo' }, thread_handoff: { moved: [], linked: [], refused: 'No open thread th-0123456789ab on your Threads: none was handed on.' } }
      throw new Error(`unexpected ${method} ${p}`)
    }) as never, {} as never)
    expect(bodies).toHaveLength(1)
    expect(bodies[0]).toMatchObject({ create_thread: 'th-0123456789ab' })
    expect(bodies[0]!.thread_handed).toBeUndefined()
  })

  it('task_start: the same words', async () => {
    const op = getOp('task_start')!
    const result = await op.handler!({ id: 'mkept000-0002', expect_reply: false } as never, call({ 'POST /tasks/': keptStartAnswer('mkept000-0002', 'Starting on another machine needs your Mac') }) as never, {} as never) as Record<string, any>
    expect(result.outcome).toBe('Task mkept000-0002 did not start yet: starting on another machine needs your Mac. Your Mac starts it when it is back, with these start settings.')
    expect(result.next).toBe('Do not start it again and do not create another task: your Mac starts mkept000-0002 once it answers. Do not do its work yourself.')
  })
})
