/**
 * A phone Follow up through the companion keeps its thread on every path the send takes there
 * (core/org/thread-follow-up-intent.ts): the relay frame names it, a held send keeps it on its bank
 * row, and the sweep's relay of that row names it too. A row an older build wrote has no thread and
 * replays as before; a value that is no thread id is ignored, never refused.
 *
 * A send the host's direct path delivers (no leader behind the host) is journaled for the leader's
 * Threads (core/sessions/sent-without-leader.ts): by the route, by the sweep, and once a delivery a
 * restart left unresolved is found delivered; never a delivery whose answer was lost, and never for
 * a leader that does not drain the kind.
 *
 * Real: the send route, the bank, the sweep, the outcomes ledger. Mocked: the bridge (the host's
 * daemon and the leader behind it), as the other cloud send tests do.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-cloud-follow-up-thread', { CLOUD_MODE: true }))

const bridgeRequestMock = vi.fn()
/** What the host's daemon said in its bridge hello (bridge-registry.ts bridgeHasCapability). */
const bridgeCaps = vi.hoisted(() => ({ has: new Set(['send-dedupe-v1', 'thread-box-v1']) }))
class BridgeOfflineError extends Error {
  constructor(hostAlias: string) { super(`No live bridge for host: ${hostAlias}`) }
}
vi.mock('../../../src/web/ws/bridge-registry.js', () => ({
  bridgeRequest: bridgeRequestMock,
  BridgeOfflineError,
  bridgeForHost: () => ({ connected: true }),
  bridgeHasCapability: (_host: string, cap: string) => bridgeCaps.has.has(cap),
  bridgeHosts: () => [],
  bridgeAttachSession: async () => {},
  bridgeDetachSession: () => {},
  attachBridge: () => {},
  closeAllBridges: () => {},
  setMobileEventHandler: () => {},
}))

const SID = 'fu-thread-sid-a'
/** The sweep's question about a direct delivery a restart left unresolved (send-direct-gate.ts). */
const gate = vi.hoisted(() => ({ fate: null as null | 'delivered' | 'unknown' }))
vi.mock('../../../src/core/send-direct-gate.js', async (orig) => {
  const mod = await orig<typeof import('../../../src/core/send-direct-gate.js')>()
  return { ...mod, resolveDirectIntent: async (...a: Parameters<typeof mod.resolveDirectIntent>) => gate.fate ?? mod.resolveDirectIntent(...a) }
})
vi.mock('../../../src/core/session-projection.js', async (importOriginal) => {
  const mod = await importOriginal<typeof import('../../../src/core/session-projection.js')>()
  return {
    ...mod,
    readSessionProjection: async () => ({
      version: 1 as const, exportedAt: new Date().toISOString(),
      sessions: [{
        id: SID, host: 'devbox', host_label: 'Garden box', process_status: 'running',
        started_at: new Date().toISOString(), last_active_at: new Date().toISOString(),
        message_count: 1, cwd: '/home/user/garden', model: 'opus',
      }],
    }),
  }
})

import express from 'express'
import request from 'supertest'
import { sessionStreamV1Router } from '../../../src/web/routes/session-stream-v1.js'
import { SEND_QUEUE_DIR, WALNUT_HOME } from '../../../src/constants.js'
import { enqueueSessionSend, flushSendQueue, listBankedSends, readSendOutcome } from '../../../src/core/send-queue.js'
import { markDirectIntent } from '../../../src/core/send-outcomes.js'
import { _resetCompanionJournalForTesting, companionJournalDir, companionJournalRecords, drainCompanionJournal, journalSessionMeta } from '../../../src/core/companion-journal.js'
import { APPLIED_V2_KINDS } from '../../../src/core/offline-merge/apply-v2.js'
import { SESSION_SEND_DIRECT_MAX, _setSentWithoutLeaderMaxForTesting } from '../../../src/core/sessions/sent-without-leader.js'

const THREAD = 'th-0a1b2c3d4e5f'

