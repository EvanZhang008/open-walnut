/**
 * The reply is the card, on a real server with only the CLI faked (experiment threads_reply_is_card;
 * src/core/org/reply-part.ts, reply-card.ts, reply-card-stop.ts, thread-latest-write.ts).
 *
 *   1. he types in a lead's chat: his message is chat until the session opens a thread for it
 *      (thread_create from chat);
 *   2. the Stop check holds no turn for an over-long latest line (fix pass 1, F1): it is written cut
 *      and told once after the turn, riding the session's next message;
 *   3. the reply (a table and prose, about 10,000 characters) ends with the thread's card line: when
 *      the turn ends, `GET /api/v1/tasks/:id/threads` carries that reply whole (`replyWhole`), marked
 *      as the reply, `reply` its head within today's cap, the latest line cut to its cap with its
 *      time; the card view's description is the reply whole; thread_get and thread_list answer an
 *      agent within today's sizes (fix pass 1, F6);
 *   4. the answer kept under his message is that same reply, and the card lists it once;
 *   5. a later turn he did not start reports a result, is held by the Stop check and ends on a
 *      message of lines only: the result's words above its line in that turn are the description
 *      (fix pass 1, F2);
 *   6. the review's two repros (round 1, M1, M2): a held line keeps its part when the turn ends on
 *      another thread's words, and a placement line alone never takes another thread's result.
 * No CLI runs: the test takes his message out of the queue as a CLI does, writes the chat the way a
 * CLI writes its transcript, and gives each of its messages to the bus as the session's runner does
 * when it reads the CLI's stream. Invented garden data.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-reply-is-card'))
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
import { ridingLine } from '../../src/core/sessions/status-riding.js'
import { replyTagNow } from '../../src/core/org/reply-card-switch.js'
import { cardView } from '../../src/core/org/thread-view.js'
import { descriptionOf } from '../../src/core/org/thread-reply-view.js'
import { executeOp } from '../../src/ops/executor.js'
import { LOCAL_ORIGIN } from '../../src/lib/caller-origin.js'
import { LATEST_MAX, widthUnits } from '../../src/lib/thread-latest.js'
import { THREAD_REPLY_MAX } from '../../src/core/org/threads-model.js'
import { agentAnswer, ANSWER_CEILING_CHARS } from '../../src/ops/answer.js'
import { getOp } from '../../src/ops/index.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'
import '../../src/ops/index.js'

const LEAD_SID = '77777777-6666-4777-8888-aaaaaaaaaaaa'
let base = ''
let leadId = ''

const TABLE = '| Case | Height | Wire |\n|---|---|---|\n| Deer | 2 m | welded mesh |\n| Rabbits | 1 m, 20 cm buried | chicken wire |\n| Both | 2 m, the lowest metre doubled | both |'
const REPLY = `The height depends on what the fence keeps out:\n\n${TABLE}\n\n${'The posts go in on Monday and the wire on Tuesday, from the yard by the station. '.repeat(120).trim()} The gate swings east.`
const LATEST = 'Result: 2 m for deer, 1 m for rabbits, both at once with the lowest metre doubled, posts Monday'

async function setSwitches(): Promise<void> {
  const put = await fetch(`${base}/api/config`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ experimental: { threads_kept_by_walnut: true, threads_reply_tag: true, threads_one_matter: true, threads_reply_is_card: true } }) })
  expect(put.status).toBe(200)
  await vi.waitFor(() => { expect(replyTagNow()).toBe(true); expect(replyIsCardNow()).toBe(true) }, { timeout: 5000 })
}

/** The web send's own steps, then the line leaves the queue as when a CLI takes it. Answers the line the model read. */
async function typeIntoChat(text: string): Promise<string> {
  const record = await getSessionByClaudeId(LEAD_SID)
  const prepared = await prepareHintedSend(LEAD_SID, record, text, { sentBy: 'person' })
  await sendMessageToSession(LEAD_SID, text, { source: 'ui', taskId: record?.taskId, enqueueMessage: prepared.enqueueText, hinted: true })
  await prepared.commit()
  const rows = await markNextProcessing(LEAD_SID)
  expect(rows).toHaveLength(1)
  await removeProcessed(LEAD_SID, rows.map((r) => r.id))
  expect(await getQueue(LEAD_SID)).toEqual([])
  return rows[0].message
}

let seq = 0
async function writeChat(rows: Array<{ type: 'user' | 'assistant'; text: string }>, base = Date.now()): Promise<void> {
  const lines = rows.map((r) => {
    seq += 1
    return {
      type: r.type, uuid: `${LEAD_SID.slice(0, 8)}-0000-4000-8000-${String(seq).padStart(12, '0')}`, timestamp: new Date(base + seq).toISOString(),
      message: r.type === 'user'
        ? { role: 'user', content: [{ type: 'text', text: r.text }] }
        : { id: `msg-${seq}`, role: 'assistant', content: [{ type: 'text', text: r.text }] },
    }
  })
  const dir = path.join(CLAUDE_HOME, 'projects', encodeProjectPath(WALNUT_HOME))
  await fs.mkdir(dir, { recursive: true })
  await fs.appendFile(path.join(dir, `${LEAD_SID}.jsonl`), lines.map((l) => JSON.stringify(l)).join('\n') + '\n')
  // The runner's stream events for each message of the CLI (providers/claude-code-session.ts).
  for (const l of lines) {
    if (l.type !== 'assistant') continue
    bus.emit(EventNames.SESSION_TEXT_DELTA, { sessionId: LEAD_SID, taskId: leadId, delta: (l.message.content[0] as { text: string }).text, msgId: (l.message as { id: string }).id }, ['main-ai'], { source: 'session-runner', urgency: 'urgent' })
  }
}

