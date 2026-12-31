/**
 * The user's reply under a card of a task below, typed in the lead's Threads, goes to that task, and the
 * lead hears it at once: without that line the lead's session cannot tell that the message arrived or
 * where it went. On a real server with only the CLI faked (src/core/org/thread-reply.ts
 * tellViewer, routes/org-threads-v1.ts POST /tasks/:id/threads with `owner`, as the web card sends it).
 *
 *   Garden lead (the Threads view in use)
 *   └─ Prune the apple trees (holds "Ladder for the tall trees")
 *
 * The lead's session gets one line riding its next message (never a wake) naming the task and the
 * reply's words (the leaders' line once the task read it still comes, as before); a chat Follow up, whose
 * words reach the lead's session themselves, adds no line.
 *
 * A Reply from an older box of that card while it waits on a decision (threads_box_input; web
 * thread-box-reply.tsx) names that box: the decision stands, and the task hears which question it follows.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'
import { recordTold } from '../helpers/session-told.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-thread-reply-below-told'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())
// This file plays the sessions' CLI itself, so the server's runner takes no row here (tests/core/hand-played-cli-guard.test.ts).
vi.mock('../../src/core/session-message-queue.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/core/session-message-queue.js')>()
  return { ...real, markProcessing: (async () => []) as typeof real.markProcessing }
})

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { addTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { createSessionRecord, updateSessionRecord } from '../../src/core/session-tracker.js'
import { sessionRunner } from '../../src/providers/claude-code-session.js'
import { readThreads } from '../../src/core/org/threads-store.js'
import { getQueue } from '../../src/core/session-message-queue.js'
import { updateConfig } from '../../src/core/config-manager.js'
import { replyOnThread } from '../../src/core/org/thread-reply.js'
import { ridingLine } from '../../src/core/sessions/status-riding.js'
import { ANSWERED_KEY, _clearAnsweredForTest } from '../../src/core/org/thread-answered-notes.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'

const LEAD_SID = '55555555-5555-6666-7777-0000000be001'
const CHILD_SID = '55555555-5555-6666-7777-0000000be002'
const CARD = 'th-be0e0001'
const DECISION = 'th-be0e0002'
const OLDER = 'tm-be0e0002'
const TWO_WAIT = 'th-be0e0004'
const TWO_ASKED = 'tm-be0e0004'
const WORDS = 'Use the long ladder from the shed for the tall trees, and ask someone to hold it.'
let base = ''
let leadId = ''
let childId = ''
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString()
const OLDER_AT = ago(45)

/** The child's card: its question to the user. */
const childThreads = (): OrgThread[] => [
  { id: CARD, title: 'Ladder for the tall trees', titled: true, state: 'working', reply: 'The tall trees need a ladder: which one?', replyAt: ago(20), createdAt: ago(30), updatedAt: ago(20), by: 'task:child',
    messages: [{ id: 'tm-be0e0001', at: ago(30), text: 'Prune the tall apple trees too.', via: 'chat', answer: { text: 'Which ladder should I use?', at: ago(20) } }] },
  { id: DECISION, title: 'Which day to prune', titled: true, state: 'needs', needsAt: ago(10), ask: 'Saturday or Sunday?', askId: 'ask-be0e0002', options: [{ id: 'sat', label: 'Saturday' }, { id: 'sun', label: 'Sunday' }], reply: 'The shears are sharp.', replyAt: ago(10), createdAt: ago(60), updatedAt: ago(10), by: 'task:child',
    messages: [
      { id: OLDER, at: ago(50), text: 'Do the pears need it too?', via: 'chat', readsNothing: true, answer: { text: 'Only the old one.', at: OLDER_AT, part: true } },
      { id: 'tm-be0e0003', at: ago(40), text: 'Which shears?', via: 'chat', readsNothing: true, answer: { text: 'The long ones.', at: ago(35), part: true } },
    ] },
  // Two decisions of one Request wait: one kept open, and the one the card asks now.
  { id: TWO_WAIT, title: 'The new bed', titled: true, tno: 3, nextN: 4, state: 'needs', needsAt: ago(8), ask: 'Lime or no lime?', askId: 'ask-be0e0004', options: [{ id: 'o1', label: 'Lime' }, { id: 'o2', label: 'No lime' }], reply: 'The soil is sour.', replyAt: ago(8), createdAt: ago(30), updatedAt: ago(8), by: 'task:child',
    messages: [{ id: TWO_ASKED, at: ago(30), text: 'What does the new bed need?', asks: 'The new bed', via: 'chat', req: 7, round: 'A', n: 1, replies: [
      { id: 'rp-0000be0e0041', name: 'A1', n: 2, at: ago(12), filedAt: ago(12), kind: 'ask', from: 'ask', text: 'It can be deep or flat.', ask: 'Deep or flat?', askId: 'ask-be0e0003', options: ['Deep', 'Flat'], undecided: true, keptOpen: ago(8), placed: true },
      { id: 'rp-0000be0e0042', name: 'A2', n: 3, at: ago(8), filedAt: ago(8), kind: 'ask', from: 'ask', text: 'The soil is sour.', ask: 'Lime or no lime?', askId: 'ask-be0e0004', options: ['Lime', 'No lime'], placed: true },
    ] }] },
] as OrgThread[]

