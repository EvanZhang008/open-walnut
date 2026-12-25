/**
 * A completed task's answered threads close into Done on a real server (experiment
 * threads_complete_task_closes, src/core/org/thread-complete-close.ts):
 *
 *   A task completed three days ago keeps an answered card whose answer he has read, never closed.
 *   1. off: the thread follow pass closes nothing, as before;
 *   2. on: the pass closes it by Walnut with "Its task was completed.", drawn in Done, and
 *      nothing of his marked read; on the same pass a card with his decision asked, one with his
 *      question unanswered, one he watches, one with an answer he has not read, and a card of a task
 *      completed two hours ago all stay;
 *   3. his Reopen opens it, and the next pass leaves it open;
 *   4. the switch turned on closes the cards already standing, with no pass of its own.
 *
 * What's real: server, bus, task store, threads store, the thread routes and the follow pass.
 * Mocked: constants, the daemon (MockDaemon), the CLI.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import type { Server } from 'node:http'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-complete-closes'))

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { addTask, updateTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { ensureMainTask } from '../../src/core/org/org-store.js'
import { readThreads, writeThreadsFor } from '../../src/core/org/threads-store.js'
import { runThreadFollowPass } from '../../src/core/org/thread-follow.js'
import { completeClosesNow } from '../../src/core/org/thread-complete-close-run.js'
import { closedAsFinished } from '../../src/core/org/thread-groups.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'
import { readUpTo } from '../helpers/numbered-threads.js'

const DAY = 24 * 3600_000
let server: Server
let port: number
const ago = (ms: number) => new Date(Date.now() - ms).toISOString()

async function api<T = Record<string, unknown>>(method: string, p: string, body?: unknown): Promise<{ status: number; json: T }> {
  const res = await fetch(`http://127.0.0.1:${port}${p.startsWith('/api/') ? '' : '/api/v1'}${p}`, {
    method, headers: { 'content-type': 'application/json' }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  })
  return { status: res.status, json: await res.json().catch(() => ({})) as T }
}

async function closesSwitch(on: boolean): Promise<void> {
  expect((await api('PUT', '/api/config', { experimental: { threads_complete_task_closes: on } })).status).toBe(200)
  await vi.waitFor(() => { expect(completeClosesNow()).toBe(on) }, { timeout: 30_000, interval: 100 })
}

/** A task with Threads on, completed `msAgo` ago. */
async function doneTask(title: string, msAgo: number): Promise<string> {
  const { task } = await addTask({ title, project: 'Allotment', source: 'local' } as never)
  await updateTask(task.id, { threads_on: true })
  await updateTask(task.id, { phase: 'COMPLETE' })
  await updateTaskRaw(task.id, { completed_at: ago(msAgo) })
  return task.id
}

/** An answered card of his on task `id`: his question and its answer two days ago, `extra` on top. */
function card(n: number, extra: Partial<OrgThread> = {}, more: OrgThread['messages'] = []): OrgThread {
  const id = `th-cc${String(n).padStart(8, '0')}`
  return {
    id, title: `Bed ${n} mulch`, titled: true, state: 'answered', createdAt: ago(2 * DAY + 60_000), updatedAt: ago(2 * DAY), by: 'agent', reply: `Bed ${n} gets straw.`, replyAt: ago(2 * DAY),
    messages: [{ id: `tm-cc${String(n).padStart(8, '0')}`, at: ago(2 * DAY + 60_000), text: `Should bed ${n} get mulch?`, via: 'chat', answer: { text: `Bed ${n} gets straw.`, at: ago(2 * DAY) } }, ...more],
    ...extra,
  } as OrgThread
}

/** The cards as the store keeps them, their answers read by his reaction but on those in `unread`. */
async function seed(taskId: string, threads: OrgThread[], unread: string[] = []): Promise<void> {
  await writeThreadsFor(taskId, (cur) => ({ file: { ...cur, threads: [...cur.threads, ...threads] }, out: null }))
  const read = Object.fromEntries(threads.filter((t) => !unread.includes(t.id)).map((t) => [t.id, ago(0)]))
  await writeThreadsFor(taskId, (cur) => ({ file: readUpTo(cur, read), out: null }))
}
const stored = async (taskId: string, id: string) => (await readThreads(taskId)).threads.find((t) => t.id === id)!

