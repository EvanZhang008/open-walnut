/**
 * The live card's words go to the box of the message the running turn answers, never to one of his
 * still waiting in the queue behind it (experiment threads_card_stream; src/core/org/turn-queued.ts,
 * web/src/components/org/card-stream-model.ts answeredByLive).
 *
 * 2026-12-06, found by the builder of the per-message fence: with his second question on the same
 * thread queued while the turn answered the first, the words showed in the second's box until the
 * turn ended. Real server, only the CLI faked (tests/helpers/reply-card-flow.ts); the first turn is
 * held mid-reply (its words streamed so far, no result), and the Threads read names which of his
 * messages still wait. For the leader's own CLI and for a session a host runs and judges.
 * Invented bakery data.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-reply-card-live-box'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { bus, EventNames } from '../../src/core/event-bus.js'
import { replyIsCardNow } from '../../src/core/org/reply-is-card-switch.js'
import { cardStreamNow } from '../../src/core/org/card-stream-switch.js'
import { removeProcessed, type QueuedMessage } from '../../src/core/session-message-queue.js'
import { cardOpenLine, cardTagLine } from '../../src/lib/card-tag.js'
import { cliStarts, cliTakes, filedUnder, flow, hostLineStarts, hostTurnEnds, resultEnds, say, setTag, startFlow, stopFlow, streamPieces } from '../helpers/reply-card-flow.js'
import { noteHeldOnHost, noteHostReportsLines, startHostHeldLines } from '../../src/core/org/host-held-lines.js'
import { forgetHostJudged, noteHostJudged } from '../../src/core/sessions/judge-of.js'
import { answeredByLive } from '../../web/src/components/org/card-stream-model.js'
import type { OrgThread } from '../../web/src/api/org-threads.js'

const SID = '5e55104a-0000-4000-8000-0000000b0c51'
const HOST = 'oven-box'
const LOAVES = 'Forty loaves for Saturday, baked in two batches.'
const ROLLS = 'Sixty rolls, in four trays.'

/** The node's Threads as a page reads them (the route the web's live card reads). */
async function listed(id: string): Promise<OrgThread> {
  const res = await fetch(`${flow.base}/api/v1/tasks/${flow.taskId}/threads`)
  expect(res.status).toBe(200)
  return ((await res.json()) as { threads: OrgThread[] }).threads.find((t) => t.id === id)!
}

/** The `queue` notices the pages get (org-threads:changed, kind queue) for the flow's node. */
const notices: number[] = []
let stopHost: () => void = () => {}

beforeAll(async () => {
  await startFlow({ sid: SID, title: 'Bakery helper', project: 'Bakery' })
  await setTag(true, { threads_kept_by_walnut: true, threads_reminder: true, threads_one_matter: true, threads_reply_is_card: true, threads_card_stream: true })
  await vi.waitFor(() => { expect(replyIsCardNow()).toBe(true); expect(cardStreamNow()).toBe(true) }, { timeout: 5000 })
  bus.subscribe('test-live-box', (e) => {
    const d = e.data as { taskId?: string; kind?: string }
    if (d.taskId === flow.taskId && d.kind === 'queue') notices.push(Date.now())
  }, { global: true, interest: [EventNames.ORG_THREADS_CHANGED] })
  stopHost = startHostHeldLines()
  noteHostReportsLines(HOST, true)
}, 40_000)

afterAll(async () => { bus.unsubscribe('test-live-box'); stopHost(); forgetHostJudged(SID); await stopFlow() })

