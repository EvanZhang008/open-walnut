/**
 * Walnut writes the descriptions of threads again (core/org/thread-describe.ts and its two routes) on
 * a real server, with the model's answer given by the test:
 *   - an open thread and a closed one that had a description get one; a closed one with none is left;
 *   - nothing else on the thread moves: its times, its state, its read marks, its place;
 *   - a title is written only where it was his message word for word;
 *   - a description he wrote in the page is never replaced, by a run or by a node's own write;
 *   - an answer that does not read, or words changed while the model read, leave the thread as it is;
 *   - a thread of the chat turn now running, and the title of one that waits on him, are left;
 *   - the undo gives back the words of before the first run, never over words written since;
 *   - a link only the old description held stays on the new one;
 *   - a run over every node answers counts;
 *   - what stood before is in no read of the thread.
 * Invented garden data.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-thread-describe'))

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { addTask } from '../../src/core/task-manager.js'
import { createSessionRecord } from '../../src/core/session-tracker.js'
import * as store from '../../src/core/org/threads-store.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'
import { _resetOrgEnabledForTesting } from '../../src/core/org/org-enabled.js'
import { setAuditReadOverride } from '../../src/core/org/thread-audit-call.js'
import { organizeOn } from '../../src/core/org/organize/switch.js'

const [POND, SEND, HIS, SHUT, SHUT_BARE] = ['a1', 'a2', 'a3', 'a4', 'a5'].map((x) => `th-0000000000${x}`) as [string, string, string, string, string]
const SID = 'describe-lead-session'
const AT = new Date(Date.now() - 3 * 86_400_000).toISOString()
let base = ''
let lead = ''

const msg = (n: number, text: string, answer: string, read = false) => ({ id: `tm-00000000000${n}`, at: AT, text, via: 'chat', answer: { text: answer, at: AT, part: true }, ...(read ? { readAt: AT } : {}) })
const NEEDS = 'th-0000000000a6', NOW = 'th-0000000000a7'
const thread = (id: string, title: string, messages: unknown[], extra: object = {}) => ({ id, title, titled: true, state: 'answered', createdAt: AT, updatedAt: AT, by: 'task:lead', messages, ...extra }) as unknown as OrgThread
const SEED = [
  thread(POND, 'Pond liner', [msg(1, 'Is the pond liner sound?', 'One small tear.')], { description: 'The liner is patched, shall I buy a new one?' }),
  thread(SEND, 'send', [msg(2, 'send', 'The seed order is sent.', true)]),
  thread(HIS, 'Apple harvest', [msg(3, 'When do we pick?', 'Saturday.', true)], { description: 'Picked on Saturday.' }),
  thread(SHUT, 'Hedge', [msg(4, 'Cut the hedge', 'It is cut.', true)], { description: 'Hedge cut.', closed: { how: 'acked', at: new Date().toISOString(), by: 'human' } }),
  thread(NEEDS, 'order the peat', [msg(6, 'order the peat', 'Which one?')], { state: 'needs', reply: 'Decide: peat or bark.', replyAt: AT }),
  thread(NOW, 'hi', [msg(7, 'hi', 'Hello.')], { forNow: 'turn-1' }),
  thread(SHUT_BARE, 'Shed', [msg(5, 'Paint the shed', 'Painted.', true)], { closed: { how: 'acked', at: new Date().toISOString(), by: 'human' } }),
]

type Json = Record<string, any>
async function api(method: string, p: string, body?: unknown, headers: Record<string, string> = {}): Promise<{ status: number; json: Json }> {
  const res = await fetch(`${base}${p}`, { method, headers: { 'content-type': 'application/json', ...headers }, ...(body ? { body: JSON.stringify(body) } : {}) })
  return { status: res.status, json: await res.json().catch(() => ({})) as Json }
}
/** Start a run and read it once it is over: `written` as rows, `skipped` as counts. */
const run = async (more: object = {}): Promise<{ status: number; json: Json }> => {
  const started = await api('POST', '/api/v1/org/organize/describe', { node: lead, ...more })
  if (started.status !== 200) return started
  await vi.waitFor(async () => expect((await api('GET', '/api/v1/org/organize/describe')).json.run).toMatchObject({ id: started.json.run.id, running: false }), { timeout: 10_000 })
  return { status: 200, json: (await api('GET', '/api/v1/org/organize/describe')).json.run }
}
const undo = (more: object = {}) => api('POST', '/api/v1/org/organize/describe/undo', { node: lead, ...more })
const stored = async (id: string) => (await store.readThreads(lead)).threads.find((t) => t.id === id)!
/** All of a thread but the words a run writes and its record of them. */
const rest = ({ description: _d, title: _t, titled: _i, describeWas: _w, ...t }: OrgThread) => t
const says = (d: string, title = 'A title') => setAuditReadOverride('describe', async () => `{"description":"${d}","title":"${title}"}`)

