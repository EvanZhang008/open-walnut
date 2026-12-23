/**
 * The live card's words go to the box of the message the running turn answers, never to one of his
 * still waiting in the queue behind it (experiment threads_card_stream; src/core/org/turn-queued.ts,
 * web/src/components/org/card-live-thread.ts liveAnswers, the store's turnMessages).
 *
 * 2026-12-06, found by the builder of the per-message fence: with his second question on the same
 * thread queued while the turn answered the first, the words showed in the second's box until the
 * turn ended. Real server, only the CLI faked (tests/helpers/reply-card-flow.ts); the first turn is
 * held mid-reply (its words streamed so far, no result), and the Threads read names which of his
 * messages still wait. For the leader's own CLI and for a session a host runs and judges.
 *
 * Review 1206 livebox r1: the pages hear a change of that list on its own event (org-threads:queued,
 * the node's whole list), only when the list changed, never as a thread change (M1); a row a restart
 * put back in line is not listed, so the words keep the older rule (F2); a queued question he deletes
 * mid-turn stays listed, so the words stay in the box being answered (F1).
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
import { deleteMessage, enqueueMessage, getQueue, loadQueue, markProcessing, removeProcessed, type QueuedMessage } from '../../src/core/session-message-queue.js'
import { takeAnswering, takeLine } from '../../src/providers/line-consumption.js'
import { discardQueued } from '../../src/core/sessions/host-queue-rows.js'
import { cardOpenLine, cardTagLine } from '../../src/lib/card-tag.js'
import { cardOf, cliStarts, cliTakes, filedUnderNow, flow, hostLineStarts, hostTurnEnds, resultEnds, say, setTag, startFlow, stopFlow, streamPieces } from '../helpers/reply-card-flow.js'
import { noteHeldOnHost, noteHostReportsLines, startHostHeldLines } from '../../src/core/org/host-held-lines.js'
import { forgetHostJudged, noteHostJudged } from '../../src/core/sessions/judge-of.js'
import { liveAnswers } from '../../web/src/components/org/card-live-thread.js'
/** His message the live words answer (the newest the store would file them under), or null. */
const answeredByLive = (t: Pick<OrgThread, 'messages' | 'replyAt' | 'queued'>, sid: string) => liveAnswers(t, sid).at(-1) ?? null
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

/** The lists the pages are told for the flow's node (org-threads:queued), in order. */
const notices: Array<Record<string, Record<string, string[]>>> = []
/** Thread changes of the flow's node of the old kind `queue` (M1: there are none). */
let queueKinds = 0
let stopHost: () => void = () => {}
/** The card the first case opened, for his later question on a card. */
let loavesCard = ''

beforeAll(async () => {
  await startFlow({ sid: SID, title: 'Bakery helper', project: 'Bakery' })
  await setTag(true, { threads_kept_by_walnut: true, threads_one_matter: true, threads_reply_is_card: true, threads_card_stream: true })
  await vi.waitFor(() => { expect(replyIsCardNow()).toBe(true); expect(cardStreamNow()).toBe(true) }, { timeout: 5000 })
  bus.subscribe('test-live-box', (e) => {
    const d = e.data as { taskId?: string; kind?: string; queued?: Record<string, Record<string, string[]>> }
    if (d.taskId !== flow.taskId) return
    if (e.name === EventNames.ORG_THREADS_QUEUED) notices.push(d.queued!)
    else if (d.kind === 'queue') queueKinds += 1
  }, { global: true, interest: [EventNames.ORG_THREADS_QUEUED, EventNames.ORG_THREADS_CHANGED] })
  stopHost = startHostHeldLines()
  noteHostReportsLines(HOST, true)
}, 40_000)

afterAll(async () => { bus.unsubscribe('test-live-box'); stopHost(); forgetHostJudged(SID); await stopFlow() })

