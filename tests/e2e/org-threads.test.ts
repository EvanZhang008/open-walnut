/**
 * An Org node's Threads on a real server (src/core/org/thread-capture.ts, threads-model.ts,
 * routes src/web/routes/org-threads-v1.ts): the user's own requests to a lead, one thread per
 * subject (2026-11-01, the user: "if my multiple ask is about the same thread, add it below that
 * thread").
 *
 *   1. a message the user types into the lead's chat is filed as a thread, and the same message
 *      tells the lead which one (the `threads` hint), with no turn of its own;
 *   2. a second ask: its own thread at first, the first named as open with how to merge; the lead
 *      merges it (`merge_into`), writer recorded; a wrong merge is split back out;
 *   3. a Follow up names its thread: filed there; a retry of the same words is one message;
 *   4. the user's Acknowledge closes it, the lead is told once on his next message; asking again
 *      through the closed thread's Follow up opens that thread again;
 *   5. a letter he answers with a note is filed too, a choice alone is not;
 *   6. a worker keeps no Threads: its chat files nothing and its routes refuse;
 *   7. the lead's chat reply lands under his message by itself when its turn ends (the transcript
 *      on disk), and the lead cannot close that thread until he reacts (2026-11-01, the user: "I
 *      had not replied ... you cannot remove it"); then it can;
 *   8. a thread the lead opens itself (thread_create) takes his reply typed through its Follow up;
 *      a closed thread leaves the open list and is counted instead.
 * Only the Claude CLI is mocked (no CLI runs: the messages wait in the queue), and the local
 * daemon's file reader is served from the test's own Claude home.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-org-threads'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { CLAUDE_HOME, WALNUT_HOME } from '../../src/constants.js'
import { encodeProjectPath } from '../../src/core/session-history.js'
import { bus, EventNames } from '../../src/core/event-bus.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { sessionRunner } from '../../src/providers/claude-code-session.js'
import { addTask, listTasksByIds } from '../../src/core/task-manager.js'
import { createSessionRecord, getSessionByClaudeId, updateSessionRecord } from '../../src/core/session-tracker.js'
import { ensureProjectLead } from '../../src/core/org/org-store.js'
import { getQueue, markProcessing, removeProcessed, markNextProcessing, sendMessageToSession } from '../../src/core/session-message-queue.js'
import { prepareHintedSend } from '../../src/core/hints/hint-send.js'
import { buildLetterDeliveryText } from '../../src/core/human-inbox/letter-ops.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'
import { DaemonConnection } from '../../src/providers/daemon-connection.js'
import { _resetFollowUpIntents } from '../../src/core/org/thread-follow-up-intent.js'
import { allFilingsSettled, setFilingWaitForTests, unusedFilingReservations } from '../../src/core/org/thread-filings.js'
import { choiceOptions } from '../helpers/choice-card.js'

const LEAD_SID = '55555555-6666-4777-8888-999999999999'
const WORKER_SID = '55555555-6666-4777-8888-000000000001'
let base = ''
let leadId = ''
let workerId = ''

/** The web send's own steps (routes/session-chat.ts): hints composed, queued, then committed. */
async function typeIntoChat(sid: string, text: string, threadId?: string, extra: { threadKey?: string; threads?: boolean } = {}): Promise<string> {
  const record = await getSessionByClaudeId(sid)
  const unused = unusedFilingReservations()
  const prepared = await prepareHintedSend(sid, record, text, { sentBy: 'person', ...(threadId ? { threadId } : {}), ...extra })
  await sendMessageToSession(sid, text, { source: 'ui', taskId: record?.taskId, enqueueMessage: prepared.enqueueText, hinted: true })
  await prepared.commit()
  // The send never waits for the filing it reserved (core/org/thread-filings.ts): a queueing that read
  // the node's threads would sit until the reservation ended unused, and count here. The wait is 15 s in this
  // file (beforeAll): a sound send that takes over the 2 s of production is filed all the same, and is no failure.
  expect(unusedFilingReservations()).toBe(unused)
  return prepared.enqueueText
}

async function threads(id = leadId): Promise<OrgThread[]> {
  const res = await fetch(`${base}/api/v1/tasks/${id}/threads`)
  expect(res.status).toBe(200)
  return ((await res.json()) as { threads: OrgThread[] }).threads
}

/** Its threads but the closed records merges left (core/org/thread-merged-record.ts). */
async function liveThreads(id = leadId): Promise<OrgThread[]> {
  return (await threads(id)).filter((t) => !t.mergedInto)
}

async function patch(id: string, body: unknown, sid?: string): Promise<Response> {
  return fetch(`${base}/api/v1/tasks/${leadId}/threads/${id}`, {
    method: 'PATCH', headers: { 'content-type': 'application/json', ...(sid ? { 'x-walnut-caller-sid': sid } : {}) }, body: JSON.stringify(body),
  })
}

