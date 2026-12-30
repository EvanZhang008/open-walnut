/**
 * A thread whose decision a task already asks him reads as a pointer to that task through the real
 * route (src/web/routes/org-threads-v1.ts, src/core/org/thread-task-ask.ts): `pending` with
 * `askedIn`, out of `shown` and `shown_count`, the stored file still needs; the node names the owner
 * with `ask_owner` (stored with the task's decision id), and the thread is his own ask again once
 * that task stops asking it.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-thread-task-ask'))

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { addTask, getTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { readStatusFacts, settleUserStatusSync, stopUserStatusSync } from '../../src/core/user-status-sync.js'
import { ensureProjectLead } from '../../src/core/org/org-store.js'
import { openNodeThread, patchThread, readThreads } from '../../src/core/org/threads-store.js'
import { asksDecision } from '../../src/core/org/undecided.js'
import { askKey } from '../../src/core/same-ask.js'
import { refreshPromptInputs } from '../../src/core/sessions/prompt-inputs.js'
import { setAnswerBeforeAsk } from '../../src/core/org/answer-before-ask-switch.js'
import { updateConfig } from '../../src/core/config-manager.js'
import { LIVE_THREADS_FLAGS } from '../helpers/live-threads-flags.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'

const PROJECT = 'Juniper'
const ASK = 'Approve the Lighthouse model lamp design review'
let base = ''
let lead = ''
let owner = ''
let idle = ''

const T0 = Date.now()
const iso = (minAgo: number) => new Date(T0 - minAgo * 60_000).toISOString()

function thread(id: string, over: Partial<OrgThread>): OrgThread {
  return {
    id, title: 'Lighthouse review', titled: true, state: 'needs',
    messages: [{ id: `tm-${id.slice(3)}01`, at: iso(90), text: 'Where is the Lighthouse review?', via: 'chat' }],
    createdAt: iso(90), updatedAt: iso(60), by: `task:${lead}`, ...over,
  } as OrgThread
}

async function asks(id: string, ask: string | null, decision = 'ask-aaaaaa'): Promise<void> {
  const at = new Date().toISOString()
  await updateTaskRaw(id, ask
    ? {
      phase: 'NEED_ACTION',
      status_report: { state: 'needs', ask, ask_id: decision, ask_own: { kind: 'user_own', why: 'Only he signs off on this design.' }, at },
      user_status: { state: 'needs', source: 'session', ask, decision: { id: decision, key: `${decision}|` } },
    }
    : { phase: 'IN_PROGRESS', status_report: { state: 'working', now: 'Back on the model build', at }, user_status: { state: 'working' } } as never, { source: 'test' })
  const s = (await getTask(id)).user_status
  if (ask ? s?.state === 'needs' && s.ask === ask && s.decision?.id === decision : s?.state !== 'needs') return
  throw new Error(`task ${id} did not store its fixture status: ${JSON.stringify(s)}`)
}

type Read = { threads: Array<OrgThread & { shown: boolean; askedIn?: { task: string; via: string } }>; shown_count: number }
const list = async (): Promise<Read> => (await fetch(`${base}/api/v1/tasks/${lead}/threads?open=1`)).json() as Promise<Read>
const patch = (id: string, body: Record<string, unknown>) => fetch(`${base}/api/v1/tasks/${lead}/threads/${id}`, {
  method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
})

beforeAll(async () => {
  lead = (await ensureProjectLead(PROJECT)).id
  owner = (await addTask({ title: 'Lighthouse lamp review', project: PROJECT, parent_task_id: lead })).task.id
  idle = (await addTask({ title: 'Quiet task', project: PROJECT, parent_task_id: lead })).task.id
  const dir = path.join(WALNUT_HOME, 'org', 'threads')
  await fs.mkdir(dir, { recursive: true })
  await fs.writeFile(path.join(dir, `${lead}.json`), JSON.stringify({ version: 1, taskId: lead, threads: [
    // The summary asks what its linked task asks.
    thread('th-b00001', { tasks: [owner], reply: `Needs you: ${ASK.toLowerCase()}. The doc covers the stairs and the paint.`, replyAt: iso(60) }),
    // Another decision, linked to the same task: never hidden.
    thread('th-b00002', { title: 'Seeds', tasks: [owner], ask: 'Pick the garden seeds for next season', messages: [{ id: 'tm-b0000201', at: iso(80), text: 'seeds?', via: 'chat' }] }),
    // Other words, no link: only the node's ask_owner makes it a pointer.
    thread('th-b00003', { title: 'Lighthouse', ask: 'Can you look at the Lighthouse sketch at some point?', messages: [{ id: 'tm-b0000301', at: iso(70), text: 'lighthouse?', via: 'chat' }] }),
  ] }))
  const server = await startServer({ port: 0, dev: true })
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  // The route and facts reader must see the decision this test puts on the task.
  await settleUserStatusSync()
  stopUserStatusSync()
  await asks(owner, ASK)
}, 60_000)

afterAll(async () => {
  await stopServer()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
})

describe('a thread whose decision a task asks him', () => {
  it('reads pending with askedIn, out of shown and the count, while the file keeps needs', async () => {
    // Its words alone, linked to the task that asks them: two decisions, both on him, until the node says they are one.
    expect((await list()).threads.find((t) => t.id === 'th-b00001')).toMatchObject({ state: 'needs', shown: true })
    expect((await patch('th-b00001', { ask_owner: owner })).status).toBe(200)
    const r = await list()
    const byId = new Map(r.threads.map((t) => [t.id, t]))
    expect(byId.get('th-b00001')).toMatchObject({ state: 'pending', shown: false, askedIn: { task: owner, via: 'owner' } })
    expect(byId.get('th-b00002')).toMatchObject({ state: 'needs', shown: true })
    expect(byId.get('th-b00002')!.askedIn).toBeUndefined()
    expect(byId.get('th-b00003')).toMatchObject({ state: 'needs', shown: true })
    expect(r.shown_count).toBe(2)
    expect(r.threads.filter((t) => t.shown).length).toBe(r.shown_count)
    const facts = await readStatusFacts([await getTask(lead)])
    expect(facts.threads?.get(lead)?.needs).toBe(2)
    const stored = (await readThreads(lead)).threads.find((t) => t.id === 'th-b00001')!
    expect(stored.state).toBe('needs')
    expect((stored as { askedIn?: unknown }).askedIn).toBeUndefined()
    // One thread read the same way.
    const one = (await (await fetch(`${base}/api/v1/tasks/${lead}/threads/th-b00001`)).json()) as { thread: Read['threads'][number] }
    expect(one.thread).toMatchObject({ state: 'pending', shown: false, askedIn: { task: owner } })
  })

  it('ask_owner names the task: stored with its decision, linked, and the reply is the pointer read', async () => {
    const res = await patch('th-b00003', { ask_owner: owner })
    expect(res.status).toBe(200)
    const { thread } = (await res.json()) as { thread: Read['threads'][number] }
    expect(thread).toMatchObject({ state: 'pending', askedIn: { task: owner, via: 'owner' } })
    const stored = (await readThreads(lead)).threads.find((t) => t.id === 'th-b00003')!
    expect(stored.state).toBe('needs')
    expect(stored.askOwner).toMatchObject({ task: owner, decision: 'ask-aaaaaa', ask: ASK })
    expect(stored.tasks).toContain(owner)
    expect((await list()).shown_count).toBe(1)
  })

  it('refuses an owner that asks him nothing, and "" takes the owner off', async () => {
    const bad = await patch('th-b00002', { ask_owner: idle })
    expect(bad.status).toBe(409)
    expect((await readThreads(lead)).threads.find((t) => t.id === 'th-b00002')!.askOwner).toBeUndefined()
    const outsider = (await addTask({ title: 'Unrelated review', project: 'Maple' })).task.id
    await asks(outsider, ASK)
    const outside = await patch('th-b00002', { ask_owner: outsider })
    expect(outside.status).toBe(409)
    expect((await readThreads(lead)).threads.find((t) => t.id === 'th-b00002')!.askOwner).toBeUndefined()
    const off = await patch('th-b00003', { ask_owner: '' })
    expect(off.status).toBe(200)
    expect((await readThreads(lead)).threads.find((t) => t.id === 'th-b00003')!.askOwner).toBeUndefined()
    expect((await list()).threads.find((t) => t.id === 'th-b00003')).toMatchObject({ state: 'needs', shown: true })
    await patch('th-b00003', { ask_owner: owner })
  })

  it('a new decision there, then no ask at all: every pointer is his own ask again, conversation kept', async () => {
    await asks(owner, ASK, 'ask-bbbbbb')
    let r = await list()
    // The words are the same, the named decision is not: both pointers drop.
    for (const id of ['th-b00001', 'th-b00003']) expect(r.threads.find((t) => t.id === id), id).toMatchObject({ state: 'needs', shown: true })
    await asks(owner, null)
    r = await list()
    for (const id of ['th-b00001', 'th-b00002', 'th-b00003']) expect(r.threads.find((t) => t.id === id), id).toMatchObject({ state: 'needs', shown: true })
    expect(r.shown_count).toBe(3)
    expect(r.threads.find((t) => t.id === 'th-b00001')!.messages.map((m) => m.id)).toEqual(['tm-b0000101'])
  })

  it('answered there for him: the owner\'s thread stays a quiet pointer marked answered, never his needs again', async () => {
    await asks(owner, ASK, 'ask-cccccc')
    expect((await patch('th-b00003', { ask_owner: owner })).status).toBe(200)
    const { askKey } = await import('../../src/core/same-ask.js')
    await updateTaskRaw(owner, { ask_answered: { key: askKey(ASK), ask: ASK, text: 'Approved for him.', by: lead, byTitle: 'Lead', at: new Date().toISOString(), askId: 'ask-cccccc' } } as never, { source: 'test' })
    await asks(owner, null)
    const r = await list()
    expect(r.threads.find((t) => t.id === 'th-b00003')).toMatchObject({ state: 'pending', shown: false, askedIn: { task: owner, via: 'owner', answered: true } })
  })

  it('he answered in the task himself (his message after its last ask): quiet, never his needs again; nothing from him: back', async () => {
    const other = (await addTask({ title: 'Lighthouse repaint plan', project: PROJECT, parent_task_id: lead })).task.id
    const ROLL = 'Approve the Lighthouse repaint plan for the outer stairs'
    await asks(other, ROLL, 'ask-eeeeee')
    const dir = path.join(WALNUT_HOME, 'org', 'threads')
    const file = JSON.parse(await fs.readFile(path.join(dir, `${lead}.json`), 'utf8')) as { threads: OrgThread[] }
    file.threads.push(thread('th-b00004', { title: 'Repaint', ask: ROLL, tasks: [other], messages: [{ id: 'tm-b0000401', at: iso(60), text: 'repaint?', via: 'chat' }] }))
    await fs.writeFile(path.join(dir, `${lead}.json`), JSON.stringify(file))
    expect((await patch('th-b00004', { ask_owner: other })).status).toBe(200)
    expect((await list()).threads.find((t) => t.id === 'th-b00004')).toMatchObject({ state: 'pending', askedIn: { task: other, via: 'owner' } })
    // Its turn ran on his answer: the report remembers the decision it asked, and asks nothing now.
    const askedAt = new Date(Date.now() - 60_000).toISOString()
    await updateTaskRaw(other, {
      phase: 'IN_PROGRESS', user_status: { state: 'working' },
      status_report: { state: 'working', now: 'Painting the stairs', at: new Date().toISOString(), last_ask: { id: 'ask-eeeeee', ask: ROLL, at: askedAt } },
    } as never, { source: 'test' })
    expect((await getTask(other)).user_status?.state).not.toBe('needs')
    // No word of his: the thread asks again.
    expect((await list()).threads.find((t) => t.id === 'th-b00004')).toMatchObject({ state: 'needs', shown: true })
    const { createSessionRecord, updateSessionRecord } = await import('../../src/core/session-tracker.js')
    const sid = 'eeeeeeee-1111-4aaa-8bbb-cccccccccccc'
    await createSessionRecord(sid, other, PROJECT, WALNUT_HOME)
    await updateSessionRecord(sid, { humanInputAt: new Date(Date.now() - 30_000).toISOString() } as never)
    expect((await list()).threads.find((t) => t.id === 'th-b00004')).toMatchObject({ state: 'pending', shown: false, askedIn: { task: other, via: 'owner', answered: true } })
    await updateTaskRaw(other, { phase: 'COMPLETE', status: 'done', user_status: { state: 'done' } }, { source: 'test' })
    expect((await list()).threads.find((t) => t.id === 'th-b00004')).toMatchObject({ state: 'pending', shown: false, askedIn: { task: other, answered: true } })
  })

  it('a write that changes what the thread asks drops the named owner', async () => {
    await asks(owner, ASK, 'ask-dddddd')
    expect((await patch('th-b00002', { ask_owner: owner })).status).toBe(200)
    expect((await readThreads(lead)).threads.find((t) => t.id === 'th-b00002')!.askOwner?.task).toBe(owner)
    expect((await patch('th-b00002', { ask: 'Pick the garden seeds  for next Season' })).status).toBe(200)
    expect((await readThreads(lead)).threads.find((t) => t.id === 'th-b00002')!.askOwner?.task).toBe(owner)
    // One reworded is another ask until the node names the task again.
    expect((await patch('th-b00002', { ask: 'Pick the garden seeds for the next two seasons' })).status).toBe(200)
    expect((await readThreads(lead)).threads.find((t) => t.id === 'th-b00002')!.askOwner).toBeUndefined()
    expect((await list()).threads.find((t) => t.id === 'th-b00002')).toMatchObject({ state: 'needs', shown: true })
  })
})

/**
 * A card that only points at a task's question asks nothing of its own (undecided-write.ts endDecided). A plain line of
 * the lead must not make a second live copy of it before the answer, nor ask the old question again after it.
 */
