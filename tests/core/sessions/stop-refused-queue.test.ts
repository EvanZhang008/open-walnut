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
import { enqueueMessage, getQueue, markProcessing } from '../../../src/core/session-message-queue.js'
import { sessionStops } from '../../../src/core/sessions/session-stop.js'
import { markPersonStop, personStopNow, _resetPersonStopForTesting } from '../../../src/core/sessions/person-stop.js'
import { terminateSession } from '../../../src/core/sessions/session-lifecycle.js'
import { createSessionRecord, getSessionByClaudeId, updateSessionRecord } from '../../../src/core/session-tracker.js'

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

  const REFUSES = { ok: true, stopped: false, reason: 'not_owned', detail: 'not_this_server' }
  const NO_WORD = { ok: false, error: 'stop: process liveness is unknown; refusing to signal' }
  const held = () => enqueueMessage(SID, 'Carry on', { id: 'qm-held', sentBy: 'agent', heldReason: PERSON_STOP_REASON, coldSend: { source: 'peer' } })
  /** Every try of the stop that waits, made now. */
  const untilFailed = async () => vi.waitFor(async () => {
    await vi.advanceTimersByTimeAsync(600_000)
    expect((await getSessionByClaudeId(SID))?.stopRequest?.state).toBe('failed')
  }, { timeout: 15_000 })
  const press = () => terminateSession(SID, { by: 'human', why: 'asked', force: true })

  describe('a stop of the whole session that did not happen', () => {
    beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }) })
    afterEach(() => { vi.useRealTimers() })

    it.each([['refused', REFUSES], ['never confirmed', NO_WORD]])('the person\'s, %s: no wait for their word is left, and another task\'s message goes', async (how, reply) => {
      m.reply = reply
      await held()
      await press()
      // While it is still tried, the session waits for their word.
      if (how === 'never confirmed') expect(await personStopNow(SID)).toMatchObject({ how: 'session' })
      await untilFailed()
      await vi.waitFor(() => expect(sends.length).toBeGreaterThan(0))
      expect(await personStopNow(SID)).toBeNull()
      expect((await markProcessing(SID)).map((r) => r.id)).toContain('qm-held')
    }, 30_000)

    it.each([['refused', REFUSES], ['never confirmed', NO_WORD]])('pressed on top of their team\'s stop that waits, then %s: none is left either', async (_how, reply) => {
      m.reply = NO_WORD
      await sessionStops.request(SID, { by: 'team:human', why: 'team_stopped' })
      await press()
      expect(await personStopNow(SID)).toMatchObject({ how: 'session' })
      m.reply = reply
      await untilFailed()
      await vi.waitFor(async () => expect(await personStopNow(SID)).toBeNull())
    }, 30_000)

    it.each([
      ['the person, pressing again', press],
      ['somebody an older companion did not name', () => terminateSession(SID, { by: 'unknown', why: 'asked', force: true })],
      ['another task', () => terminateSession(SID, { by: 'task:mk1', why: 'asked', force: true })],
    ])('after one that did, asked by %s: the session still waits for the word of who stopped it', async (_who, again) => {
      m.reply = { ok: true, stopped: true }
      await press()
      const theirs = await personStopNow(SID)
      await held()
      for (const reply of [NO_WORD, REFUSES]) {
        m.reply = reply
        await again()
        await untilFailed()
        expect(await personStopNow(SID)).toMatchObject({ id: theirs!.id, by: 'person', how: 'session' })
      }
      expect((await rows())['qm-held']).toBe(PERSON_STOP_REASON)
    }, 60_000)

    it('a press made while the one before it fails keeps its own wait', async () => {
      m.reply = NO_WORD
      await press()
      const failing = untilFailed()
      await failing
      m.reply = { ok: true, stopped: true }
      const first = press(), second = press()
      await Promise.all([first, second])
      expect(await personStopNow(SID)).toMatchObject({ by: 'person', how: 'session' })
    }, 30_000)
  })

  it('a host that was lost and refuses the stop when it is back: the session reads as stopped, and waits for their word', async () => {
    m.reply = REFUSES
    await markPersonStop(SID, 'person', 'session')
    const { id } = (await personStopNow(SID))!
    const at = new Date().toISOString()
    await updateSessionRecord(SID, {
      process_status: 'stopped', hostLost: { at, host: 'devbox', why: 'no route', by: 'human' },
      stopRequest: { id: 'aaaaaaaa-1111-4111-8111-999999999999', requestedAt: at, state: 'pending', by: 'human', why: 'asked', hold: id },
    })
    await sessionStops.flush('devbox')
    expect((await getSessionByClaudeId(SID))?.stopRequest).toMatchObject({ state: 'failed' })
    expect(await personStopNow(SID)).toMatchObject({ id })
  })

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