/** His message is chat until a thread takes it: the lead's thread_create from his chat, naming this one message by its number. */
async function takeFromChat(text: string, title: string): Promise<{ thread: OrgThread; words: string; open_threads?: string[] }> {
  const req = (await threads()).flatMap((t) => t.messages).find((m) => m.text === text)?.req
  expect(req, `his message "${text}" holds a number`).toBeTruthy()
  const res = await fetch(`${base}/api/v1/tasks/${leadId}/threads/open`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-walnut-caller-sid': LEAD_SID },
    body: JSON.stringify({ from: 'chat', title, messages: [`#${req}`], separate_reason: `${title} is a matter of its own` }),
  })
  expect(res.status, await res.clone().text()).toBe(201)
  return res.json() as Promise<{ thread: OrgThread; words: string; open_threads?: string[] }>
}

/** The lead's session takes what waits in its queue, as its CLI does before it answers: no turn runs in this file, and words written before the lead has his line answer nothing. */
async function leadReads(): Promise<void> {
  const rows = await markProcessing(LEAD_SID)
  await removeProcessed(LEAD_SID, rows.map((r) => r.id))
}

/** The lead answers him on a thread: only then is there something of its to acknowledge. */
async function leadAnswers(id: string, reply: string): Promise<void> {
  // Its words answer a line of his it has seen, so its CLI (none runs here) takes what waits in its queue first.
  for (let rows = await markNextProcessing(LEAD_SID); rows.length; rows = await markNextProcessing(LEAD_SID)) await removeProcessed(LEAD_SID, rows.map((r) => r.id))
  const res = await patch(id, { state: 'answered', reply }, LEAD_SID)
  expect(res.status, await res.clone().text()).toBe(200)
}

/**
 * Writes the lead's chat (Claude's JSONL) as its CLI would: every row stamped when it is written,
 * so before the turn's result that follows. A row stamped ahead of the turn's end reads as a turn
 * still talking (thread-answers.ts answersIn `wholeUntil`) and is rightly not kept; these rows were
 * once stamped 50 and 100 ms after his message, which failed whenever the steps between filing it
 * and the turn's result took less than that (CI, 2026-11-06).
 */
async function writeLeadChat(rows: Array<{ type: 'user' | 'assistant'; uuid: string; text: string }>, append = false): Promise<void> {
  const lines = rows.map((r) => ({
    type: r.type, uuid: r.uuid, timestamp: new Date().toISOString(),
    message: r.type === 'user'
      ? { role: 'user', content: [{ type: 'text', text: r.text }] }
      : { id: `msg-${r.uuid}`, role: 'assistant', content: [{ type: 'text', text: r.text }] },
  }))
  const dir = path.join(CLAUDE_HOME, 'projects', encodeProjectPath(WALNUT_HOME))
  await fs.mkdir(dir, { recursive: true })
  const body = lines.map((l) => JSON.stringify(l)).join('\n') + '\n'
  await (append ? fs.appendFile : fs.writeFile)(path.join(dir, `${LEAD_SID}.jsonl`), body)
}

const hintOf = (text: string) => /Walnut \(threads\):([\s\S]*?)<\/system-reminder>/.exec(text)?.[1] ?? ''

beforeAll(async () => {
  setFilingWaitForTests(15_000)
  // These cases send his messages seconds apart to open separate threads: the windows that join a
  // message to the conversation he is on are off here, and on in their own case at the end.
  process.env.WALNUT_THREAD_JOIN_SECS = '0'
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  vi.spyOn(sessionRunner as unknown as { processNext(sessionId: string, mode?: string): Promise<void> }, 'processNext').mockResolvedValue(undefined)
  const server = await startServer({ port: 0, dev: true })
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  workerId = (await addTask({ title: 'Hint labels', project: 'Garden' })).task.id
  leadId = (await ensureProjectLead('Garden')).id
  await createSessionRecord(LEAD_SID, leadId, 'Garden', WALNUT_HOME)
  await updateSessionRecord(LEAD_SID, { process_status: 'stopped' })
  await createSessionRecord(WORKER_SID, workerId, 'Garden', WALNUT_HOME)
  await updateSessionRecord(WORKER_SID, { process_status: 'stopped' })
})

