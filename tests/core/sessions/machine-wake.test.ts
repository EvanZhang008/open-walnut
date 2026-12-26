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

import { machineWaiters, machineWakeKey, machineWakeText, waitsOnCause, wakeMachineWaiters, _setMachineWakeSleepForTesting } from '../../../src/core/sessions/machine-wake.js'
import { diskRefusedSessions, noteDiskRefused } from '../../../src/core/sessions/disk-refused.js'
import { isEventRowOf } from '../../../src/core/sessions/event-rows.js'

const NOW = Date.parse('2026-10-28T08:00:00Z')
const ago = (min: number) => new Date(NOW - min * 60_000).toISOString()

function task(id: string, extra: Partial<Task>): Task {
  return { id, title: id, phase: 'WAITING', status: 'todo', project: 'Walnut', created_at: ago(600), updated_at: ago(10), ...extra } as Task
}
const onDisk = { state: 'waiting' as const, waiting_kind: 'machine' as const, waiting_on: 'machine: free disk on the Walnut server', at: ago(20) }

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
      // The late move was that report's own (user-status.ts reportWithOwnMove).
      task('own-late-move', { status_report: { ...onDisk, own_move: { moved: ago(1), report: onDisk.at } }, phase_changed_at: ago(1) }),
      // Waiting on something else.
      task('other', { status_report: { ...onDisk, waiting_kind: 'task' } }),
      task('stale', { status_report: { ...onDisk, at: ago(8 * 24 * 60) } }),
      task('main', { org_role: 'main', status_report: onDisk }),
      task('none', {}),
    ]
    expect(machineWaiters(tasks, NOW).map((t) => t.id)).toEqual(['parked', 'handed', 'own-late-move'])
  })

  it('the disk wakes only a wait on the disk: a write of it refused with the 507, or a report that names the disk (2026-12-12, 12-15)', async () => {
    // A WeChat task waited on its reader reconnecting, a wait on a machine but not on the disk.
    const reader = { ...onDisk, waiting_on: '\u5fae\u4fe1\u8bfb\u53d6\u7aef\u91cd\u65b0\u8fde\u63a5' }
    // "the server's disk is full"; a bare "disk full" names no machine and is not enough.
    const zh = { ...onDisk, waiting_on: '\u670d\u52a1\u5668\u78c1\u76d8\u6ee1\u4e86' }
    expect(waitsOnCause('disk', task('y', { status_report: { ...onDisk, waiting_on: '\u78c1\u76d8\u6ee1\u4e86' } }), ['s-y'], new Set())).toBe(false)
    expect(waitsOnCause('disk', task('r', { status_report: reader }), ['s-r'], new Set())).toBe(false)
    expect(waitsOnCause('disk', task('r', { status_report: reader }), ['s-r'], new Set(['s-r']))).toBe(true)
    expect(waitsOnCause('disk', task('d', { status_report: onDisk }), ['s-d'], new Set())).toBe(true)
    expect(waitsOnCause('disk', task('z', { status_report: zh }), ['s-z'], new Set())).toBe(true)
    expect(waitsOnCause('disk', task('h', { status_report: { ...onDisk, waiting_on: 'home-pc to come back online' } }), ['s-h'], new Set())).toBe(false)
    // Another host's full disk is not the server's.
    expect(waitsOnCause('disk', task('c', { status_report: { ...onDisk, waiting_on: "clouddev-2's disk to be freed" } }), ['s-c'], new Set())).toBe(false)
    expect(waitsOnCause('disk', task('w', { status_report: { ...onDisk, waiting_on: 'writes paused (507 Insufficient Storage)' } }), ['s-w'], new Set())).toBe(true)

    _setMachineWakeSleepForTesting(async () => {})
    sends.length = 0; queues.clear()
    tasks = [
      task('wechat', { status_report: reader, phase_changed_at: ago(21) }),
      task('writer', { status_report: { ...reader, waiting_on: 'retry the note write' }, phase_changed_at: ago(21) }),
    ]
    noteDiskRefused('s-writer', NOW - 60_000)
    // One a day old is from an episode long over.
    noteDiskRefused('s-wechat', NOW - 25 * 3_600_000)
    expect(await wakeMachineWaiters('disk', NOW)).toEqual(['writer'])
    expect(sends.map((s) => s.sid)).toEqual(['s-writer'])
    // The episode is over: the next recovery starts with no refusal on record.
    expect(diskRefusedSessions(NOW).size).toBe(0)
    expect(await wakeMachineWaiters('disk', NOW)).toEqual([])
    _setMachineWakeSleepForTesting(null)
    sends.length = 0; queues.clear()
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