beforeAll(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  vi.spyOn(sessionRunner as unknown as { processNext(sessionId: string, mode?: string): Promise<void> }, 'processNext').mockResolvedValue(undefined)
  const server = await startServer({ port: 0, dev: true })
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  leadId = (await addTask({ title: 'Garden lead', project: 'Garden' })).task.id
  await updateTaskRaw(leadId, { phase: 'IN_PROGRESS', session_id: LEAD_SID, org_role: 'lead' }, { source: 'test' })
  await createSessionRecord(LEAD_SID, leadId, 'Garden', '/repo/garden', { title: 'Garden lead' })
  await updateSessionRecord(LEAD_SID, { process_status: 'idle' })
  childId = (await addTask({ title: 'Prune the apple trees', project: 'Garden', parent_task_id: leadId })).task.id
  await updateTaskRaw(childId, { phase: 'IN_PROGRESS', session_id: CHILD_SID, threads_on: true } as never, { source: 'test' })
  await createSessionRecord(CHILD_SID, childId, 'Garden', '/repo/garden', { title: 'Prune the apple trees' })
  await updateSessionRecord(CHILD_SID, { process_status: 'idle' })
  const dir = path.join(WALNUT_HOME, 'org', 'threads')
  await fs.mkdir(dir, { recursive: true })
  await fs.writeFile(path.join(dir, `${childId}.json`), JSON.stringify({ version: 1, taskId: childId, threads: childThreads() }))
}, 30_000)