describe('a plain line of the lead on a card that only points at a task\'s question', () => {
  const by = () => `task:${lead}` as const
  const waits = async (id: string): Promise<boolean> => asksDecision((await readThreads(lead)).threads.find((x) => x.id === id) as never)
  const line = (id: string, body: Record<string, unknown>) => patchThread(lead, id, body as never, by(), undefined, { author: true })
  const open = (title: string, ask: string, options: string[]) => openNodeThread(lead, {
    title, text: `${title}, for you`, reply: ask, ask, from: 'node', state: 'needs', tasks: [owner], options: options.map((label) => ({ label })),
    user_kind: 'user_own', user_kind_why: 'Only he signs off.', same_ask_reason: 'It is the same review.',
  } as never, by(), undefined, { author: true, sameSubject: true } as never)

  beforeAll(async () => {
    await updateConfig({ experimental: { ...LIVE_THREADS_FLAGS } } as never)
    await refreshPromptInputs()
    setAnswerBeforeAsk(true)
  })

  it.each([['the task\'s own words', ASK], ['words of the lead', 'Can you look at the Lighthouse sketch at some point?']])('leaves no question there, before he answers and after: the lead named the task, on a card in %s', async (_how, words) => {
    for (const answered of [false, true]) {
      await asks(owner, ASK, 'ask-cccccc')
      const { id } = await open(`Lighthouse ${words.length} ${answered}`, words, ['Approve', 'Not yet'])
      expect((await patch(id, { ask_owner: owner })).status).toBe(200)
      expect((await list()).threads.find((t) => t.id === id)).toMatchObject({ state: 'pending', askedIn: { task: owner } })
      const at = new Date().toISOString()
      if (answered) await updateTaskRaw(owner, {
        phase: 'IN_PROGRESS', user_status: { state: 'working' }, status_report: { state: 'working', now: 'Building', at, last_ask: { id: 'ask-cccccc', ask: ASK, at } },
        ask_answered: { key: askKey(ASK), ask: ASK, ask_id: 'ask-cccccc', text: 'Approve', at: new Date(Date.now() + 5).toISOString(), by: 'human', byTitle: 'you' },
      } as never, { source: 'test' })
      await line(id, { state: 'answered', done: true, reply: 'The review doc has a new page.' })
      expect(await waits(id), answered ? 'after his answer' : 'while the task asks').toBe(false)
      expect((await list()).threads.find((t) => t.id === id)!.state).toBe('answered')
      await line(id, { state: 'working', reply: 'The next page is on its way.' })
      expect(await waits(id)).toBe(false)
    }
  })

  it('keeps a decision of its own, beside a task that asks another or the very same words', async () => {
    await asks(owner, ASK, 'ask-dddddd')
    for (const [title, ask, options] of [['Pots', 'Clay or tin pots for the shelf?', ['Clay', 'Tin']], ['Lighthouse once more', ASK, ['Approve', 'Not yet']]] as const) {
      const { id } = await open(title, ask, [...options])
      await line(id, { state: 'answered', done: true, reply: 'The shelf is up.' })
      expect(await waits(id), title).toBe(true)
    }
  })
})
