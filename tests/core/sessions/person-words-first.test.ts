/**
 * A person's words come first in the line a session reads (src/core/sessions/person-words-first.ts).
 * A session reads the start of a line as its subject: with a status notice in front of a person's
 * words, it can answer only the notice with an agent-ack line and leave the words unanswered.
 *
 * What's real: the queue, its store, the riding status store, the session tracker. Mocked: constants.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/constants.js')>()
  return { ...actual, ...createMockConstants('walnut-person-words-first') }
})

import { WALNUT_HOME } from '../../../src/constants.js'
import { enqueueMessage, getQueue, markProcessing, resetCache, revertToPending, sendMessageToSession } from '../../../src/core/session-message-queue.js'
import { unmarkUnwritten } from '../../../src/core/session-queue-lines.js'
import { joinQueuedRows } from '../../../src/lib/ai-only-envelope.js'
import { createSessionRecord, _resetSessionTrackerForTesting } from '../../../src/core/session-tracker.js'
import { clearRiding, rideLine } from '../../../src/core/sessions/status-riding.js'
import { ANSWERED_KEY } from '../../../src/core/org/thread-answered-notes.js'
import { personRowWords, _clearPersonRowsForTest } from '../../../src/core/sessions/ack-on-person-rows.js'
import { splitRiders } from '../../../src/lib/history-walnut-riders.js'
import { personTextOf } from '../../../src/core/sessions/transcript-sent-by.js'
import { PERSON_ONLY_SOURCES, PERSON_SEND_SOURCES } from '../../../src/core/sessions/send-sent-by.js'

const SID = 'cccccccc-1111-4222-8333-444444444444'
const WORDS = 'Which seed list is it, and is it sorted before the print?'
const NOTE = 'He answered threads of tasks below you; each reply went straight to its task (nothing to forward):\n- "Repaint the garden shed" (t-gamma): he answered its thread th-1.'

beforeEach(async () => {
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(WALNUT_HOME, { recursive: true })
  resetCache()
  _resetSessionTrackerForTesting()
  clearRiding()
  _clearPersonRowsForTest()
  await createSessionRecord(SID, 't-lead', 'Garden', '/tmp')
})

afterEach(async () => {
  clearRiding()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

const rowText = async (id: string) => (await getQueue(SID)).find((m) => m.id === id)?.message ?? ''

describe('a notice riding the next message', () => {
  it('goes after the words of a person, and every reader still finds his words', async () => {
    rideLine(SID, ANSWERED_KEY, NOTE)
    const row = await sendMessageToSession(SID, WORDS, { source: 'mobile', messageId: 'qm-mobile-aaaaaaaaaaaa' })
    const text = await rowText(row.id)
    expect(text.startsWith(WORDS), text).toBe(true)
    expect(text).toContain('kind="notification"')
    expect(text.indexOf('kind="notification"')).toBeGreaterThan(text.indexOf(WORDS))
    // Told once: the next message does not carry it again.
    const again = await sendMessageToSession(SID, 'One more thing.', { source: 'mobile', messageId: 'qm-mobile-bbbbbbbbbbbb' })
    expect(await rowText(again.id)).not.toContain('kind="notification"')
    // The chat and the phone fold the notice off his words; the transcript's personText is his alone.
    expect(splitRiders(text)?.body.trim()).toBe(WORDS)
    expect(personTextOf(text)).toBe(WORDS)
    // The brake knows the row is his.
    expect(personRowWords(row.id)).toBe(WORDS)
  })

  it.each([...PERSON_SEND_SOURCES, ...PERSON_ONLY_SOURCES])('a row stored as his (%s) is composed his words first, and the brake knows it', async (source) => {
    rideLine(SID, ANSWERED_KEY, NOTE)
    const row = await sendMessageToSession(SID, WORDS, { source, messageId: `qm-${source}-cccccccccccc` })
    const stored = (await getQueue(SID)).find((m) => m.id === row.id)!
    expect(stored.sentBy).toBe('person')
    expect(stored.message.startsWith(WORDS), stored.message).toBe(true)
    expect(stored.message).toContain('He answered threads')
    expect(personRowWords(row.id)).toBe(WORDS)
  })

  it('still leads a message that holds no person\'s words', async () => {
    rideLine(SID, ANSWERED_KEY, NOTE)
    const row = await sendMessageToSession(SID, 'A reminder from the seed task.', { source: 'agent', messageId: 'qm-agent-aaaa' })
    const text = await rowText(row.id)
    expect(text.startsWith('<walnut-message kind="notification"'), text).toBe(true)
    expect(personRowWords(row.id)).toBeUndefined()
  })
})

describe('rows that go out as one line', () => {
  it('put a person\'s rows first, each side in its own order', async () => {
    await enqueueMessage(SID, '<walnut-message kind="notification" from="Walnut" outcome="status">\nA held notice.\n</walnut-message>', { id: 'qm-n1', sentBy: 'agent' })
    await enqueueMessage(SID, 'A peer note.', { id: 'qm-n2', sentBy: 'agent' })
    await enqueueMessage(SID, WORDS, { id: 'qm-p1', sentBy: 'person' })
    await enqueueMessage(SID, 'And the shelf labels?', { id: 'qm-p2', sentBy: 'person' })
    const batch = await markProcessing(SID)
    expect(batch.map((m) => m.id)).toEqual(['qm-p1', 'qm-p2', 'qm-n1', 'qm-n2'])
  })

  it('a line sent again goes out byte for byte as the first time, his rows still first', async () => {
    await enqueueMessage(SID, 'A held notice.', { id: 'qm-n1', sentBy: 'agent' })
    await enqueueMessage(SID, WORDS, { id: 'qm-p1', sentBy: 'person' })
    const first = await markProcessing(SID)
    const line = joinQueuedRows(first.map((m) => m.message))
    expect(first.map((m) => m.id)).toEqual(['qm-p1', 'qm-n1'])
    // The write failed (or its fate is unknown): the rows go back, in the queue's own order.
    await revertToPending(first)
    resetCache()
    expect((await getQueue(SID)).map((m) => m.id)).toEqual(['qm-n1', 'qm-p1'])
    const again = await markProcessing(SID)
    expect(again.map((m) => m.id)).toEqual(['qm-p1', 'qm-n1'])
    expect(joinQueuedRows(again.map((m) => m.message))).toBe(line)
    expect(new Set([...first, ...again].map((m) => m.lineUuid)).size).toBe(1)
  })

  it('a line in queue order carries no order of its own, and one an older version sent keeps its order', async () => {
    await enqueueMessage(SID, WORDS, { id: 'qm-p1', sentBy: 'person' })
    await enqueueMessage(SID, 'A held notice.', { id: 'qm-n1', sentBy: 'agent' })
    const batch = await markProcessing(SID)
    expect(batch.map((m) => m.id)).toEqual(['qm-p1', 'qm-n1'])
    expect(batch.some((m) => m.lineAt !== undefined)).toBe(false)
    // An older version wrote [notice, words] under one uuid, with no lineAt: a resend keeps it.
    await enqueueMessage(SID, 'Old notice.', { id: 'qm-o1', sentBy: 'agent', lineUuid: '11111111-2222-4333-8444-555555555555' })
    await enqueueMessage(SID, 'Old words.', { id: 'qm-o2', sentBy: 'person', lineUuid: '11111111-2222-4333-8444-555555555555' })
    const resent = await markProcessing(SID)
    expect(resent.map((m) => m.id)).toEqual(['qm-o1', 'qm-o2'])
  })

  it('a line never written is fresh again: its old order goes with it', async () => {
    await enqueueMessage(SID, 'A held notice.', { id: 'qm-n1', sentBy: 'agent' })
    await enqueueMessage(SID, WORDS, { id: 'qm-p1', sentBy: 'person' })
    const first = await markProcessing(SID)
    expect(first.map((m) => m.lineAt)).toEqual([0, 1])
    await unmarkUnwritten(first)
    resetCache()
    expect((await getQueue(SID)).map((m) => [m.lineUuid, m.lineAt])).toEqual([[undefined, undefined], [undefined, undefined]])
  })

  it('a line handed on (a host\'s resend) keeps its order with it', async () => {
    const uuid = '22222222-3333-4444-8555-666666666666'
    await enqueueMessage(SID, 'A held notice.', { id: 'qm-h1', sentBy: 'agent', lineUuid: uuid, lineAt: 1 })
    await enqueueMessage(SID, WORDS, { id: 'qm-h2', sentBy: 'person', lineUuid: uuid, lineAt: 0 })
    const batch = await markProcessing(SID)
    expect(batch.map((m) => m.id)).toEqual(['qm-h2', 'qm-h1'])
  })
})
