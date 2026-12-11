/**
 * A parked row that waits for a person (delivery-retry.ts waitsForAPerson) has an end, so the
 * `delivery.stuck` alarm rings only for a message Walnut still means to deliver. 2026-12-11: nine
 * set-aside rows rang it for good: four agent notes to open tasks whose folders were gone (18 and 21
 * days), and five rows of the person's own in finished or archived sessions (the oldest from August);
 * the ledger list (14 kept days) showed none of them.
 *
 *  - an agent's row a failure set aside for a person, in a session still in use, is retired at
 *    SET_ASIDE_RETIRE_MS (before the stuck limit), recorded `dropped`; a hold's clock, the retry
 *    clock, a person's Stop and a person's own words are left alone;
 *  - the class guard: every failure park that waits for a person (each NEEDS_A_PERSON_CODES code,
 *    each NOT_LOST_REASON_PREFIXES reason) ends this way, so a new kind cannot ring the alarm for good;
 *  - a person's own set-aside row, and one a Stop set aside, are not counted as stuck but listed as
 *    spared; his pending row, a row the retry clock still tries, and a row of no known sender in a
 *    session still in use are counted;
 *  - GET /api/delivery/stuck lists exactly what the alarm counts, however old, and the spared rows.
 * Real queue file, session and task stores and delivery ledger in a test home.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fsp from 'node:fs/promises'
import express from 'express'
import request from 'supertest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/constants.js')>()
  return { ...actual, ...createMockConstants('walnut-delivery-set-aside') }
})

import { WALNUT_HOME } from '../../../src/constants.js'
import { enqueueMessage, getQueue, resetCache } from '../../../src/core/session-message-queue.js'
import { parkMessages } from '../../../src/core/session-queue-park.js'
import { mutateStore } from '../../../src/core/session-queue-store.js'
import { _resetQueueExitsForTesting } from '../../../src/core/session-queue-exits.js'
import { createSessionRecord, _resetSessionTrackerForTesting } from '../../../src/core/session-tracker.js'
import { addTask, updateTask } from '../../../src/core/task-manager.js'
import { COLD_HOLD_REASON, HOLD_REASONS, STOP_PARKED_REASON } from '../../../src/core/relay-fates.js'
import {
  NEEDS_A_PERSON_CODES, NOT_LOST_REASON_PREFIXES, RETIRE_AFTER_MS, SET_ASIDE_RETIRE_MS, personWaitRule, stopDeliveryRetry, sweepDeliveryRetries,
} from '../../../src/core/sessions/delivery-retry.js'
import { readDeliveryLines, startDeliveryLedger, trailsOf } from '../../../src/core/sessions/delivery-ledger.js'
import { _clearHeldNotices } from '../../../src/core/sessions/held-notices.js'
import { HOLD_MAX_MS, _resetHeldStoreForTesting } from '../../../src/core/sessions/held-notices-store.js'
import { STUCK_AFTER_MS, stuckAndSpared, stuckMessages } from '../../../src/core/sessions/delivery-stuck.js'
import { deliveryRouter } from '../../../src/web/routes/delivery.js'

const SID = 'cccccccc-1111-4222-8333-555555555555'
const MIN = 60_000
const GONE = 'Not sent: the working directory no longer exists (/gone)'
/** A failure the retry clock tries again (not a code a person must fix). */
const TRANSIENT = 'Not delivered: Claude Code exited before it read this message. Retry it.'
let ledger: { stop: () => void } | null = null

const trail = async (id: string) => trailsOf(await readDeliveryLines(1)).find((t) => t.id === id)

beforeEach(async () => {
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(WALNUT_HOME, { recursive: true })
  resetCache()
  _resetQueueExitsForTesting()
  _resetSessionTrackerForTesting()
  await _resetHeldStoreForTesting()
  _clearHeldNotices()
  stopDeliveryRetry()
  ledger = startDeliveryLedger()
})

