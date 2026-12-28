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
import { deleteMessage, getQueue, noteTakenOnce, resetCache, sendMessageToSession, takeLinesForHost } from '../../../src/core/session-message-queue.js'
import { removeTaken } from '../../../src/core/session-queue-lines.js'
import { homePathClass } from '../../../src/core/home-manifest/index.js'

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
    // It ran: its row left the queue. Then a restart: the record is read from the queue file, not this process.
    await takeLinesForHost(SID)
    resetCache()
    await sendMessageToSession(SID, 'the fire', { source: 'routine-trigger', messageId: ID, onceById: true, onStored: (m) => stored.push(m.id) })
    expect(await getQueue(SID)).toEqual([])
    expect(sends).toEqual([SID])
    expect(shown).toEqual([ID])
    expect(stored).toEqual([ID, ID])
  })

  it('the record is in the queue file, leader data: a standby copy carries it to the next leader', () => {
    expect(homePathClass('session-message-queue.json')).toBe('leader-data')
  })

  it('a fire that went out by a launch (noteTakenOnce) queues nothing when sent again into the launched session', async () => {
    await noteTakenOnce(ID)
    resetCache()
    await sendMessageToSession(SID, 'the fire', { source: 'routine-trigger', messageId: ID, onceById: true })
    expect(await getQueue(SID)).toEqual([])
    expect(sends).toEqual([])
  })

  it('a trigger fire row a person removed before it ran is not queued again by a replay; another id still is', async () => {
    await sendMessageToSession(SID, 'the fire', { source: 'routine-trigger', messageId: ID, onceById: true })
    expect(await deleteMessage(SID, ID)).toBe(true)
    await sendMessageToSession(SID, 'the fire', { source: 'routine-trigger', messageId: ID, onceById: true })
    expect(await getQueue(SID)).toEqual([])
    // Not a trigger fire id: the queue's rule for it is as before (only 'taken' is a no-op).
    const other = 'qm-host-line-1'
    await sendMessageToSession(SID, 'a line', { source: 'routine-trigger', messageId: other, onceById: true })
    expect(await deleteMessage(SID, other)).toBe(true)
    await sendMessageToSession(SID, 'a line', { source: 'routine-trigger', messageId: other, onceById: true })
    expect((await getQueue(SID)).map((m) => m.id)).toEqual([other])
  })

  it('a phone\'s words a person gave up before they ran are not brought back by the Mac\'s later copy of them', async () => {
    const phone = 'qm-mobile-0a1b2c3d4e5f'
    await sendMessageToSession(SID, 'buy the seeds', { source: 'mobile', messageId: phone, onceById: true })
    expect(await deleteMessage(SID, phone, { discarded: true })).toBe(true)
    resetCache()
    await sendMessageToSession(SID, 'buy the seeds', { source: 'mobile', messageId: phone, onceById: true })
    expect(await getQueue(SID)).toEqual([])
  })

  it('a page\'s own id is given up the same way: by a discard, or by a Stop that put the words back in the composer', async () => {
    for (const [id, giveUp] of [
      ['qm-0a1b2c3d', () => deleteMessage(SID, 'qm-0a1b2c3d', { discarded: true })],
      ['qm-4e5f6a7b', async () => removeTaken(SID, ['qm-4e5f6a7b'], { ran: false })],
    ] as const) {
      await sendMessageToSession(SID, 'words', { source: 'mobile', messageId: id, onceById: true })
      await giveUp()
      expect(await getQueue(SID)).toEqual([])
      resetCache()
      await sendMessageToSession(SID, 'words', { source: 'mobile', messageId: id, onceById: true })
      expect(await getQueue(SID), id).toEqual([])
    }
  })

  it('without onceById nothing changes: a row that ran is queued again by the same id', async () => {
    await sendMessageToSession(SID, 'the fire', { source: 'routine-trigger', messageId: ID })
    await takeLinesForHost(SID)
    await sendMessageToSession(SID, 'the fire', { source: 'routine-trigger', messageId: ID })
    expect((await getQueue(SID)).map((m) => m.id)).toEqual([ID])
    expect(sends).toEqual([SID, SID])
  })
})
