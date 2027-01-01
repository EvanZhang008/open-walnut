/**
 * What a refused stop leaves in the real queue (session-stop.ts, the server's own deps): the messages
 * it took out of the line go back in and are sent; one on its way to the CLI is never put back (it
 * would be sent twice); one held for the turn's end stays aside for the person.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

const m = vi.hoisted(() => ({ reply: {} as Record<string, unknown> }))
vi.mock('../../../src/constants.js', () => createMockConstants('walnut-stop-refused-queue'))
vi.mock('../../../src/providers/daemon-connection.js', async (orig) => ({
  ...(await orig<object>()),
  getConnectedDaemonConnection: () => ({ connected: true, hasCapability: () => true, send: async () => m.reply }),
}))

import { WALNUT_HOME } from '../../../src/constants.js'
import { bus, EventNames } from '../../../src/core/event-bus.js'
import { AFTER_TURN_REASON, PERSON_STOP_REASON, STOP_PARKED_REASON } from '../../../src/core/relay-fates.js'
import { mutateStore } from '../../../src/core/session-queue-store.js'
import { enqueueMessage, getQueue } from '../../../src/core/session-message-queue.js'
import { sessionStops } from '../../../src/core/sessions/session-stop.js'
import { markPersonStop, personStopNow, _resetPersonStopForTesting } from '../../../src/core/sessions/person-stop.js'
import { terminateSession } from '../../../src/core/sessions/session-lifecycle.js'
import { createSessionRecord, getSessionByClaudeId } from '../../../src/core/session-tracker.js'

const SID = '5d0c3f52-1d4e-4b8a-9c21-5e6f7a8b9c0d'
const sends: unknown[] = []

beforeEach(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  await fs.mkdir(WALNUT_HOME, { recursive: true })
  sends.length = 0
  _resetPersonStopForTesting()
  bus.subscribe('session-runner', (event) => { if (event.name === EventNames.SESSION_SEND) sends.push(event.data) })
  await createSessionRecord(SID, 'task-stop', 'Marina', '/w', { host: 'devbox', title: 'Stop refused' })
  for (const id of ['qm-on-its-way', 'qm-waiting', 'qm-after-turn']) await enqueueMessage(SID, `text of ${id}`, { id, sentBy: 'person' })
  await mutateStore((s) => {
    const row = (id: string) => s.queues[SID]!.find((r) => r.id === id)!
    row('qm-on-its-way').status = 'processing'
    Object.assign(row('qm-after-turn'), { status: 'parked', parkedReason: AFTER_TURN_REASON, parkedAt: new Date().toISOString() })
  })
})
afterEach(async () => {
  bus.unsubscribe('session-runner')
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

const rows = async () => Object.fromEntries((await getQueue(SID)).map((r) => [r.id, r.status === 'parked' ? r.parkedReason : r.status]))

describe('the queue after a stop the host refused', () => {
  it('puts back and sends what was in line, and only that', async () => {
    m.reply = { ok: true, stopped: false, reason: 'not_owned', detail: 'not_this_server' }
    const stop = await sessionStops.request(SID, { by: 'human', why: 'asked' })
    expect(stop).toMatchObject({ state: 'failed', refused: true })
    expect(await rows()).toEqual({ 'qm-on-its-way': STOP_PARKED_REASON, 'qm-waiting': 'pending', 'qm-after-turn': STOP_PARKED_REASON })
    // Under the session's fence now, so its delivery is not parked as one a stop came ahead of.
    expect((await getQueue(SID)).find((r) => r.id === 'qm-waiting')?.stopFence).toBe(await sessionStops.fence(SID))
    await vi.waitFor(() => expect(sends).toEqual([{ sessionId: SID, message: '', taskId: 'task-stop' }]))
    expect((await getSessionByClaudeId(SID))?.process_status).not.toBe('stopped')
  })

  it.each([
    ['the person, stopping the whole session after its turn', async () => { await terminateSession(SID, { by: 'human', why: 'asked', force: true }) }],
    ['another task', async () => { await sessionStops.request(SID, { by: 'task:mk1', why: 'asked' }) }],
  ])('leaves a person\'s stop of its turn standing, whoever asked for the one refused: %s', async (_who, stop) => {
    m.reply = { ok: true, stopped: false, reason: 'not_owned', detail: 'not_this_server' }
    await markPersonStop(SID, 'person', 'turn')
    const first = await personStopNow(SID)
    await enqueueMessage(SID, 'Carry on', { id: 'qm-held', sentBy: 'agent', heldReason: PERSON_STOP_REASON, coldSend: { source: 'peer' } })
    await stop()
    expect(await personStopNow(SID)).toEqual(first)
    expect((await rows())['qm-held']).toBe(PERSON_STOP_REASON)
  })

  it.each([
    ['refused', { ok: true, stopped: false, reason: 'not_owned', detail: 'not_this_server' }],
    ['never confirmed', { ok: false, error: 'stop: process liveness is unknown; refusing to signal' }],
  ])('a person\'s stop of the whole session that is %s leaves no wait for their word: another task\'s message goes', async (_how, reply) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      m.reply = reply
      await enqueueMessage(SID, 'Carry on', { id: 'qm-held', sentBy: 'agent', heldReason: PERSON_STOP_REASON, coldSend: { source: 'peer' } })
      await terminateSession(SID, { by: 'human', why: 'asked', force: true })
      // While it is still tried, the session waits for their word.
      if (_how === 'never confirmed') expect(await personStopNow(SID)).toMatchObject({ how: 'session' })
      await vi.waitFor(async () => { await vi.advanceTimersByTimeAsync(600_000); expect((await getSessionByClaudeId(SID))?.stopRequest?.state).toBe('failed') }, { timeout: 15_000 })
      await vi.waitFor(async () => expect((await rows())['qm-held']).toBe('pending'))
    } finally { vi.useRealTimers() }
    expect(await personStopNow(SID)).toBeNull()
    expect(sends.length).toBeGreaterThan(0)
  }, 30_000)

  it('another task\'s stop that is refused ends no wait of a person who stopped the session before', async () => {
    m.reply = { ok: true, stopped: false, reason: 'not_owned', detail: 'not_this_server' }
    await markPersonStop(SID, 'person', 'session')
    const theirs = await personStopNow(SID)
    await enqueueMessage(SID, 'Carry on', { id: 'qm-held', sentBy: 'agent', heldReason: PERSON_STOP_REASON, coldSend: { source: 'peer' } })
    await sessionStops.request(SID, { by: 'task:mk1', why: 'asked' })
    expect(await personStopNow(SID)).toEqual(theirs)
    expect((await rows())['qm-held']).toBe(PERSON_STOP_REASON)
  })

  it('a withdrawn stop sends nothing by itself', async () => {
    m.reply = { ok: false, error: 'stop: process identity changed; no further signals sent' }
    const stop = await sessionStops.request(SID, { by: 'human', why: 'asked' })
    expect(stop.state).toBe('pending')
    expect(await sessionStops.withdraw(SID, stop.id, 'the move did not go ahead')).toBe(true)
    expect((await rows())['qm-waiting']).toBe('pending')
    await new Promise((r) => setImmediate(r))
    expect(sends).toEqual([])
  })

  it('a stop that worked leaves every row aside, and sends nothing', async () => {
    m.reply = { ok: true, stopped: true }
    await sessionStops.request(SID, { by: 'human', why: 'asked' })
    expect(new Set(Object.values(await rows()))).toEqual(new Set([STOP_PARKED_REASON]))
    expect(sends).toEqual([])
  })
})
