/** The task writes the companion's own machine kept while nobody led, taken over (core/leader/own-machine-writes.ts). */
import { describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'
vi.mock('../../../src/constants.js', () => createMockConstants('walnut-own-machine-writes'))
import { takeOwnMachineWrites } from '../../../src/core/leader/own-machine-writes.js'
import { companionFieldWrites } from '../../../src/core/task-queue.js'
import type { Task } from '../../../src/core/types.js'

const SID = 'aaaaaaaa-1111-4111-8111-111111111111'
const NONE = { tasks: new Set<string>(), sessions: new Set<string>() }
const write = (seq: number, taskId: string, fields: Record<string, unknown>, op = 'task_update') =>
  ({ seq, opId: `op-${seq}`, rev: 1, op, taskId, sid: SID, fields: Object.fromEntries(Object.entries(fields).map(([k, value]) => [k, { value, at: 1_000 + seq }])) })

describe('takeOwnMachineWrites', () => {
  it('runs each as its op and its session, under one id a record keeps, and times each field when it was made', async () => {
    const ran: unknown[] = []
    let timed: unknown
    const run = async (name: string, args: Record<string, unknown>, ctx: { callerSid: string; callerHost: string; callId: string }) => {
      ran.push([name, args, ctx.callerSid, ctx.callId])
      if (name === 'task_update') timed = companionFieldWrites({ id: 'morchard-0001', phase: 'NEED_ACTION', status: 'in_progress', title: 'Prune', updated_at: new Date().toISOString() } as unknown as Task, ['phase', 'status', 'title'])
      return { ok: true }
    }
    const writes = [write(3, 'morchard-0001', { phase: 'NEED_ACTION' }), write(4, 'morchard-0002', { phase: 'COMPLETE' }, 'task_complete')]
    expect(await takeOwnMachineWrites(writes, 'box', NONE, run)).toEqual([3, 4])
    expect(ran).toEqual([['task_update', { id: 'morchard-0001', phase: 'NEED_ACTION' }, SID, expect.stringMatching(/^oc-/)], ['task_complete', { id: 'morchard-0002' }, SID, expect.stringMatching(/^oc-/)]])
    expect(timed).toMatchObject({ phase: { at: 1_003 }, status: { at: 1_003 } })
    // A field another writer sets meanwhile, and any write after it, is timed as it is made.
    expect((timed as Record<string, { at: number }>).title!.at).toBeGreaterThan(1_000_000)
    const ids = ran.map((r) => (r as unknown[])[3])
    ran.length = 0
    await takeOwnMachineWrites(writes, 'box', NONE, run)
    expect(ran.map((r) => (r as unknown[])[3])).toEqual(ids)
  })

  it('takes none after one it could not take of the same task, none of a kept task, and no other op', async () => {
    const run = vi.fn(async (_name: string, args: Record<string, unknown>) => ({ ok: args.title !== 'refused' }))
    const kept = { tasks: new Set(['mkept-0001']), sessions: new Set<string>() }
    const writes = [
      write(1, 'morchard-0001', { title: 'refused' }), write(2, 'morchard-0001', { title: 'later' }), write(3, 'mkept-0001', { title: 'x' }),
      write(4, 'morchard-0002', { title: 'other' }), write(5, 'morchard-0003', { title: 'x' }, 'task_delete'), null, 'x',
    ]
    expect(await takeOwnMachineWrites(writes, 'box', kept, run)).toEqual([4])
    expect(run).toHaveBeenCalledTimes(2)
    expect(await takeOwnMachineWrites(undefined, 'box', NONE, run)).toEqual([])
  })
})
