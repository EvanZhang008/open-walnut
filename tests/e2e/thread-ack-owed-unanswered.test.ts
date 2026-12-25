/**
 * His Acknowledge never closes a card while a question of his there has no answer at all, on a real
 * server with only the CLI faked (experiment threads_reply_is_card; 2026-12-06, found by the phone
 * port: the node had called the card answered, his newer question was not answered yet, and his
 * Acknowledge of the other box closed the card; the answer then landed on a closed thread).
 *
 *   1. he asks a lead; the turn answers under an answered line: his to read (For your information);
 *   2. he asks a second question on the card before he read the first answer, and the node, in the
 *      turn that answers it, sets the card answered (thread_update) before its chat reply is filed:
 *      the card reads answered with his question unanswered;
 *   3. his Acknowledge of the first answer's box (`ack_answers`) reads it and leaves the card open,
 *      owed: back to working, out of his sight (Working, never For your information with nothing to press), his
 *      question still drawn as waiting for its answer;
 *   4. the answer to his question, at the next turn's end: the card is his to read again;
 *   5. one press of its box closes it.
 * And the same with his second question sent while the turn answering the first runs: it waits in
 * the queue, that turn's answer to the first is filed after it, and it is still owed (review of
 * 2026-12-06: it read as history by time, and the press closed the card).
 * No CLI runs: the test takes his message out of the queue as a CLI does, writes the chat as a CLI
 * writes its transcript, and gives the turn's end to the bus as the session's runner does. Invented
 * garden data.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-thread-ack-owed-unanswered'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())
// This file plays the session's CLI itself (it takes the queued rows), so the server's runner takes
// no row here (tests/core/hand-played-cli-guard.test.ts).
vi.mock('../../src/core/session-message-queue.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/core/session-message-queue.js')>()
  return { ...real, markProcessing: (async () => []) as typeof real.markProcessing }
})

import { CLAUDE_HOME, WALNUT_HOME } from '../../src/constants.js'
import { encodeProjectPath } from '../../src/core/session-history.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { bus, EventNames } from '../../src/core/event-bus.js'
import { sessionRunner } from '../../src/providers/claude-code-session.js'
import { createSessionRecord, getSessionByClaudeId, updateSessionRecord } from '../../src/core/session-tracker.js'
import { ensureProjectLead } from '../../src/core/org/org-store.js'
import { getQueue, markNextProcessing, removeProcessed, sendMessageToSession, type QueuedMessage } from '../../src/core/session-message-queue.js'
import { prepareHintedSend } from '../../src/core/hints/hint-send.js'
import { filedUnderNow, opensHisChat } from '../helpers/reply-card-flow.js'
import { replyIsCardNow } from '../../src/core/org/reply-is-card-switch.js'
import { resolveThreadAnswers } from '../../src/core/org/thread-answers.js'
import { readThreads } from '../../src/core/org/threads-store.js'
import { cardView } from '../../src/core/org/thread-view.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'
import { executeOp } from '../../src/ops/executor.js'
import { LOCAL_ORIGIN } from '../../src/lib/caller-origin.js'
import '../../src/ops/index.js'

/** The session the helpers below play: the lead's, and in the last case one that had no turn yet. */
let leadSid = '77777777-6666-4777-8888-cccccccccccc'
let base = ''
let leadId = ''

/** Long enough that a question typed right after it was not typed after reading it (thread-view.ts readAfter). */
const CEDAR = 'Cedar is the wood for the fence posts: it lasts about twenty years in wet ground, needs no paint or treatment, and the farm shop keeps it in the 10 by 10 cm size we need. Larch would also do at a lower price, but it lasts only about half as long in the clay by the pond, so cedar is the better buy for this fence.'
const SPACING = 'Two metres apart: with cedar posts of 10 by 10 cm and a wire fence that keeps the run straight and the wire tight.'

async function switches(): Promise<void> {
  const put = await fetch(`${base}/api/config`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ experimental: { threads_kept_by_walnut: true, threads_reply_tag: true, threads_one_matter: true, threads_reply_is_card: true, threads_working_by_task: true } }) })
  expect(put.status).toBe(200)
  await vi.waitFor(() => { expect(replyIsCardNow()).toBe(true) }, { timeout: 5000 })
}

