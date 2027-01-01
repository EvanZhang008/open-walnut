/**
 * A phone message the companion relayed is asked about on its session's host before this server writes
 * it, and only then. After a write the marker on the host can be this server's own, of a line no CLI
 * ever took: a redelivery that asked would settle the message as delivered and lose it.
 */
import { beforeEach, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-relayed-row'))

import { WALNUT_HOME } from '../../src/constants.js'
import { enqueueMessage, getQueue, loadQueue, markProcessing, revertIfQueued, unmarkUnwritten } from '../../src/core/session-message-queue.js'
import { asOffered, forgetRelayedHandOut } from '../../src/core/relay-fates.js'
import { lineUuidFor } from '../../src/providers/batch-uuid.js'
import { mayBeOnHost } from '../../src/providers/taken-on-host.js'

const SID = 'relayed-row-sid'
const MINUTE = 60_000
const relayed = (id: string, sentAt?: number) => enqueueMessage(SID, `words of ${id}`, { id, relayTaken: true, ...(sentAt === undefined ? {} : { sentAt }) })
const asked = (rows: Awaited<ReturnType<typeof markProcessing>>) => mayBeOnHost(rows).map((m) => m.id)

beforeEach(async () => {
  for (const m of await getQueue(SID)) forgetRelayedHandOut([m.id])
  await fs.rm(WALNUT_HOME, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
  await fs.mkdir(WALNUT_HOME, { recursive: true })
})

it('the first hand-out asks; one after this server wrote the line does not', async () => {
  await relayed('qm-mobile-w1', Date.now() - MINUTE)
  const first = await markProcessing(SID)
  expect(asked(first)).toEqual(['qm-mobile-w1'])
  // The host says it is not there: the row is written now (settledOnHost).
  forgetRelayedHandOut(['qm-mobile-w1'])
  // The CLI ends before it takes the line, and the row is handed out again.
  await revertIfQueued(first)
  const again = await markProcessing(SID)
  expect(again.map((m) => m.id)).toEqual(['qm-mobile-w1'])
  expect(asked(again)).toEqual([])
})

it('a row given back because the host did not say is asked about again', async () => {
  await relayed('qm-mobile-w2')
  await unmarkUnwritten(await markProcessing(SID))
  forgetRelayedHandOut(['qm-mobile-w2'])
  expect(asked(await markProcessing(SID)), 'the row on disk kept it').toEqual(['qm-mobile-w2'])
})

it('a message typed at this server is never asked about', async () => {
  await enqueueMessage(SID, 'typed here', { id: 'qm-web-1' })
  expect(asked(await markProcessing(SID))).toEqual([])
})

const offeredRow = (id: string) => asOffered(id, () => enqueueMessage(SID, `words of ${id}`, { id }))
/** What the queue hands out as one line, and under which uuid. */
const line = async () => { const rows = await markProcessing(SID); return { rows, ids: rows.map((m) => m.id), uuid: rows[0]?.lineUuid } }

for (const [road, put] of [['a held send its host offered', offeredRow], ['a relayed phone message', (id: string) => relayed(id)]] as const) {
  it(`${road} is a line of its own under its own uuid, beside what waits before and after it`, async () => {
    await enqueueMessage(SID, 'before', { id: 'qm-web-1' })
    await put('qm-other-1')
    await put('qm-other-2')
    await enqueueMessage(SID, 'after', { id: 'qm-web-2' })
    await enqueueMessage(SID, 'after that', { id: 'qm-web-3' })
    const lines = []
    for (let i = 0; i < 4; i++) lines.push(await line())
    expect(lines.map((l) => l.ids)).toEqual([['qm-web-1'], ['qm-other-1'], ['qm-other-2'], ['qm-web-2', 'qm-web-3']])
    expect(lines[1]!.uuid).toBe(lineUuidFor([{ id: 'qm-other-1' }]))
  })

  it(`${road}: still so after the ask had no answer, and after a restart between the hand-out and the answer`, async () => {
    await put('qm-other-1')
    await enqueueMessage(SID, 'after', { id: 'qm-web-1' })
    const own = { ids: ['qm-other-1'], uuid: lineUuidFor([{ id: 'qm-other-1' }]) }
    const first = await line()
    expect(first).toMatchObject(own)
    // The asks are over and the row was not written: it is back in line, with no mark to ask by.
    forgetRelayedHandOut(['qm-other-1'])
    await unmarkUnwritten(first.rows)
    expect(await line()).toMatchObject(own)
    // The server stops here, and the next one reads the queue.
    await loadQueue()
    expect(await line()).toMatchObject(own)
  })
}

it('two phone messages handed out at once went no other way, and go as one line with the row beside them', async () => {
  await relayed('qm-mobile-w1', Date.now())
  await relayed('qm-mobile-w2', Date.now())
  await enqueueMessage(SID, 'after', { id: 'qm-web-1' })
  expect((await markProcessing(SID)).map((m) => m.id)).toEqual(['qm-mobile-w1', 'qm-mobile-w2', 'qm-web-1'])
})
