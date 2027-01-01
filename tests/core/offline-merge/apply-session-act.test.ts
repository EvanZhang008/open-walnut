/**
 * What a person did to a session through the companion, taken by this Mac once when it is back
 * (src/core/offline-merge/apply-session-act.ts), through the real drain, the real queue file and the
 * real session store: his interrupt keeps the session waiting for him, a message he removed is never
 * sent, one he reworded goes once in its new words.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'
import { log } from '../../../src/logging/index.js'

vi.mock('../../../src/constants.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/constants.js')>()), ...createMockConstants('walnut-apply-session-act'),
}))

/** `after` runs once, right after the next look at the queue: the runner taking the row between that look and the write. `failing`: the queue's next writes of a person's change that fail. */
const race = vi.hoisted(() => ({ after: null as null | (() => Promise<unknown>), failing: 0 }))
vi.mock('../../../src/core/session-message-queue.js', async (orig) => {
  const m = await orig<typeof import('../../../src/core/session-message-queue.js')>()
  const disk = () => { if (race.failing > 0) { race.failing--; throw new Error('the queue file could not be written') } }
  return { ...m, deleteMessage: async (...a: Parameters<typeof m.deleteMessage>) => { disk(); return m.deleteMessage(...a) }, editMessage: async (...a: Parameters<typeof m.editMessage>) => { disk(); return m.editMessage(...a) }, getQueue: async (sid: string) => {
    const seen = structuredClone(await m.getQueue(sid))
    const then = race.after
    race.after = null
    await then?.()
    return seen
  } }
})

import { WALNUT_HOME } from '../../../src/constants.js'
import { runOfflineHandover, _setHandoverBackoffForTesting } from '../../../src/core/offline-handover.js'
import { asReworded, enqueueMessage, getQueue, markProcessing, relayFateOf, removeProcessed, resetCache, revertToPending, withdrawRelayedMessage, type QueuedMessage } from '../../../src/core/session-message-queue.js'
import * as queue from '../../../src/core/session-message-queue.js'
import { frameAsWalnut, wordsReadAsPerson } from '../../../src/core/sessions/send-frame.js'
import { bus, EventNames } from '../../../src/core/event-bus.js'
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
/** A host that hands over what it still holds, as a real one does, until `records` are all acked. `onAck` runs as each ack comes in, before the host lets go. */
function heldJournal(...records: OfflineRecord[]) {
  const journal = [...records]
  const acked: number[] = []
  const seen = { onAck: async (_seqs: number[]): Promise<void> => {} }
  const conn = {
    hostKey: 'devbox', journalV2: true,
    send: async (cmd: string, params?: Record<string, unknown>) => {
      if (cmd !== 'offline.ack') return { ok: true, now: Date.now(), records: [...journal] }
      const seqs = params?.seqs as number[]
      await seen.onAck(seqs)
      acked.push(...seqs)
      for (const s of seqs) journal.splice(journal.findIndex((r) => r.seq === s), 1)
      return { ok: true }
    },
  }
  return { conn, journal, acked, seen }
}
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
  _setHandoverBackoffForTesting(null)
  race.failing = 0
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

it('a message sent before the interrupt and queued here after it takes nothing from the hold', async () => {
  await put('qm-mobile-1', 'Sent before the interrupt')
  await drain(act(1, { act: 'interrupt' }))
  expect(await personStopNow(S)).toMatchObject({ id: ACT })
})

it('his words to it after another stop do not end that one', async () => {
  await drain(act(1, { act: 'interrupt', actId: OTHER }))
  await drain(act(2, { act: 'spoke' }))
  expect(await personStopNow(S)).toMatchObject({ id: OTHER })
})

