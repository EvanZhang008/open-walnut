/**
 * Walnut wakes the tasks that wait on the machine once it is fixed (src/core/sessions/machine-wake.ts).
 * 2026-10-28: a full disk answered 507 to every write, and the tasks it stopped read Needs you.
 */
import { describe, it, expect, vi } from 'vitest'
import type { SessionRecord, Task } from '../../../src/core/types.js'

let tasks: Task[] = []
const sends: Array<{ sid: string; messageId?: string }> = []
/** The rows each session still holds (a send of an id still queued collapses onto it, as enqueueMessage does). */
const queues = new Map<string, { id: string; status: string }[]>()
vi.mock('../../../src/core/server-role.js', () => ({ role: () => 'leader' }))
vi.mock('../../../src/core/task-manager.js', () => ({ listTasks: async () => tasks }))
vi.mock('../../../src/core/session-tracker.js', () => ({
  getSessionsForTask: async (id: string) => [{ claudeSessionId: `s-${id}`, taskId: id, process_status: 'stopped' } as SessionRecord],
}))
vi.mock('../../../src/core/routines/session-target.js', () => ({ pickDeliverySession: (rows: SessionRecord[]) => rows[0] ?? null }))
vi.mock('../../../src/core/session-message-queue.js', () => ({
  sendMessageToSession: async (sid: string, _text: string, o: { messageId?: string }) => {
    sends.push({ sid, messageId: o.messageId })
    const q = queues.get(sid) ?? []
    if (o.messageId && !q.some((m) => m.id === o.messageId)) q.push({ id: o.messageId, status: 'pending' })
    queues.set(sid, q)
  },
  getQueue: async (sid: string) => queues.get(sid) ?? [],
}))

import { machineWaiters, machineWakeKey, machineWakeText, wakeMachineWaiters, _setMachineWakeSleepForTesting } from '../../../src/core/sessions/machine-wake.js'
import { isEventRowOf } from '../../../src/core/sessions/event-rows.js'

const NOW = Date.parse('2026-10-28T08:00:00Z')
const ago = (min: number) => new Date(NOW - min * 60_000).toISOString()

function task(id: string, extra: Partial<Task>): Task {
  return { id, title: id, phase: 'WAITING', status: 'todo', project: 'Walnut', created_at: ago(600), updated_at: ago(10), ...extra } as Task
}
const onDisk = { state: 'waiting' as const, waiting_kind: 'machine' as const, waiting_on: 'free disk', at: ago(20) }

describe('machine waiters', () => {
  it('picks the parked or handed-back tasks whose latest turn said they wait on the machine', () => {
    const tasks = [
      task('parked', { status_report: onDisk, phase_changed_at: ago(21) }),
      task('handed', { phase: 'NEED_ACTION', status_report: onDisk, phase_changed_at: ago(21) }),
      // Running now: it hears nothing extra.
      task('running', { phase: 'IN_PROGRESS', status_report: onDisk }),
      task('done', { phase: 'COMPLETE', status_report: onDisk }),
      // Its latest turn moved on (the phase moved long after the report).
      task('moved', { status_report: onDisk, phase_changed_at: ago(1) }),
      // Waiting on something else.
      task('other', { status_report: { ...onDisk, waiting_kind: 'task' } }),
      task('stale', { status_report: { ...onDisk, at: ago(8 * 24 * 60) } }),
      task('main', { org_role: 'main', status_report: onDisk }),
      task('none', {}),
    ]
    expect(machineWaiters(tasks, NOW).map((t) => t.id)).toEqual(['parked', 'handed'])
  })

  it('the wake says what was fixed and asks for a retry, as a Walnut trigger note', () => {
    const text = machineWakeText('disk')
    expect(text).toContain('<walnut-message kind="trigger"')
    expect(text).toContain('data disk has room again')
    expect(text).toContain('Retry what failed')
  })
})

describe('waking the machine waiters', () => {
  it('a second recovery while the first wake is still queued goes onto that row; one after it ran is new (2026-12-14)', async () => {
    _setMachineWakeSleepForTesting(async () => {})
    tasks = [task('parked', { status_report: onDisk, phase_changed_at: ago(21) })]
    const key = machineWakeKey('parked', onDisk.at)
    expect(machineWakeKey('parked', ago(5))).not.toBe(key)
    expect(machineWakeKey('other', onDisk.at)).not.toBe(key)
    expect(await wakeMachineWaiters('disk', NOW)).toEqual(['parked'])
    // The disk fills and frees again while the task's host sleeps: the same report, the same row.
    expect(await wakeMachineWaiters('disk', NOW + 60_000)).toEqual(['parked'])
    expect(sends).toHaveLength(2)
    expect(isEventRowOf(sends[0].messageId!, key)).toBe(true)
    expect(sends[1].messageId).toBe(sends[0].messageId)
    expect(queues.get('s-parked')).toHaveLength(1)
    // It ran: a later recovery for the same report is a new row.
    queues.set('s-parked', [])
    await wakeMachineWaiters('disk', NOW + 120_000)
    expect(sends[2].messageId).not.toBe(sends[0].messageId)
    expect(isEventRowOf(sends[2].messageId!, key)).toBe(true)
    _setMachineWakeSleepForTesting(null)
  })
})