afterAll(async () => {
  await stopServer()
  vi.restoreAllMocks()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('his reply under a child\'s card, typed in the lead\'s Threads', () => {
  it('is filed on the child\'s card, and the lead hears at once that it went there, with his words', async () => {
    const res = await fetch(`${base}/api/v1/tasks/${leadId}/threads`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: WORDS, thread: CARD, owner: childId }),
    })
    expect(res.status).toBeLessThan(300)
    const body = await res.json() as { owner?: { task_id: string } }
    expect(body.owner?.task_id).toBe(childId)
    const card = (await readThreads(childId)).threads.find((t) => t.id === CARD)!
    expect(card.messages.map((m) => m.text)).toContain(WORDS)
    // Nothing of it on the lead's own Threads.
    expect((await readThreads(leadId)).threads.some((t) => t.messages.some((m) => m.text === WORDS))).toBe(false)
    const line = ridingLine(LEAD_SID, ANSWERED_KEY) ?? ''
    expect(line).toContain(`"Prune the apple trees" (${childId}): his reply on its card ${CARD} "Ladder for the tall trees", typed in your Threads, goes to it, not to you`)
    expect(line).toContain('Use the long ladder from the shed')
    // One line for it, riding the lead's next message (rideAnswered never wakes a session).
    expect(line.split('\n').filter((l) => l.startsWith('- '))).toHaveLength(1)
  })

  it('a chat Follow up, whose words reach the lead\'s session themselves, adds no line', async () => {
    _clearAnsweredForTest()
    const before = ridingLine(LEAD_SID, ANSWERED_KEY) ?? ''
    await replyOnThread({ viewer: leadId, node: childId, threadId: CARD, text: 'And wear gloves for the thorny branches.', by: 'human', at: new Date().toISOString(), viewerHeard: true })
    expect(ridingLine(LEAD_SID, ANSWERED_KEY) ?? '').toBe(before)
  })

  it('a Reply from an older box while the card waits on his decision: it names that box, the decision stands, and the task hears which question it follows', async () => {
    // The reply cards' own rules, switched on in the config: an older answer stays unread until the user reads it.
    await updateConfig({ experimental: { threads_card_boxes: true, threads_box_input: true } } as never)
    const words = 'Leave the old pear for spring.'
    const res = await fetch(`${base}/api/v1/tasks/${leadId}/threads`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: words, thread: DECISION, owner: childId, key: 'pr-be0e0002', threadRe: OLDER, threadReAt: OLDER_AT }),
    })
    expect(res.status, await res.clone().text()).toBeLessThan(300)
    const card = (await readThreads(childId)).threads.find((t) => t.id === DECISION)!
    expect(card.state).toBe('needs')
    expect(card.options?.map((o) => o.label)).toEqual(['Saturday', 'Sunday'])
    const mine = card.messages.find((m) => m.text === words)!
    expect(mine).toMatchObject({ re: OLDER })
    // It reads that box, as its own Acknowledge would, and no other.
    expect(card.messages.map((m) => !!m.readAt).slice(0, 2)).toEqual([true, false])
    expect(mine.answers, 'never the decision\'s answer').toBeUndefined()
    // The task's own session: the reply's words, and the question they follow.
    await expect.poll(async () => (await getQueue(CHILD_SID)).map((m) => m.message).find((m) => m.includes(words)) ?? '', { timeout: 15_000 }).toContain('It follows his question "Do the pears need it too?".')
  })

  it('a Reply on one reply of the task\'s card names it by its id (threadReply): that one is read, whatever its box; the decision waiting in its Request is ended by his words, and the task is told', async () => {
    const shears = (await readThreads(childId)).threads.find((t) => t.id === DECISION)!.messages[1]!.replies!.find((r) => r.kind !== 'ask')!
    const words = 'Are they sharp enough?'
    const res = await fetch(`${base}/api/v1/tasks/${leadId}/threads`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: words, thread: DECISION, owner: childId, key: 'pr-be0e0003', threadRe: OLDER, threadReply: shears.id }),
    })
    expect(res.status, await res.clone().text()).toBeLessThan(300)
    const card = (await readThreads(childId)).threads.find((t) => t.id === DECISION)!
    expect(card.messages.find((m) => m.text === words)).toMatchObject({ re: OLDER, replyTo: { thread: DECISION, id: shears.id } })
    // A written reply ends the decision that waited in that Request, and its task hears so: it answers the reply, and asks again if it still must.
    expect([card.state, !!card.messages[1]!.readAt]).toEqual(['working', true])
    await expect.poll(async () => (await getQueue(CHILD_SID)).map((m) => m.message).find((m) => m.includes(words)) ?? '', { timeout: 15_000 }).toContain('It ended the decision that waited there, no option chosen: "Saturday or Sunday?" (')
  })

  it('one line of his where two decisions of the Request wait ends both, picks neither, and the task is told both by question and id', async () => {
    const words = 'Tell me first what grew there last year.', log = recordTold()
    const res = await fetch(`${base}/api/v1/tasks/${leadId}/threads`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: words, thread: TWO_WAIT, owner: childId, key: 'pr-be0e0004', threadRe: TWO_ASKED }),
    })
    expect(res.status, await res.clone().text()).toBeLessThan(300)
    const card = (await readThreads(childId)).threads.find((t) => t.id === TWO_WAIT)!, asked = card.messages[0]!.replies!.filter((r) => r.kind === 'ask')
    expect(asked.map((r) => [r.askId, r.acted?.how, r.acted?.pick])).toEqual([['ask-be0e0003', 'reply', undefined], ['ask-be0e0004', 'reply', undefined]])
    const note = async () => (await log.told(CHILD_SID, (m) => m.includes(words)))[0] ?? ''
    await expect.poll(note, { timeout: 15_000 }).toContain('no option chosen: ')
    for (const one of ['"Deep or flat?" (ask-be0e0003)', '"Lime or no lime?" (ask-be0e0004)']) expect(await note()).toContain(one)
    log.stop()
  })
})