afterEach(async () => {
  ledger?.stop()
  stopDeliveryRetry()
  resetCache()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

/** An open task's stopped session whose folder is gone (no folder check puts a row back in line). */
async function openSession(): Promise<string> {
  const { task } = await addTask({ title: 'Open work', project: 'Acme' })
  await createSessionRecord(SID, task.id, 'Acme', '/gone', { initialProcessStatus: 'stopped' })
  return task.id
}

async function parkedRow(text: string, reason: string, sentBy?: 'person' | 'agent', code?: string) {
  const row = await enqueueMessage(SID, text, sentBy ? { sentBy } : {})
  await parkMessages([row], reason)
  if (code) await mutateStore((s) => { for (const m of s.queues[SID] ?? []) if (m.id === row.id) m.parkedCode = code })
  return (await getQueue(SID)).find((m) => m.id === row.id)!
}

const ids = async () => (await getQueue(SID)).map((m) => m.id).sort()

describe('an agent\'s row set aside for a person is retired before the stuck limit', () => {
  it('the limits line up: retired at Walnut\'s own notice age, an hour before the alarm', () => {
    expect(SET_ASIDE_RETIRE_MS).toBe(HOLD_MAX_MS)
    expect(SET_ASIDE_RETIRE_MS).toBeLessThan(STUCK_AFTER_MS)
  })

  it('at 3 days it goes, recorded `dropped`; a hold, the retry clock, a Stop and a person\'s words stay', async () => {
    await openSession()
    const gone = await parkedRow('a peer note', GONE, 'agent')
    const stopped = await parkedRow('a trigger fire', STOP_PARKED_REASON, 'agent')
    const cold = await parkedRow('held for a wake', COLD_HOLD_REASON, 'agent')
    const retried = await parkedRow('a routine note', TRANSIENT, 'agent')
    const person = await parkedRow('his own words', GONE, 'person')
    const legacy = await parkedRow('words from before sentBy was kept', GONE)
    const t0 = Date.parse(gone.enqueuedAt)

    await sweepDeliveryRetries(t0 + SET_ASIDE_RETIRE_MS - MIN)
    expect((await ids()).length).toBe(6)

    // Never a row the retry clock tries: the retirement reads the same rule the clock sends by.
    const rule = await personWaitRule(SID)
    const at = t0 + SET_ASIDE_RETIRE_MS + MIN
    expect(rule?.waits({ ...retried, status: 'parked' }, at)).toBe(false)
    expect(rule?.waits(gone, at)).toBe(true)

    await sweepDeliveryRetries(at)
    expect(await ids()).toEqual([stopped.id, cold.id, retried.id, person.id, legacy.id].sort())
    await vi.waitFor(async () => {
      const t = await trail(gone.id)
      expect(t?.state).toBe('dropped')
      expect(t?.steps.find((s) => s.step === 'dropped')?.why).toContain('nobody retried it in 3 days')
    })
  })

  it('a row parked just now, though queued days ago, keeps an hour for a person\'s Retry and is not counted meanwhile', async () => {
    await openSession()
    const row = await parkedRow('a late failure', GONE, 'agent')
    const t0 = Date.parse(row.enqueuedAt)
    // Parked 3 days after it was queued (the retry clock tried it until then).
    await mutateStore((s) => { for (const m of s.queues[SID] ?? []) if (m.id === row.id) m.parkedAt = new Date(t0 + STUCK_AFTER_MS - 10 * MIN).toISOString() })
    await sweepDeliveryRetries(t0 + STUCK_AFTER_MS + 10 * MIN)
    expect(await ids()).toEqual([row.id])
    const meanwhile = await stuckAndSpared(t0 + STUCK_AFTER_MS + 10 * MIN)
    expect(meanwhile.stuck).toEqual([])
    expect(meanwhile.spared.map((m) => m.id)).toEqual([row.id])
    await sweepDeliveryRetries(t0 + STUCK_AFTER_MS + 51 * MIN)
    expect(await ids()).toEqual([])
  })

  it('class guard: every failure park that waits for a person ends before the alarm, and none is counted', async () => {
    await openSession()
    const kinds: Array<{ label: string; reason: string; code?: string }> = [
      ...[...NEEDS_A_PERSON_CODES].map((code) => ({ label: `code ${code}`, reason: `Not sent: ${code}`, code })),
      ...NOT_LOST_REASON_PREFIXES.map((p) => ({ label: p, reason: `${p}.` })),
    ]
    const rows = []
    for (const k of kinds) rows.push({ ...k, row: await parkedRow(`note: ${k.label}`, k.reason, 'agent', k.code) })
    const t0 = Math.max(...rows.map((r) => Date.parse(r.row.enqueuedAt)))
    // The sweep runs every minute: one lap just before the stuck limit.
    await sweepDeliveryRetries(t0 + STUCK_AFTER_MS - MIN)
    const left = await ids()
    for (const r of rows) expect(left, `${r.label} still waits`).not.toContain(r.row.id)
    expect(await stuckMessages(t0 + STUCK_AFTER_MS + MIN)).toEqual([])
  })

  it('a Stop\'s rows are never retired: they wait for a Retry, spared and listed', async () => {
    await openSession()
    const agent = await parkedRow('a lead\'s instruction', STOP_PARKED_REASON, 'agent')
    const legacy = await parkedRow('old words', STOP_PARKED_REASON)
    const t0 = Math.max(Date.parse(agent.enqueuedAt), Date.parse(legacy.enqueuedAt))
    await sweepDeliveryRetries(t0 + 30 * 24 * 60 * MIN)
    expect(await ids()).toEqual([agent.id, legacy.id].sort())
    const out = await stuckAndSpared(t0 + 30 * 24 * 60 * MIN)
    expect(out.stuck).toEqual([])
    expect(out.spared.map((m) => [m.id, m.spared]).sort()).toEqual([agent.id, legacy.id].sort().map((id) => [id, expect.stringContaining('Stop')]))
  })

  it('a hold on its own clock is never retired here: one that over-stays is stuck', async () => {
    await openSession()
    const rows = []
    for (const reason of HOLD_REASONS) rows.push(await parkedRow(`held: ${reason}`, reason, 'agent'))
    const t0 = Math.max(...rows.map((r) => Date.parse(r.enqueuedAt)))
    await sweepDeliveryRetries(t0 + STUCK_AFTER_MS - MIN)
    expect(await ids()).toEqual(rows.map((r) => r.id).sort())
    expect((await stuckMessages(t0 + STUCK_AFTER_MS + MIN)).map((s) => s.id).sort()).toEqual(rows.map((r) => r.id).sort())
  })
})

describe('the stuck count spares only a person\'s own set-aside row and a Stop\'s', () => {
  it('his set-aside rows are spared; his pending row, a row the clock tries and an unknown sender\'s failure park are counted', async () => {
    await openSession()
    const gone = await parkedRow('his words to a gone folder', GONE, 'person')
    const stopped = await parkedRow('his words he stopped', STOP_PARKED_REASON, 'person')
    const unknown = await parkedRow('a first line of no known sender', GONE)
    const retried = await parkedRow('his words the clock tries', TRANSIENT, 'person')
    const pending = await enqueueMessage(SID, 'his words still in line', { sentBy: 'person' })
    const t0 = Math.max(...[gone, stopped, unknown, retried, pending].map((r) => Date.parse(r.enqueuedAt)))
    const out = await stuckAndSpared(t0 + STUCK_AFTER_MS + MIN)
    expect(out.stuck.map((s) => s.id).sort()).toEqual([unknown.id, retried.id, pending.id].sort())
    expect(out.spared.map((s) => s.id).sort()).toEqual([gone.id, stopped.id].sort())
  })

  it('in a finished task his rows and an unknown sender\'s are spared; an agent\'s left there is counted', async () => {
    const taskId = await openSession()
    const person = await parkedRow('what is the build status', TRANSIENT, 'person')
    const unknown = await parkedRow('a cache warm-up', STOP_PARKED_REASON)
    await updateTask(taskId, { phase: 'COMPLETE' } as never)
    const t0 = Math.max(Date.parse(person.enqueuedAt), Date.parse(unknown.enqueuedAt))
    expect(await stuckMessages(t0 + STUCK_AFTER_MS + MIN)).toEqual([])
    // An agent row the sweep failed to retire is still a stuck message.
    await mutateStore((s) => {
      s.queues[SID]!.push({ ...s.queues[SID]![0], id: 'qm-agent-left', sentBy: 'agent', message: 'a peer note' })
    })
    expect((await stuckMessages(t0 + STUCK_AFTER_MS + MIN)).map((s) => s.id)).toEqual(['qm-agent-left'])
    expect(RETIRE_AFTER_MS).toBeLessThan(STUCK_AFTER_MS)
  })
})

describe('GET /api/delivery/stuck', () => {
  it('lists exactly what the alarm counts, however old, oldest first, and the spared rows', async () => {
    await openSession()
    const old = new Date(Date.now() - 120 * 24 * 60 * MIN).toISOString()
    const older = new Date(Date.now() - 121 * 24 * 60 * MIN).toISOString()
    await mutateStore((s) => {
      s.queues[SID] = [
        { id: 'qm-august', sessionId: SID, message: 'x', status: 'pending', enqueuedAt: old, seq: 1 },
        { id: 'qm-july', sessionId: SID, message: 'y', status: 'pending', enqueuedAt: older, seq: 2 },
        { id: 'qm-his', sessionId: SID, message: 'z', status: 'parked', enqueuedAt: older, parkedAt: older, parkedReason: STOP_PARKED_REASON, seq: 3 },
      ] as never
    })
    const a = express()
    a.use('/api/delivery', deliveryRouter)
    const res = await request(a).get('/api/delivery/stuck')
    expect(res.status).toBe(200)
    expect(res.body.count).toBe(2)
    expect(res.body.messages.map((m: { id: string }) => m.id)).toEqual(['qm-july', 'qm-august'])
    expect(res.body.spared.map((m: { id: string; spared: string }) => [m.id, m.spared])).toEqual([['qm-his', expect.stringContaining('Stop')]])
    expect(res.body.count).toBe((await stuckMessages()).length)
  })
})
