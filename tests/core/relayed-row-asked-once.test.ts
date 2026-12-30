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
import { enqueueMessage, getQueue, markProcessing, revertIfQueued, unmarkUnwritten } from '../../src/core/session-message-queue.js'
import { forgetRelayedHandOut } from '../../src/core/relay-fates.js'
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