describe('the leader\'s own CLI: two questions on one thread, the first turn held mid-reply', () => {
  it('the read names the second as waiting, so the live words answer the first; then the second\'s turn answers it', async () => {
    await say('How many loaves for Saturday?')
    // Written into the CLI, not taken yet: his message is chat Walnut holds, and it waits as any message
    // of his still in line does (reply-thread.ts HELD_CHAT), so no turn's words are taken for its answer.
    const first = await cliTakes()
    const id = await filedUnderNow(first[0]!)
    const q1 = (await listed(id)).messages.find((m) => m.text === 'How many loaves for Saturday?')!
    expect((await listed(id)).queued).toEqual({ [SID]: [q1.id] })
    await vi.waitFor(() => { expect(notices.at(-1)).toEqual({ [id]: { [SID]: [q1.id] } }) }, { timeout: 5000, interval: 50 })

    // The CLI takes it (the runner says the line started, as claude-code-session.ts does) and writes part of its reply.
    bus.emit(EventNames.SESSION_USER_LINE, { sessionId: SID, taskId: flow.taskId, uuid: `line-${first[0]!.id}`, rowIds: first.map((r) => r.id) }, ['main-ai'], { source: 'session-runner', urgency: 'urgent' })
    cliStarts(first)
    // It waits no longer: the pages are told so.
    await vi.waitFor(() => { expect(notices.at(-1)).toEqual({}) }, { timeout: 5000, interval: 50 })
    expect((await listed(id)).queued).toBeUndefined()
    // The session read it: it opens his message as a card, the thread that held it.
    expect(await cardOf(first[0]!)).toBe(id)
    await streamPieces(['Here is the plan.\n\n', `${cardOpenLine(id)}\n`, 'Forty loaves for Saturday, '])

    // His second question on the same card while that turn runs: it waits in the queue.
    await say('And how many rolls?', id)
    const second = await cliTakes()
    let t = await listed(id)
    const q2 = t.messages.find((m) => m.text === 'And how many rolls?')!
    expect(t.queued, 'only the second still waits').toEqual({ [SID]: [q2.id] })
    await vi.waitFor(() => { expect(notices.at(-1), 'the pages are told the list as the read gives it').toEqual({ [id]: { [SID]: [q2.id] } }) }, { timeout: 5000, interval: 50 })
    expect(answeredByLive(t, SID)?.id, 'the live words answer the first').toBe(q1.id)
    // Today's rule (no `queued`) picked the second.
    expect(answeredByLive({ messages: t.messages }, SID)?.id).toBe(q2.id)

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
    expect(answeredByLive(t, SID)?.id).toBe(q2.id)
    await resultEnds(second, [cardOpenLine(id), ROLLS, cardTagLine(id)].join('\n'))
    await vi.waitFor(async () => { expect((await listed(id)).messages.find((m) => m.id === q2.id)?.answer?.text).toBe(ROLLS) }, { timeout: 15_000, interval: 200 })
    expect((await listed(id)).messages.find((m) => m.id === q1.id)?.answer?.text).toBe(LOAVES)
    expect(queueKinds, 'a queue move is never a thread change').toBe(0)
    loavesCard = id
  }, 120_000)

  it('an agent\'s note queued into the session and taken changes nothing of his list: the pages are told nothing', async () => {
    const before = notices.length
    const row = await enqueueMessage(SID, 'A peer note from another task, nothing of his.', { sentBy: 'agent' })
    await markProcessing(SID, [row.id])
    bus.emit(EventNames.SESSION_USER_LINE, { sessionId: SID, taskId: flow.taskId, uuid: `line-${row.id}`, rowIds: [row.id] }, ['main-ai'], { source: 'session-runner', urgency: 'urgent' })
    await removeProcessed(SID, [row.id])
    // His question after it, on a card (his chat held as chat lists nothing): rechecks of a node run in
    // order, so the one list told is his question's.
    await say('How many muffins for Monday?', loavesCard)
    await vi.waitFor(() => { expect(notices.length).toBeGreaterThan(before) }, { timeout: 5000, interval: 50 })
    const mine = await getQueue(SID)
    const [only] = notices.slice(before)
    expect(notices.length - before, 'one list told, for his question').toBe(1)
    expect(Object.values(only!).flatMap((by) => by[SID] ?? []).length).toBe(1)
    for (const r of mine) await deleteMessage(SID, r.id)
    expect(queueKinds).toBe(0)
  }, 60_000)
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
    await handToHost(first)
    noteHostJudged(SID, HOST)
    // Held on the host, not started: his message is chat Walnut holds, and it waits there.
    const id = await filedUnderNow(first[0]!)
    let t = await listed(id)
    const q1 = t.messages.find((m) => m.text === 'How many baps for the cafe?')!
    expect(t.queued).toEqual({ [SID]: [q1.id] })

    // The host's CLI starts the line (its channel says so): it waits no longer, the pages are told so, and
    // the session opens his message as a card, the thread that held it.
    hostLineStarts(first)
    await vi.waitFor(() => { expect(notices.at(-1)).toEqual({}) }, { timeout: 5000, interval: 50 })
    expect((await listed(id)).queued).toBeUndefined()
    expect(await cardOf(first[0]!)).toBe(id)

    // His second question, typed on the card while that turn runs: held on the host, it alone waits.
    forgetHostJudged(SID)
    await say('And how many scones?', id)
    const second = await cliTakes()
    await handToHost(second)
    noteHostJudged(SID, HOST)
    t = await listed(id)
    const q2 = t.messages.find((m) => m.text === 'And how many scones?')!
    expect(t.queued).toEqual({ [SID]: [q2.id] })
    expect(answeredByLive(t, SID)?.id).toBe(q1.id)

    await hostTurnEnds(first, [cardOpenLine(id), 'Thirty baps for the cafe.', cardTagLine(id)].join('\n'), { next: () => hostLineStarts(second) })
    await vi.waitFor(async () => { expect((await listed(id)).messages.find((m) => m.id === q1.id)?.answer?.text).toBe('Thirty baps for the cafe.') }, { timeout: 15_000, interval: 200 })
    t = await listed(id)
    expect(t.queued).toBeUndefined()
    expect(answeredByLive(t, SID)?.id).toBe(q2.id)
  }, 120_000)
})