afterAll(async () => {
  setFilingWaitForTests()
  delete process.env.WALNUT_THREAD_JOIN_SECS
  await stopServer()
  vi.restoreAllMocks()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('Org Threads', () => {
  let first: OrgThread
  let second: OrgThread

  it('a message typed into the lead\'s chat is chat until a thread takes it, and the same message says so; the lead\'s thread takes it', async () => {
    const sent = await typeIntoChat(LEAD_SID, '[Images attached — use the Read tool to view them]\n- /tmp/open-walnut/images/1-a.png\n\nThe Org page is a mess: add a Threads view, one per request')
    const list = await threads()
    expect(list).toHaveLength(1)
    // Held on its own while the turn runs, on no card of his.
    const held = list[0] as OrgThread & { shown?: boolean }
    expect(held.shown).toBe(false)
    expect(held.title).toBe('The Org page is a mess: add a Threads view, one per request')
    expect(held.state).toBe('new')
    expect(held.messages[0]).toMatchObject({ via: 'chat', images: ['/tmp/open-walnut/images/1-a.png'] })
    // Told in the message itself: no turn of its own, no other queue row.
    expect(hintOf(sent)).toContain('his message (#1) is chat until a thread takes it.')
    expect(hintOf(sent), 'no thread id offered').not.toMatch(/th-[0-9a-f]{6,}/)
    expect((await getQueue(LEAD_SID))).toHaveLength(1)
    first = (await takeFromChat(held.messages[0].text, 'Threads view')).thread
    expect(first.messages.map((m) => m.text)).toEqual([held.messages[0].text])
    expect(await threads()).toHaveLength(1)
    // On disk where the store says.
    const disk = JSON.parse(await fs.readFile(path.join(WALNUT_HOME, 'org', 'threads', `${leadId}.json`), 'utf8')) as { threads: OrgThread[] }
    expect(disk.threads.map((t) => t.id)).toEqual([first.id])
  })

  it('a second ask about the same subject: the thread that takes it is told the open one and how to merge; the lead merges it, and a wrong merge splits back out', async () => {
    await typeIntoChat(LEAD_SID, 'and asks about the same thing go under one thread')
    const took = await takeFromChat('and asks about the same thing go under one thread', 'One thread per subject')
    second = took.thread
    expect(second.id).not.toBe(first.id)
    expect(took.open_threads?.join('\n')).toContain(first.id)
    expect(took.open_threads?.join('\n')).toContain(`"${first.title}"`)
    expect(took.words).toContain(`thread_update {"id":"${second.id}","merge_into":"<its id>"}`)
    // The lead's session puts it under the first thread and titles it.
    const merged = await patch(second.id, { merge_into: first.id }, LEAD_SID)
    expect(merged.status).toBe(200)
    expect((await patch(first.id, { title: 'Org: Threads view', state: 'working', add_tasks: [workerId] }, LEAD_SID)).status).toBe(200)
    let list = await liveThreads()
    expect(list).toHaveLength(1)
    expect(list[0].messages.map((m) => m.text)).toEqual(['The Org page is a mess: add a Threads view, one per request', 'and asks about the same thing go under one thread'])
    expect(list[0]).toMatchObject({ title: 'Org: Threads view', titled: true, state: 'working', tasks: [workerId], by: `task:${leadId}` })
    // The user splits a message the lead merged wrongly.
    const res = await fetch(`${base}/api/v1/tasks/${leadId}/threads/${first.id}/split`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ message: list[0].messages[1].id }),
    })
    expect(res.status).toBe(201)
    list = await liveThreads()
    expect(list).toHaveLength(2)
    const split = list.find((t) => t.id !== first.id)!
    expect(split.by).toBe('human')
    // And merges back, as the lead would after hearing it.
    expect((await patch(split.id, { merge_into: first.id }, LEAD_SID)).status).toBe(200)
    expect(await liveThreads()).toHaveLength(1)
    // Each merge left its closed record, pointing at the thread it went into.
    expect((await threads()).filter((t) => t.mergedInto).map((t) => t.mergedInto!.id)).toEqual([first.id, first.id])
  })

  it('a Follow up is filed under its thread; a retry of one send is one message; a side question and a Retry file nothing', async () => {
    const sent = await typeIntoChat(LEAD_SID, 'also show pictures in the thread', first.id, { threadKey: 'qm-phone-1' })
    expect(hintOf(sent)).toContain(`follow-up in thread ${first.id}`)
    // The phone retries the same send (same qm- id): filed once, and the lead hears it is a repeat.
    const retry = await typeIntoChat(LEAD_SID, 'also show pictures in the thread', first.id, { threadKey: 'qm-phone-1' })
    expect(hintOf(retry)).toContain('already filed under thread')
    await typeIntoChat(LEAD_SID, 'a side question beside the chat', undefined, { threads: false })
    const list = await liveThreads()
    expect(list).toHaveLength(1)
    expect(list[0].messages.map((m) => m.via)).toEqual(['chat', 'chat', 'follow-up'])
  })

  it('Acknowledge closes it once he is answered; the lead hears once; asking again through it opens that thread again', async () => {
    // His follow-up has no answer yet: nothing to acknowledge, and it stays open.
    const early = await patch(first.id, { close: 'acked' })
    expect([early.status, ((await early.json()) as { error?: { code?: string } }).error?.code]).toEqual([409, 'no_answer'])
    await leadReads()
    await leadAnswers(first.id, 'The Threads view is there, one row per request, with its pictures.')
    expect((await patch(first.id, { close: 'acked' })).status).toBe(200)
    expect((await threads())[0].closed).toMatchObject({ how: 'acked', by: 'human' })
    const next = await typeIntoChat(LEAD_SID, 'Rich output should not be built in')
    expect(hintOf(next)).toContain(`Closed since: ${first.id} (by him)`)
    const after = await typeIntoChat(LEAD_SID, 'one more, unrelated')
    expect(hintOf(after)).not.toContain('Closed since')
    const before = (await threads()).length
    // 2026-12-19: his reply on a closed card opens that card again, whoever closed it and however long ago.
    const again = await typeIntoChat(LEAD_SID, 'the Threads view lost my pictures', first.id)
    expect(hintOf(again)).toContain(`follow-up in thread ${first.id}`)
    expect(hintOf(again)).toContain('open again')
    const list = await threads()
    expect(list).toHaveLength(before)
    expect(list.find((t) => t.follows === first.id)).toBeUndefined()
    const reopened = list.find((t) => t.id === first.id)!
    expect(reopened.closed).toBeUndefined()
    expect(reopened.messages.at(-1)?.text).toBe('the Threads view lost my pictures')
  })

  it('a letter answered with a note is filed; a choice alone is not', async () => {
    const before = (await threads()).length
    await sendMessageToSession(LEAD_SID, buildLetterDeliveryText({ id: 'lt-1', subject: 'Website: ten designs' }, { choice: 'Pick', text: 'combine 1 and 10' }), { source: 'human-inbox', taskId: leadId })
    await sendMessageToSession(LEAD_SID, buildLetterDeliveryText({ id: 'lt-2', subject: 'Deploy now?' }, { choice: 'Yes' }), { source: 'human-inbox', taskId: leadId })
    const list = await threads()
    expect(list).toHaveLength(before + 1)
    const letter = list.find((t) => t.messages[0].via === 'letter')
    expect(letter?.messages[0]).toMatchObject({ text: 'combine 1 and 10', about: 'Website: ten designs' })
    // The queued letter answer carries the hint too.
    const row = (await getQueue(LEAD_SID)).find((m) => m.message.includes('lt-1'))
    expect(hintOf(row?.message ?? '')).toContain(`new thread ${letter!.id}`)
  })

  it('a worker keeps no Threads: its chat files nothing, its routes refuse; bad input is refused', async () => {
    const sent = await typeIntoChat(WORKER_SID, 'please fix the labels')
    expect(hintOf(sent)).toBe('')
    const res = await fetch(`${base}/api/v1/tasks/${workerId}/threads`)
    expect(res.status).toBe(409)
    await expect(fs.access(path.join(WALNUT_HOME, 'org', 'threads', `${workerId}.json`))).rejects.toThrow()
    expect((await patch(first.id, { state: 'finished' })).status).toBe(400)
    expect((await patch('th-ffffffffffff', { state: 'working' })).status).toBe(404)
    expect((await patch(first.id, {})).status).toBe(400)
    // A merge goes alone: anything else would be written onto a thread the merge removes.
    expect((await patch(first.id, { title: 'x', merge_into: 'th-ffffffffffff' })).status).toBe(400)
  })

  it('the lead\'s chat reply lands under his message when its turn ends; it cannot close it until he reacts', async () => {
    const ask = 'what is the small model?'
    await typeIntoChat(LEAD_SID, ask)
    const t = (await takeFromChat(ask, 'Small model')).thread
    expect(t.messages[0].sid).toBe(LEAD_SID)
    // The lead's chat on disk: his message, then its reply; then its turn ends.
    await writeLeadChat([
      { type: 'user', uuid: 'u-1', text: ask },
      { type: 'assistant', uuid: 'a-1', text: `The fast model in the local config, for titles and summaries.\n\n<walnut-card thread="${t.id}" state="done" latest="Small model: the fast model in the local config."/>` },
    ])
    bus.emit(EventNames.SESSION_RESULT, { sessionId: LEAD_SID, taskId: leadId, result: 'done' }, ['web-ui'], { source: 'test' })
    await expect.poll(async () => {
      const { readThreads } = await import('../../src/core/org/threads-store.js')
      return (await readThreads(leadId)).threads.find((x) => x.id === t.id)?.messages[0].answer?.text
    }, { timeout: 15_000 }).toBe('The fast model in the local config, for titles and summaries.')
    expect((await threads()).find((x) => x.id === t.id)?.messages[0].answer?.text)
      .toBe('The fast model in the local config, for titles and summaries.')
    // He said nothing since: the lead's close and known mark are refused, the thread stays open.
    const refused = await patch(t.id, { close: 'acked', latest: 'Small model: the fast model in the local config.' }, LEAD_SID)
    expect(refused.status).toBe(409)
    expect(((await refused.json()) as { error?: { code?: string } }).error?.code ?? '').toBe('no_answer')
    expect((await patch(t.id, { known: 'all' }, LEAD_SID)).status).toBe(409)
    expect((await threads()).find((x) => x.id === t.id)?.closed).toBeUndefined()
    // His words asking to close it ride the route: a quote he never wrote is refused.
    expect((await patch(t.id, { close: 'acked', user_words: 'please close this thread', latest: 'Small model: the fast model in the local config.' }, LEAD_SID)).status).toBe(409)
    // He reacts in the thread once he could have read the answer (thread-view.ts readAfter): now the lead may close it.
    const { readMsFor } = await import('../../src/core/org/thread-view.js')
    await new Promise((r) => setTimeout(r, readMsFor('The fast model in the local config, for titles and summaries.') + 200))
    await typeIntoChat(LEAD_SID, 'ok, thanks', t.id)
    const closed = await patch(t.id, { close: 'acked', latest: 'Small model: the fast model in the local config.' }, LEAD_SID)
    expect(closed.status, await closed.clone().text()).toBe(200)
  })

  it('a message filed before Walnut kept its session gets its answer from the lead\'s own chat, even with the lead\'s session slot empty', async () => {
    const ask = 'which port does the preview use?'
    // The lead's session slot is empty, as a long-lived lead's can be (a link that failed); its
    // session record still names the task (prod 2026-11-01: none of 60 older messages got an answer).
    expect((await listTasksByIds([leadId]))[0].session_id).toBeUndefined()
    await typeIntoChat(LEAD_SID, ask)
    // The shape the threads filed before this build have: no session on the message. The filing
    // runs after the send answers (core/org/thread-filings.ts); the store's readers wait for it,
    // this raw read of the file does not, so it waits for the filing first.
    await allFilingsSettled()
    const file = path.join(WALNUT_HOME, 'org', 'threads', `${leadId}.json`)
    const raw = JSON.parse(await fs.readFile(file, 'utf8')) as { threads: OrgThread[] }
    const t = raw.threads.find((x) => x.messages[0]?.text === ask)!
    delete (t.messages[0] as { sid?: string }).sid
    await fs.writeFile(file, JSON.stringify(raw))
    await writeLeadChat([
      { type: 'user', uuid: 'u-p1', text: ask },
      { type: 'assistant', uuid: 'a-p1', text: 'Port 5174, the dev proxy.' },
    ], true)
    // No turn end: reading the Threads page reads the answer (at most every 15 s).
    await expect.poll(async () => (await threads()).find((x) => x.id === t.id)?.messages[0].answer?.text, { timeout: 40_000, interval: 2_000 })
      .toBe('Port 5174, the dev proxy.')
  })

  it('a thread the lead opens itself takes his reply through its Follow up; closed ones leave the open list', async () => {
    const res = await fetch(`${base}/api/v1/tasks/${leadId}/threads/open`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-walnut-caller-sid': LEAD_SID },
      body: JSON.stringify({ title: 'Mail: the meetup asks about the talk', text: 'Confirm the slot by Friday?', from: 'mail', ref: 'Talk slot', user_kind: 'user_own', user_kind_why: 'It is his mail and his calendar', options: [{ label: 'Go ahead' }, { label: 'Hold it' }] }),
    })
    expect(res.status).toBe(201)
    const opened = ((await res.json()) as { thread: OrgThread }).thread
    expect(opened).toMatchObject({ state: 'needs', messages: [], opener: { from: 'mail', by: `task:${leadId}` } })
    const sent = await typeIntoChat(LEAD_SID, 'yes, confirm it', opened.id)
    expect(hintOf(sent)).toContain(`follow-up in thread ${opened.id}`)
    const now = (await threads()).find((x) => x.id === opened.id)!
    expect(now.messages.map((m) => m.text)).toEqual(['yes, confirm it'])
    expect(now.state).toBe('working')
    // A thread is a name, a TLDR and a Description; its summary is its one message, with no first post written beside it.
    const post = (body: Record<string, unknown>) => fetch(`${base}/api/v1/tasks/${leadId}/threads/open`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-walnut-caller-sid': LEAD_SID }, body: JSON.stringify({ title: 'Seed trays', from: 'node', state: 'answered', tldr: 'Trays washed, ready for sowing', description: 'He asked for clean trays before the sowing.', ...body }) })
    const bare = await post({ reply: 'All twelve trays are washed and dry.' })
    expect(bare.status).toBe(201)
    expect(((await bare.json()) as { thread: OrgThread }).thread).toMatchObject({ latest: 'Trays washed, ready for sowing', description: 'He asked for clean trays before the sowing.', opener: { text: 'All twelve trays are washed and dry.' } })
    // No summary given: its TLDR is that message, else its Description (2026-12-28); with none of them there is nothing for him.
    for (const [given, text] of [[{}, 'Trays washed, ready for sowing'], [{ tldr: '' }, 'He asked for clean trays before the sowing.']] as const) {
      const filled = await post(given)
      expect([filled.status, ((await filled.json()) as { thread: OrgThread }).thread.opener?.text]).toEqual([201, text])
    }
    expect((await post({ tldr: '', description: '' })).status).toBe(400)
    // Bad input is refused.
    const bad = await fetch(`${base}/api/v1/tasks/${leadId}/threads/open`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ title: 'x', text: 'y', from: 'fax' }) })
    expect(bad.status).toBe(400)
    await leadReads()
    await leadAnswers(opened.id, 'Confirmed the slot with the meetup.')
    expect((await patch(opened.id, { close: 'acked' })).status).toBe(200)
    // This case supplies its own closed thread, independent of earlier cases.
    const open = await fetch(`${base}/api/v1/tasks/${leadId}/threads?open=1`)
    const body = (await open.json()) as { threads: OrgThread[]; closed_count: number }
    expect(body.threads.every((x) => !x.closed)).toBe(true)
    expect(body.threads.some((x) => x.id === opened.id)).toBe(false)
    expect(body.closed_count).toBeGreaterThan(0)
  })

  it('a thread waiting on him is counted on the lead as its threads, never as its own Needs you; once answered it only counts', async () => {
    // 2026-11-03, the user: "the little red should be thread instead of need u, also, even if no
    // thread, show 0 thread" (4ea0b2f06, replacing bc63ca220's Needs you for a waiting thread).
    const res = await fetch(`${base}/api/v1/tasks/${leadId}/threads/open`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-walnut-caller-sid': LEAD_SID },
      body: JSON.stringify({ title: 'Pick one of three header designs', text: 'Which one? Design 1 keeps the search box; design 2 drops it for a bigger title.', from: 'node', options: choiceOptions('Design 1', 'Design 2', 'Design 3'), user_kind: 'user_own', user_kind_why: 'He asked to pick the design himself' }),
    })
    expect(res.status).toBe(201)
    const opened = ((await res.json()) as { thread: OrgThread }).thread
    const { syncUserStatuses } = await import('../../src/core/user-status-sync.js')
    const statusOf = async () => { await syncUserStatuses(new Set([leadId])); return (await listTasksByIds([leadId]))[0]!.user_status }
    await expect.poll(async () => (await statusOf())?.threads).toMatchObject({ needs: 1, id: opened.id })
    // The node's own status is never Needs you for it, and names no thread as its ask.
    expect((await statusOf())!.state).not.toBe('needs')
    expect((await statusOf())!.source).not.toBe('thread')
    // Answered: no longer waiting on him; still shown, so still counted.
    expect((await patch(opened.id, { state: 'answered', reply: 'Picked design 1 as you said' }, LEAD_SID)).status).toBe(200)
    await expect.poll(async () => (await statusOf())?.threads?.needs).toBe(0)
    expect((await statusOf())!.threads?.shown).toBeGreaterThan(0)
  })
})

