/**
 * GET /api/v1/threads/:id/holder: where a thread lives by its id alone, for a thread id link in text
 * (experiment thread_id_links; src/web/routes/thread-holder-v1.ts). Found, closed, unknown, a bad id,
 * a replica, a lookup past its deadline, which answers 503 busy instead of pinning the request, a
 * lookup that met a host link failure, which is the 503 every host outage is, never a 500, and a
 * thread whose task was deleted, which is 404 task_gone (the page then asks nothing more), and a
 * thread of a task nothing can show the Threads of (no chat, no Org node), which says no_view.
 * The lookup itself on a real store: thread-holder-find.test.ts.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import express from 'express'
import request from 'supertest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants())
const state = vi.hoisted(() => ({
  follower: false,
  locate: (async () => null) as (id: string) => Promise<unknown>,
  tasks: null as string[] | null,
  /** What each task carries besides its id; a task named nowhere here has a chat. */
  fields: {} as Record<string, Record<string, unknown>>,
}))
vi.mock('../../../src/core/server-role.js', () => ({ isFollower: () => state.follower, followerName: () => 'The companion' }))
vi.mock('../../../src/core/org/thread-holder-find.js', () => ({ findThreadHolder: (id: string) => state.locate(id) }))
// Every task exists unless a test names the ones that do.
vi.mock('../../../src/core/task-manager.js', () => ({
  listTasksByIds: async (ids: string[]) => ids.filter((x) => !state.tasks || state.tasks.includes(x)).map((x) => ({ id: x, ...(state.fields[x] ?? { session_id: `s-${x}` }) })),
}))

const { threadHolderV1Router } = await import('../../../src/web/routes/thread-holder-v1.js')
const { markLinkFailure } = await import('../../../src/providers/link-failure.js')
const app = express().use('/api/v1', threadHolderV1Router)

const ID = 'th-3fa9c01b7e22'

afterEach(() => {
  state.follower = false
  state.locate = async () => null
  state.tasks = null
  state.fields = {}
  vi.useRealTimers()
})

describe('GET /api/v1/threads/:id/holder', () => {
  it('a found thread names its task and title; a closed one says so', async () => {
    state.locate = async (id) => ({ node: 'task-garden-1', thread: { id, title: 'Tomato seedlings' } })
    expect((await request(app).get(`/api/v1/threads/${ID}/holder`).expect(200)).body)
      .toEqual({ thread_id: ID, task_id: 'task-garden-1', title: 'Tomato seedlings', closed: false, tasks: [] })
    state.locate = async (id) => ({ node: 'task-garden-1', thread: { id, title: 'Straw mulch', closed: { how: 'acked', at: '2026-12-01T00:00:00Z' } } })
    expect((await request(app).get(`/api/v1/threads/${ID}/holder`).expect(200)).body.closed).toBe(true)
  })

  it('says which tasks the thread lists, by id only', async () => {
    state.locate = async (id) => ({ node: 'task-garden-1', thread: { id, title: 'Tomato seedlings', summary: 'Potted on', tasks: ['task-orchard', 'task-gone'], messages: [{ id: 'tm-0a0b0c', text: 'Water them' }] } })
    expect((await request(app).get(`/api/v1/threads/${ID}/holder`).expect(200)).body)
      .toEqual({ thread_id: ID, task_id: 'task-garden-1', title: 'Tomato seedlings', closed: false, tasks: ['task-orchard', 'task-gone'] })
  })

  it('a thread of a task with no chat says no_view; a node with none still has its Org page', async () => {
    state.locate = async (id) => ({ node: 'task-orchard', thread: { id, title: 'Pruning' } })
    state.fields = { 'task-orchard': { project: 'Orchard', threads_on: true } }
    expect((await request(app).get(`/api/v1/threads/${ID}/holder`).expect(200)).body)
      .toEqual({ thread_id: ID, task_id: 'task-orchard', title: 'Pruning', closed: false, tasks: [], no_view: true })
    // Any session slot is a chat to open the Threads beside.
    for (const slot of [{ exec_session_id: 's-1' }, { plan_session_id: 's-2' }, { session_ids: ['s-3'] }]) {
      state.fields = { 'task-orchard': slot }
      expect((await request(app).get(`/api/v1/threads/${ID}/holder`).expect(200)).body.no_view).toBeUndefined()
    }
    // A lead's Threads are on the Org page, chat or not.
    state.fields = { 'task-orchard': { org_role: 'lead' } }
    expect((await request(app).get(`/api/v1/threads/${ID}/holder`).expect(200)).body.no_view).toBeUndefined()
  })

  it('a thread whose task was deleted is 404 task_gone, never a 200 that opens a task that is not there', async () => {
    state.locate = async (id) => ({ node: 'task-garden-gone', thread: { id, title: 'Old trellis' } })
    state.tasks = ['task-garden-1']
    const res = await request(app).get(`/api/v1/threads/${ID}/holder`).expect(404)
    expect(res.body.error.code).toBe('task_gone')
    expect(res.body.error.message).toMatch(/no longer exists/)
  })

  it('an id no thread has is 404 no_thread; a malformed one is 400 and never looked up', async () => {
    expect((await request(app).get(`/api/v1/threads/${ID}/holder`).expect(404)).body.error.code).toBe('no_thread')
    let asked = 0
    state.locate = async () => { asked++; return null }
    await request(app).get('/api/v1/threads/th-zz/holder').expect(400)
    await request(app).get('/api/v1/threads/lt-abc-defg/holder').expect(400)
    expect(asked).toBe(0)
  })

  it('a replica answers 503 primary_only (the threads live on the leader)', async () => {
    state.follower = true
    expect((await request(app).get(`/api/v1/threads/${ID}/holder`).expect(503)).body.error.code).toBe('primary_only')
  })

  it('a lookup past the deadline answers 503 busy and does not hold the request', async () => {
    // The lookup never settles: only the deadline can answer, so without it this test times out.
    state.locate = () => new Promise(() => { /* never settles */ })
    const res = await request(app).get(`/api/v1/threads/${ID}/holder`).expect(503)
    expect(res.body.error.code).toBe('busy')
  })

  it('a lookup that throws answers 500, never hangs', async () => {
    state.locate = async () => { throw new Error('store unreadable') }
    expect((await request(app).get(`/api/v1/threads/${ID}/holder`).expect(500)).body.error.code).toBe('internal')
  })

  it('a lookup that met a host link failure answers 503 host_reconnecting, not a 500', async () => {
    state.locate = async () => { throw markLinkFailure(new Error('daemon command timeout: threads.read (5000ms)'), 'no-answer') }
    const res = await request(app).get(`/api/v1/threads/${ID}/holder`).expect(503)
    expect(res.body.error.code).toBe('host_reconnecting')
  })
})