/** The web send's own steps (a Follow up names its thread), then the line leaves the queue as when a CLI takes it. */
async function typeIntoChat(text: string, threadId?: string): Promise<string> {
  const record = await getSessionByClaudeId(leadSid)
  const prepared = await prepareHintedSend(leadSid, record, text, { sentBy: 'person', ...(threadId ? { threadId } : {}) })
  await sendMessageToSession(leadSid, text, { source: 'ui', taskId: record?.taskId, enqueueMessage: prepared.enqueueText, hinted: true })
  await prepared.commit()
  const rows = await markNextProcessing(leadSid)
  expect(rows).toHaveLength(1)
  await removeProcessed(leadSid, rows.map((r) => r.id))
  expect(await getQueue(leadSid)).toEqual([])
  return rows[0].message
}

let seq = 0
/** The chat as a CLI writes it, and the turn's end as the runner gives it to the bus. */
async function turn(rows: Array<{ type: 'user' | 'assistant'; text: string }>, beforeEnd?: () => Promise<void>): Promise<void> {
  const lines = rows.map((r) => {
    seq += 1
    return {
      type: r.type, uuid: `${leadSid.slice(0, 8)}-0000-4000-8000-${String(seq).padStart(12, '0')}`, timestamp: new Date(Date.now() + seq).toISOString(),
      message: r.type === 'user' ? { role: 'user', content: [{ type: 'text', text: r.text }] } : { id: `msg-${seq}`, role: 'assistant', content: [{ type: 'text', text: r.text }] },
    }
  })
  const dir = path.join(CLAUDE_HOME, 'projects', encodeProjectPath(WALNUT_HOME))
  await fs.mkdir(dir, { recursive: true })
  await fs.appendFile(path.join(dir, `${leadSid}.jsonl`), lines.map((l) => JSON.stringify(l)).join('\n') + '\n')
  const reply = rows.filter((r) => r.type === 'assistant').map((r) => r.text).join('\n\n')
  await beforeEnd?.()
  bus.emit(EventNames.SESSION_RESULT, { sessionId: leadSid, taskId: leadId, result: reply, isError: false }, ['main-ai', 'session-runner'], { source: 'session-runner' })
}

