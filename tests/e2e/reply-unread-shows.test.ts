/**
 * A reply he has not read keeps its card in front of him, whatever the thread's state, on a real
 * server with only the CLI faked (experiment threads_reply_is_card; 2026-12-03, a lead answered him in
 * its chat with substance and ended on a waiting line, and the card stayed hidden in the "in progress"
 * fold; follow-ups he typed on cards were answered under working lines and left his sight too).
 *
 *   1. he types in a lead's chat; the turn answers with words for him and a waiting line: the
 *      thread reads pending, and GET /api/v1/tasks/:id/threads lists it for him (`shown`, `counted`),
 *      in the group for him with the word of its state (`group`: read, `stands`: waiting);
 *   2. his Acknowledge of those words (`ack_answers`) reads them only: the question still waits, the
 *      card leaves his sight and reads as its state puts it;
 *   3. the result, in a turn he did not start, fills the held answer: the card is his to read again;
 *   4. a Follow up he types on the card, answered under a working line: in his sight, state working;
 *   5. bare holding words ("on it") under a working line: out of his sight, as before;
 *   6. the switch off: the same data reads as today (pending and working out of sight).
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

vi.mock('../../src/constants.js', () => createMockConstants('walnut-reply-unread-shows'))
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
import type { OrgThread } from '../../src/core/org/threads-model.js'

const LEAD_SID = '77777777-6666-4777-8888-bbbbbbbbbbbb'
let base = ''
let leadId = ''

/** Words for him: the lead cannot tell which of two gates he means, and asks (well over the bare cut). */
const SUBSTANCE = 'There are two gates you might mean: the north gate by the barn, which needs new hinges, and the south gate by the road, which needs a latch. Which one should I order parts for first?'
const RESULT = 'Ordered two heavy hinges for the north gate; they arrive on Thursday.'
const FOLLOW = 'The latch for the south gate is a spring latch, 12 cm, galvanised; the farm shop has two in stock and I have put one aside for you until Friday.'
const BARE = 'On it, back with the paint shade shortly.'

async function switches(on: boolean): Promise<void> {
  const put = await fetch(`${base}/api/config`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ experimental: { threads_kept_by_walnut: true, threads_reply_tag: true, threads_one_matter: true, threads_reply_is_card: on, threads_working_by_task: true } }) })
  expect(put.status).toBe(200)
  await vi.waitFor(() => { expect(replyIsCardNow()).toBe(on) }, { timeout: 5000 })
}

/** The web send's own steps (a Follow up names its thread), then the line leaves the queue as when a CLI takes it. */
async function typeIntoChat(text: string, threadId?: string): Promise<string> {
  const record = await getSessionByClaudeId(LEAD_SID)
  const prepared = await prepareHintedSend(LEAD_SID, record, text, { sentBy: 'person', ...(threadId ? { threadId } : {}) })
  await sendMessageToSession(LEAD_SID, text, { source: 'ui', taskId: record?.taskId, enqueueMessage: prepared.enqueueText, hinted: true })
  await prepared.commit()
  const rows = await markNextProcessing(LEAD_SID)
  expect(rows).toHaveLength(1)
  await removeProcessed(LEAD_SID, rows.map((r) => r.id))
  expect(await getQueue(LEAD_SID)).toEqual([])
  return rows[0].message
}

let seq = 0
/** The chat as a CLI writes it, and the turn's end as the runner gives it to the bus. */
async function turn(rows: Array<{ type: 'user' | 'assistant'; text: string }>): Promise<void> {
  const lines = rows.map((r) => {
    seq += 1
    return {
      type: r.type, uuid: `${LEAD_SID.slice(0, 8)}-0000-4000-8000-${String(seq).padStart(12, '0')}`, timestamp: new Date(Date.now() + seq).toISOString(),
      message: r.type === 'user' ? { role: 'user', content: [{ type: 'text', text: r.text }] } : { id: `msg-${seq}`, role: 'assistant', content: [{ type: 'text', text: r.text }] },
    }
  })
  const dir = path.join(CLAUDE_HOME, 'projects', encodeProjectPath(WALNUT_HOME))
  await fs.mkdir(dir, { recursive: true })
  await fs.appendFile(path.join(dir, `${LEAD_SID}.jsonl`), lines.map((l) => JSON.stringify(l)).join('\n') + '\n')
  const reply = rows.filter((r) => r.type === 'assistant').map((r) => r.text).join('\n\n')
  bus.emit(EventNames.SESSION_RESULT, { sessionId: LEAD_SID, taskId: leadId, result: reply, isError: false }, ['main-ai', 'session-runner'], { source: 'session-runner' })
}

type Listed = OrgThread & { shown: boolean; counted: boolean; group?: string; stands?: string }
async function listed(id: string): Promise<Listed> {
  const res = await fetch(`${base}/api/v1/tasks/${leadId}/threads`)
  expect(res.status).toBe(200)
  return ((await res.json()) as { threads: Listed[] }).threads.find((t) => t.id === id)!
}
/** The thread his message went to: the hint's id, else the open thread whose messages hold his words (his chat held while the turn runs names no id; tests/helpers/reply-card-flow.ts filedUnderNow). */
const filedUnder = (asRead: string): Promise<string> => filedUnderNow({ message: asRead } as QueuedMessage, leadId)
/** The lead's session opens a thread for his chat of this turn with thread_create from chat: the one door that makes his held chat a thread (a line naming it writes nothing). */
const opens = (title: string, tldr: string): Promise<string> => opensHisChat(title, { tldr }, { base, taskId: leadId, sid: LEAD_SID })