describe('a restart between the line\'s start and the result (F2)', () => {
  /** The server restarts mid-turn: the runner's memory of the line is gone, and the queue file puts the taken row back in line, its line in doubt (loadQueue). */
  async function restart(rows: QueuedMessage[]): Promise<void> {
    const uuid = `line-${rows[0]!.id}`
    takeLine(SID, uuid)
    takeAnswering(SID, uuid)
    await loadQueue()
    expect((await getQueue(SID)).find((r) => r.id === rows[0]!.id)).toMatchObject({ status: 'pending', lineInDoubt: true })
  }

  /** His question, taken by the CLI, its turn's words streaming. */
  async function asked(text: string): Promise<{ id: string; q1: string; rows: QueuedMessage[] }> {
    await say(text)
    const rows = await cliTakes()
    bus.emit(EventNames.SESSION_USER_LINE, { sessionId: SID, taskId: flow.taskId, uuid: `line-${rows[0]!.id}`, rowIds: rows.map((r) => r.id) }, ['main-ai'], { source: 'session-runner', urgency: 'urgent' })
    cliStarts(rows)
    // The session read it: it opens his message as a card.
    const id = await cardOf(rows[0]!)
    await streamPieces([`${cardOpenLine(id)}\n`, 'Two dozen, '])
    return { id, q1: (await listed(id)).messages.find((m) => m.text === text)!.id, rows }
  }

  it('one question: its row, back in line with its line in doubt, is not listed, so the words answer it', async () => {
    forgetHostJudged(SID)
    const { id, q1, rows } = await asked('How many baguettes for Sunday?')
    let t = await listed(id)
    expect(t.queued).toBeUndefined()
    expect(answeredByLive(t, SID)?.id).toBe(q1)

    await restart(rows)
    t = await listed(id)
    expect(t.queued, 'unsure is not waiting for the live card').toBeUndefined()
    expect(answeredByLive(t, SID)?.id).toBe(q1)
    // Its next delivery: held by the CLI again, with no word of this server's runner yet: still unsure.
    const again = await markProcessing(SID, undefined, { tracked: true })
    expect(again.map((r) => r.id)).toEqual(rows.map((r) => r.id))
    t = await listed(id)
    expect(t.queued).toBeUndefined()
    expect(answeredByLive(t, SID)?.id).toBe(q1)
    await resultEnds(again, [cardOpenLine(id), 'Two dozen baguettes.', cardTagLine(id)].join('\n'))
    await vi.waitFor(async () => { expect((await listed(id)).messages.find((m) => m.id === q1)?.answer?.text).toBe('Two dozen baguettes.') }, { timeout: 15_000, interval: 200 })
  }, 120_000)

  it('two questions, the second truly queued: the second alone is listed, so the words answer the first', async () => {
    const { id, q1, rows } = await asked('How many bagels for the market?')
    await say('And how many pretzels?', id)
    let t = await listed(id)
    const q2 = t.messages.find((m) => m.text === 'And how many pretzels?')!.id
    expect(t.queued).toEqual({ [SID]: [q2] })
    expect(answeredByLive(t, SID)?.id).toBe(q1)

    await restart(rows)
    t = await listed(id)
    expect(t.queued, 'the first is unsure, the second certainly waits').toEqual({ [SID]: [q2] })
    expect(answeredByLive(t, SID)?.id).toBe(q1)
    const again = await markProcessing(SID, undefined, { tracked: true })
    expect(again.map((r) => r.id), 'the next delivery takes the first line alone').toEqual(rows.map((r) => r.id))
    t = await listed(id)
    expect(t.queued).toEqual({ [SID]: [q2] })
    expect(answeredByLive(t, SID)?.id).toBe(q1)
    await resultEnds(again, [cardOpenLine(id), 'Two dozen bagels.', cardTagLine(id)].join('\n'))
    await vi.waitFor(async () => { expect((await listed(id)).messages.find((m) => m.id === q1)?.answer?.text).toBe('Two dozen bagels.') }, { timeout: 15_000, interval: 200 })
    for (const r of await getQueue(SID)) await deleteMessage(SID, r.id)
  }, 120_000)
})