beforeAll(async () => {
  await fs.mkdir(WALNUT_HOME, { recursive: true })
  server = await startServer({ port: 0, dev: true })
  port = (server.address() as { port: number }).port
  await ensureMainTask()
}, 150_000)

afterAll(async () => {
  await stopServer()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
}, 60_000)

describe('a completed task\'s answered threads close into Done', () => {
  let bed = ''
  let fresh = ''

  it('off: the follow pass closes nothing', async () => {
    await closesSwitch(false)
    bed = await doneTask('Raised bed rebuild', 3 * DAY)
    await seed(bed, [card(1)])
    await runThreadFollowPass()
    expect((await stored(bed, card(1).id)).closed).toBeUndefined()
  }, 60_000)

  it('on: the pass closes it into Done by Walnut with its reason; what waits on him stays; nothing of his read', async () => {
    await closesSwitch(true)
    fresh = await doneTask('Compost bin', 2 * 3600_000)
    await seed(bed, [
      card(2, { state: 'needs', options: [{ id: 'o1', label: 'Straw' }, { id: 'o2', label: 'Bark' }] } as Partial<OrgThread>),
      card(3, {}, [{ id: 'tm-cc00000003b', at: ago(2 * DAY - 60_000), text: 'And how deep should the straw go?', via: 'chat' }]),
      card(4, { watched: { at: ago(3 * DAY), by: 'human' } }),
      // Its answer is one he has not read: an answer never leaves his list unread.
      card(6),
    ], [card(6).id])
    await seed(fresh, [card(5)])
    const before = await stored(bed, card(1).id)
    await vi.waitFor(async () => {
      await runThreadFollowPass()
      expect((await stored(bed, card(1).id)).closed).toBeDefined()
    }, { timeout: 30_000, interval: 500 })
    const done = await stored(bed, card(1).id)
    const completedAt = (await api<{ task: { completed_at: string } }>('GET', `/api/tasks/${bed}`)).json.task.completed_at
    expect(done.closed).toMatchObject({ how: 'acked', by: 'agent', settled: 'complete', why: 'Its task was completed.' })
    expect(closedAsFinished(done)).toBe(true)
    const listed = (await api<{ threads: OrgThread[] }>('GET', `/tasks/${bed}/threads`)).json.threads.find((t) => t.id === card(1).id)!
    expect(listed.closed?.why).toBe(done.closed!.why)
    // Nothing of his marked: the messages as they were, no known mark, no reaction.
    expect(done.messages).toEqual(before.messages)
    expect(done.messages.every((m) => m.readAt === undefined)).toBe(true)
    expect(done.known).toBeUndefined()
    expect(done.reactedAt).toBeUndefined()
    // His decision, his open question, his watch, an answer he has not read, and a task completed two hours ago: all stay.
    for (const n of [2, 3, 4, 6]) expect((await stored(bed, card(n).id)).closed, `card ${n}`).toBeUndefined()
    expect((await stored(fresh, card(5).id)).closed).toBeUndefined()
    // Read, that one closes at the next pass.
    await writeThreadsFor(bed, (cur) => ({ file: readUpTo(cur, { [card(6).id]: ago(0) }), out: null }))
    await runThreadFollowPass()
    expect((await stored(bed, card(6).id)).closed).toMatchObject({ how: 'acked', by: 'agent', settled: 'complete' })
  }, 90_000)

  it('his Reopen opens it, and the next pass leaves it open', async () => {
    const r = await api<{ thread: OrgThread }>('PATCH', `/tasks/${bed}/threads/${card(1).id}`, { reopen: true })
    expect(r.status, JSON.stringify(r.json)).toBe(200)
    expect((await stored(bed, card(1).id)).closed).toBeUndefined()
    await runThreadFollowPass({ now: Date.now() + 3 * DAY })
    expect((await stored(bed, card(1).id)).closed).toBeUndefined()
  }, 60_000)

  it('the switch turned on closes the cards already standing', async () => {
    await closesSwitch(false)
    const shed = await doneTask('Tool shed paint', 4 * DAY)
    await seed(shed, [card(6)])
    await closesSwitch(true)
    await vi.waitFor(async () => { expect((await stored(shed, card(6).id)).closed?.settled).toBe('complete') }, { timeout: 30_000, interval: 300 })
  }, 60_000)
})
