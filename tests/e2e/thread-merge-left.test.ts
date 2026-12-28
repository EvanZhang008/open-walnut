/**
 * A session's merge says what it leaves open, on a real server (src/core/org/thread-merge-left.ts;
 * 2026-12-24, the user: a thread that was not finished was merged, and nothing tracked its matter).
 *
 * What's real: server, task store, threads store, routes and ops. Mocked: constants. No session runs.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-thread-merge-left'))

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { addTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { createSessionRecord, updateSessionRecord } from '../../src/core/session-tracker.js'
import { ensureProjectLead } from '../../src/core/org/org-store.js'
import { fileThreadMessage, readThreads } from '../../src/core/org/threads-store.js'
import { validReplies } from '../../src/core/org/thread-requests.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'
import { messagesOn } from '../helpers/numbered-threads.js'
import { getOp } from '../../src/ops/index.js'
import { agentAnswer, CONTENT_MAX_CHARS } from '../../src/ops/answer.js'
import { threadsOnNow } from '../../src/core/org/keeps-threads.js'

const PROJECT = 'Hawthorn'
let base = ''
let parent = { id: '', sid: '' }
let child = { id: '', sid: '' }
let n = 0

const T0 = Date.now()
const iso = (minAgo: number) => new Date(T0 - minAgo * 60_000).toISOString()

/** One of his remarks as a stored thread (id th-<hex>, its message tm-<same hex>01). */
function asked(id: string, text: string, over: Partial<OrgThread> = {}): OrgThread {
  return {
    id, title: text, titled: true, state: 'working',
    messages: [{ id: `tm-${id.slice(3)}01`, at: iso(90), text, via: 'chat' }],
    createdAt: iso(90), updatedAt: iso(60), ...over,
  } as OrgThread
}

async function writeThreads(taskId: string, threads: OrgThread[]): Promise<void> {
  const dir = path.join(WALNUT_HOME, 'org', 'threads')
  await fs.mkdir(dir, { recursive: true })
  await fs.writeFile(path.join(dir, `${taskId}.json`), JSON.stringify({ version: 1, taskId, threads }))
}

/** A task with Threads on and an idle session of its own (its session's calls write as the node). */
async function node(title: string, parentId: string): Promise<{ id: string; sid: string }> {
  n += 1
  const id = (await addTask({ title, project: PROJECT, parent_task_id: parentId } as never)).task.id
  const sid = `${String(n).padStart(8, '0')}-eeee-4fff-8aaa-bbbbbbbbbbbb`
  await createSessionRecord(sid, id, PROJECT, WALNUT_HOME)
  await updateSessionRecord(sid, { process_status: 'idle' } as never)
  await updateTaskRaw(id, { session_id: sid, threads_on: true } as never, { source: 'test' })
  return { id, sid }
}

async function api<T = Record<string, unknown>>(method: string, p: string, body?: unknown, callerSid?: string): Promise<{ status: number; json: T }> {
  const res = await fetch(`${base}/api/v1${p}`, {
    method, headers: { 'content-type': 'application/json', ...(callerSid ? { 'x-walnut-caller-sid': callerSid } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  })
  return { status: res.status, json: await res.json().catch(() => ({})) as T }
}

/** An op as a session calls it, and its answer as the agent reads it (MCP). */
async function op(name: string, args: Record<string, unknown>, callerSid?: string): Promise<{ result: Record<string, unknown>; answer: Record<string, unknown> }> {
  const o = getOp(name)!
  const call = async (method: string, p: string, body?: unknown) => {
    const r = await api(method, p, body, callerSid)
    if (r.status >= 400) throw new Error(`${r.status} ${JSON.stringify(r.json)}`)
    return r.json
  }
  const result = await o.handler!(args, call as never) as Record<string, unknown>
  return { result, answer: agentAnswer(o, args, result, false, 'mcp') as Record<string, unknown> }
}

/** The messages the merge of `from` wrote on `t`: words, and how each was read. */
const saidOf = (t: OrgThread | undefined, from: string) => [t?.opener, ...(t?.messages ?? [])].flatMap((h) => validReplies((h as { replies?: unknown } | undefined)?.replies)).filter((r) => r.mergeOf === from).map((r) => [r.text, r.acted?.how])
const stored = async (taskId: string, id: string) => (await readThreads(taskId)).threads.find((t) => t.id === id)

async function start(): Promise<void> {
  const server = await startServer({ port: 0, dev: true })
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
}

const setFlags = (more: Record<string, boolean>) => fetch(`${base}/api/config`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ experimental: { threads_one_matter: true, ...more } }) })