describe('who changed a queued message is who the record says', () => {
  /** What the delivery ledger is told of each row that left the queue. */
  const left: Record<string, string | undefined> = {}
  beforeEach(() => {
    for (const k of Object.keys(left)) delete left[k]
    bus.subscribe('main-ai', (event) => {
      if (event.name === EventNames.SESSION_QUEUE_LEFT) for (const [id, x] of Object.entries((event.data as { exits?: Record<string, { why?: string }> }).exits ?? {})) left[id] = x.why
    })
  })
  afterEach(() => { bus.unsubscribe('main-ai') })
  const agents = (id: string, words: string) => enqueueMessage(S, words, { id, source: 'peer', sentBy: 'agent', relayTaken: true })

  it.each([
    ['an agent', { by: 'task:mk1' }, 'agent', 'discarded by task:mk1 from the companion'],
    ['the person', { by: 'human' }, 'person', 'discarded by human from the companion'],
    ['nobody said, as an older companion', {}, 'agent', 'discarded by unknown from the companion'],
    ['nobody said, but only the person could change theirs', {}, 'person', 'discarded by human from the companion'],
  ] as const)('removed by %s', async (_who, by, row, why) => {
    await (row === 'agent' ? agents : put)('qm-mobile-1', 'Old words')
    await drain(act(1, { act: 'queue-remove', rowId: 'qm-mobile-1', ...by }))
    expect(await rows()).toEqual([])
    await vi.waitFor(() => expect(left['qm-mobile-1']).toBe(why))
  })

  it('an agent\'s new words stay an agent\'s', async () => {
    const edit = vi.spyOn(queue, 'editMessage')
    await agents('qm-mobile-1', 'Old words')
    await drain(act(1, { act: 'queue-edit', rowId: 'qm-mobile-1', text: 'New words', by: 'task:mk1' }))
    expect((await rows())[0]![1]).toContain('New words')
    expect(edit).toHaveBeenCalledWith(S, 'qm-mobile-1', 'New words', { by: { source: 'api-agent', taskId: 'mk1' } })
  })

  it.each([
    ['an agent\'s edit of an agent\'s message', 'task:mk1', 'agent', true],
    ['one of it nobody is named for', undefined, 'agent', true],
    ['the person\'s of it', 'human', 'agent', false],
    ['one of the person\'s own message nobody is named for', undefined, 'person', false],
  ] as const)('a message still on its way here comes in the new words, as their editor\'s: %s', async (_what, by, sentBy, framed) => {
    await drain(act(1, { act: 'queue-edit', rowId: 'qm-mobile-1', text: 'New words', ...(by ? { by } : {}) }))
    const sent = sentBy === 'agent' ? frameAsWalnut('Old words', 'api-agent') : 'Old words'
    const taken = await queue.asReworded('qm-mobile-1', sent)
    await enqueueMessage(S, taken, { id: 'qm-mobile-1', source: 'phone', sentBy, relayTaken: true })
    const [row] = await markProcessing(S)
    expect(row!.message).toContain('New words')
    expect(row!.message).not.toContain('Old words')
    expect(wordsReadAsPerson(row!.message)).toBe(!framed)
  })

  it('an agent\'s edit of the person\'s message still on its way changes nothing of it', async () => {
    await drain(act(1, { act: 'queue-edit', rowId: 'qm-mobile-1', text: 'New words', by: 'task:mk1' }))
    await put('qm-mobile-1', await queue.asReworded('qm-mobile-1', 'Old words'))
    expect((await markProcessing(S)).map((m) => m.message)).toEqual(['Old words'])
  })

  it.each([['queue-remove', {}], ['queue-edit', { text: 'New words' }]] as const)('the person\'s words are not an agent\'s to change (%s): they go as written, and the record is done with', async (name, more) => {
    await put('qm-mobile-1', 'Old words')
    expect((await drain(act(1, { act: name, rowId: 'qm-mobile-1', by: 'task:mk1', ...more }))).acks).toEqual([1])
    expect((await markProcessing(S)).map((m) => m.message)).toEqual(['Old words'])
  })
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
    // A relay of it that comes again reads the same words as the first one did.
    expect(await asReworded('qm-mobile-1', 'Old words')).toBe('Newest words')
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

it.each([['queue-edit', { text: 'New words' }], ['queue-remove', {}]] as const)('%s: a row that went on to another session is not touched by the message id alone, and he is told', async (name, more) => {
  await put('qm-mobile-1', 'Old words', OTHER)
  const { result, acks } = await drain(act(1, { act: name, rowId: 'qm-mobile-1', ...more }))
  expect(acks).toEqual([1])
  expect(result.failed).toBe(1)
  expect((await rows(OTHER))[0][1]).toContain('Old words')
  expect(await letterSubjects()).toEqual(['1 change made while your Mac was away did not merge cleanly'])
})

describe('a change of a queued message is never given up', () => {
  it.each([['queue-remove', {}, []], ['queue-edit', { text: 'New words' }, ['New words']]] as const)('%s of a row that stays in a delivery past every try: the old words never go, and the record behind it is taken at once', async (name, more, sent) => {
    _setHandoverBackoffForTesting([20, 20, 20])
    const again = vi.spyOn(sessionRunner, 'sendHeldAgain').mockImplementation(() => {})
    const aside = vi.spyOn(log.session, 'error')
    await put('qm-mobile-1', 'Old words')
    const taken = await markProcessing(S)
    const h = heldJournal(act(1, { act: name, rowId: 'qm-mobile-1', ...more }), act(2, { act: 'interrupt', sid: OTHER }))
    h.seen.onAck = async (seqs) => { if (seqs.includes(1)) expect((await rows()).map((r) => r[1]).join()).not.toContain('Old words') }
    await runOfflineHandover(h.conn)
    expect(h.acked).toEqual([2])
    expect(again).not.toHaveBeenCalled()
    // Past every try the delivery still has the old words: the record stays, and with it the host's hold on them.
    await vi.waitFor(() => expect(aside.mock.calls.length).toBeGreaterThan(0), { timeout: 40_000, interval: 50 })
    expect(h.acked).toEqual([2])
    expect((await rows())[0]).toMatchObject(['qm-mobile-1', 'Old words', 'processing'])
    // The host refuses that delivery: the row comes back, and the change is made on it.
    await revertToPending(taken)
    await vi.waitFor(() => expect(h.journal).toEqual([]), { timeout: 40_000, interval: 50 })
    expect(again).toHaveBeenCalledWith(S)
    expect((await markProcessing(S)).map((m) => m.message)).toEqual(sent)
    expect(await letterSubjects()).toEqual([])
  }, 60_000)

  it('also when the queue cannot be written past every try, and his later change of it waits its turn', async () => {
    _setHandoverBackoffForTesting([20, 20, 20])
    vi.spyOn(sessionRunner, 'sendHeldAgain').mockImplementation(() => {})
    await put('qm-mobile-1', 'Old words')
    race.failing = 7
    const h = heldJournal(act(1, { act: 'queue-edit', rowId: 'qm-mobile-1', text: 'New words' }), act(2, { act: 'queue-edit', rowId: 'qm-mobile-1', text: 'Newest words' }))
    await runOfflineHandover(h.conn)
    expect(h.acked).toEqual([])
    await vi.waitFor(() => expect(h.journal).toEqual([]), { timeout: 20_000, interval: 20 })
    expect(race.failing).toBe(0)
    expect(h.acked).toEqual([1, 2])
    expect((await markProcessing(S)).map((m) => m.message)).toEqual(['Newest words'])
  }, 30_000)
})

describe('an answer he edited before it came is still that answer', () => {
  const relayed = { messageId: 'qm-mobile-1', sessionId: S, stopFence: null }

  it('of a letter: its row names the letter and holds the new words', async () => {
    await drain(act(1, { act: 'queue-edit', rowId: 'qm-mobile-1', text: 'Hold it' }))
    const { deliverLetterToOrigin } = await import('../../../src/core/human-inbox/letter-ops.js')
    const letter = { id: 'lt-orchard', subject: 'Release the orchard build?', actions: [], sender: { sessionId: S } }
    const sent = await deliverLetterToOrigin(letter as never, { text: await asReworded('qm-mobile-1', 'Release it') }, { relayed })
    expect(sent.status).toBe('queued')
    const [row] = await getQueue(S)
    expect(row.id).toBe('qm-mobile-1')
    expect(row.message).toContain('letter: lt-orchard')
    expect(row.message).toContain('note: Hold it')
    expect(row.message).not.toContain('Release it')
  })

  it('of a Board choice: its row keeps the whole prompt', async () => {
    const { addTask } = await import('../../../src/core/task-manager.js')
    const { task } = await addTask({ title: 'Orchard', source: 'local' } as never)
    const sid = 'abababab-1111-4222-8333-777777777777'
    await createSessionRecord(sid, task.id, 'Acme', '/tmp', { initialProcessStatus: 'idle' })
    await drain(act(1, { act: 'queue-edit', sid, rowId: 'qm-mobile-1', text: 'the second one' }))
    const { deliverBoardText } = await import('../../../src/core/boards/board-delivery.js')
    const prompt = 'Board choice "Which orchard first?" was answered: North orchard. They said: the second one'
    const sent = await deliverBoardText(task.id, prompt, {}, { relayed: { ...relayed, sessionId: sid } })
    expect(sent).toMatchObject({ sessionId: sid })
    const [row] = await getQueue(sid)
    expect(row.id).toBe('qm-mobile-1')
    expect(row.message).toContain(prompt)
  })
})
