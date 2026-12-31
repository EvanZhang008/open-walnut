/**
 * A phone send of a session its host judges, the Mac away (POST /api/v1/sessions/:id/messages on the
 * companion; cloud-session-send.ts sendThroughHost). Review round 1 of land 5b, M1 and M2:
 *
 *   - the host path runs after the stop gate and the send ledger: a stop the Mac has not confirmed
 *     holds it, and a retry of a message a direct delivery may have run is never sent again
 *   - its outcome goes in the ledger: a retry after it, by either path, is answered, never sent twice
 *   - never the daemon's direct send: a link that is down gets a refusal the phone shows
 *   - pictures go with the words to the host (land 8): the route hands them to sendViaHost, which
 *     saves them on the host first (companion-host-ops.ts); before, they were refused 409 images_need_mac
 *   - a send the host took is journaled for the Mac's Threads (the host files nothing:
 *     core/sessions/sent-without-leader.ts), with the Follow up's thread; a refusal is not
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-cloud-send-host', { CLOUD_MODE: true }))

const bridgeRequestMock = vi.fn()
class BridgeOfflineError extends Error {}
vi.mock('../../../src/web/ws/bridge-registry.js', () => ({
  bridgeRequest: bridgeRequestMock, BridgeOfflineError, bridgeForHost: () => ({ connected: false }), bridgeHosts: () => [],
  bridgeAttachSession: async () => {}, bridgeDetachSession: () => {}, attachBridge: () => {}, closeAllBridges: () => {}, setMobileEventHandler: () => {},
}))

const SID = 'host-judged-sid-1'
const k = vi.hoisted(() => ({
  stopRequest: undefined as { id: string; state: string } | undefined,
  route: { kind: 'none' } as Record<string, unknown>,
  sends: [] as Array<{ text: string; messageId: string; images?: unknown[] }>,
  cards: [] as unknown[],
  answer: { status: 202 } as { status: number; maybeTaken?: true },
  /** A send whose words hold here until released (a picture send still moving its pictures). */
  gate: null as Promise<void> | null,
  /** Message ids that reached sendViaHost, in order (before any gate). */
  entered: [] as string[],
}))
vi.mock('../../../src/core/session-projection.js', async (orig) => ({
  ...(await orig<object>()),
  readSessionProjection: async () => ({
    version: 1 as const, exportedAt: new Date().toISOString(),
    sessions: [{ id: SID, host: 'devbox', process_status: 'idle', started_at: '', last_active_at: '', message_count: 1, cwd: '/w', model: 'opus', stopRequest: k.stopRequest }],
  }),
}))
vi.mock('../../../src/core/session-channel/companion-host-ops.js', async (orig) => ({
  ...(await orig<object>()),
  hostRoute: async () => k.route,
  hostForSend: async () => (k.route.kind === 'operated' ? k.route.t : null),
  // The same answer for a caller that asks only whether the host operates it.
  hostOperated: async () => (k.route.kind === 'operated' ? k.route.t : null),
  sendViaHost: async (_t: unknown, o: { text: string; messageId: string; images?: unknown[]; card?: unknown }) => {
    k.cards.push(o.card)
    k.entered.push(o.messageId)
    if (o.images?.length && k.gate) await k.gate
    k.sends.push({ text: o.text, messageId: o.messageId, ...(o.images ? { images: o.images } : {}) })
    return k.answer.status === 202 ? { status: 202, body: { messageId: o.messageId, viaHost: true } }
      : { status: k.answer.status, body: { error: { code: 'bridge_offline', message: 'no answer' } }, ...(k.answer.maybeTaken ? { maybeTaken: true } : {}) }
  },
}))

import express from 'express'
import request from 'supertest'
import { sessionStreamV1Router } from '../../../src/web/routes/session-stream-v1.js'
import { markSendOutcome, readSendOutcome } from '../../../src/core/send-outcomes.js'
import { WALNUT_HOME } from '../../../src/constants.js'
import path from 'node:path'
import { _resetCompanionJournalForTesting, companionJournalDir, companionJournalRecords } from '../../../src/core/companion-journal.js'
import { APPLIED_V2_KINDS } from '../../../src/core/offline-merge/apply-v2.js'

const operated = { kind: 'operated', t: { alias: 'devbox', row: { claudeSessionId: SID, taskId: 't1', judge: 'host', host: 'devbox' }, live: null } }
const app = () => { const a = express(); a.use(express.json({ limit: '10mb' })); a.use('/api/v1', sessionStreamV1Router); return a }
const send = (body: Record<string, unknown>) => request(app()).post(`/api/v1/sessions/${SID}/messages`).send(body)
const directCalls = () => bridgeRequestMock.mock.calls.map((c) => c[1] as string).filter((cmd) => cmd !== 'ping')