function createApp() {
  const app = express()
  app.use(express.json({ limit: '1mb' }))
  app.use('/api/v1', sessionStreamV1Router)
  return app
}
const post = (body: Record<string, unknown>) => request(createApp()).post(`/api/v1/sessions/${SID}/messages`).send(body)

/** Every session.message frame the companion sent, in order. */
const frames = (): Array<Record<string, unknown>> =>
  bridgeRequestMock.mock.calls.filter((c) => c[1] === 'session.message').map((c) => c[2] as Record<string, unknown>)

/** The leader behind the host takes every relay. */
function leaderTakes(): void {
  bridgeRequestMock.mockImplementation(async (_h: string, cmd: string, p: Record<string, unknown> = {}) => {
    if (cmd === 'session.message') return { ok: true, result: { messageId: p.messageId } }
    if (cmd === 'ping') return { ok: true }
    throw new Error('unexpected command: ' + cmd)
  })
}

const NO_PRIMARY = 'session.message: no primary server connected (the last one went quiet 40s ago)'

/** The host on the bridge, no leader behind it, a live CLI that takes FIFO writes. */
function hostWithoutLeader(over: Partial<Record<string, (p: Record<string, unknown>) => unknown>> = {}): void {
  bridgeRequestMock.mockImplementation(async (_host: string, cmd: string, params: Record<string, unknown> = {}) => {
    if (over[cmd]) return over[cmd]!(params)
    switch (cmd) {
      case 'session.message': return { ok: false, error: NO_PRIMARY }
      case 'status': return { exists: true, alive: true }
      case 'send': return { ok: true }
      case 'appendUserMarker': return { ok: true }
      default: throw new Error('unexpected command: ' + cmd)
    }
  })
}
const directSends = () => bridgeRequestMock.mock.calls.filter((c) => c[1] === 'send').map((c) => String(c[2].message))
const journaled = () => companionJournalRecords().filter((r) => r.kind === 'session-send-direct')

/** The leader's last drain named these kinds (companion-journal.ts drains.json); null: it never drained. */
async function leaderDrains(kinds: readonly string[] | null): Promise<void> {
  _resetCompanionJournalForTesting()
  if (!kinds) return
  await fs.mkdir(companionJournalDir(), { recursive: true })
  await fs.writeFile(path.join(companionJournalDir(), 'drains.json'), JSON.stringify({ v: 1, kinds, at: Date.now() }))
}

beforeEach(async () => {
  _resetCompanionJournalForTesting()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  await fs.mkdir(WALNUT_HOME, { recursive: true })
  bridgeRequestMock.mockReset()
  bridgeCaps.has = new Set(['send-dedupe-v1', 'thread-box-v1'])
  gate.fate = null
  await leaderDrains(APPLIED_V2_KINDS)
})