describe('a question for the user names which of their kinds it is', () => {
  const post = (path: string, sid: string | undefined, body: unknown, method = 'POST') => fetch(`${base}/api/v1${path}`, {
    method, headers: { 'content-type': 'application/json', ...(sid ? { 'x-walnut-caller-sid': sid } : {}) }, body: JSON.stringify(body),
  })
  const letter = (sid: string | undefined, extra: Record<string, unknown> = {}) => post('/human-inbox', sid, {
    type: 'action_required', subject: 'Reinstall the main build on the simulator?', markdown: 'A test overwrote it. The simulator now runs a test build, so the demo would show unfinished screens.',
    actions: [{ id: 'yes', label: 'Reinstall the main build' }, { id: 'no', label: 'Keep the test build' }], ...extra,
  })

  it('a lead\'s decision letter without a kind is refused, with the kinds and the never-his list', async () => {
    const res = await letter(LEAD_SID)
    expect(res.status).toBe(409)
    const text = JSON.stringify(await res.json())
    expect(text).toContain('user_kind')
    for (const kind of ['outward', 'spending', 'credentials', 'permissions', 'cloud_delete', 'irreversible', 'user_info', 'user_own']) expect(text).toContain(kind)
    expect(text).toContain('undoing something an agent broke or changed')
    expect(text).toContain('choosing between reasonable options')
  })

  it('a kind with no reason, or a kind that is not one, is refused too', async () => {
    expect((await letter(LEAD_SID, { user_kind: 'outward' })).status).toBe(409)
    expect((await letter(LEAD_SID, { user_kind: 'convenience', user_kind_why: 'It would be nice to ask them' })).status).toBe(409)
  })

  it('with a kind and a reason it goes out, the reason leads the body, and the kind fields are not stored', async () => {
    const res = await letter(LEAD_SID, { user_kind: 'outward', user_kind_why: 'It posts to a public channel as them' })
    expect(res.status).toBe(201)
    const sent = await res.json() as { id: string }
    const got = (await (await fetch(`${base}/api/v1/human-inbox/${sent.id}`)).json() as { letter: Record<string, unknown> }).letter
    expect(JSON.stringify(got)).toContain('Yours to decide (an outward message or post): It posts to a public channel as them')
    expect(JSON.stringify(got)).toContain('A test overwrote it.')
    expect(JSON.stringify(got)).not.toContain('user_kind_why')
  })

  it('a worker\'s letter is judged too; a report letter, a plugin\'s letter and no caller are not; user_asked does not skip it', async () => {
    expect((await letter(WORKER_SID)).status).toBe(409)
    expect((await letter(LEAD_SID, { user_asked: true })).status).toBe(409)
    expect((await letter(WORKER_SID, { user_kind: 'credentials', user_kind_why: 'It needs a key only he holds' })).status).toBe(201)
    expect((await letter(LEAD_SID, { type: 'info', actions: undefined, subject: 'FYI', markdown: 'Done.' })).status).toBe(201)
    expect((await letter(undefined)).status).toBe(201)
  })

  it('a thread an agent opens waiting on the user, or moves to needs, names a kind; the user\'s own writes and a thread already waiting are not asked', async () => {
    const open = (extra: Record<string, unknown> = {}) => post(`/tasks/${leadId}/threads/open`, LEAD_SID, { title: 'Reinstall the build?', text: 'A test overwrote it', from: 'node', ...extra })
    const refused = await open()
    expect(refused.status).toBe(409)
    expect(JSON.stringify(await refused.json())).toContain('user_kind')
    // Opened as answered: nothing is handed to him.
    const answered = await open({ state: 'answered', reply: 'A test overwrote the build; it is back as it was.' })
    expect(answered.status).toBe(201)
    const id = ((await answered.json()) as { thread: OrgThread }).thread.id
    // Moved to needs by the lead: asked; with a kind: allowed; again while waiting: not asked.
    const move = (extra: Record<string, unknown> = {}, sid: string | null = LEAD_SID) => post(`/tasks/${leadId}/threads/${id}`, sid ?? undefined, { state: 'needs', ...extra }, 'PATCH')
    expect((await move()).status).toBe(409)
    // The mail thread above still waits on him: this is another decision (thread-supersede.ts).
    expect((await move({ reply: 'A test overwrote the build; reinstalling it needs the paid plan for the team.', user_kind: 'spending', user_kind_why: 'It buys a paid plan for the team', separate_reason: 'The paid plan is not the mail reply', options: [{ label: 'Go ahead' }, { label: 'Hold it' }] })).status).toBe(200)
    expect((await move({ reply: 'Still waiting on the plan choice' })).status).toBe(200)
    const after = (await threads()).find((t) => t.id === id)!
    expect(after.state).toBe('needs')
    expect(JSON.stringify(after)).not.toContain('user_kind')
    // The user's own change (no caller) is never asked.
    expect((await post(`/tasks/${leadId}/threads/${id}`, undefined, { state: 'answered' }, 'PATCH')).status).toBe(200)
    expect((await move({}, null)).status).toBe(200)
  })
})