beforeEach(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
  await fs.mkdir(WALNUT_HOME, { recursive: true })
  bridgeRequestMock.mockReset()
  bridgeRequestMock.mockResolvedValue({ ok: false, error: 'no primary server connected' })
  k.stopRequest = undefined
  k.route = operated
  k.sends.length = 0
  k.cards.length = 0
  k.answer = { status: 202 }
  k.gate = null
  k.entered.length = 0
})

describe('a send through the host keeps the gates of every other path (M1)', () => {
  it('a stop the Mac has not confirmed holds it: 409, nothing sent', async () => {
    k.stopRequest = { id: 'stop-1', state: 'pending' }
    const r = await send({ text: 'after the stop', messageId: 'qm-mobile-a1' })
    expect(r.status, JSON.stringify(r.body)).toBe(409)
    expect(r.body.error.code).toBe('stop_pending')
    expect(k.sends).toEqual([])
  })

  it('a retry of a message a direct delivery may have run is never sent again', async () => {
    await markSendOutcome(SID, 'qm-mobile-a2', 'maybe-direct')
    const r = await send({ text: 'hello', messageId: 'qm-mobile-a2' })
    expect(r.status).toBe(409)
    expect(r.body.error.code).toBe('delivery_unknown')
    expect(k.sends).toEqual([])
  })

  it('records its outcome: a retry by the old path once the Mac is back is answered, not sent twice', async () => {
    expect((await send({ text: 'hello', messageId: 'qm-mobile-a3' })).status).toBe(202)
    expect(k.sends).toHaveLength(1)
    expect((await readSendOutcome(SID, 'qm-mobile-a3'))?.state).toBe('relayed')
    k.route = { kind: 'none' }
    const again = await send({ text: 'hello', messageId: 'qm-mobile-a3' })
    expect(again.status).toBe(202)
    expect(directCalls()).toEqual([])
    expect(k.sends).toHaveLength(1)
  })

  it('an answer that never came is maybe-relayed: never the direct path afterwards', async () => {
    k.answer = { status: 503, maybeTaken: true }
    expect((await send({ text: 'hello', messageId: 'qm-mobile-a4' })).status).toBe(503)
    expect((await readSendOutcome(SID, 'qm-mobile-a4'))?.state).toBe('maybe-relayed')
  })
})