describe('he deletes his queued question mid-turn (F1)', () => {
  it('the deleted question stays listed, so the words stay in the box of the one the turn answers', async () => {
    await say('How many pies for the fair?')
    const first = await cliTakes()
    bus.emit(EventNames.SESSION_USER_LINE, { sessionId: SID, taskId: flow.taskId, uuid: `line-${first[0]!.id}`, rowIds: first.map((r) => r.id) }, ['main-ai'], { source: 'session-runner', urgency: 'urgent' })
    cliStarts(first)
    // The session read it: it opens his message as a card.
    const id = await cardOf(first[0]!)
    await streamPieces([`${cardOpenLine(id)}\n`, 'Twelve pies, '])
    await say('And how many tarts?', id)
    let t = await listed(id)
    const [q1, q2] = [t.messages.find((m) => m.text === 'How many pies for the fair?')!.id, t.messages.find((m) => m.text === 'And how many tarts?')!.id]
    expect(t.queued).toEqual({ [SID]: [q2] })
    expect(answeredByLive(t, SID)?.id).toBe(q1)

    // His Delete of the waiting row (the chat's queued bubble: session:delete-queued).
    const row = (await getQueue(SID)).find((r) => r.status === 'pending')!
    expect(await discardQueued(SID, row.id, { by: 'human', door: 'console' })).toBe(true)
    await vi.waitFor(async () => { expect((await getQueue(SID)).some((r) => r.id === row.id)).toBe(false) }, { timeout: 5000, interval: 50 })
    t = await listed(id)
    expect(t.messages.some((m) => m.id === q2), 'his deleted question stays on the thread').toBe(true)
    expect(t.queued, 'taken back, it is never the one the turn answers').toEqual({ [SID]: [q2] })
    expect(answeredByLive(t, SID)?.id).toBe(q1)
    // The rule without the list put the words in the deleted question's box.
    expect(answeredByLive({ messages: t.messages }, SID)?.id).toBe(q2)
    await resultEnds(first, [cardOpenLine(id), 'Twelve pies.', cardTagLine(id)].join('\n'))
    expect(queueKinds).toBe(0)
  }, 120_000)
})