beforeAll(async () => {
  const lead = (await ensureProjectLead(PROJECT)).id
  parent = await node('Barn repairs', lead)
  child = await node('Roof work', parent.id)
  const wrote = (text: string) => ({ reply: text, replyAt: iso(50), replyBy: `task:${parent.id}` }) as Partial<OrgThread>
  await writeThreads(parent.id, [
    asked('th-e00001', 'the barn roof leaks by the door'),
    asked('th-e00002', 'which roofer do we take', wrote('Two roofers sent a price.')),
    asked('th-e00003', 'paint the shed green', { state: 'answered', ...wrote('The shed is green.') }),
    asked('th-e00004', 'the shed door sticks', wrote('The hinge is on order.')),
    asked('th-e00005', 'the shed lock is stiff'),
    asked('th-e00007', 'when is the barn done', wrote('In May.')),
    asked('th-e00009', 'which paint is on the barn', wrote('Red oxide.')),
    asked('th-e0000a', 'the borrowed ladder is in the way', wrote('It can go behind the shed.')),
    asked('th-e0000b', 'scaffold for the barn', { state: 'needs', ask: 'Rent or buy the scaffold?', needsAt: iso(50), options: [{ id: 'o1', label: 'Rent', recommended: true }, { id: 'o2', label: 'Buy' }], ...wrote('Rent it: one weekend is enough.') } as Partial<OrgThread>),
    asked('th-e00008', 'is the barn insured', wrote('It is.')),
  ])
  await writeThreads(child.id, [
    asked('th-e00006', 'fix the roof gutter on the north side'),
    asked('th-e0000e', 'does the gutter hold', { state: 'answered', ...wrote('The gutter holds.') }),
    asked('th-e0000f', 'gutter work', { state: 'answered', ...wrote('The ladder is here.\n\n**Earlier on this card:** The hooks came.') }),
    asked('th-e0000c', 'order roof tiles', wrote('Ordered.')),
    asked('th-e0000d', 'roof tiles', wrote('They come in May.')),
  ])
  await start()
  await setFlags({ reply_thread_line: true, reply_turn_threads: true })
}, 60_000)

afterAll(async () => {
  await stopServer()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
})

