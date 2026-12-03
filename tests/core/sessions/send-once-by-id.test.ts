/**
 * sendMessageToSession with `onceById` (session-message-queue.ts): the queue takes the message id once, ever, not
 * only while its row is queued. A trigger fire under the leader switch's automatic takeover is sent so (routines
 * executors/session.ts), so a fire delivered again after a restart or a takeover, by the same message id, queues
 * nothing and tells no one: no session send, no queued row in the panel. Its `onStored` is still called: what it
 * sent is durable already (it ran). Without `onceById` nothing changes.
 *
 * Real queue file and bus; the runner is not started (a send is only queued and announced).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-send-once-by-id'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { bus, EventNames } from '../../../src/core/event-bus.js'
import { getQueue, resetCache, sendMessageToSession, takeLinesForHost } from '../../../src/core/session-message-queue.js'

const SID = '50000000-0000-4000-8000-00000000f3f3'
const ID = 'qm-trigger-f0123456789abcdef0123'
let sends: string[] = []
let shown: string[] = []

beforeEach(async () => {
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(WALNUT_HOME, { recursive: true })
  resetCache()
  sends = []
  shown = []
  bus.subscribe('test-send-once', (e) => {
    if (e.name === EventNames.SESSION_SEND) sends.push((e.data as { sessionId: string }).sessionId)
    if (e.name === EventNames.SESSION_MESSAGE_QUEUED) shown.push((e.data as { messageId: string }).messageId)
  }, { global: true })
})

afterEach(() => { bus.unsubscribe('test-send-once') })

describe('a send by its id once (onceById)', () => {
  it('queues the message once; sent again after it ran, it stores nothing and tells no one, but says it is durable', async () => {
    const stored: string[] = []
    await sendMessageToSession(SID, 'the fire', { source: 'routine-trigger', messageId: ID, onceById: true, onStored: (m) => stored.push(m.id) })
    expect((await getQueue(SID)).map((m) => m.id)).toEqual([ID])
    expect(sends).toEqual([SID])
    expect(shown).toEqual([ID])
    // It ran: its row left the queue.
    await takeLinesForHost(SID)
    await sendMessageToSession(SID, 'the fire', { source: 'routine-trigger', messageId: ID, onceById: true, onStored: (m) => stored.push(m.id) })
    expect(await getQueue(SID)).toEqual([])
    expect(sends).toEqual([SID])
    expect(shown).toEqual([ID])
    expect(stored).toEqual([ID, ID])
  })

  it('without onceById nothing changes: a row that ran is queued again by the same id', async () => {
    await sendMessageToSession(SID, 'the fire', { source: 'routine-trigger', messageId: ID })
    await takeLinesForHost(SID)
    await sendMessageToSession(SID, 'the fire', { source: 'routine-trigger', messageId: ID })
    expect((await getQueue(SID)).map((m) => m.id)).toEqual([ID])
    expect(sends).toEqual([SID, SID])
  })
})