describe('never the daemon\'s direct send (M2)', () => {
  it('pictures go with the words through the host, never the direct path (land 8)', async () => {
    const png = { data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', mediaType: 'image/png' }
    const r = await send({ text: 'look', messageId: 'qm-mobile-b1', images: [png, png] })
    expect(r.status, JSON.stringify(r.body)).toBe(202)
    expect(r.body).toMatchObject({ messageId: 'qm-mobile-b1', viaHost: true })
    expect(k.sends).toEqual([{ text: 'look', messageId: 'qm-mobile-b1', images: [png, png] }])
    expect((await readSendOutcome(SID, 'qm-mobile-b1'))?.state).toBe('relayed')
    expect(directCalls()).toEqual([])
  })

  it('pictures alone from a script say whose they are: a bare picture line reads as the person\'s', async () => {
    const png = { data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', mediaType: 'image/png' }
    expect((await send({ text: ' ', messageId: 'qm-mobile-b3', images: [png] }).set('x-walnut-caller-kind', 'automation')).status).toBe(202)
    expect((await send({ messageId: 'qm-mobile-b4', images: [png] })).status).toBe(202)
    expect(k.sends.map((s) => s.text)).toEqual([expect.stringMatching(/^<walnut-message kind="peer-note" from="automation: [^]*See the attached pictures\.\n<\/walnut-message>$/), ''])
    expect(k.cards).toEqual([expect.objectContaining({ person: false }), expect.objectContaining({ person: true })])
  })

  it('a later send never overtakes a picture send still moving its pictures: held behind it, then sent (review round 1 of land 8, S1)', async () => {
    const png = { data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', mediaType: 'image/png' }
    let release!: () => void
    k.gate = new Promise((r) => { release = r })
    const a = send({ text: 'what is wrong in these?', messageId: 'qm-mobile-o1', images: [png, png, png] }).then((r) => r)
    await vi.waitFor(() => expect(k.entered).toEqual(['qm-mobile-o1']))
    // B waits for A to its own deadline, then is held behind it: never queued on the host first.
    const b = await send({ text: 'also check the log', messageId: 'qm-mobile-o2' })
    expect(b.status, JSON.stringify(b.body)).toBe(202)
    expect(b.body).toMatchObject({ messageId: 'qm-mobile-o2', queued: true })
    expect(k.sends).toEqual([])
    release()
    expect((await a).status).toBe(202)
    // Once A is in, B follows by itself.
    await vi.waitFor(() => expect(k.sends.map((x) => x.messageId)).toEqual(['qm-mobile-o1', 'qm-mobile-o2']), { timeout: 10_000 })
    await vi.waitFor(async () => expect((await readSendOutcome(SID, 'qm-mobile-o2'))?.state).toBe('relayed'))
  }, 30_000)

  it('the host\'s link down: a 503 bridge_offline, no relay and no direct send', async () => {
    k.route = { kind: 'refuse', status: 503, code: 'bridge_offline', message: 'devbox can\'t be reached right now' }
    const r = await send({ text: 'hello', messageId: 'qm-mobile-b2' })
    expect(r.status).toBe(503)
    expect(r.body.error.code).toBe('bridge_offline')
    expect(directCalls()).toEqual([])
  })
})

describe('a send the host took is filed in the Mac\'s Threads when it drains', () => {
  const journaled = () => companionJournalRecords().filter((r) => r.kind === 'session-send-direct')
  beforeEach(async () => {
    _resetCompanionJournalForTesting()
    await fs.mkdir(companionJournalDir(), { recursive: true })
    await fs.writeFile(path.join(companionJournalDir(), 'drains.json'), JSON.stringify({ v: 1, kinds: APPLIED_V2_KINDS, at: Date.now() }))
  })

  it('taken (202): one record with its words and its thread', async () => {
    const r = await send({ text: 'and the basil', messageId: 'qm-mobile-j1', threadId: 'th-0a1b2c3d4e5f' })
    expect(r.status).toBe(202)
    expect(journaled()).toEqual([expect.objectContaining({ sessionId: SID, messageId: 'qm-mobile-j1', text: 'and the basil', threadId: 'th-0a1b2c3d4e5f', how: 'host' })])
  })

  it('a press on a card: the host is handed the card and the button with his words, and the record keeps the words alone', async () => {
    const press = { threadId: 'th-0a1b2c3d4e5f', threadAsk: 'ask-1', threadPick: 'Yes, plant it' }
    expect((await send({ text: 'Yes, plant it', messageId: 'qm-mobile-j7', ...press })).status).toBe(202)
    expect(k.cards).toEqual([{ person: true, ...press }])
    expect(journaled()).toEqual([expect.objectContaining({ messageId: 'qm-mobile-j7', text: 'Yes, plant it', ...press })])
  })

  it('from the box of a thing a close left him, which names no thread: the record names that thing', async () => {
    const box = { threadAsk: 'hold-0a1b2c3d4e5f' }
    expect((await send({ text: 'Ordered', messageId: 'qm-mobile-j8', ...box })).status).toBe(202)
    expect(journaled()).toEqual([expect.objectContaining({ messageId: 'qm-mobile-j8', text: 'Ordered', ...box })])
    expect('threadId' in journaled()[0]!).toBe(false)
  })

  it('taken (202) with pictures: the record counts them, which its words do not name (the host saved them)', async () => {
    const png = { data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', mediaType: 'image/png' }
    const r = await send({ text: 'this one', messageId: 'qm-mobile-j6', threadId: 'th-0a1b2c3d4e5f', images: [png, png] })
    expect(r.status).toBe(202)
    expect(journaled()).toEqual([expect.objectContaining({ messageId: 'qm-mobile-j6', text: 'this one', how: 'host', pictures: 2 })])
  })

  it('taken (202) from an agent session or a script: delivered, no record (only the person\'s words are his)', async () => {
    const agent = await request(app()).post(`/api/v1/sessions/${SID}/messages`).set('x-walnut-caller-sid', 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa').send({ text: 'an agent wrote this', messageId: 'qm-mobile-j4', threadId: 'th-0a1b2c3d4e5f' })
    expect(agent.status).toBe(202)
    const script = await request(app()).post(`/api/v1/sessions/${SID}/messages`).set('x-walnut-caller-kind', 'automation').send({ text: 'a script wrote this', messageId: 'qm-mobile-j5' })
    expect(script.status).toBe(202)
    expect(journaled()).toEqual([])
  })

  it('refused, or its answer lost: no record', async () => {
    k.answer = { status: 503, maybeTaken: true }
    expect((await send({ text: 'maybe taken', messageId: 'qm-mobile-j2', threadId: 'th-0a1b2c3d4e5f' })).status).toBe(503)
    k.answer = { status: 409 }
    expect((await send({ text: 'refused', messageId: 'qm-mobile-j3' })).status).toBe(409)
    expect(journaled()).toEqual([])
  })
})
