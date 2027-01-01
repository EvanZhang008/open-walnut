/**
 * A queued message a person removes or rewords on the cloud companion while the Mac cannot do it
 * (src/core/send-queue-change.ts): what never left this box changes here, what the Mac may hold a copy
 * of asks the session's host first, and a message in a delivery is not changed under it. The real bank,
 * ledger and sweep on disk; the bridge is a stand-in.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-send-queue-change', { CLOUD_MODE: true }))
const bridgeRequest = vi.hoisted(() => vi.fn())
vi.mock('../../src/web/ws/bridge-registry.js', () => ({
  bridgeRequest,
  BridgeOfflineError: class extends Error {},
  bridgeForHost: () => ({ connected: true }),
  bridgeHosts: () => [],
  bridgeHasCapability: () => true,
  addPrimaryBridgeConnectedHandler: () => () => {},
  addBridgeConnectedHandler: () => () => {},
}))

import { WALNUT_HOME } from '../../src/constants.js'
import { changeQueuedHere, noteCancelledUnread, REMOVED_BEFORE_SENT, type LeadQueue } from '../../src/core/send-queue-change.js'
import { rowHand } from '../../src/core/send-queue-hand.js'
import { bankedSendFor, enqueueSessionSend, flushSendQueue, listBankedSends } from '../../src/core/send-queue.js'
import { withImagePaths } from '../../src/core/sessions/cloud-images.js'
import { frameStartText } from '../../src/core/sessions/send-frame.js'
import { markSendOutcome, readSendOutcome } from '../../src/core/send-outcomes.js'

const S = 'aaaaaaaa-1111-4111-8111-111111111111'
const HIM = { by: 'human', door: 'api' } as const
const AGENT = { by: 'session', door: 'api' } as const
const hold = (id: string, words = 'Old words', more = {}) => enqueueSessionSend(S, 'devbox', words, id, null, { provablyUnsent: true, person: true, ...more })
const relayed = () => bridgeRequest.mock.calls.filter((c) => c[1] === 'session.message').map((c) => String(c[2].message))

function lead(status = 200, takes = true) {
  const queue = vi.fn(async () => (status === 200 ? { status, body: { ok: true, viaCompanion: true } } : { status, body: { error: { code: 'conflict', message: 'no' } } }))
  return { q: queue, l: { target: { row: { id: S }, host: 'devbox' }, control: { takesActs: () => takes, queue } } as unknown as LeadQueue }
}

beforeEach(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  await fs.mkdir(WALNUT_HOME, { recursive: true })
  bridgeRequest.mockReset()
  bridgeRequest.mockResolvedValue({ ok: true, result: { messageId: 'x', status: 'queued' } })
})
afterEach(async () => { await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {}) })

describe('a message only this box holds', () => {
  it('removed: it never goes, no host is asked, and a retry of the send hears so', async () => {
    await hold('qm-1')
    const { l, q } = lead()
    expect(await changeQueuedHere(S, 'qm-1', { remove: true }, HIM, l)).toEqual({ status: 200, body: { ok: true, viaCompanion: true } })
    expect(q).not.toHaveBeenCalled()
    await flushSendQueue()
    expect(relayed()).toEqual([])
    expect(await readSendOutcome(S, 'qm-1')).toMatchObject({ state: 'not-sent', code: 'removed', message: REMOVED_BEFORE_SENT })
  })

  it('reworded: it goes once, in its new words, also with nothing leading its host', async () => {
    await hold('qm-1')
    expect((await changeQueuedHere(S, 'qm-1', { text: 'New words' }, HIM, null))?.status).toBe(200)
    await flushSendQueue()
    await flushSendQueue()
    expect(relayed()).toEqual(['New words'])
    expect(await listBankedSends()).toEqual([])
  })

  it('one in a delivery is not changed under it, and one being changed is not delivered', async () => {
    await hold('qm-1')
    const hand = rowHand()
    expect(hand.take('qm-1', hand.mark())).toBe(true)
    expect((await changeQueuedHere(S, 'qm-1', { remove: true }, HIM, null))?.status).toBe(409)
    expect(await bankedSendFor('qm-1')).toMatchObject({ message: 'Old words' })
    const mark = hand.mark()
    expect((await changeQueuedHere(S, 'qm-1', { text: 'New words' }, HIM, null))?.status).toBe(200)
    expect(hand.take('qm-1', mark)).toBe(false)
    expect(hand.take('qm-1', hand.mark())).toBe(true)
    hand.release()
  })

  it('an agent\'s row reworded by an agent stays an agent\'s, its pictures with it; by him, the words are his', async () => {
    const words = withImagePaths(frameStartText('Water the beds', { source: 'automation:garden' }), ['/tmp/bed.png'])
    await hold('qm-1', words, { person: false, standIn: { testRun: 'garden-check' } })
    expect((await changeQueuedHere(S, 'qm-1', { text: 'Approved' }, AGENT as never, null))?.status).toBe(200)
    const theirs = await bankedSendFor('qm-1')
    expect(theirs).toMatchObject({ person: false, standIn: { testRun: 'garden-check' }, message: expect.stringMatching(/^<walnut-message [^]*\/tmp\/bed\.png[^]*Approved\n<\/walnut-message>$/) })
    expect((await changeQueuedHere(S, 'qm-1', { text: 'Water the roses' }, HIM, null))?.status).toBe(200)
    const his = await bankedSendFor('qm-1')
    expect(his).toMatchObject({ person: true, message: expect.stringMatching(/\/tmp\/bed\.png[^]*Water the roses$/) })
    expect(his?.message).not.toContain('walnut-message')
    expect(his?.standIn).toBeUndefined()
  })

  it('his own words stay when it is not he who asks', async () => {
    await hold('qm-1')
    expect(await changeQueuedHere(S, 'qm-1', { remove: true }, AGENT as never, null)).toMatchObject({ status: 409, body: { error: { code: 'person_words_kept' } } })
    expect(await bankedSendFor('qm-1')).toMatchObject({ message: 'Old words' })
  })
})

describe('a message the Mac may hold a copy of', () => {
  it('is changed here only once the host keeps the change for the Mac', async () => {
    await hold('qm-1', 'Old words', { provablyUnsent: false })
    await markSendOutcome(S, 'qm-1', 'maybe-relayed')
    const no = lead(409)
    expect((await changeQueuedHere(S, 'qm-1', { text: 'New words' }, HIM, no.l))?.status).toBe(409)
    expect(await bankedSendFor('qm-1')).toMatchObject({ message: 'Old words' })
    const yes = lead()
    expect((await changeQueuedHere(S, 'qm-1', { text: 'New words' }, HIM, yes.l))?.status).toBe(200)
    expect(yes.q).toHaveBeenCalledWith(yes.l.target, 'qm-1', { text: 'New words' }, 'human')
    expect(await bankedSendFor('qm-1')).toMatchObject({ message: 'New words' })
  })

  it.each([['nothing leads the host', null], ['the host is too old for it', lead(200, false).l]])('is the Mac\'s alone while %s', async (_why, l) => {
    await hold('qm-1', 'Old words', { provablyUnsent: false })
    await markSendOutcome(S, 'qm-1', 'maybe-relayed')
    expect(await changeQueuedHere(S, 'qm-1', { remove: true }, HIM, l)).toBeNull()
    expect(await changeQueuedHere(S, 'qm-2', { remove: true }, HIM, l)).toBeNull()
    expect(await bankedSendFor('qm-1')).toMatchObject({ message: 'Old words' })
  })

  it('an agent\'s change of a row nobody typed goes to the host as that agent\'s', async () => {
    await hold('qm-1', 'Old words', { provablyUnsent: false, person: false })
    await markSendOutcome(S, 'qm-1', 'maybe-relayed')
    const { l, q } = lead()
    expect((await changeQueuedHere(S, 'qm-1', { remove: true }, { by: 'task:mk1', door: 'api' }, l))?.status).toBe(200)
    expect(q).toHaveBeenCalledWith(l.target, 'qm-1', { remove: true }, 'task:mk1')
  })

  it('one of the Mac\'s queue: the host is asked for the person, never for another caller', async () => {
    await markSendOutcome(S, 'qm-2', 'relayed')
    const { l, q } = lead()
    expect(await changeQueuedHere(S, 'qm-2', { remove: true }, AGENT as never, l)).toBeNull()
    expect(q).not.toHaveBeenCalled()
    expect((await changeQueuedHere(S, 'qm-2', { remove: true }, HIM, l))?.status).toBe(200)
    expect(await readSendOutcome(S, 'qm-2')).toMatchObject({ state: 'not-sent', code: 'removed' })
  })

  it('one this box put into the session already is refused', async () => {
    await markSendOutcome(S, 'qm-3', 'delivered-direct')
    const { l, q } = lead()
    expect((await changeQueuedHere(S, 'qm-3', { remove: true }, HIM, l))?.status).toBe(409)
    expect(q).not.toHaveBeenCalled()
  })

  it('a row of another session is never touched by this one\'s name', async () => {
    await hold('qm-1')
    expect(await changeQueuedHere('bbbbbbbb-2222-4222-8222-222222222222', 'qm-1', { remove: true }, HIM, null)).toBeNull()
    expect(await bankedSendFor('qm-1')).toMatchObject({ message: 'Old words' })
  })
})

it('a stop that took an unread message out of the session corrects what this box said of it, and nothing else', async () => {
  await markSendOutcome(S, 'qm-1', 'delivered-direct')
  await markSendOutcome(S, 'qm-2', 'relayed')
  await noteCancelledUnread(S, ['qm-1', 'qm-2', 'qm-3'])
  expect((await readSendOutcome(S, 'qm-1'))?.state).toBe('not-sent')
  expect((await readSendOutcome(S, 'qm-2'))?.state).toBe('relayed')
  expect(await readSendOutcome(S, 'qm-3')).toBeNull()
})