type Listed = OrgThread & { shown: boolean; counted: boolean; group?: string; stands?: string }
async function listed(id: string): Promise<Listed> {
  const res = await fetch(`${base}/api/v1/tasks/${leadId}/threads`)
  expect(res.status).toBe(200)
  return ((await res.json()) as { threads: Listed[] }).threads.find((t) => t.id === id)!
}
async function ack(id: string, seen: Array<{ id: string; at: string }>): Promise<void> {
  const res = await fetch(`${base}/api/v1/tasks/${leadId}/threads/${id}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ack_answers: seen }) })
  expect(res.status, await res.clone().text()).toBe(200)
}
/** His send while the turn runs: filed and queued, the CLI has not taken it yet. */
async function typeQueued(text: string, threadId: string): Promise<string> {
  const record = await getSessionByClaudeId(leadSid)
  const prepared = await prepareHintedSend(leadSid, record, text, { sentBy: 'person', threadId })
  await sendMessageToSession(leadSid, text, { source: 'ui', taskId: record?.taskId, enqueueMessage: prepared.enqueueText, hinted: true })
  await prepared.commit()
  const q = await getQueue(leadSid)
  expect(q).toHaveLength(1)
  return q[0]!.message
}
/** The gate's thread, opened by the case before. */
const gateThread = async (): Promise<OrgThread> => (await readThreads(leadId)).threads.find((t) => t.title === 'Gate wood')!
/** The thread his message went to: the hint's id, else the open thread whose messages hold his words (his chat held while the turn runs names no id; tests/helpers/reply-card-flow.ts filedUnderNow). */
const filedUnder = (asRead: string): Promise<string> => filedUnderNow({ message: asRead } as QueuedMessage, leadId)
/** The lead's session opens a thread for his chat of this turn with thread_create from chat: the door that opens a thread for his held chat (a status answer's line naming it writes nothing; a reply's own line still writes it). */
const opens = (title: string, tldr: string): Promise<string> => opensHisChat(title, { tldr }, { base, taskId: leadId, sid: leadSid })

beforeAll(async () => {
  process.env.WALNUT_THREAD_JOIN_SECS = '0'
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  vi.spyOn(sessionRunner as unknown as { processNext(sessionId: string, mode?: string): Promise<void> }, 'processNext').mockResolvedValue(undefined)
  const server = await startServer({ port: 0, dev: true })
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  leadId = (await ensureProjectLead('Orchard')).id
  await createSessionRecord(leadSid, leadId, 'Orchard', WALNUT_HOME)
  await updateSessionRecord(leadSid, { process_status: 'stopped' })
}, 90_000)

afterAll(async () => {
  delete process.env.WALNUT_THREAD_JOIN_SECS
  await stopServer()
  vi.restoreAllMocks()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('his Acknowledge never closes a card that still owes him an answer', () => {
  let posts = ''
  let q1 = ''
  let q2 = ''
  let asked = ''

  it('the first answer, under an answered line: his to read', async () => {
    await switches()
    const asRead = await typeIntoChat('Which wood should the fence posts be?')
    posts = await filedUnder(asRead)
    expect(await opens('Fence post wood', 'Cedar posts, answered.')).toBe(posts)
    await turn([{ type: 'user', text: asRead }, { type: 'assistant', text: `${CEDAR}\n\n<walnut-card thread="${posts}" state="answered" summary="Cedar posts."/>` }])
    await vi.waitFor(async () => {
      const t = await listed(posts)
      expect(t.state).toBe('answered')
      expect(t.messages[0]?.answer).toMatchObject({ part: true })
    }, { timeout: 20_000, interval: 300 })
    const t = await listed(posts)
    q1 = t.messages[0]!.id
    expect(t).toMatchObject({ shown: true, counted: true, group: 'read' })
  }, 60_000)

  it('his second question on the card, the node sets it answered before its reply is filed: the card owes it', async () => {
    asked = await typeIntoChat('And how far apart should they stand?', posts)
    expect(await filedUnder(asked)).toBe(posts)
    expect((await listed(posts)).state).toBe('working')
    // The turn that answers it: the node's thread_update first, its chat reply read only at the turn's end.
    const r = await executeOp('thread_update', { id: posts, state: 'answered' }, { apiBase: `${base}/api/v1`, callerSid: leadSid, origin: LOCAL_ORIGIN })
    expect(r.ok, JSON.stringify(r)).toBe(true)
    const t = await listed(posts)
    q2 = t.messages[1]!.id
    expect(t.messages[1]!.answer).toBeUndefined()
    expect(t.state).toBe('answered')
    const card = cardView(t, new Set(), { reply: true })
    expect(card.entries!.map((e) => e.ackId)).toEqual([q1])
    expect(card.asks!.flatMap((x) => x.messages.map((m) => m.id))).toEqual([q2])
  })

  it('his Acknowledge of the first answer reads it and keeps the card open, back to work', async () => {
    const before = await listed(posts)
    await ack(posts, [{ id: q1, at: before.messages[0]!.answer!.at }])
    const t = await listed(posts)
    expect(t.closed).toBeFalsy()
    expect(t.state).toBe('working')
    expect(t.messages[0]!.readAt).toBeTruthy()
    // Nothing left for him to press: out of his sight, in Working, never For your information.
    expect(t).toMatchObject({ shown: false, counted: false, group: 'working' })
    // His question is still drawn as one that waits for its answer (the boxed card's "No answer yet").
    expect(cardView(t, new Set(), { reply: true }).asks!.flatMap((x) => x.messages.map((m) => m.id))).toEqual([q2])
  })

  it('the answer to his question at the next turn\'s end: his to read again', async () => {
    await turn([{ type: 'user', text: asked }, { type: 'assistant', text: `${SPACING}\n\n<walnut-card thread="${posts}" state="answered" summary="Posts two metres apart."/>` }])
    await vi.waitFor(async () => { expect((await listed(posts)).messages[1]!.answer?.text).toBe(SPACING) }, { timeout: 20_000, interval: 300 })
    const t = await listed(posts)
    expect(t.closed).toBeFalsy()
    expect(t).toMatchObject({ state: 'answered', shown: true, counted: true, group: 'read' })
    const card = cardView(t, new Set(), { reply: true })
    expect(card.entries!.map((e) => e.ackId)).toEqual([q2])
    expect(card.asks).toEqual([])
  }, 60_000)

  it('one press of its box closes it', async () => {
    const before = await listed(posts)
    await ack(posts, [{ id: q2, at: before.messages[1]!.answer!.at }])
    const t = await listed(posts)
    expect(t.closed?.how).toBe('acked')
    expect(t).toMatchObject({ shown: false, counted: false })
  })
})

describe('his question sent while the turn answering the first one runs', () => {
  const PAINT = 'Linseed paint for the shed door: it breathes, so the old pine does not rot under it, and one tin covers the door twice. The farm shop has it in a dark green that matches the gate.'
  const COATS = 'Two coats, a day apart, the second after the first is dry to the touch.'
  let shed = ''
  let q1 = ''
  let q2 = ''
  let queued = ''

  it('the turn files the first answer after his queued question: the card still owes it', async () => {
    const asRead = await typeIntoChat('Which paint for the shed door?')
    shed = await filedUnder(asRead)
    // While that turn runs he asks the next question on the card: it waits in the queue.
    queued = await typeQueued('And how many coats does it need?', shed)
    // The node, in that same turn, sets the card answered before the turn ends: the card has nothing for him to
    // read yet (no summary, no answer under a message of his), so the store refuses it and tells the session why;
    // the turn's own answered line below writes it with its words.
    const r = await executeOp('thread_update', { id: shed, state: 'answered' }, { apiBase: `${base}/api/v1`, callerSid: leadSid, origin: LOCAL_ORIGIN })
    expect(r.ok, JSON.stringify(r)).toBe(false)
    expect(JSON.stringify(r)).toMatch(/nothing_to_read/)
    expect((await listed(shed)).state).not.toBe('answered')
    await turn([{ type: 'user', text: asRead }, { type: 'assistant', text: `${PAINT}\n\n<walnut-card thread="${shed}" state="answered" summary="Linseed paint, dark green."/>` }])
    await vi.waitFor(async () => { expect((await listed(shed)).messages[0]?.answer).toMatchObject({ part: true }) }, { timeout: 20_000, interval: 300 })
    const t = await listed(shed)
    ;[q1, q2] = [t.messages[0]!.id, t.messages[1]!.id]
    expect(t.messages[1]!.answer).toBeUndefined()
    // Filed after his queued question was sent: by time alone it would read as history.
    expect(t.messages[0]!.answer!.at > t.messages[1]!.at).toBe(true)
    // The turn's own line is held back because he wrote since (he_wrote_since), and the bare answered above was
    // refused, so the card keeps the state his queued question gave it; the first answer is his to read all the same.
    expect(t).toMatchObject({ state: 'new', shown: true, group: 'read' })
    const card = cardView(t, new Set(), { reply: true })
    expect(card.entries!.map((e) => e.ackId)).toEqual([q1])
    expect(card.asks!.flatMap((x) => x.messages.map((m) => m.id))).toEqual([q2])
  }, 60_000)

  it('his Acknowledge of the first answer keeps the card open, back to work', async () => {
    const before = await listed(shed)
    await ack(shed, [{ id: q1, at: before.messages[0]!.answer!.at }])
    const t = await listed(shed)
    expect(t.closed).toBeFalsy()
    // Still the state his queued question gave it (see above): out of his sight, in Working, owing q2.
    expect(t).toMatchObject({ state: 'new', shown: false, group: 'working' })
  })

  it('the next turn takes his queued question and answers it: his to read, one press closes it', async () => {
    const rows = await markNextProcessing(leadSid)
    await removeProcessed(leadSid, rows.map((r) => r.id))
    await turn([{ type: 'user', text: queued }, { type: 'assistant', text: `${COATS}\n\n<walnut-card thread="${shed}" state="answered" summary="Two coats, a day apart."/>` }])
    await vi.waitFor(async () => { expect((await listed(shed)).messages[1]!.answer?.text).toBe(COATS) }, { timeout: 20_000, interval: 300 })
    const t = await listed(shed)
    expect(t.closed).toBeFalsy()
    expect(t).toMatchObject({ state: 'answered', shown: true, group: 'read' })
    await ack(shed, [{ id: q2, at: t.messages[1]!.answer!.at }])
    expect((await listed(shed)).closed?.how).toBe('acked')
  }, 60_000)
})

describe('the page reads the chat before the turn\'s end files its lines, in a session\'s first turn', () => {
  it('the words above the line are still that card\'s answer', async () => {
    await switches()
    leadId = (await ensureProjectLead('Meadow')).id
    leadSid = '77777777-6666-4777-8888-dddddddddddd'
    await createSessionRecord(leadSid, leadId, 'Meadow', WALNUT_HOME)
    await updateSessionRecord(leadSid, { process_status: 'stopped' })
    const asRead = await typeIntoChat('Which wood should the gate be?')
    const gate = await filedUnder(asRead)
    expect(await opens('Gate wood', 'Cedar, answered.')).toBe(gate)
    await turn([{ type: 'user', text: asRead }, { type: 'assistant', text: `${CEDAR}\n\n<walnut-card thread="${gate}" state="answered" summary="Cedar gate."/>` }], async () => {
      // His page open on the task: its read files the whole reply first.
      await vi.waitFor(async () => { expect((await listed(gate)).messages[0]?.answer?.text).toContain(CEDAR) }, { timeout: 20_000, interval: 300 })
      expect((await listed(gate)).messages[0]!.answer!.part).toBeUndefined()
    })
    await vi.waitFor(async () => { expect((await listed(gate)).messages[0]!.answer).toMatchObject({ text: CEDAR, part: true }) }, { timeout: 20_000, interval: 300 })
    expect(await listed(gate)).toMatchObject({ state: 'answered', shown: true, counted: true, group: 'read' })
  }, 60_000)

  it.each(['the page reads first', 'the turn\'s end files first'])('one reply about two threads is stored on each with its own part only: %s', async (order) => {
    const HINGE = 'Two strap hinges of 40 cm carry the gate; galvanised ones do not rust in the wet corner by the pond.'
    const onGate = await typeIntoChat('And how far apart are its boards?', (await gateThread()).id)
    const gate = await filedUnder(onGate)
    const onHinges = await typeIntoChat(`Separately, which hinges does the gate need (${order})?`)
    const hinges = await filedUnder(onHinges)
    expect(hinges).not.toBe(gate)
    expect(await opens('Gate hinges', 'Strap hinges, answered.')).toBe(hinges)
    const reply = `${SPACING}\n\n<walnut-card thread="${gate}" state="answered" summary="Two metres."/>\n\n${HINGE}\n\n<walnut-card thread="${hinges}" state="answered" summary="Strap hinges."/>`
    // The rows are stamped a few ms ahead (turn), and a read takes the rows up to its own time. Read as at a turn's end: the page's own looks once in 15 s, by the same rules.
    const read = async () => {
      const stamped = Date.now() + seq
      await vi.waitFor(() => { expect(Date.now()).toBeGreaterThan(stamped) })
      await resolveThreadAnswers(leadId, { endedAt: new Date().toISOString() })
    }
    await turn([{ type: 'user', text: onGate }, { type: 'user', text: onHinges }, { type: 'assistant', text: reply }], order === 'the page reads first' ? read : undefined)
    await vi.waitFor(async () => {
      expect((await listed(gate)).messages.at(-1)!.answer).toMatchObject({ text: SPACING, part: true })
      expect((await listed(hinges)).messages.at(-1)!.answer).toMatchObject({ text: HINGE, part: true })
    }, { timeout: 20_000, interval: 300 })
    await read()
    const { threads } = await readThreads(leadId)
    const stored = (id: string) => JSON.stringify(threads.find((t) => t.id === id))
    expect(stored(gate)).toContain('Two metres apart')
    expect(stored(gate)).not.toContain('galvanised')
    expect(stored(hinges)).toContain('galvanised')
    expect(stored(hinges)).not.toContain('Two metres apart')
  }, 60_000)
})