beforeAll(async () => {
  process.env.WALNUT_THREAD_JOIN_SECS = '0'
  process.env.WALNUT_THREAD_REOPEN_SECS = '0'
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  vi.spyOn(sessionRunner as unknown as { processNext(sessionId: string, mode?: string): Promise<void> }, 'processNext').mockResolvedValue(undefined)
  const server = await startServer({ port: 0, dev: true })
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  leadId = (await ensureProjectLead('Orchard')).id
  await createSessionRecord(LEAD_SID, leadId, 'Orchard', WALNUT_HOME)
  await updateSessionRecord(LEAD_SID, { process_status: 'stopped' })
}, 90_000)

afterAll(async () => {
  delete process.env.WALNUT_THREAD_JOIN_SECS
  delete process.env.WALNUT_THREAD_REOPEN_SECS
  await stopServer()
  vi.restoreAllMocks()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('a reply he has not read keeps its card in front of him', () => {
  let gate = ''
  let q1 = ''

  it('a substantive reply under a waiting line: pending, and his to read', async () => {
    await switches(true)
    const asRead = await typeIntoChat('Order the parts for the gate')
    gate = await filedUnder(asRead)
    expect(await opens('Gate parts', 'Which gate first, not ordered yet.')).toBe(gate)
    await turn([{ type: 'user', text: asRead }, { type: 'assistant', text: `${SUBSTANCE}\n\n<walnut-card thread="${gate}" state="waiting" summary="Asked which gate: north (hinges) or south (latch)."/>` }])
    await vi.waitFor(async () => {
      const t = await listed(gate)
      expect(t.state).toBe('pending')
      expect(t.messages[0].answer).toMatchObject({ part: true, interim: true })
    }, { timeout: 20_000, interval: 300 })
    const t = await listed(gate)
    q1 = t.messages[0].id
    expect(t).toMatchObject({ shown: true, counted: true, group: 'read', stands: 'waiting' })
  }, 60_000)

  it('his Acknowledge reads those words only: the question still waits, the card goes back to Waiting', async () => {
    const t = await listed(gate)
    const res = await fetch(`${base}/api/v1/tasks/${leadId}/threads/${gate}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ack_answers: [{ id: q1, at: t.messages[0].answer!.at }] }) })
    expect(res.status, await res.clone().text()).toBe(200)
    const after = await listed(gate)
    expect(after.closed).toBeFalsy()
    expect(after.state).toBe('pending')
    expect(after.messages[0].answer?.interim).toBe(true)
    expect(after.messages[0].readAt).toBeTruthy()
    expect(after).toMatchObject({ shown: false, counted: false, group: 'waiting' })
    expect(after.stands).toBeUndefined()
  })

  it('the result, in a turn he did not start, fills the held answer and is his to read again', async () => {
    await turn([{ type: 'assistant', text: `${RESULT}\n\n<walnut-card thread="${gate}" state="answered" summary="North gate hinges ordered for Thursday."/>` }])
    await vi.waitFor(async () => { expect((await listed(gate)).messages[0].answer?.text).toBe(RESULT) }, { timeout: 20_000, interval: 300 })
    const t = await listed(gate)
    expect(t.messages[0].answer?.interim).toBeUndefined()
    expect(t).toMatchObject({ state: 'answered', shown: true, counted: true, group: 'read' })
  }, 60_000)

  it('a Follow up typed on the card, answered under a working line: in his sight, still Working', async () => {
    const asRead = await typeIntoChat('and the latch for the south gate?', gate)
    expect(await filedUnder(asRead)).toBe(gate)
    await turn([{ type: 'user', text: asRead }, { type: 'assistant', text: `${FOLLOW}\n\n<walnut-card thread="${gate}" state="working" summary="South gate latch put aside; ordering after your pick."/>` }])
    await vi.waitFor(async () => {
      const t = await listed(gate)
      expect(t.messages.at(-1)).toMatchObject({ via: 'follow-up', answer: { text: FOLLOW, interim: true } })
      expect(t.state).toBe('working')
    }, { timeout: 20_000, interval: 300 })
    expect(await listed(gate)).toMatchObject({ shown: true, counted: true, group: 'read', stands: 'working' })
  }, 60_000)

  it('bare holding words under a working line stay the node\'s move, out of his sight', async () => {
    const asRead = await typeIntoChat('Paint the shed door green')
    const shed = await filedUnder(asRead)
    expect(shed).not.toBe(gate)
    expect(await opens('Shed door paint', 'Green shade, not painted yet.')).toBe(shed)
    await turn([{ type: 'user', text: asRead }, { type: 'assistant', text: `${BARE}\n\n<walnut-card thread="${shed}" state="working" summary="Checking the paint shade."/>` }])
    await vi.waitFor(async () => { expect((await listed(shed)).messages[0].answer).toMatchObject({ interim: true }) }, { timeout: 20_000, interval: 300 })
    expect(await listed(shed)).toMatchObject({ state: 'working', shown: false, counted: false, group: 'working' })
  }, 60_000)

  it('the switch off: the same data reads as today', async () => {
    await switches(false)
    expect(await listed(gate)).toMatchObject({ state: 'working', shown: false, counted: false, group: 'working' })
    await switches(true)
  })
})