describe('the leader\'s own CLI: two questions on one thread, the first turn held mid-reply', () => {
  it('the read names the second as waiting, so the live words answer the first; then the second\'s turn answers it', async () => {
    await say('How many loaves for Saturday?')
    // Written into the CLI, not taken yet: nothing of his is the one the words answer.
    const first = await cliTakes()
    const id = filedUnder(first[0]!)
    const q1 = (await listed(id)).messages[0]!
    expect((await listed(id)).queued).toEqual({ [SID]: [q1.id] })
    expect(answeredByLive(await listed(id), SID)).toBeNull()

    // The CLI takes it (the runner says the line started, as claude-code-session.ts does) and writes part of its reply.
    const heard = notices.length
    bus.emit(EventNames.SESSION_USER_LINE, { sessionId: SID, taskId: flow.taskId, uuid: `line-${first[0]!.id}`, rowIds: first.map((r) => r.id) }, ['main-ai'], { source: 'session-runner', urgency: 'urgent' })
    cliStarts(first)
    await vi.waitFor(() => { expect(notices.length, 'the pages hear the queue moved').toBeGreaterThan(heard) }, { timeout: 5000, interval: 50 })
    await streamPieces(['Here is the plan.\n\n', `${cardOpenLine(id)}\n`, 'Forty loaves for Saturday, '])

    // His second question on the same card while that turn runs: it waits in the queue.
    await say('And how many rolls?', id)
    const second = await cliTakes()
    let t = await listed(id)
    const q2 = t.messages.find((m) => m.text === 'And how many rolls?')!
    expect(t.queued, 'only the second still waits').toEqual({ [SID]: [q2.id] })
    expect(answeredByLive(t, SID)?.m.id, 'the live words answer the first').toBe(q1.id)
    // Today's rule (no `queued`) picked the second.
    expect(answeredByLive({ messages: t.messages }, SID)?.m.id).toBe(q2.id)

    // The turn ends: the stored answer lands under the first, the second still waits.
    await resultEnds(first, ['Here is the plan.', '', cardOpenLine(id), LOAVES, cardTagLine(id)].join('\n'))
    await vi.waitFor(async () => { expect((await listed(id)).messages.find((m) => m.id === q1.id)?.answer?.text).toBe(LOAVES) }, { timeout: 15_000, interval: 200 })
    t = await listed(id)
    expect(t.messages.find((m) => m.id === q2.id)?.answer).toBeUndefined()
    expect(t.queued).toEqual({ [SID]: [q2.id] })
    // Between the turns nothing of his is the one: the answered first is not, the waiting second is not.
    expect(answeredByLive(t, SID)).toBeNull()

    // The next turn takes the second: it is no longer listed, and its words go to its box.
    bus.emit(EventNames.SESSION_USER_LINE, { sessionId: SID, taskId: flow.taskId, uuid: `line-${second[0]!.id}`, rowIds: second.map((r) => r.id) }, ['main-ai'], { source: 'session-runner', urgency: 'urgent' })
    cliStarts(second)
    t = await listed(id)
    expect(t.queued).toBeUndefined()
    expect(answeredByLive(t, SID)?.m.id).toBe(q2.id)
    await resultEnds(second, [cardOpenLine(id), ROLLS, cardTagLine(id)].join('\n'))
    await vi.waitFor(async () => { expect((await listed(id)).messages.find((m) => m.id === q2.id)?.answer?.text).toBe(ROLLS) }, { timeout: 15_000, interval: 200 })
    expect((await listed(id)).messages.find((m) => m.id === q1.id)?.answer?.text).toBe(LOAVES)
  }, 120_000)
})

describe('a session a host runs and judges: the same two questions', () => {
  /** The leader hands the line to the host: kept in its ledger, then out of its own queue (host-held-lines.ts). */
  async function handToHost(rows: QueuedMessage[]): Promise<void> {
    await noteHeldOnHost(SID, rows)
    await removeProcessed(SID, rows.map((r) => r.id))
  }

  it('the host\'s ledger names the second as waiting while the host\'s CLI answers the first', async () => {
    forgetHostJudged(SID)
    await say('How many baps for the cafe?')
    const first = await cliTakes()
    const id = filedUnder(first[0]!)
    await handToHost(first)
    await say('And how many scones?', id)
    const second = await cliTakes()
    await handToHost(second)
    noteHostJudged(SID, HOST)
    let t = await listed(id)
    const [q1, q2] = [t.messages.find((m) => m.text === 'How many baps for the cafe?')!, t.messages.find((m) => m.text === 'And how many scones?')!]
    // Both held on the host, neither started: none is the one.
    expect(t.queued).toEqual({ [SID]: [q1.id, q2.id] })
    expect(answeredByLive(t, SID)).toBeNull()

    // The host's CLI starts the first line (its channel says so): the pages hear it, and the second alone waits.
    const heard = notices.length
    hostLineStarts(first)
    await vi.waitFor(() => { expect(notices.length).toBeGreaterThan(heard) }, { timeout: 5000, interval: 50 })
    t = await listed(id)
    expect(t.queued).toEqual({ [SID]: [q2.id] })
    expect(answeredByLive(t, SID)?.m.id).toBe(q1.id)

    await hostTurnEnds(first, [cardOpenLine(id), 'Thirty baps for the cafe.', cardTagLine(id)].join('\n'), { next: () => hostLineStarts(second) })
    await vi.waitFor(async () => { expect((await listed(id)).messages.find((m) => m.id === q1.id)?.answer?.text).toBe('Thirty baps for the cafe.') }, { timeout: 15_000, interval: 200 })
    t = await listed(id)
    expect(t.queued).toBeUndefined()
    expect(answeredByLive(t, SID)?.m.id).toBe(q2.id)
  }, 120_000)
})