afterEach(async () => {
  bridgeRequestMock.mockRejectedValue(new BridgeOfflineError('devbox'))
  await flushSendQueue()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('the relay frame names the thread', () => {
  it('a Follow up relayed at once carries its thread to the leader', async () => {
    leaderTakes()
    const res = await post({ text: 'and water the basil too', messageId: 'qm-mobile-fut000000001', threadId: THREAD })
    expect(res.status).toBe(202)
    expect(frames()).toEqual([expect.objectContaining({ sessionId: SID, messageId: 'qm-mobile-fut000000001', threadId: THREAD })])
    // And the person's mark: only then do his words answer the decision the thread holds (org/follow-up-answer.ts).
    expect(frames()[0]).toMatchObject({ person: true })
  })

  it('a send with no thread, or a value that is no thread id, sends a frame with no thread field', async () => {
    leaderTakes()
    expect((await post({ text: 'plain words', messageId: 'qm-mobile-fut000000002' })).status).toBe(202)
    expect((await post({ text: 'odd thread', messageId: 'qm-mobile-fut000000003', threadId: 'not-a-thread' })).status).toBe(202)
    expect(frames().map((f) => 'threadId' in f)).toEqual([false, false])
  })
})

describe('the recordings a send was dictated in', () => {
  it('ride the frame at once, and from the bank when the leader was away', async () => {
    leaderTakes()
    expect((await post({ text: 'rake the bed', messageId: 'qm-mobile-dict00000001', dictationIds: ['take-1'] })).status).toBe(202)
    expect(frames()[0]).toMatchObject({ dictationIds: ['take-1'] })
    bridgeRequestMock.mockRejectedValue(new BridgeOfflineError('devbox'))
    expect((await post({ text: 'rake it again', messageId: 'qm-mobile-dict00000002', dictationIds: ['take-2'] })).body.queued).toBe(true)
    leaderTakes()
    bridgeRequestMock.mockClear()
    await flushSendQueue()
    expect(frames()).toEqual([expect.objectContaining({ messageId: 'qm-mobile-dict00000002', dictationIds: ['take-2'] })])
  })
})

describe('a held Follow up keeps its thread until the sweep relays it', () => {
  it('the leader away: banked with its thread, and the sweep\'s relay names it', async () => {
    bridgeRequestMock.mockRejectedValue(new BridgeOfflineError('devbox'))
    const held = await post({ text: 'move the tomatoes', messageId: 'qm-mobile-fut000000010', threadId: THREAD })
    expect(held.status).toBe(202)
    expect(held.body.queued).toBe(true)
    const [row] = await listBankedSends()
    expect(row).toMatchObject({ messageId: 'qm-mobile-fut000000010', threadId: THREAD })
    leaderTakes()
    bridgeRequestMock.mockClear()
    await flushSendQueue()
    expect(frames()).toEqual([expect.objectContaining({ messageId: 'qm-mobile-fut000000010', threadId: THREAD, person: true })])
    // It waited, so it says when he sent it: a close he made since stands (core/phase.ts sentAt).
    expect(frames()[0].sentAt).toBe((row as { acceptedAt?: number }).acceptedAt)
    expect(frames()[0].sentAt).toEqual(expect.any(Number))
    expect((await readSendOutcome(SID, 'qm-mobile-fut000000010'))?.state).toBe('relayed')
    expect(await listBankedSends()).toEqual([])
  })

  it('a relay still out at the answer deadline is banked with its thread', async () => {
    let release!: (v: Record<string, unknown>) => void
    bridgeRequestMock.mockImplementation(async (_h: string, cmd: string) => {
      if (cmd === 'session.message') return new Promise((r) => { release = r })
      if (cmd === 'ping') return { ok: true }
      throw new Error('unexpected command: ' + cmd)
    })
    const res = await post({ text: 'slow link', messageId: 'qm-mobile-fut000000011', threadId: THREAD })
    expect(res.status).toBe(202)
    expect((await listBankedSends())[0]).toMatchObject({ threadId: THREAD })
    release({ ok: true, result: {} })
  }, 20_000)

  it('a row an older build wrote (no thread field) replays as before, words only', async () => {
    // The row exactly as the previous release writes it.
    await fs.mkdir(SEND_QUEUE_DIR, { recursive: true })
    const opId = `${String(Date.now()).padStart(15, '0')}-0000`
    await fs.writeFile(path.join(SEND_QUEUE_DIR, `${opId}.json`), JSON.stringify({
      opId, at: new Date().toISOString(), sessionId: SID, host: 'devbox', message: 'old row', messageId: 'qm-mobile-fut000000012', stopFence: null,
    }))
    leaderTakes()
    await flushSendQueue()
    expect(frames()).toHaveLength(1)
    expect(frames()[0]).toMatchObject({ messageId: 'qm-mobile-fut000000012', message: 'old row' })
    expect('threadId' in frames()[0]).toBe(false)
    expect('person' in frames()[0], 'an older row has no mark: it answers no decision').toBe(false)
    expect(await listBankedSends()).toEqual([])
  })
})

/** The text the session gets: his words, then the note of the card they came from (org/card-note.ts). */
const told = (words: string) => expect.stringMatching(new RegExp(`^${words}\\n\\n<system-reminder>\\nWalnut \\(threads\\): a follow-up in thread ${THREAD},`))

describe('a send delivered without the leader is journaled for its Threads', () => {
  it('the route\'s direct delivery: one record with the words, the thread and the send time', async () => {
    hostWithoutLeader()
    const t0 = Date.now()
    const res = await post({ text: 'and the roses too', messageId: 'qm-mobile-fut000000020', threadId: THREAD })
    expect(res.status, JSON.stringify(res.body)).toBe(202)
    expect(directSends()).toEqual([told('and the roses too')])
    const [rec, ...more] = journaled()
    expect(more).toEqual([])
    expect(rec).toMatchObject({ sessionId: SID, messageId: 'qm-mobile-fut000000020', text: 'and the roses too', threadId: THREAD, how: 'direct' })
    expect(rec.madeAt as number).toBeGreaterThanOrEqual(t0)
    // The phone's retry of it is answered from the ledger: no second delivery, no second record.
    expect((await post({ text: 'and the roses too', messageId: 'qm-mobile-fut000000020', threadId: THREAD })).status).toBe(202)
    expect(directSends()).toHaveLength(1)
    expect(journaled()).toHaveLength(1)
  })

  it('a send with no thread is journaled too, for Walnut\'s pick', async () => {
    hostWithoutLeader()
    expect((await post({ text: 'prune the hedge', messageId: 'qm-mobile-fut000000021' })).status).toBe(202)
    const [rec] = journaled()
    expect(rec).toMatchObject({ messageId: 'qm-mobile-fut000000021', text: 'prune the hedge' })
    expect('threadId' in rec).toBe(false)
  })

  it('an agent\'s send is delivered directly as before and never journaled as his, by the route or the sweep', async () => {
    hostWithoutLeader()
    const agent = await request(createApp()).post(`/api/v1/sessions/${SID}/messages`).set('x-walnut-caller-sid', 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa').send({ text: 'an agent wrote this', messageId: 'qm-mobile-fut000000030', threadId: THREAD })
    expect(agent.status, JSON.stringify(agent.body)).toBe(202)
    // In an envelope that names its sender, so the transcript never reads it as his (core/sessions/relayed-asker.ts).
    expect(directSends()).toEqual([expect.stringMatching(/^<walnut-message kind="peer-note" from="Walnut \(caller:aaaaaaaa[^]*>\nan agent wrote this\n<\/walnut-message>$/)])
    // Held first, then the sweep delivers it directly: the row names no person, so no record either.
    bridgeRequestMock.mockReset()
    bridgeRequestMock.mockRejectedValue(new BridgeOfflineError('devbox'))
    expect((await request(createApp()).post(`/api/v1/sessions/${SID}/messages`).set('x-walnut-caller-kind', 'automation').send({ text: 'a script wrote this', messageId: 'qm-mobile-fut000000031' })).status).toBe(202)
    const [row] = await listBankedSends()
    expect(row.person).toBe(false)
    hostWithoutLeader()
    await flushSendQueue()
    expect(directSends()).toEqual([expect.stringMatching(/^<walnut-message kind="peer-note" from="automation: [^]*>\na script wrote this\n<\/walnut-message>$/)])
    expect(journaled()).toEqual([])
    // The person's held send keeps the mark on its row.
    bridgeRequestMock.mockRejectedValue(new BridgeOfflineError('devbox'))
    expect((await post({ text: 'his own words', messageId: 'qm-mobile-fut000000032' })).status).toBe(202)
    expect((await listBankedSends())[0]).toMatchObject({ person: true })
  })

  it('its own bound keeps the newest: past SESSION_SEND_DIRECT_MAX the oldest waiting record goes, never another kind\'s or one being drained', async () => {
    _setSentWithoutLeaderMaxForTesting(2)
    try {
      hostWithoutLeader()
      // A record of another kind waits first: the bound never touches it.
      expect(journalSessionMeta({ sessionId: SID, patch: { title: 'Raised beds' } })).toMatchObject({ ok: true })
      for (const n of [1, 2, 3]) expect((await post({ text: `bed ${n}`, messageId: `qm-mobile-fut00000004${n}` })).status).toBe(202)
      expect(directSends()).toEqual(['bed 1', 'bed 2', 'bed 3'])
      // His latest two are kept, the oldest is dropped.
      expect(journaled().map((r) => r.text)).toEqual(['bed 2', 'bed 3'])
      expect(companionJournalRecords().filter((r) => r.kind === 'session-meta')).toHaveLength(1)
      // A retry of one already saved is still that record, and drops nothing.
      expect((await post({ text: 'bed 3', messageId: 'qm-mobile-fut000000043' })).status).toBe(202)
      expect(journaled().map((r) => r.text)).toEqual(['bed 2', 'bed 3'])
      // Those two are being drained (handed out, not acked): new sends never drop them.
      expect((await drainCompanionJournal([...APPLIED_V2_KINDS])).records.filter((r) => r.kind === 'session-send-direct')).toHaveLength(2)
      for (const n of [4, 5, 6]) expect((await post({ text: `bed ${n}`, messageId: `qm-mobile-fut00000004${n}` })).status).toBe(202)
      expect(journaled().map((r) => r.text)).toEqual(['bed 2', 'bed 3', 'bed 5', 'bed 6'])
      expect(companionJournalRecords().filter((r) => r.kind === 'session-meta')).toHaveLength(1)
    } finally {
      _setSentWithoutLeaderMaxForTesting(null)
    }
    expect(SESSION_SEND_DIRECT_MAX).toBe(200)
  })

  it('a direct delivery whose answer was lost is never journaled', async () => {
    hostWithoutLeader({ send: async () => { throw new Error('bridge request timed out: send -> devbox') } })
    const res = await post({ text: 'maybe it went', messageId: 'qm-mobile-fut000000022', threadId: THREAD })
    expect(res.status).toBe(409)
    expect(res.body.error.code).toBe('delivery_unknown')
    expect(journaled()).toEqual([])
  })

  it('the sweep\'s direct delivery of a held row journals it with the row\'s thread', async () => {
    bridgeRequestMock.mockRejectedValue(new BridgeOfflineError('devbox'))
    expect((await post({ text: 'cover the seedlings', messageId: 'qm-mobile-fut000000023', threadId: THREAD })).status).toBe(202)
    expect(journaled()).toEqual([])
    hostWithoutLeader()
    await flushSendQueue()
    expect(directSends()).toEqual([told('cover the seedlings')])
    expect(journaled()).toEqual([expect.objectContaining({ messageId: 'qm-mobile-fut000000023', threadId: THREAD, how: 'direct' })])
  })

  it('a direct delivery a restart left unresolved is journaled once the host says it arrived, not before', async () => {
    await enqueueSessionSend(SID, 'devbox', 'stake the tomatoes', 'qm-mobile-fut000000024', null, { provablyUnsent: true, threadId: THREAD, person: true })
    await markDirectIntent(SID, 'qm-mobile-fut000000024')
    hostWithoutLeader()
    gate.fate = 'unknown'
    await flushSendQueue()
    expect(journaled(), 'its fate is unknown: not filed').toEqual([])
    expect((await readSendOutcome(SID, 'qm-mobile-fut000000024'))?.state).toBe('maybe-direct')

    await enqueueSessionSend(SID, 'devbox', 'water them after', 'qm-mobile-fut000000025', null, { provablyUnsent: true, threadId: THREAD, person: true })
    await markDirectIntent(SID, 'qm-mobile-fut000000025')
    gate.fate = 'delivered'
    await flushSendQueue()
    expect(directSends(), 'never sent again').toEqual([])
    expect(journaled()).toEqual([expect.objectContaining({ messageId: 'qm-mobile-fut000000025', text: 'water them after', threadId: THREAD })])
  })

  it('a leader that does not drain the kind (an older release) gets no record; the delivery is unchanged', async () => {
    await leaderDrains(APPLIED_V2_KINDS.filter((k) => k !== 'session-send-direct'))
    hostWithoutLeader()
    expect((await post({ text: 'for an older leader', messageId: 'qm-mobile-fut000000026', threadId: THREAD })).status).toBe(202)
    expect(directSends()).toEqual([told('for an older leader')])
    expect(journaled()).toEqual([])
    // A leader that never drained at all: the same.
    await leaderDrains(null)
    expect((await post({ text: 'for a new leader', messageId: 'qm-mobile-fut000000027' })).status).toBe(202)
    expect(journaled()).toEqual([])
  })
})

// threads_box_input (review of 6f9f32b109, S1b): a Follow up typed in one box of a card carries that
// box (threadRe, threadReAt: core/org/box-ref.ts) on every way to the leader, so the leader files it
// with its box and it never reads more than that box.
describe('the box of the card it was typed in rides with the thread', () => {
  const BOX = { threadRe: 'tm-0a1b2c3d4e5f', threadReAt: '2026-12-07T09:01:00.000Z' }
  it('relayed at once: the frame names the box', async () => {
    leaderTakes()
    expect((await post({ text: 'how deep?', messageId: 'qm-mobile-fub000000001', threadId: THREAD, ...BOX })).status).toBe(202)
    expect(frames()).toEqual([expect.objectContaining({ threadId: THREAD, ...BOX })])
  })
  it('a Reply from one card names its replies on the frozen route too (threadReplies, and threadReply for the one he pressed Reply on)', async () => {
    leaderTakes()
    expect((await post({ text: 'how deep?', messageId: 'qm-mobile-fub000000004', threadId: THREAD, ...BOX, threadReplies: 'A1,A2', threadReply: 'rp-0a1b2c3d4e5f' })).status).toBe(202)
    expect(frames()).toEqual([expect.objectContaining({ threadId: THREAD, ...BOX, threadReplies: 'A1,A2', threadReply: 'rp-0a1b2c3d4e5f' })])
  })
  it('no thread, no box: a box alone is never carried; a box that is no box id is dropped', async () => {
    leaderTakes()
    await post({ text: 'plain', messageId: 'qm-mobile-fub000000002', ...BOX })
    await post({ text: 'odd box', messageId: 'qm-mobile-fub000000003', threadId: THREAD, threadRe: 'th-0a1b2c3d4e5f' })
    expect(frames().map((f) => 'threadRe' in f)).toEqual([false, false])
  })
  it('held: banked with its box, and the sweep\'s relay names it', async () => {
    bridgeRequestMock.mockRejectedValue(new BridgeOfflineError('devbox'))
    expect((await post({ text: 'how deep?', messageId: 'qm-mobile-fub000000010', threadId: THREAD, ...BOX })).status).toBe(202)
    expect((await listBankedSends())[0]).toMatchObject({ threadId: THREAD, ...BOX })
    leaderTakes()
    bridgeRequestMock.mockClear()
    await flushSendQueue()
    expect(frames()).toEqual([expect.objectContaining({ threadId: THREAD, ...BOX })])
  })
  // An older daemon on the way would drop the box, and the leader would read the whole card: it is never handed one.
  it('a host whose daemon does not say thread-box-v1: the box send is refused as not sent, no frame goes; a send naming no box still goes', async () => {
    leaderTakes()
    bridgeCaps.has.delete('thread-box-v1')
    const res = await post({ text: 'how deep?', messageId: 'qm-mobile-fub000000030', threadId: THREAD, ...BOX })
    expect(res.status).toBe(409)
    expect(JSON.stringify(res.body)).toContain('host_updating')
    expect(JSON.stringify(res.body)).toContain('Not sent')
    expect(frames()).toEqual([])
    expect(await listBankedSends()).toEqual([])
    expect((await post({ text: 'and the basil?', messageId: 'qm-mobile-fub000000031', threadId: THREAD })).status).toBe(202)
    expect(frames()).toEqual([expect.objectContaining({ threadId: THREAD })])
    expect('threadRe' in frames()[0]!).toBe(false)
  })
  it('held, then its host is back on a daemon that does not say thread-box-v1: the sweep settles it as not sent, never relays it', async () => {
    bridgeRequestMock.mockRejectedValue(new BridgeOfflineError('devbox'))
    expect((await post({ text: 'how deep?', messageId: 'qm-mobile-fub000000040', threadId: THREAD, ...BOX })).status).toBe(202)
    // The route wakes a sweep of its own once it answered: that one ends while the host is still away.
    await flushSendQueue()
    leaderTakes()
    bridgeRequestMock.mockClear()
    bridgeCaps.has.delete('thread-box-v1')
    await flushSendQueue()
    expect(frames()).toEqual([])
    expect(await listBankedSends()).toEqual([])
    const outcome = await readSendOutcome(SID, 'qm-mobile-fub000000040')
    expect(['not-sent', 'unknown']).toContain(outcome?.state)
  })
  it('delivered directly: the record for the leader names the box', async () => {
    hostWithoutLeader()
    expect((await post({ text: 'how deep?', messageId: 'qm-mobile-fub000000020', threadId: THREAD, ...BOX })).status).toBe(202)
    expect(journaled()[0]).toMatchObject({ threadId: THREAD, ...BOX, how: 'direct' })
  })
})

// core/sessions/hold-box.ts: his words in the box of a thing a close left him name that thing (`threadAsk`) and no thread. The id
// rides every way to the leader, which ends that thing alone; dropped on one of them, the thing he answered waits for him still.
describe('the box of a thing a close left him, which names no thread', () => {
  const HOLD = { threadAsk: 'hold-0a1b2c3d4e5f', threadPick: 'Ordered' }
  const only = (x: Record<string, unknown>) => ({ threadAsk: x.threadAsk, threadPick: x.threadPick, thread: 'threadId' in x, person: x.person })
  const NAMED = { ...HOLD, thread: false, person: true }
  it('relayed at once: the frame names it', async () => {
    leaderTakes()
    expect((await post({ text: 'Ordered', messageId: 'qm-mobile-fuh000000001', ...HOLD })).status).toBe(202)
    expect(frames().map(only)).toEqual([NAMED])
  })
  it('held: banked with it, and the sweep\'s relay names it', async () => {
    bridgeRequestMock.mockRejectedValue(new BridgeOfflineError('devbox'))
    expect((await post({ text: 'Ordered', messageId: 'qm-mobile-fuh000000002', ...HOLD })).body.queued).toBe(true)
    expect((await listBankedSends()).map((r) => only(r as never))).toEqual([NAMED])
    leaderTakes()
    bridgeRequestMock.mockClear()
    await flushSendQueue()
    expect(frames().map(only)).toEqual([NAMED])
  })
  it('delivered directly, by the route and by the sweep: the record for the leader names it, and the session gets his words alone', async () => {
    hostWithoutLeader()
    expect((await post({ text: 'Ordered', messageId: 'qm-mobile-fuh000000003', ...HOLD })).status).toBe(202)
    bridgeRequestMock.mockReset()
    bridgeRequestMock.mockRejectedValue(new BridgeOfflineError('devbox'))
    expect((await post({ text: 'Oiled', messageId: 'qm-mobile-fuh000000004', ...HOLD })).body.queued).toBe(true)
    hostWithoutLeader()
    await flushSendQueue()
    expect(directSends()).toEqual(['Oiled'])
    expect(journaled().map((r) => [r.text, only(r)])).toEqual([['Ordered', NAMED], ['Oiled', NAMED]])
  })
  it('an agent\'s send names nothing of his', async () => {
    leaderTakes()
    await request(createApp()).post(`/api/v1/sessions/${SID}/messages`).set('x-walnut-caller-sid', 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa').send({ text: 'Ordered', messageId: 'qm-mobile-fuh000000005', ...HOLD })
    expect(frames().map((x) => 'threadAsk' in x)).toEqual([false])
  })
})
