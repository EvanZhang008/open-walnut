/**
 * What a person did to a session through the companion, taken by this Mac once when it is back
 * (src/core/offline-merge/apply-session-act.ts), through the real drain, the real queue file and the
 * real session store: his interrupt keeps the session waiting for him, a message he removed is never
 * sent, one he reworded goes once in its new words.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/constants.js')>()), ...createMockConstants('walnut-apply-session-act'),
}))

/** Runs once, right after the next look at the queue: the runner taking the row between that look and the write. */
const race = vi.hoisted(() => ({ after: null as null | (() => Promise<unknown>) }))
vi.mock('../../../src/core/session-message-queue.js', async (orig) => {
  const m = await orig<typeof import('../../../src/core/session-message-queue.js')>()
  return { ...m, getQueue: async (sid: string) => {
    const seen = structuredClone(await m.getQueue(sid))
    const then = race.after
    race.after = null
    await then?.()
    return seen
  } }
})

import { WALNUT_HOME } from '../../../src/constants.js'
import { runOfflineHandover } from '../../../src/core/offline-handover.js'
import { asReworded, enqueueMessage, getQueue, markProcessing, relayFateOf, removeProcessed, resetCache, revertToPending, withdrawRelayedMessage, type QueuedMessage } from '../../../src/core/session-message-queue.js'
import { createSessionRecord, _resetSessionTrackerForTesting } from '../../../src/core/session-tracker.js'
import { personStopNow, _resetPersonStopForTesting } from '../../../src/core/sessions/person-stop.js'
import { sessionRunner } from '../../../src/providers/claude-code-session.js'
import type { OfflineRecord } from '../../../src/providers/offline-host-core.js'

const S = 'cccccccc-1111-4222-8333-777777777777'
const OTHER = 'dddddddd-1111-4222-8333-777777777777'
const ACT = 'eeeeeeee-1111-4222-8333-777777777777'
const AT = '2026-10-10T10:00:00.000Z'

const act = (seq: number, body: Record<string, unknown>): OfflineRecord =>
  ({ v: 2, seq, at: Date.parse(AT), opId: `${String(body.act)}-${seq}`, kind: 'session-act', sid: S, actId: ACT, requestedAt: AT, ...body }) as unknown as OfflineRecord

async function drain(...records: OfflineRecord[]) {
  let sent = false
  const acks: number[] = []
  const result = await runOfflineHandover({
    hostKey: 'devbox',
    send: async (cmd, params) => {
      if (cmd === 'offline.ack') { acks.push(Number(params?.upTo)); return { ok: true } }
      if (sent) return { ok: true, records: [] }
      sent = true
      return { ok: true, records }
    },
  })
  return { result, acks }
}
const put = (id: string, words: string, sid = S) => enqueueMessage(sid, words, { id, source: 'phone', sentBy: 'person', relayTaken: true })
const letterSubjects = async () => (await (await import('../../../src/core/human-inbox/store.js')).listLetters()).letters.map((l) => l.subject)
const rows = async (sid = S) => (await getQueue(sid)).map((m) => [m.id, m.message, m.status])

