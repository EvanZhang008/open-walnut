/**
 * Every write of the message queue is store work until it is done, whoever started it: most callers that
 * remove a delivered row await nothing. What the removal keeps for a pod's session (pods/sessions-back.ts)
 * then opened the session store as a test's end removed it (held-send-retry.test.ts: "a store failed to
 * open while its folder was being removed").
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('queue-removal-kept'))

import { WALNUT_HOME } from '../../src/constants.js'
import { enqueueMessage, getQueue, markProcessing, removeProcessed, removeTaken, resetCache } from '../../src/core/session-message-queue.js'
import { mutateStore } from '../../src/core/session-queue-store.js'
import { storeWork } from '../../src/lib/kept-work.js'
import { endKeptWork } from '../helpers/end-kept-work.js'

const SID = 'a1b2c3d4-0000-4000-8000-00000000cafe'

beforeEach(async () => { await fs.mkdir(WALNUT_HOME, { recursive: true }); resetCache() })
afterEach(async () => { await endKeptWork(); resetCache(); await fs.rm(WALNUT_HOME, { recursive: true, force: true }) })

it.each([
  ['removeProcessed', (ids: string[]) => removeProcessed(SID, ids)],
  ['removeTaken', (ids: string[]) => removeTaken(SID, ids)],
  ['any write', () => mutateStore((s) => { delete s.queues[SID]; return true })],
] as const)('%s, awaited by nobody, is waited for at a test\'s end', async (_name, remove) => {
  await enqueueMessage(SID, 'water the beans')
  const [row] = await markProcessing(SID)
  await endKeptWork()
  expect(storeWork().running.size).toBe(0)
  void remove([row.id])
  expect(storeWork().running.size).toBe(1)
  await endKeptWork()
  expect(await getQueue(SID)).toEqual([])
})