describe('a phone Follow up names its thread through POST /api/v1/sessions/:id/messages', () => {
  it('is filed under that thread; a malformed thread id is ignored, never refused', async () => {
    await typeIntoChat(LEAD_SID, 'Rename the export button on the phone')
    const opened = (await threads()).find((t) => t.title === 'Rename the export button on the phone')
    expect(opened).toBeTruthy()
    const send = (body: unknown) => fetch(`${base}/api/v1/sessions/${LEAD_SID}/messages`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    })
    const res = await send({ text: 'and keep its icon', threadId: opened!.id, messageId: 'qm-phone-follow-1' })
    expect(res.status).toBe(202)
    const after = (await threads()).find((t) => t.id === opened!.id)!
    expect(after.messages.map((m) => [m.via, m.text])).toEqual([['chat', 'Rename the export button on the phone'], ['follow-up', 'and keep its icon']])
    // An older or broken client's id: the send still goes, filed the way a plain message is.
    expect((await send({ text: 'one more thing about exports', threadId: 'not-a-thread' })).status).toBe(202)
    expect((await threads()).find((t) => t.id === opened!.id)!.messages.some((m) => m.text === 'one more thing about exports' && m.via === 'follow-up')).toBe(false)
  })
})

describe('a phone Follow up sent through the companion: the relay frame carries the thread, the announce covers an older daemon', () => {
  /** The primary's half of the companion's relay (`session.message` through the host's daemon). */
  async function relay(text: string, messageId: string, threadId?: unknown): Promise<Record<string, unknown>> {
    const conn = new DaemonConnection('__local__', null)
    const sent: Array<Record<string, unknown>> = []
    ;(conn as unknown as { send: (cmd: string, params: Record<string, unknown>) => Promise<unknown> }).send =
      async (_cmd, params) => { sent.push(params); return { ok: true } }
    await (conn as unknown as { handleMessageRequest: (e: Record<string, unknown>) => Promise<void> })
      .handleMessageRequest({ ev: 'message-request', relayId: 1, sessionId: LEAD_SID, message: text, messageId, ...(threadId !== undefined ? { threadId } : {}) })
    return sent[0] ?? {}
  }
  const announce = (thread: string, messageId: string, task = leadId) => fetch(
    `${base}/api/v1/tasks/${task}/threads/${thread}/follow-ups/${messageId}`, { method: 'PUT' })

  it('files the relayed words under the announced thread, which leaves his view; a retry is one message', async () => {
    await typeIntoChat(LEAD_SID, 'Move the sync button to the toolbar')
    const opened = (await threads()).find((t) => t.title === 'Move the sync button to the toolbar')!
    expect((await patch(opened.id, { state: 'answered', reply: 'Moved it; the toolbar holds sync now.' }, LEAD_SID)).status).toBe(200)
    const before = (await threads()).find((t) => t.id === opened.id) as OrgThread & { shown?: boolean }
    expect(before.shown, JSON.stringify(before)).toBe(true)

    expect((await announce(opened.id, 'qm-mobile-relay-follow-1')).status).toBe(200)
    expect((await relay('and keep it on the right', 'qm-mobile-relay-follow-1')).result).toBeTruthy()
    const after = (await threads()).find((t) => t.id === opened.id) as OrgThread & { shown?: boolean }
    expect(after.messages.map((m) => [m.via, m.text])).toEqual([['chat', 'Move the sync button to the toolbar'], ['follow-up', 'and keep it on the right']])
    expect(after.state).toBe('working')
    expect(after.shown).toBe(false)
    // The companion relays the same id again (its retry after a lost answer): one message.
    await relay('and keep it on the right', 'qm-mobile-relay-follow-1')
    expect((await threads()).find((t) => t.id === opened.id)!.messages).toHaveLength(2)
  })

  it('the frame\'s thread files it with no announce (a held send, a leader restart in between); it wins over another announce', async () => {
    await typeIntoChat(LEAD_SID, 'Plant the beans by the fence')
    const beans = (await threads()).find((t) => t.title === 'Plant the beans by the fence')!
    expect((await patch(beans.id, { state: 'answered', reply: 'Planted them along the fence.' }, LEAD_SID)).status).toBe(200)
    await typeIntoChat(LEAD_SID, 'Order more mulch for the beds')
    const mulch = (await threads()).find((t) => t.title === 'Order more mulch for the beds')!
    const count = (await threads()).length
    // No announce at all: the leader's memory of one is gone (a restart), or it never came (the leader was away).
    _resetFollowUpIntents()
    expect((await relay('and keep them six inches apart', 'qm-mobile-relay-frame-1', beans.id)).result).toBeTruthy()
    const after = (await threads()).find((t) => t.id === beans.id) as OrgThread & { shown?: boolean }
    expect(after.messages.at(-1)).toMatchObject({ via: 'follow-up', text: 'and keep them six inches apart' })
    expect(after.state).toBe('working')
    expect(after.shown).toBe(false)
    expect((await threads()).length).toBe(count)
    expect((await threads()).find((t) => t.id === mulch.id)!.messages).toHaveLength(1)
    // An announce for another thread under the same id loses to the frame's thread.
    expect((await announce(mulch.id, 'qm-mobile-relay-frame-2')).status).toBe(200)
    await relay('the tall ones at the back', 'qm-mobile-relay-frame-2', beans.id)
    expect((await threads()).find((t) => t.id === beans.id)!.messages.at(-1)!.text).toBe('the tall ones at the back')
    expect((await threads()).find((t) => t.id === mulch.id)!.messages).toHaveLength(1)
    // A retry of the same frame: one message.
    await relay('the tall ones at the back', 'qm-mobile-relay-frame-2', beans.id)
    expect((await threads()).find((t) => t.id === beans.id)!.messages.filter((m) => m.text === 'the tall ones at the back')).toHaveLength(1)
  })

  it('a frame thread that is no thread id is ignored: an older daemon\'s frame (no field) falls back to the announce', async () => {
    await typeIntoChat(LEAD_SID, 'Fix the gate latch')
    const gate = (await threads()).find((t) => t.title === 'Fix the gate latch')!
    expect((await announce(gate.id, 'qm-mobile-relay-frame-3')).status).toBe(200)
    // The frame an older daemon in the middle relays: no threadId field.
    await relay('it sticks in the rain', 'qm-mobile-relay-frame-3')
    expect((await threads()).find((t) => t.id === gate.id)!.messages.at(-1)).toMatchObject({ via: 'follow-up', text: 'it sticks in the rain' })
    // A malformed field with the announce: the announce still names the thread.
    expect((await announce(gate.id, 'qm-mobile-relay-frame-4')).status).toBe(200)
    await relay('oil it too', 'qm-mobile-relay-frame-4', 'th-NOT-HEX')
    expect((await threads()).find((t) => t.id === gate.id)!.messages.at(-1)).toMatchObject({ via: 'follow-up', text: 'oil it too' })
  })

  it('a relay nobody announced is filed by Walnut\'s pick, as before; bad announcements are refused', async () => {
    await relay('Add a dark icon for the widget', 'qm-mobile-relay-plain-1')
    const mine = (await threads()).find((t) => t.messages.some((m) => m.text === 'Add a dark icon for the widget'))!
    expect(mine.messages.find((m) => m.text === 'Add a dark icon for the widget')!.via).toBe('chat')
    expect((await announce('th-000000000000', 'qm-mobile-x')).status).toBe(404)
    expect((await announce(mine.id, 'not-a-message-id')).status).toBe(400)
    // A worker keeps no Threads.
    expect((await announce(mine.id, 'qm-mobile-y', workerId)).status).toBe(409)
  })
})

describe('his message goes to the thread he is on (2026-11-10: "I send but u don\'t know which thread")', () => {
  it('a Follow up after his acknowledge opens that thread again', async () => {
    await typeIntoChat(LEAD_SID, 'remove the dictation button on the Mac')
    const subject = (await takeFromChat('remove the dictation button on the Mac', 'Dictation button')).thread
    await leadAnswers(subject.id, 'Removed the dictation button on the Mac.')
    const before = (await threads()).length
    expect((await patch(subject.id, { close: 'acked' })).status).toBe(200)
    const fu = await typeIntoChat(LEAD_SID, 'that was fast, why not before?', subject.id)
    expect(hintOf(fu)).toContain(`follow-up in thread ${subject.id}`)
    expect(hintOf(fu)).toContain('open again')
    expect(hintOf(fu)).not.toContain('Closed since')
    const after = (await threads()).find((t) => t.id === subject.id)!
    expect(after.closed).toBeUndefined()
    expect(after.state).toBe('working')
    expect(after.messages.at(-1)).toMatchObject({ text: 'that was fast, why not before?', via: 'follow-up' })
    expect((await threads()).length).toBe(before)
  })
})