/** The Stop hook's call, with the shape of the reply's last lines (words as "x", a card line whole). */
async function stop(tail: string): Promise<{ decision?: string; reason?: string }> {
  const r = await executeOp('open_items', { hook: 'stop', last_lines: tail }, { apiBase: `${base}/api/v1`, callerSid: LEAD_SID, origin: LOCAL_ORIGIN })
  expect(r.ok, JSON.stringify(r)).toBe(true)
  return (r as { result: { decision?: string; reason?: string } }).result
}

async function threads(): Promise<OrgThread[]> {
  const res = await fetch(`${base}/api/v1/tasks/${leadId}/threads`)
  expect(res.status).toBe(200)
  return ((await res.json()) as { threads: OrgThread[] }).threads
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

describe('the reply is the card', () => {
  it('his message, a reply with a table and its line: the thread list shows that reply as the description and the latest line', async () => {
    await setSwitches()
    const asRead = await typeIntoChat('How tall should the orchard fence be?')
    const fence = await filedUnder(asRead)
    expect(await opens('Orchard fence', 'Two metres for deer, not built yet.')).toBe(fence)
    const line = `<walnut-card thread="${fence}" state="answered" title="Orchard fence" latest="${LATEST}"/>`

    // The Stop check holds no turn for a latest line over its cap.
    const atStop = await stop(`x\n\nx\n\nx\n${line}`)
    expect(atStop.reason ?? '').not.toContain('latest')

    const reply = `${REPLY}\n\n${line}`
    await writeChat([{ type: 'user', text: asRead }, { type: 'assistant', text: reply }])
    bus.emit(EventNames.SESSION_RESULT, { sessionId: LEAD_SID, taskId: leadId, result: reply, isError: false }, ['main-ai', 'session-runner'], { source: 'session-runner' })

    await vi.waitFor(async () => {
      const t = (await threads()).find((x) => x.id === fence)!
      expect(t).toMatchObject({ state: 'answered', title: 'Orchard fence', replyWhole: REPLY, replyIs: 'reply' })
      expect(t.latest).toBeTruthy()
      expect(t.latest_at).toBeTruthy()
    }, { timeout: 20_000, interval: 300 })
    const t = (await threads()).find((x) => x.id === fence)!
    expect(REPLY.length).toBeGreaterThan(9_500)
    expect(t.reply!.length).toBeLessThanOrEqual(THREAD_REPLY_MAX)
    expect(REPLY.startsWith(t.reply!.slice(0, -1))).toBe(true)
    expect(widthUnits(t.latest!)).toBeLessThanOrEqual(LATEST_MAX)
    expect(t.latest!.endsWith('\u2026')).toBe(true)
    expect(JSON.stringify(t)).not.toContain('walnut-card')
    // Told once after the turn, on its next message: what was written, and the cap.
    await vi.waitFor(() => { expect(ridingLine(LEAD_SID, `card-line:${fence}:latest`)).toContain(`its latest line is ${widthUnits(LATEST)} width units`) }, { timeout: 10_000, interval: 200 })

    // The answer kept under his message is that reply, and the card shows it once.
    await vi.waitFor(async () => { expect((await threads()).find((x) => x.id === fence)!.messages[0].answer?.text).toBe(REPLY) }, { timeout: 20_000, interval: 300 })
    const card = cardView((await threads()).find((x) => x.id === fence)!, undefined, { reply: true })
    expect(card.summary).toMatchObject({ text: REPLY, whole: true })
    expect(card.unread).toEqual([])

    // An agent's reads stay within today's sizes: the bounded head, never the whole.
    const tail = 'The gate swings east.'
    for (const [name, args] of [['thread_get', { id: fence }], ['thread_list', {}], ['thread_list', { bodies: true }]] as const) {
      const r = await executeOp(name, { task: leadId, ...args }, { apiBase: `${base}/api/v1`, callerSid: LEAD_SID, origin: LOCAL_ORIGIN })
      expect(r.ok, JSON.stringify(r)).toBe(true)
      const said = JSON.stringify(agentAnswer(getOp(name)!, args, (r as { result: unknown }).result, false, 'mcp'))
      expect(said, name).not.toContain('replyWhole')
      expect(said, name).not.toContain(tail)
      expect(said.length, name).toBeLessThanOrEqual(ANSWER_CEILING_CHARS)
    }
    // The phone's read (answers cut) draws `reply`, the head: the whole stays home.
    const phone = await fetch(`${base}/api/v1/tasks/${leadId}/threads?open=1&answer_max=600`)
    expect(JSON.stringify(((await phone.json()) as { threads: OrgThread[] }).threads.find((x) => x.id === fence))).not.toContain('replyWhole')
  }, 60_000)

  it('a turn he did not start, ended on a message of lines only: the result above them in that turn is the description', async () => {
    const fence = (await threads()).find((x) => x.title === 'Orchard fence')!.id
    await new Promise((r) => setTimeout(r, 300))
    const RESULT = 'The posts are in along the whole north side, and the wire goes up tomorrow from the yard by the station.'
    const line = `<walnut-card thread="${fence}" state="answered"/>`
    // The reply with words, its line held by the Stop check; the turn then ends on the line again, alone.
    await writeChat([{ type: 'user', text: 'A trigger fired: the post delivery arrived.' }, { type: 'assistant', text: `${RESULT}\n\n${line}` }, { type: 'assistant', text: line }], Date.now() - 100)
    bus.emit(EventNames.SESSION_RESULT, { sessionId: LEAD_SID, taskId: leadId, result: line, isError: false }, ['main-ai', 'session-runner'], { source: 'session-runner' })
    await vi.waitFor(async () => {
      expect((await threads()).find((x) => x.id === fence)).toMatchObject({ state: 'answered', reply: RESULT, replyIs: 'reply' })
    }, { timeout: 20_000, interval: 300 })
  }, 60_000)

  // Review round 1 (M1): a line held at a Stop block keeps its part when the turn then ends on another thread's words and line.
  it('a line held at a Stop block, the turn then ending on words for another thread, keeps its part', async () => {
    const fence = (await threads()).find((x) => x.title === 'Orchard fence')!.id
    await new Promise((r) => setTimeout(r, 300))
    const asRead = await typeIntoChat('Separately: which seed potatoes should I order for spring?')
    const seeds = await filedUnder(asRead)
    expect(seeds).not.toBe(fence)
    expect(await opens('Seed potatoes', 'Which kinds for spring, not ordered yet.')).toBe(seeds)
    const RESULT2 = 'The gate is hung and swings east; the latch is on the inside.'
    const fenceLine = `<walnut-card thread="${fence}" state="answered"/>`
    // The Stop check sees the fence line only: a line is owed for the seeds message, so it holds.
    await stop(`x\n\n${fenceLine}`)
    const seedsLine = `<walnut-card thread="${seeds}" state="answered"/>`
    const FINAL = `Seed potatoes: order Charlotte and Pink Fir Apple, about 5 kg.\n\n${seedsLine}`
    await writeChat([{ type: 'user', text: asRead }, { type: 'assistant', text: `${RESULT2}\n\n${fenceLine}` }, { type: 'assistant', text: FINAL }], Date.now() - 100)
    bus.emit(EventNames.SESSION_RESULT, { sessionId: LEAD_SID, taskId: leadId, result: FINAL, isError: false }, ['main-ai', 'session-runner'], { source: 'session-runner' })
    await vi.waitFor(async () => {
      expect((await threads()).find((x) => x.id === seeds)).toMatchObject({ replyIs: 'reply' })
      expect(descriptionOf((await threads()).find((x) => x.id === fence)!)).toBe(RESULT2)
    }, { timeout: 20_000, interval: 300 })
  }, 60_000)

  // Review round 1 (M2): a turn ending on a placement line alone never gives another thread's result to its card.
  it('a placement line alone after another thread\'s result and line: that result stays off its card', async () => {
    const fence = (await threads()).find((x) => x.title === 'Orchard fence')!.id
    await new Promise((r) => setTimeout(r, 300))
    const asRead = await typeIntoChat('And which onions for the north bed?')
    const onions = await filedUnder(asRead)
    expect(onions).not.toBe(fence)
    expect(await opens('North bed onions', 'Which onions for the north bed, not picked yet.')).toBe(onions)
    const RESULT3 = 'The gate latch is fitted and the hinge oiled.'
    const fenceLine = `<walnut-card thread="${fence}" state="answered"/>`
    await stop(`x\n\n${fenceLine}`)
    const FINAL = `<walnut-card thread="${onions}" state="working" title="North bed onions" apart="another subject"/>`
    await writeChat([{ type: 'user', text: asRead }, { type: 'assistant', text: `${RESULT3}\n\n${fenceLine}` }, { type: 'assistant', text: FINAL }], Date.now() - 100)
    bus.emit(EventNames.SESSION_RESULT, { sessionId: LEAD_SID, taskId: leadId, result: FINAL, isError: false }, ['main-ai', 'session-runner'], { source: 'session-runner' })
    await vi.waitFor(async () => {
      expect((await threads()).find((x) => x.id === onions)!.title).toBe('North bed onions')
      expect(descriptionOf((await threads()).find((x) => x.id === fence)!)).toBe(RESULT3)
    }, { timeout: 20_000, interval: 300 })
    expect((await threads()).find((x) => x.id === onions)!.reply ?? '').not.toContain('latch')
  }, 60_000)
})
