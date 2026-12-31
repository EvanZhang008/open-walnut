/**
 * A park whose turn was only an agent-ack is always told (src/core/sessions/subtask-waits.ts), through
 * the real send, the real queue, held-notices and status-riding files and the real status push:
 *  - to its leader, also when Walnut restarted between the park and the leader's next message, with
 *    the status push's own line still settling (in memory, so the restart loses it);
 *  - to the VP that follows it, also within two minutes of a "stopped" about the task, when the status
 *    push gives way to the notice told a moment before (status-riding.ts NOTICE_COVERS_MS).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/constants.js')>()
  return { ...actual, ...createMockConstants('walnut-subtask-wait-told') }
})

import { WALNUT_HOME } from '../../../src/constants.js'
import { ensureProjectLead } from '../../../src/core/org/org-store.js'
import { resetCache, sendMessageToSession } from '../../../src/core/session-message-queue.js'
import { _resetSessionTrackerForTesting, createSessionRecord } from '../../../src/core/session-tracker.js'
import { _clearHeldNotices } from '../../../src/core/sessions/held-notices.js'
import { _resetHeldStoreForTesting } from '../../../src/core/sessions/held-notices-store.js'
import { startHeldNotices, stopHeldNotices } from '../../../src/core/sessions/held-notices-sweep.js'
import { _resetNoticeContent } from '../../../src/core/sessions/notice-content-once.js'
import { noteOrgEdge } from '../../../src/core/sessions/org-follow.js'
import { SETTLE_MS, _pendingStatusPush, flushStatusPush, startStatusPush, stopStatusPush } from '../../../src/core/sessions/status-push.js'
import { clearRiding } from '../../../src/core/sessions/status-riding.js'
import { _resetSubtaskNoticeMemory, flushSubtaskNotices, queueSubtaskNotice } from '../../../src/core/sessions/subtask-notices.js'
import { addTask, getTask, updateTaskRaw } from '../../../src/core/task-manager.js'

const NODE = 'ab0301cd-1111-4222-8333-444444444444'
const UNTIL = new Date(Date.now() + 4 * 60 * 60_000).toISOString()
const ACK = { text: '', ack: true, actions: ['task_update'] }
const WAIT_LINE = 'Its last turn ended with only the agent-ack line (no news). Waiting on: the flour delivery.'

const say = async (text = 'hello') => (await sendMessageToSession(NODE, text, { source: 'ui' })).message
/** The task parks: its status says so, and the status push has heard. */
async function parks(id: string): Promise<void> {
  await updateTaskRaw(id, { phase: 'WAITING', wait_until: UNTIL, user_status: { state: 'waiting', kind: 'other', waitingOn: 'the flour delivery' } } as never, { emitEvent: true, source: 'test' })
  await vi.waitFor(() => expect(_pendingStatusPush().length).toBeGreaterThan(0), 5_000)
}
/** What a restart does to this process: memory gone, the files kept, then read again at boot. */
async function restart(): Promise<void> {
  await stopStatusPush()
  await stopHeldNotices()
  clearRiding()
  _resetSubtaskNoticeMemory()
  _resetNoticeContent()
  await _resetHeldStoreForTesting({ keepFile: true })
  resetCache()
  await startHeldNotices()
  await startStatusPush()
}

beforeEach(async () => {
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(WALNUT_HOME, { recursive: true })
  resetCache()
  _clearHeldNotices()
  _resetSessionTrackerForTesting()
  _resetSubtaskNoticeMemory()
  _resetNoticeContent()
  clearRiding()
  await startHeldNotices()
  await startStatusPush({ quietMs: 0 })
})
afterEach(async () => {
  await stopStatusPush()
  await stopHeldNotices()
  clearRiding()
})

describe('a park by a turn that was only an agent-ack', () => {
  it.each<[string, () => Promise<void>]>([
    ['', async () => {}],
    [', also after a restart before that message', restart],
  ])('reaches its leader once, with its next message%s', async (_name, between) => {
    const lead = (await addTask({ title: 'Open the bakery', project: 'Bakery' })).task.id
    const child = (await addTask({ title: 'Mix the dough', project: 'Bakery' })).task.id
    await updateTaskRaw(child, { parent_task_id: lead, phase: 'IN_PROGRESS', user_status: { state: 'working' } } as never, { emitEvent: true, source: 'test' })
    await createSessionRecord(NODE, lead, 'Bakery', '/tmp', { initialProcessStatus: 'running' })
    await parks(child)
    await queueSubtaskNotice({ parentTaskId: lead, child: { id: child, title: 'Mix the dough' }, kind: 'waiting', waitUntil: UNTIL, lastWords: ACK, lastRowAt: new Date().toISOString() })
    await flushSubtaskNotices()
    await between()
    const text = await say()
    expect(text).toContain(`(${child}) set itself to WAITING (parked until ${UNTIL}`)
    expect(text).toContain(WAIT_LINE)
    expect(text).not.toContain(' turn="')
    expect(await say('and then?')).not.toContain(WAIT_LINE)
  })

  it('reaches the VP that was told "stopped" about the task a moment before', async () => {
    const vp = (await ensureProjectLead('Bakery')).id
    await createSessionRecord(NODE, vp, 'Bakery', '/tmp', { initialProcessStatus: 'idle' })
    const top = (await addTask({ title: 'Mix the dough', project: 'Bakery' })).task.id
    await updateTaskRaw(top, { phase: 'NEED_ACTION', user_status: { state: 'waiting', kind: 'lead', waitingOn: 'Its lead' } } as never, { emitEvent: true, source: 'test' })
    expect(await noteOrgEdge((await getTask(top))!, { kind: 'stopped', lastWords: { text: 'The bowl is ready.' } })).toBe(true)
    expect(await say()).toContain('stopped without completing its task')

    await parks(top)
    expect(await noteOrgEdge((await getTask(top))!, { kind: 'waiting', waitUntil: UNTIL, lastWords: ACK })).toBe(true)
    await flushStatusPush(Date.now() + SETTLE_MS + 1)
    const text = await say('what moved?')
    expect(text).toContain('A task you follow, "Mix the dough"')
    expect(text).toContain('set itself to WAITING')
    expect(text).toContain('Waiting on: the flour delivery.')
  })
})