beforeAll(async () => {
  _resetOrgEnabledForTesting(true)
  lead = (await addTask({ title: 'Allotment VP', project: 'Allotment', source: 'local', org_role: 'lead' } as never)).task.id
  const dir = path.join(WALNUT_HOME, 'org', 'threads')
  await fs.mkdir(dir, { recursive: true })
  await fs.writeFile(path.join(dir, `${lead}.json`), JSON.stringify({ version: 1, taskId: lead, threads: SEED }))
  const server = await startServer({ port: 0, dev: true })
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  await createSessionRecord(SID, lead, 'Allotment', undefined, { initialProcessStatus: 'idle' })
  await api('PUT', '/api/config', { experimental: { threads_organize: true } })
  await vi.waitFor(async () => expect(await organizeOn()).toBe(true), { timeout: 5000 })
}, 60_000)
afterAll(async () => { setAuditReadOverride('describe', null); await stopServer(); await fs.rm(WALNUT_HOME, { recursive: true, force: true }) })

describe('Walnut writes thread descriptions again', () => {
  it('his own description in the page is marked his, and a node cannot replace it', async () => {
    expect((await api('PATCH', `/api/v1/tasks/${lead}/threads/${HIS}`, { description: 'Pick the apples before the frost.' })).status).toBe(200)
    expect((await stored(HIS)).descriptionBy).toBe('human')
    const node = await api('PATCH', `/api/v1/tasks/${lead}/threads/${HIS}`, { description: 'Mine now' }, { 'x-walnut-caller-sid': SID })
    expect(node.status).toBe(409)
    expect((await stored(HIS)).description).toBe('Pick the apples before the frost.')
  })

  it('writes the open and the described closed ones, and moves nothing else on them', async () => {
    const before = await Promise.all([POND, SEND, SHUT].map(stored))
    says('Keep the pond watertight.', 'Seed order')
    const { status, json } = await run()
    expect(status).toBe(200)
    // POND, SEND, SHUT and NEEDS; the words themselves are answered only for named threads.
    expect(json).toMatchObject({ written: 4, rows: [], skipped: { chat: 1, his: 1, closed: 1 } })
    expect((await stored(NEEDS)).title).toBe('order the peat')
    expect((await stored(NOW)).description).toBeUndefined()
    expect((await stored(HIS)).description).toBe('Pick the apples before the frost.')
    expect((await stored(SHUT_BARE)).description).toBeUndefined()
    const after = await Promise.all([POND, SEND, SHUT].map(stored))
    expect(after.map(rest)).toEqual(before.map(rest))
    expect(after.map((t) => t.description)).toEqual(Array(3).fill('Keep the pond watertight.'))
    // Only the title that was his message word for word gives way.
    expect(after.map((t) => t.title)).toEqual(['Pond liner', 'Seed order', 'Hedge'])
    expect(JSON.stringify((await api('GET', `/api/v1/tasks/${lead}/threads/${POND}`)).json)).not.toContain('describeWas')
  })

  it('a second run leaves what it wrote, unless a thread is named', async () => {
    expect((await run()).json).toMatchObject({ written: 0, skipped: { done: 4 } })
    says('Keep the pond from leaking.')
    expect((await run({ ids: [POND] })).json).toMatchObject({ written: 1, rows: [{ thread: POND, to: { description: 'Keep the pond from leaking.' } }] })
    expect((await run({ ids: [POND], leave: [POND] })).json.skipped).toEqual({ left: 1 })
    expect((await run({ ids: [POND], before: AT })).json.skipped).toEqual({ newer: 1 })
  })

  it('a dry run answers what it would write and writes nothing; again writes over a run, never over newer words', async () => {
    says('Tried.')
    expect((await run({ ids: [POND], dry: true })).json).toMatchObject({ dry: true, rows: [{ thread: POND, to: { description: 'Tried.' } }] })
    expect((await stored(POND)).description).toBe('Keep the pond from leaking.')
    expect((await run({ again: AT, dry: true })).json).toMatchObject({ written: 0, skipped: { done: 4 } })
    expect((await run({ again: new Date().toISOString(), dry: true })).json.written).toBe(4)
    expect((await api('POST', '/api/v1/org/organize/describe', { node: lead, model: 'no-such-model' })).status).toBe(400)
    // A run writes unless told not to: a dry it cannot read, or a misspelt one, starts nothing.
    for (const bad of [{ dry: 'true' }, { dry: 1 }, { dryrun: true }]) expect((await api('POST', '/api/v1/org/organize/describe', { node: lead, ...bad })).status).toBe(400)
  })

  it('a description he made his while the model read is left', async () => {
    setAuditReadOverride('describe', async () => {
      await store.writeThreadsFor(lead, (cur) => ({ file: { ...cur, threads: cur.threads.map((t) => (t.id === POND ? { ...t, descriptionBy: 'human' as const } : t)) }, out: null, changed: { kind: 'swept' as const } }))
      return '{"description":"late"}'
    })
    expect((await run({ ids: [POND] })).json.changed).toEqual([POND])
    await store.writeThreadsFor(lead, (cur) => ({ file: { ...cur, threads: cur.threads.map((t) => { if (t.id !== POND) return t; const { descriptionBy: _b, ...rest } = t; return rest as OrgThread }) }, out: null, changed: { kind: 'swept' as const } }))
    expect((await stored(POND)).description).toBe('Keep the pond from leaking.')
  })

  it('the model reads who keeps the thread and that he wrote nothing in it', async () => {
    const { describeInput } = await import('../../src/core/org/thread-describe.js')
    const bare = describeInput({ ...thread(POND, 'Pond', []), opener: { text: 'A tear in the liner.', at: AT } } as unknown as OrgThread, '<<m>>', { person: 'Ann', task: 'Allotment VP', project: 'Allotment' })
    expect(bare).toContain('The person is called: Ann')
    expect(bare).toContain('Kept by the task: Allotment VP (project Allotment)')
    expect(bare).toContain('wrote nothing in this thread')
    expect(describeInput(thread(POND, 'Pond', [msg(9, 'fix it', 'ok')]), '<<m>>')).not.toContain('wrote nothing')
  })

  it('a second run on a thread whose title it wrote keeps the way back to his words', async () => {
    says('Order the seeds.', 'Never used')
    expect((await run({ ids: [SEND] })).json.written).toBe(1)
    expect(await stored(SEND)).toMatchObject({ title: 'Seed order', description: 'Order the seeds.', describeWas: { was: { title: 'send' }, wrote: { title: 'Seed order' } } })
  })

  it('the label is in the language of the words, and a link only the old description held stays', async () => {
    const { finished } = await import('../../src/core/org/thread-describe.js')
    const t = thread(POND, 'Pond', [msg(8, 'see https://example.com/w/1', 'ok')], { description: 'Orders: https://example.com/w/1, https://example.com/w/2.' })
    expect(finished(t, 'Keep it tight.\nDone when: no leak.')).toBe('Keep it tight.\nDone when: no leak.\nLinks: https://example.com/w/2')
    // Chinese words with the English label.
    expect(finished({ ...t, description: undefined } as OrgThread, '\u4fee\u6c60\u5858\nDone when: \u4e0d\u6f0f')).toBe('\u4fee\u6c60\u5858\n\u505a\u597d\u7684\u6837\u5b50\uff1a\u4e0d\u6f0f')
  })

  it('no readable answer, or words changed meanwhile, leaves the thread', async () => {
    setAuditReadOverride('describe', async () => 'I cannot say.')
    expect((await run({ ids: [POND] })).json.no_answer).toEqual([POND])
    setAuditReadOverride('describe', async () => {
      await api('PATCH', `/api/v1/tasks/${lead}/threads/${SHUT}`, { description: 'Hedge, by a node' }, { 'x-walnut-caller-sid': SID })
      return '{"description":"late"}'
    })
    expect((await run({ ids: [SHUT] })).json.changed).toEqual([SHUT])
  })

  it('the undo gives the first words back, never over newer ones', async () => {
    const { json } = await undo()
    expect(json.restored.sort()).toEqual([POND, SEND, NEEDS].sort())
    expect(json.changed).toEqual([SHUT])
    expect(await stored(POND)).toMatchObject({ title: 'Pond liner', description: 'The liner is patched, shall I buy a new one?' })
    const send = await stored(SEND)
    expect([send.title, send.description, send.describeWas]).toEqual(['send', undefined, undefined])
  })

  it('a run over every node answers counts, and the threads the model gave no answer for', async () => {
    setAuditReadOverride('describe', async (input) => (input.includes('pond liner') ? 'no' : '{"description":"Kept in order."}'))
    const first = (await run({ all: true })).json
    expect(first).toMatchObject({ later: 0, no_answer: [POND], changed: [] })
    expect(first.written).toBe(2)
    expect(first.skipped).toMatchObject({ his: 1, chat: 1, closed: 1, done: 1 })
    expect((await run({ all: true, leave: [POND] })).json).toMatchObject({ written: 0, no_answer: [] })
  })
})