describe('a session that merges says what is left open', () => {
  it('without it nothing is merged, and the refusal names the call', async () => {
    const r = await api<{ error: { message: string } }>('PATCH', `/tasks/${parent.id}/threads/th-e00002`, { merge_into: 'th-e00001' }, parent.sid)
    expect(r.status).toBe(400)
    expect(r.json.error.message).toContain('"left_open":"..."')
    expect((await stored(parent.id, 'th-e00002'))?.closed).toBeUndefined()
  })

  it('with it the kept card reads it, stays open, and names the old thread', async () => {
    const { answer } = await op('thread_update', { id: 'th-e00002', merge_into: 'th-e00001', left_open: 'He has not picked the roofer.\nTwo prices are in.' }, parent.sid)
    expect(JSON.stringify(answer)).toContain('th-e00001')
    const kept = await stored(parent.id, 'th-e00001')
    expect(kept?.state).toBe('working')
    expect(kept?.closed).toBeUndefined()
    expect(kept?.reply).toContain('He has not picked the roofer.')
    expect(kept?.reply).toContain('Merged in: [which roofer do we take](thread:th-e00002)')
    expect(kept?.was).toContain('th-e00002')
    // The session's reply of this turn links to the card that holds it now (turn-wrote.ts).
    expect(kept?.turnWrites?.map((w) => w.sid)).toEqual([parent.sid])
  })

  it('an answered card it goes into is open again', async () => {
    await op('thread_update', { id: 'th-e00004', merge_into: 'th-e00003', left_open: 'The hinge is not here yet.' }, parent.sid)
    const kept = await stored(parent.id, 'th-e00003')
    expect(kept?.state).toBe('working')
    expect(kept?.reply).toContain('The hinge is not here yet.')
  })

  it('his words the node never answered move with no more said; so does his own merge', async () => {
    await op('thread_update', { id: 'th-e00005', merge_into: 'th-e00003' }, parent.sid)
    expect((await stored(parent.id, 'th-e00003'))?.messages.map((m) => m.text)).toContain('the shed lock is stiff')
    expect((await api('PATCH', `/tasks/${parent.id}/threads/th-e00007`, { merge_into: 'th-e00001' })).status).toBe(200)
  })

  it('a join refused while his decision waits is asked again once he decided, and writes what is left then', async () => {
    await setFlags({ threads_requests: true })
    await vi.waitFor(() => expect(threadsOnNow()).toBe(true), { timeout: 5000 })
    const asked1 = await api<{ error: { message: string } }>('PATCH', `/tasks/${parent.id}/threads/th-e0000a`, { merge_into: 'th-e0000b' }, parent.sid)
    expect(asked1.json.error.message).toContain('"left_open":"..."')
    const join = () => api<{ error: { message: string } }>('PATCH', `/tasks/${parent.id}/threads/th-e0000a`, { merge_into: 'th-e0000b', left_open: 'The ladder must go back to Ana.' }, parent.sid)
    const refused = await join()
    expect(refused.status).toBe(409)
    expect(refused.json.error.message).toContain('merge them again once he has decided: Walnut does not do it by itself')
    expect((await stored(parent.id, 'th-e0000a'))?.mergedInto).toBeUndefined()
    // His decision and the node's answer to it join nothing by themselves; the node asks again.
    expect((await api('POST', `/tasks/${parent.id}/threads`, { text: 'Rent', thread: 'th-e0000b' })).status).toBeLessThan(300)
    await op('thread_update', { id: 'th-e0000b', state: 'answered', reply: 'Rented for Saturday.' }, parent.sid)
    expect((await stored(parent.id, 'th-e0000a'))?.mergedInto).toBeUndefined()
    expect((await join()).status).toBeLessThan(300)
    await vi.waitFor(async () => {
      const kept = await stored(parent.id, 'th-e0000b')
      expect(kept?.was).toContain('th-e0000a')
      // Its own message, still there and unread after the node's next answer.
      const said = [kept?.opener, ...(kept?.messages ?? [])].flatMap((h) => validReplies((h as { replies?: unknown } | undefined)?.replies))
      const left = said.filter((r) => r.text.includes('The ladder must go back to Ana.'))
      expect(left).toHaveLength(1)
      expect(left[0]?.text).toContain('(thread:th-e0000a)')
      expect(left[0]?.acted).toBeUndefined()
      expect(kept?.closed).toBeUndefined()
    }, { timeout: 5000 })
  })

  it('the id of a thread merged before asks the same of the thread it names now', async () => {
    await op('thread_update', { id: 'th-e0000c', merge_into: 'th-e0000d', left_open: 'none' }, child.sid)
    const r = await api<{ error: { message: string } }>('PATCH', `/tasks/${parent.id}/threads/th-e0000c`, { merge_into: 'th-e00006', left_open: '...' }, parent.sid)
    expect(r.status).toBe(400)
    expect(r.json.error.message).toContain('thread_update {"id":"th-e0000d"')
    expect((await stored(child.id, 'th-e0000d'))?.closed).toBeUndefined()
  })

  it('written by another task with no reply kept by itself, every result on the card is still on it', async () => {
    // The kept card holds two of its own words, the newer unread; the write comes from the task above.
    const r = await op('thread_update', { id: 'th-e0000e', merge_into: 'th-e0000f', left_open: 'The gutter bracket is still to buy.' }, parent.sid)
    expect(r.result.merged_on).toMatchObject({ task: child.id })
    const kept = (await stored(child.id, 'th-e0000f'))!
    expect(kept.reply).toContain('The gutter bracket is still to buy.')
    // Each a message of its own, once, and none of them copied into the summary.
    const said = messagesOn(kept, new Date().toISOString()).map(([words]) => words)
    for (const words of ['The gutter holds.', 'The ladder is here.', 'The hooks came.']) {
      expect(said.filter((x) => x === words)).toEqual([words])
      expect(kept.reply).not.toContain(words)
    }
  })

  it('across tasks it is written on the kept card there', async () => {
    const r = await op('thread_update', { id: 'th-e00008', merge_into: 'th-e00006', left_open: 'The policy number is owed to the roofer.' }, parent.sid)
    expect(r.result.merged_on).toMatchObject({ task: child.id })
    const kept = await stored(child.id, 'th-e00006')
    expect(kept?.reply).toContain('The policy number is owed to the roofer.')
    // One message for the merge, and it is his to read.
    expect(saidOf(kept, 'th-e00008')).toEqual([['The policy number is owed to the roofer.\n\nMerged in: [is the barn insured](thread:th-e00008)', undefined]])
  })

  it('"none" writes one message he has nothing to read in, and the card is as it was; its Undo takes it off; left_open without a merge is refused', async () => {
    const was = await stored(parent.id, 'th-e00001'), before = was?.reply
    await op('thread_update', { id: 'th-e00009', merge_into: 'th-e00001', left_open: 'none' }, parent.sid)
    const kept = await stored(parent.id, 'th-e00001')
    expect(kept?.was).toContain('th-e00009')
    expect(before).toContain('He has not picked the roofer.')
    expect(kept?.reply).toContain('He has not picked the roofer.')
    expect([kept?.reply, kept?.replyAt, kept?.state, kept?.title, kept?.latest]).toEqual([was?.reply, was?.replyAt, was?.state, was?.title, was?.latest])
    expect(saidOf(kept, 'th-e00009')).toEqual([['Merged in: [which paint is on the barn](thread:th-e00009)', 'done']])
    const undo = kept?.undoable?.find((c) => c.thread === 'th-e00009') ?? { at: kept?.wasBy?.['th-e00009']?.at }
    expect((await api('POST', `/tasks/${parent.id}/threads/th-e00001/undo`, { kind: 'merge', at: undo.at, thread: 'th-e00009' })).status).toBe(200)
    const back = await stored(parent.id, 'th-e00001')
    expect(back?.was ?? []).not.toContain('th-e00009')
    expect(saidOf(back, 'th-e00009')).toEqual([])
    expect((await api('PATCH', `/tasks/${parent.id}/threads/th-e00001`, { left_open: 'x' }, parent.sid)).status).toBe(400)
  })
})
