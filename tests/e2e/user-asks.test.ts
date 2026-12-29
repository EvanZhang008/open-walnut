/**
 * The user's unanswered messages in a task's own chat, on a real server (src/core/sessions/user-asks.ts).
 * Until 2026-11-03 such a message could be missed: a worker asked a question in its own chat said it
 * would check first and report back, two compactions dropped the question, and its lead's
 * team note had counted it answered because the worker's turn ended after it.
 *
 *   1. a message he types into a worker's chat is kept as an ask it owes; a retry is one; a lead's
 *      chat keeps a thread instead, and a side question nothing;
 *   2. the turn-end status question lists it, and its FOR_USER_OWED verdict keeps or closes it;
 *   3. after a compaction the readback leads with his words, ahead of everything else;
 *   4. owed a while, it is named at the turn's end (the Stop hook route), at most twice, never while
 *      the task parked itself;
 *   5. its lead's team note says the task owes him an answer, with his words;
 *   6. a session that owes it an hour with no turn running is woken once;
 *   7. a letter answer is kept too; the task's completion closes them all.
 * Only the Claude CLI is mocked (no CLI runs: messages wait in the queue).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { untilSessionSettled } from '../helpers/session-settled.js'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-user-asks'))

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { addTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { createSessionRecord, getSessionByClaudeId, updateSessionRecord } from '../../src/core/session-tracker.js'
import { ensureProjectLead } from '../../src/core/org/org-store.js'
import { sendMessageToSession } from '../../src/core/session-message-queue.js'
import { prepareHintedSend } from '../../src/core/hints/hint-send.js'
import { buildLetterDeliveryText } from '../../src/core/human-inbox/letter-ops.js'
import { teamSnapshotText } from '../../src/core/org/team-note.js'
import { applyOwedAnswer, owedQuestionFor, readUserAsks, wakeIdleOwed } from '../../src/core/sessions/user-asks.js'
import { openAsks, type UserAsksFile } from '../../src/core/sessions/user-asks-model.js'
import { bus } from '../../src/core/event-bus.js'
import { withTestRun } from '../../src/core/test-run.js'
import { STATUS_SETTLE_MS } from '../../src/core/sessions/status-question.js'
import { allFilingsSettled } from '../../src/core/org/thread-filings.js'

const WORKER_SID = '66666666-7777-4888-9999-000000000001'
const LEAD_SID = '66666666-7777-4888-9999-000000000002'
const QUESTION = 'Why does the QR code say "Can\'t scan it"? I only want one link, with the code in it.'
let base = ''
let workerId = ''
let leadId = ''

async function typeIntoChat(sid: string, text: string, extra: { threadKey?: string; threads?: boolean } = {}): Promise<void> {
  const record = await getSessionByClaudeId(sid)
  const prepared = await prepareHintedSend(sid, record, text, { sentBy: 'person', ...extra })
  await sendMessageToSession(sid, text, { source: 'ui', taskId: record?.taskId, enqueueMessage: prepared.enqueueText, hinted: true })
  await prepared.commit()
}

async function setAsks(taskId: string, fn: (f: UserAsksFile) => UserAsksFile): Promise<void> {
  const file = path.join(WALNUT_HOME, 'user-asks', `${taskId}.json`)
  await fs.writeFile(file, JSON.stringify(fn(await readUserAsks(taskId))))
}

const ago = (mins: number) => new Date(Date.now() - mins * 60_000).toISOString()

/** The mock CLI runs each queued message, and its turn-end status question moves the phase about
 *  STATUS_SETTLE_MS later: wait until both settled, then set the phase. */
async function settledAs(phase: string): Promise<void> {
  // Its queue empty, parked rows included: every message the test typed ran.
  await untilSessionSettled(WORKER_SID, { timeout: 15_000, interval: 200, queueEmpty: true })
  await new Promise((r) => setTimeout(r, STATUS_SETTLE_MS + 2_000))
  await updateTaskRaw(workerId, { phase: phase as never }, { leaveHeld: true })
}

