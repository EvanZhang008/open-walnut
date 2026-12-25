/**
 * A merged thread stays as a closed record, on a real server (src/core/org/thread-merged-record.ts;
 * 2026-11-29, the user, paraphrased: a merged thread is closed, archived with a clear reason, and
 * links to where it went, for every node):
 *
 *   1. the node merges one of its threads (thread_update merge_into, as its session): the record on
 *      its node names the thread it went into and the node; thread_get of the old id answers what
 *      happened, then reads the thread it went into; thread_list with closed and ids lists the record
 *      with merged_into; both answers stay under their caps;
 *   2. he merges two threads from the Threads view (a PATCH with no session): the record says he did;
 *   3. a merge across the task tree: the caller's pointer says it was merged into the thread on the
 *      other task, with that task; the task there keeps the merge's record, as for any merge there, with
 *      the task it came from, so an Undo gives the thread back whole;
 *   4. after a restart every record reads back the same, and his follow-up to the old id joins the
 *      thread it went into.
 *
 * What's real: server, task store, threads store, routes and ops. Mocked: constants. No session runs.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-thread-merged-record'))

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { addTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { createSessionRecord, updateSessionRecord } from '../../src/core/session-tracker.js'
import { ensureProjectLead } from '../../src/core/org/org-store.js'
import { fileThreadMessage, readThreads } from '../../src/core/org/threads-store.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'
import { getOp } from '../../src/ops/index.js'
import { agentAnswer, CONTENT_MAX_CHARS } from '../../src/ops/answer.js'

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

const stored = async (taskId: string, id: string) => (await readThreads(taskId)).threads.find((t) => t.id === id)

async function start(): Promise<void> {
  const server = await startServer({ port: 0, dev: true })
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
}

beforeAll(async () => {
  const lead = (await ensureProjectLead(PROJECT)).id
  parent = await node('Barn repairs', lead)
  child = await node('Roof work', parent.id)
  await writeThreads(parent.id, [
    asked('th-e00001', 'the barn roof leaks by the door'),
    asked('th-e00002', 'the barn roof leaks over the hay too'),
    asked('th-e00003', 'paint the shed green'),
    asked('th-e00004', 'the shed paint should match the fence'),
    asked('th-e00005', 'the roof gutter came loose'),
  ])
  await writeThreads(child.id, [asked('th-e00006', 'fix the roof gutter on the north side')])
  await start()
}, 60_000)

afterAll(async () => {
  await stopServer()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
})

describe('a merged thread stays as a closed record', () => {
  it('by the node: the record names where it went; thread_get and thread_list of the old id say so, under their caps', async () => {
    await op('thread_update', { id: 'th-e00002', merge_into: 'th-e00001' }, parent.sid)
    const rec = await stored(parent.id, 'th-e00002')
    expect(rec).toMatchObject({
      messages: [], closed: { how: 'dropped', by: `task:${parent.id}` },
      mergedInto: { id: 'th-e00001', title: 'the barn roof leaks by the door', by: `task:${parent.id}` },
    })
    // His words are only in the thread it went into.
    expect((await stored(parent.id, 'th-e00001'))?.messages.map((m) => m.text)).toEqual(['the barn roof leaks by the door', 'the barn roof leaks over the hay too'])

    const got = await op('thread_get', { task: parent.id, id: 'th-e00002' }, parent.sid)
    expect(String(got.result.outcome)).toMatch(/^th-e00002 was merged into th-e00001 "the barn roof leaks by the door" by the node \(.+\), \d{4}-.+; that thread is read here\. Thread th-e00001 /)
    expect(got.result.merged_from).toMatchObject({ id: 'th-e00002', into: { id: 'th-e00001', title: 'the barn roof leaks by the door' } })
    expect((got.result.thread as OrgThread).id).toBe('th-e00001')
    expect(JSON.stringify(got.answer).length).toBeLessThanOrEqual(CONTENT_MAX_CHARS)
    expect(JSON.stringify(got.answer)).toContain('was merged into th-e00001')

    const listed = await op('thread_list', { task: parent.id, closed: true, ids: ['th-e00002'] }, parent.sid)
    expect(JSON.stringify(listed.answer).length).toBeLessThanOrEqual(CONTENT_MAX_CHARS)
    const rows = (listed.answer.threads ?? (listed.answer.result as Record<string, unknown> | undefined)?.threads) as Array<Record<string, unknown>> | undefined
    const row = rows?.find((r) => r.id === 'th-e00002')
    expect(row, JSON.stringify(listed.answer)).toBeTruthy()
    expect(row).toMatchObject({ merged_into: 'th-e00001' })
    // A list with no ids keeps it out of the open ones.
    const open = await api<{ threads: OrgThread[] }>('GET', `/tasks/${parent.id}/threads?open=1`)
    expect(open.json.threads.map((t) => t.id)).not.toContain('th-e00002')
  })

  it('by him from the Threads view: the record says he merged it, and the view lists it with the closed ones', async () => {
    const r = await api('PATCH', `/tasks/${parent.id}/threads/th-e00004`, { merge_into: 'th-e00003' })
    expect(r.status).toBe(200)
    expect(await stored(parent.id, 'th-e00004')).toMatchObject({ messages: [], closed: { by: 'human' }, mergedInto: { id: 'th-e00003', title: 'paint the shed green', by: 'human' } })
    const all = await api<{ threads: OrgThread[] }>('GET', `/tasks/${parent.id}/threads`)
    const row = all.json.threads.find((t) => t.id === 'th-e00004')
    expect(row).toMatchObject({ closed: { how: 'dropped' }, mergedInto: { id: 'th-e00003', title: 'paint the shed green', by: 'human' } })
    const got = await op('thread_get', { task: parent.id, id: 'th-e00004' })
    expect(String(got.result.outcome)).toContain('th-e00004 was merged into th-e00003 "paint the shed green" by the user')
  })

  it('across the task tree: the caller\'s pointer names the thread and the task it went into; the task there keeps the record its Undo needs', async () => {
    const r = await api<{ merged_on?: { task: string } }>('PATCH', `/tasks/${parent.id}/threads/th-e00005`, { merge_into: 'th-e00006' }, parent.sid)
    expect(r.status).toBe(200)
    expect(r.json.merged_on?.task).toBe(child.id)
    const pointer = await stored(parent.id, 'th-e00005')
    expect(pointer).toMatchObject({
      movedTo: { task: child.id, merged: 'th-e00006' },
      mergedInto: { id: 'th-e00006', title: 'fix the roof gutter on the north side', task: child.id, taskTitle: 'Roof work', by: `task:${parent.id}` },
    })
    expect(await stored(child.id, 'th-e00005')).toMatchObject({ closed: { how: 'dropped' }, mergedInto: { id: 'th-e00006' }, mergeKept: { home: parent.id, from: { title: 'the roof gutter came loose' } }, messages: [] })
    expect((await stored(child.id, 'th-e00006'))?.was).toEqual(['th-e00005'])
    // The caller's list shows the pointer with where it went, as a record of its own merge would.
    const all = await api<{ threads: OrgThread[] }>('GET', `/tasks/${parent.id}/threads`)
    expect(all.json.threads.find((t) => t.id === 'th-e00005')?.mergedInto).toMatchObject({ id: 'th-e00006', task: child.id })
    const got = await op('thread_get', { task: parent.id, id: 'th-e00005' }, parent.sid)
    expect(String(got.result.outcome), String(got.result.outcome)).toContain(`th-e00005 was merged into th-e00006 "fix the roof gutter on the north side" on Roof work (${child.id}) by the node (${parent.id})`)
  })

  it('after a restart every record reads back the same, and his follow-up to an old id joins the thread it went into', async () => {
    const before = await Promise.all(['th-e00002', 'th-e00004', 'th-e00005'].map((id) => stored(parent.id, id)))
    await stopServer()
    await start()
    const after = await Promise.all(['th-e00002', 'th-e00004', 'th-e00005'].map((id) => stored(parent.id, id)))
    expect(after).toEqual(before)
    const all = await api<{ threads: OrgThread[] }>('GET', `/tasks/${parent.id}/threads`)
    expect(all.json.threads.filter((t) => t.mergedInto).map((t) => t.id).sort()).toEqual(['th-e00002', 'th-e00004', 'th-e00005'])
    const filed = await fileThreadMessage(parent.id, { text: 'the leak by the door is worse after the rain', via: 'follow-up', threadId: 'th-e00002', at: new Date().toISOString() })
    expect(filed).toMatchObject({ thread: { id: 'th-e00001' }, created: false })
    expect((await stored(parent.id, 'th-e00002'))?.messages).toEqual([])
  })
})
