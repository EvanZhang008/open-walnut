/**
 * Sub-threads through the real server (experiment threads_layers; src/core/org/thread-branch-out.ts,
 * the Tree's model web/src/components/org/thread-cards-tree-model.ts):
 *
 *   1. Branch out of a later request is the split door's `request`: the request and its follow-up go
 *      into one sub-thread under the thread, numbers kept, the source open; the first request is
 *      refused 409 first_request and nothing moves;
 *   2. the route hands each sub-thread's parent, and the Tree's model draws the thread with its
 *      sub-thread under it.
 *
 * What's real: server, config, threads store, the requests write layer, the routes. Mocked: constants.
 * Invented garden data.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import type { Server } from 'node:http'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-threads-request-view-tree'))

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { addTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { threadsRequestsNow } from '../../src/core/org/thread-requests-switch.js'
import { threadsLayersNow } from '../../src/core/org/thread-layers-switch.js'
import { entriesOf } from '../../web/src/components/org/request-view-model'
import { inFamilies, parentsHere } from '../../web/src/components/org/thread-cards-tree-model'
import type { OrgThread as WebThread } from '../../web/src/api/org-threads'

let server: Server
let port: number
let node = ''
const SOURCE = 'th-b0b1b2b3b4b5'
const at = (minAgo: number) => new Date(Date.now() - minAgo * 60_000).toISOString()

async function api<T = Record<string, unknown>>(method: string, p: string, body?: unknown): Promise<{ status: number; json: T }> {
  const res = await fetch(`http://127.0.0.1:${port}${p}`, {
    method,
    headers: { 'content-type': 'application/json' },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  })
  return { status: res.status, json: await res.json().catch(() => ({})) as T }
}

async function threads(): Promise<WebThread[]> {
  const r = await api<{ threads: WebThread[] }>('GET', `/api/v1/tasks/${node}/threads`)
  expect(r.status).toBe(200)
  return r.json.threads
}

beforeAll(async () => {
  await fs.mkdir(`${WALNUT_HOME}/org/threads`, { recursive: true })
  server = await startServer({ port: 0, dev: true })
  port = (server.address() as { port: number }).port
  node = (await addTask({ title: 'Plan the garden', project: 'Garden' })).task.id
  await updateTaskRaw(node, { threads_on: true } as never, { emitEvent: true })
  const plan = {
    id: SOURCE, title: 'Garden 2027 plan', titled: true, state: 'working', tno: 10, createdAt: at(90), updatedAt: at(5),
    messages: [
      { id: 'tm-b0b1b201', at: at(90), text: 'Plan the beds for next year.', via: 'chat', readsNothing: true, req: 51, round: 'A', replies: [] },
      { id: 'tm-b0b1b202', at: at(60), text: 'Redo the rose bed: which roses?', via: 'chat', readsNothing: true, req: 57, round: 'B', replies: [] },
      { id: 'tm-b0b1b203', at: at(50), text: 'And how much compost?', via: 'chat', readsNothing: true, req: 58, round: 'C', re: 'tm-b0b1b202', replies: [] },
    ],
  }
  await fs.writeFile(`${WALNUT_HOME}/org/threads/${node}.json`, JSON.stringify({ version: 1, taskId: node, threads: [plan] }))
}, 60_000)

afterAll(async () => {
  await stopServer()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
}, 60_000)

describe('sub-threads on a real server', () => {
  it('with sub-threads off a request\'s Branch out is refused whole (409) and nothing moves; the console\'s config says it takes a Branch out', async () => {
    expect((await api('PUT', '/api/config', { experimental: { threads_requests: true, threads_layers: false } })).status).toBe(200)
    await vi.waitFor(() => { expect(threadsRequestsNow() && !threadsLayersNow()).toBe(true) }, { timeout: 5000 })
    const r = await api('POST', `/api/v1/tasks/${node}/threads/${SOURCE}/split`, { message: 'tm-b0b1b202', request: true, keep_open: true })
    expect(r.status).toBe(409)
    expect(JSON.stringify(r.json)).toContain('Sub-threads are off here')
    const list = await threads()
    expect(list.map((t) => t.id), 'no thread made').toEqual([SOURCE])
    expect(list[0]!.messages).toHaveLength(3)
    const config = await api<{ sendCapabilities?: string[] }>('GET', '/api/config')
    expect(config.json.sendCapabilities).toContain('thread-branch-v1')
  })

  it('turns the switches on', async () => {
    expect((await api('PUT', '/api/config', { experimental: { threads_requests: true, threads_layers: true } })).status).toBe(200)
    await vi.waitFor(() => { expect(threadsRequestsNow() && threadsLayersNow()).toBe(true) }, { timeout: 5000 })
  })

  it('refuses to branch out the thread\'s first request, and moves nothing', async () => {
    const r = await api<{ error?: { code?: string }; code?: string }>('POST', `/api/v1/tasks/${node}/threads/${SOURCE}/split`, { message: 'tm-b0b1b201', request: true })
    expect(r.status).toBe(409)
    expect(JSON.stringify(r.json)).toContain('first_request')
    expect((await threads()).find((t) => t.id === SOURCE)!.messages).toHaveLength(3)
  })

  it('branches out #57 with its follow-up #58 into one sub-thread under the plan; the route and the tree name its parent', async () => {
    const r = await api<{ thread: WebThread; from: WebThread }>('POST', `/api/v1/tasks/${node}/threads/${SOURCE}/split`, { message: 'tm-b0b1b202', request: true })
    expect(r.status, JSON.stringify(r.json)).toBe(201)
    const subId = r.json.thread.id
    const list = await threads()
    const sub = list.find((t) => t.id === subId)!
    expect(entriesOf(sub).map((e) => e.r.no)).toEqual([57, 58])
    expect(sub.parent).toMatchObject({ id: SOURCE, title: 'Garden 2027 plan', named: false })
    const src = list.find((t) => t.id === SOURCE)!
    expect(entriesOf(src).map((e) => e.r.no)).toEqual([51])
    expect(src.closed).toBeFalsy()
    expect(parentsHere(list, true).get(subId)).toMatchObject({ id: SOURCE })
    // The Tree draws the sub-thread under its parent, one indent in.
    const tree = inFamilies({ open: list }, ['open'], parentsHere(list, true))
    expect(tree.lists.open.map((t) => t.id)).toEqual([SOURCE, subId])
    expect([...tree.child].map(([t, level]) => [t.id, level])).toEqual([[subId, 1]])
    // The sub-thread's later request branches out in turn, one level further down.
    const nested = await api<{ thread: WebThread }>('POST', `/api/v1/tasks/${node}/threads/${subId}/split`, { message: 'tm-b0b1b203', request: true, keep_open: true })
    expect(nested.status, JSON.stringify(nested.json)).toBe(201)
    const all = await threads()
    expect(entriesOf(all.find((t) => t.id === subId)!).map((e) => e.r.no)).toEqual([57])
    expect(entriesOf(all.find((t) => t.id === nested.json.thread.id)!).map((e) => e.r.no)).toEqual([58])
    expect(all.find((t) => t.id === nested.json.thread.id)!.branchOf?.id).toBe(subId)
    const deeper = inFamilies({ open: all }, ['open'], parentsHere(all, true))
    expect([...deeper.child].map(([t, level]) => [t.id, level]).sort()).toEqual([[subId, 1], [nested.json.thread.id, 2]].sort())
  })
})