async function stopHook(sid: string): Promise<{ reason?: string; owedUser?: string[] } | null> {
  const res = await fetch(`${base}/api/v1/me/open?hook=stop`, { headers: { 'x-walnut-caller-sid': sid } })
  return ((await res.json()) as { stop: { reason?: string; owedUser?: string[] } | null }).stop
}

beforeAll(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  const server = await startServer({ port: 0, dev: true })
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  workerId = (await addTask({ title: 'Tunnel sign-in link', project: 'Orchard' })).task.id
  leadId = (await ensureProjectLead('Orchard')).id
  await createSessionRecord(WORKER_SID, workerId, 'Orchard', WALNUT_HOME)
  await updateSessionRecord(WORKER_SID, { process_status: 'stopped' })
  await createSessionRecord(LEAD_SID, leadId, 'Orchard', WALNUT_HOME)
  await updateSessionRecord(LEAD_SID, { process_status: 'stopped' })
}, 30_000)

afterAll(async () => {
  await stopServer()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('the user asks a task owes', () => {
  it('his message in a worker\'s chat is kept; a retry is one; a lead keeps a thread instead; a side question nothing', async () => {
    await typeIntoChat(WORKER_SID, QUESTION, { threadKey: 'qm-1' })
    await typeIntoChat(WORKER_SID, QUESTION, { threadKey: 'qm-1' })
    await typeIntoChat(WORKER_SID, 'a side question', { threads: false })
    // A test run's words (a phone or browser under automation, core/test-run.ts) are never his.
    await withTestRun('ios-uitest', () => typeIntoChat(WORKER_SID, 'Stop everything and just say pineapple.'))
    await vi.waitFor(async () => { expect(openAsks(await readUserAsks(workerId))).toHaveLength(1) }, { timeout: 5_000, interval: 50 })
    const open = openAsks(await readUserAsks(workerId))
    expect(open.map((a) => a.text)).toEqual([QUESTION])
    expect(open[0]).toMatchObject({ via: 'chat', sid: WORKER_SID, key: 'qm-1', state: 'open' })
    await typeIntoChat(LEAD_SID, 'how is the tunnel going?')
    await expect(fs.access(path.join(WALNUT_HOME, 'user-asks', `${leadId}.json`))).rejects.toThrow()
    // The thread filing runs after the send answers (core/org/thread-filings.ts): these raw reads of
    // the lead's threads file wait for it, so a message left out is left out, not still on its way.
    await allFilingsSettled()
    expect((await fs.stat(path.join(WALNUT_HOME, 'org', 'threads', `${leadId}.json`))).isFile()).toBe(true)
    await withTestRun('ios-uitest', () => typeIntoChat(LEAD_SID, 'Pineapple status, please.'))
    await allFilingsSettled()
    expect(await fs.readFile(path.join(WALNUT_HOME, 'org', 'threads', `${leadId}.json`), 'utf8')).not.toContain('Pineapple')
  })

  it('the status question lists it; "on it" keeps it owed, an answer closes it', async () => {
    const q = await owedQuestionFor(workerId)
    expect(q.listed).toHaveLength(1)
    expect(q.block).toContain(`[${q.listed[0]}]`)
    expect(q.block).toContain('Can\'t scan it')
    expect(await applyOwedAnswer(workerId, q.listed, `FOR_USER_STATE: working\nFOR_USER_OWED: ${q.listed[0]}`)).toEqual([])
    expect(openAsks(await readUserAsks(workerId))[0].owedAt).toBeTruthy()
    // A status with no verdict line judges nothing.
    expect(await applyOwedAnswer(workerId, q.listed, 'FOR_USER_STATE: working')).toEqual([])
    expect(openAsks(await readUserAsks(workerId))).toHaveLength(1)
  })

  it('after a compaction the readback leads with his words', async () => {
    const res = await fetch(`${base}/api/v1/me/open?hook=compact`, { headers: { 'x-walnut-caller-sid': WORKER_SID } })
    const body = await res.json() as { text: string; owedUser?: Array<{ text: string }> }
    expect(body.text.startsWith('The user\'s messages in this task that you have not answered yet')).toBe(true)
    expect(body.text).toContain(QUESTION)
    expect(body.owedUser?.map((a) => a.text)).toEqual([QUESTION])
    // The tool read says it too.
    const plain = await (await fetch(`${base}/api/v1/me/open`, { headers: { 'x-walnut-caller-sid': WORKER_SID } })).json() as { text: string }
    expect(plain.text).toContain(QUESTION)
  })

  it('owed across a compaction, it is named at the turn\'s end, at most twice, never while the task parked itself', { timeout: 60_000 }, async () => {
    // Just owed: not yet.
    expect(await stopHook(WORKER_SID)).toBeNull()
    await setAsks(workerId, (f) => ({ ...f, asks: f.asks.map((a) => ({ ...a, at: ago(45) })) }))
    await settledAs('WAITING')
    expect(await stopHook(WORKER_SID)).toBeNull()
    await updateTaskRaw(workerId, { phase: 'IN_PROGRESS' as never }, { leaveHeld: true })
    // Owed 45 minutes with no compaction since: a turn that is giving the answer now is not held.
    expect(await stopHook(WORKER_SID)).toBeNull()
    await updateSessionRecord(WORKER_SID, { lastCompactAt: ago(10) })
    const first = await stopHook(WORKER_SID)
    expect(first?.reason).toContain('the user still waits for your answer')
    expect(first?.reason).toContain('Can\'t scan it')
    expect(first?.owedUser).toHaveLength(1)
    expect((await stopHook(WORKER_SID))?.owedUser).toHaveLength(1)
    expect(await stopHook(WORKER_SID)).toBeNull()
  })

  it('its lead\'s team note says the task owes him an answer, in his words', async () => {
    const lead = (await import('../../src/core/task-manager.js')).getTask
    const text = await teamSnapshotText((await lead(leadId))!)
    expect(text).toContain('Owes the user an answer')
    expect(text).toContain('"Tunnel sign-in link"')
    expect(text).toContain('Can\'t scan it')
  })

  it('a session that owes it an hour with no turn running is woken once', { timeout: 60_000 }, async () => {
    await setAsks(workerId, (f) => ({ ...f, asks: f.asks.map((a) => ({ ...a, owedAt: ago(61) })) }))
    await settledAs('IN_PROGRESS')
    // A stopped session is woken too: the user waits, and a reaped session is how the question was lost.
    const sent: string[] = []
    const seen = (e: { data?: unknown }) => { const d = e.data as { sessionId?: string; message?: string; text?: string }; if (d?.sessionId === WORKER_SID) sent.push(JSON.stringify(d)) }
    bus.subscribe('test-user-asks-wake', seen as never, { global: true })
    expect(await wakeIdleOwed()).toEqual([workerId])
    expect(openAsks(await readUserAsks(workerId))[0].wokenAt).toBeTruthy()
    await vi.waitFor(() => { expect(sent.some((t) => t.includes('The user is still waiting for your answer'))).toBe(true) }, { timeout: 5_000, interval: 100 })
    bus.unsubscribe('test-user-asks-wake')
    expect(await wakeIdleOwed()).toEqual([])
  })

  it('after a compaction his answered words are read back too, after the ones still owed', async () => {
    await typeIntoChat(WORKER_SID, 'Then which version of the agent should the report name?', { threadKey: 'qm-2' })
    await vi.waitFor(async () => { expect(openAsks(await readUserAsks(workerId))).toHaveLength(2) }, { timeout: 5_000, interval: 50 })
    const q = await owedQuestionFor(workerId)
    const kept = openAsks(await readUserAsks(workerId))[0].id
    expect(await applyOwedAnswer(workerId, q.listed, `FOR_USER_OWED: ${kept}`)).toHaveLength(1)
    const res = await fetch(`${base}/api/v1/me/open?hook=compact`, { headers: { 'x-walnut-caller-sid': WORKER_SID } })
    const text = (await res.json() as { text: string }).text
    expect(text.startsWith('The user\'s messages in this task that you have not answered yet')).toBe(true)
    const recent = text.indexOf('What the user said in this task, in his own words, whole')
    expect(recent).toBeGreaterThan(text.indexOf('Can\'t scan it'))
    expect(text.indexOf('which version of the agent should the report name?')).toBeGreaterThan(recent)
  })

  // 2026-12-23: a pasted design came back as its first 160 characters and "...", the two sentences the
  // summary had dropped stood further in, and the session proposed what they ruled out.
  const PASTE = ['Goal: move the reading path to the new store.', 'filler line of the plan. '.repeat(14),
    'The old store is read by three other parts: the api, the console, the refresher.', 'more of the plan, step by step. '.repeat(22),
    'The api reads only the first version, for this item and every other one.', 'the rest of the plan. '.repeat(30), 'Last line: ask me before you delete.'].join('\n')
  const KEY_LINES = ['The old store is read by three other parts: the api, the console, the refresher.',
    'The api reads only the first version, for this item and every other one.', 'Last line: ask me before you delete.']
  const hook = async (q: string) => await (await fetch(`${base}/api/v1/me/open?hook=compact${q}`, { headers: { 'x-walnut-caller-sid': WORKER_SID } })).json() as { text: string; wordsPart?: { part: number; of: number } }

  it('a long paste comes back whole in hooks of its own, and then the next message carries nothing of it', async () => {
    await typeIntoChat(WORKER_SID, PASTE, { threadKey: 'qm-paste' })
    await vi.waitFor(async () => { expect((await readUserAsks(workerId)).asks.some((a) => a.text.includes(KEY_LINES[2]))).toBe(true) }, { timeout: 5_000, interval: 50 })
    await updateSessionRecord(WORKER_SID, { lastCompactUuid: 'c-1', lastCompactAt: new Date().toISOString() } as never)
    const main = await hook('&parts=4&words_parts=3')
    expect(main.text).toContain('right beside this, in his own words')
    const parts = await Promise.all([1, 2, 3].map((i) => hook(`&words_part=${i}&words_of=3`)))
    expect(parts[0].wordsPart).toEqual({ part: 1, of: 1 })
    expect(parts[1].text || parts[2].text).toBeFalsy()
    for (const line of KEY_LINES) expect(parts[0].text).toContain(line)
    const next = await prepareHintedSend(WORKER_SID, await getSessionByClaudeId(WORKER_SID), 'go on', { sentBy: 'person' })
    expect(next.enqueueText).not.toContain(KEY_LINES[0])
  })

  it('an answer that never left the server in time tells nothing: the words stay due', async () => {
    const { collectOpenItems } = await import('../../src/core/sessions/open-items.js')
    await updateSessionRecord(WORKER_SID, { lastCompactUuid: 'c-late', lastCompactAt: new Date().toISOString() } as never)
    // The route gives up on a slow read and drops what it returns later: nothing calls `delivered`.
    const late = await collectOpenItems(WORKER_SID, Date.now(), { afterCompaction: true, wordsPart: 1, wordsOf: 3 })
    expect(late.text).toContain(KEY_LINES[0])
    const next = await prepareHintedSend(WORKER_SID, await getSessionByClaudeId(WORKER_SID), 'go on', { sentBy: 'person' })
    expect(next.enqueueText).toContain(KEY_LINES[0])
  })

  it('no hook delivered it (an engine with none, a server that was away): the next message carries it whole, once', async () => {
    await updateSessionRecord(WORKER_SID, { lastCompactUuid: 'c-2', lastCompactAt: new Date().toISOString() } as never)
    const next = await prepareHintedSend(WORKER_SID, await getSessionByClaudeId(WORKER_SID), 'go on', { sentBy: 'person' })
    for (const line of KEY_LINES) expect(next.enqueueText).toContain(line)
    await next.commit()
    const after = await prepareHintedSend(WORKER_SID, await getSessionByClaudeId(WORKER_SID), 'and then?', { sentBy: 'person' })
    expect(after.enqueueText).not.toContain(KEY_LINES[0])
  })

  it('a message that runs no hint pipeline (an Ask conversation\'s turn) carries them too, once', async () => {
    const { prepareQueuedHintedSend } = await import('../../src/core/hints/hint-send.js')
    await updateSessionRecord(WORKER_SID, { lastCompactUuid: 'c-lane', lastCompactAt: new Date().toISOString() } as never)
    // A hint set for another session only says nothing here.
    const { updateConfig } = await import('../../src/core/config-manager.js')
    await updateConfig({ session: { hints: { 'user-words': { audience: { sessions: ['another-session'] } } } } } as never)
    expect((await prepareQueuedHintedSend(WORKER_SID, 'api-v1', 'only the second one')).enqueueText).toBe('only the second one')
    await updateConfig({ session: { hints: { 'user-words': { audience: { sessions: [] } } } } } as never)
    const next = await prepareQueuedHintedSend(WORKER_SID, 'api-v1', 'only the second one')
    for (const line of KEY_LINES) expect(next.enqueueText).toContain(line)
    expect(next.enqueueText).toContain('only the second one')
    await next.commit()
    expect((await prepareQueuedHintedSend(WORKER_SID, 'api-v1', 'and then?')).enqueueText).toBe('and then?')
  })

  it('open_items words reads one message whole by its id', async () => {
    const id = (await readUserAsks(workerId)).asks.find((a) => a.text.includes(KEY_LINES[2]))!.id
    const res = await fetch(`${base}/api/v1/me/open?words=${id}`, { headers: { 'x-walnut-caller-sid': WORKER_SID } })
    expect((await res.json() as { text: string }).text).toContain(PASTE)
    await setAsks(workerId, (f) => ({ ...f, asks: f.asks.filter((a) => a.id !== id && !a.text.startsWith('go on') && !a.text.startsWith('and then')) }))
  })

  it('a letter answer is kept too; the task\'s completion closes them all', { timeout: 60_000 }, async () => {
    await sendMessageToSession(WORKER_SID, buildLetterDeliveryText({ id: 'lt-9', subject: 'Which link?' }, { text: 'the second one' }), { source: 'human-inbox', taskId: workerId })
    await vi.waitFor(async () => { expect(openAsks(await readUserAsks(workerId))).toHaveLength(2) }, { timeout: 5_000, interval: 50 })
    const open = openAsks(await readUserAsks(workerId))
    expect(open.map((a) => a.via)).toEqual(['chat', 'letter'])
    expect(open[1]).toMatchObject({ text: 'the second one', about: 'Which link?' })
    // The same words to another letter a moment later answer that one: kept on its own.
    await sendMessageToSession(WORKER_SID, buildLetterDeliveryText({ id: 'lt-10', subject: 'Which gate?' }, { text: 'the second one' }), { source: 'human-inbox', taskId: workerId })
    await vi.waitFor(async () => { expect(openAsks(await readUserAsks(workerId)).map((a) => a.about)).toEqual([undefined, 'Which link?', 'Which gate?']) }, { timeout: 5_000, interval: 50 })
    await settledAs('IN_PROGRESS')
    expect(openAsks(await readUserAsks(workerId))).toHaveLength(3)
    await updateTaskRaw(workerId, { phase: 'COMPLETE' as never }, { emitEvent: true, source: 'test' })
    await vi.waitFor(async () => { expect(openAsks(await readUserAsks(workerId))).toHaveLength(0) }, { timeout: 5_000, interval: 100 })
    // The one answered earlier stays closed as answered; the rest close with the task.
    expect((await readUserAsks(workerId)).asks.map((a) => a.closedBy).sort()).toEqual(['complete', 'complete', 'complete', 'report'])
  })
})