beforeEach(async () => {
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(WALNUT_HOME, { recursive: true })
  resetCache()
  _resetSessionTrackerForTesting()
  _resetPersonStopForTesting()
  vi.spyOn(sessionRunner, 'isTurnRunning').mockReturnValue(false)
  for (const sid of [S, OTHER]) await createSessionRecord(sid, `t-${sid.slice(0, 4)}`, 'Acme', '/tmp', { initialProcessStatus: 'idle' })
})
afterEach(async () => {
  vi.restoreAllMocks()
  resetCache()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

it('an interrupt keeps that session waiting for his next word, once, and no other', async () => {
  expect((await drain(act(1, { act: 'interrupt' }))).acks).toEqual([1])
  expect(await personStopNow(S)).toMatchObject({ id: ACT, at: AT, by: 'person', how: 'turn' })
  expect(await personStopNow(OTHER)).toBeNull()
  await drain(act(1, { act: 'interrupt' }))
  expect(await personStopNow(S)).toMatchObject({ id: ACT })
  await drain(act(2, { act: 'spoke' }))
  expect(await personStopNow(S)).toBeNull()
})

it('his words to it after another stop do not end that one', async () => {
  await drain(act(1, { act: 'interrupt', actId: OTHER }))
  await drain(act(2, { act: 'spoke' }))
  expect(await personStopNow(S)).toMatchObject({ id: OTHER })
})

describe('a message he removed', () => {
  it('leaves the queue unsent; one beside it stays', async () => {
    await put('qm-mobile-1', 'Old words')
    await put('qm-mobile-2', 'Another message')
    await drain(act(1, { act: 'queue-remove', rowId: 'qm-mobile-1' }))
    expect((await rows()).map((r) => r[0])).toEqual(['qm-mobile-2'])
    expect((await markProcessing(S)).map((m) => m.id)).toEqual(['qm-mobile-2'])
  })

  it('has the word its relay is refused by when it reaches this Mac only afterwards', async () => {
    await drain(act(1, { act: 'queue-remove', rowId: 'qm-mobile-1' }))
    expect(await relayFateOf('qm-mobile-1')).toBe('removed')
    // One whose relay had looked before the record came: the queue itself does not take it.
    await put('qm-mobile-1', 'Old words')
    expect(await rows()).toEqual([])
  })

  it('that ran here already is left as it is', async () => {
    await put('qm-mobile-1', 'Old words')
    await markProcessing(S)
    await removeProcessed(S, ['qm-mobile-1'])
    const before = await relayFateOf('qm-mobile-1')
    expect((await drain(act(1, { act: 'queue-remove', rowId: 'qm-mobile-1' }))).acks).toEqual([1])
    expect(await relayFateOf('qm-mobile-1')).toBe(before)
  })
})

describe('a message he reworded', () => {
  it('goes once, in its new words, also when the record comes twice', async () => {
    await put('qm-mobile-1', 'Old words')
    await drain(act(1, { act: 'queue-edit', rowId: 'qm-mobile-1', text: 'New words' }))
    await drain(act(1, { act: 'queue-edit', rowId: 'qm-mobile-1', text: 'New words' }))
    const out = await markProcessing(S)
    expect(out).toHaveLength(1)
    expect(out[0].message).toContain('New words')
    expect(out[0].message).not.toContain('Old words')
    await removeProcessed(S, ['qm-mobile-1'])
    expect(await markProcessing(S)).toEqual([])
  })

  it('that reaches this Mac only afterwards goes once, in the newest words, and nobody is told they were not sent', async () => {
    expect((await drain(act(1, { act: 'queue-edit', rowId: 'qm-mobile-1', text: 'Newer words' }), act(2, { act: 'queue-edit', rowId: 'qm-mobile-1', text: 'Newest words' }))).acks).toEqual([2])
    expect(await asReworded('qm-mobile-1', 'Old words')).toBe('Newest words')
    await put('qm-mobile-1', 'Old words')
    await put('qm-mobile-2', 'Another message')
    expect((await rows()).map((r) => r[1])).toEqual(['Newest words', 'Another message'])
    const out = await markProcessing(S)
    await removeProcessed(S, out.map((m) => m.id))
    expect(await relayFateOf('qm-mobile-1')).toBe('taken')
    expect(await asReworded('qm-mobile-1', 'Old words')).toBe('Old words')
    expect(await letterSubjects()).toEqual([])
  })

  it('edited and then removed before it came is not taken at all', async () => {
    await drain(act(1, { act: 'queue-edit', rowId: 'qm-mobile-1', text: 'New words' }), act(2, { act: 'queue-remove', rowId: 'qm-mobile-1' }))
    await put('qm-mobile-1', 'Old words')
    expect(await rows()).toEqual([])
  })

  it('that the companion took back and sent itself, or that ran here, is not told as not sent', async () => {
    await put('qm-mobile-1', 'Old words')
    expect(await withdrawRelayedMessage(S, 'qm-mobile-1')).toBe('withdrawn')
    await put('qm-mobile-2', 'Old words')
    await removeProcessed(S, (await markProcessing(S)).map((m) => m.id))
    await drain(act(1, { act: 'queue-edit', rowId: 'qm-mobile-1', text: 'New words' }), act(2, { act: 'queue-edit', rowId: 'qm-mobile-2', text: 'New words' }))
    expect(await letterSubjects()).toEqual([])
  })

  it('that left this queue and comes by no relay is told, never lost without a word', async () => {
    const { acks } = await drain(act(1, { act: 'queue-edit', rowId: 'qm-9', text: 'New words' }))
    expect(acks).toEqual([1])
    expect(await letterSubjects()).toEqual(['1 change made while your Mac was away did not merge cleanly'])
  })
})

describe('the runner takes the row right after the drain saw it at rest', () => {
  it.each([['queue-remove', {}, []], ['queue-edit', { text: 'New words' }, ['New words']]] as const)('%s: the record waits for the row and is done on it', async (name, more, sent) => {
    await put('qm-mobile-1', 'Old words')
    let taken: QueuedMessage[] = []
    // The host holds that write (session-act-core.ts), so the runner puts the row back a moment later.
    race.after = async () => { taken = await markProcessing(S); setTimeout(() => void revertToPending(taken), 100) }
    const { result, acks } = await drain(act(1, { act: name, rowId: 'qm-mobile-1', ...more }))
    expect(taken).toHaveLength(1)
    expect(result).toMatchObject({ replayed: 1, skipped: 0 })
    expect(acks).toEqual([1])
    expect((await markProcessing(S)).map((m) => m.message)).toEqual(sent)
  })
})

it('a row of another session is not touched by the message id alone', async () => {
  await put('qm-mobile-1', 'Old words', OTHER)
  await drain(act(1, { act: 'queue-edit', rowId: 'qm-mobile-1', text: 'New words' }))
  expect((await rows(OTHER))[0][1]).toContain('Old words')
})
