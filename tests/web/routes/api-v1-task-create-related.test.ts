/**
 * A session's task create answers with the related OPEN tasks
 * (src/core/sessions/related-open-tasks.ts), end to end through a real
 * startServer({ port: 0, dev: true }) with an isolated home.
 *
 * The contract pinned here:
 *   - a session caller (worker or Personal AI ask) whose new task looks like open work creates it,
 *     and the answer lists the look-alikes in `related` with one line saying what to do;
 *   - the list skips the new task, the caller's own task, the tasks above it, COMPLETE tasks,
 *     asks, leads, and tasks the brief names by id as other work (one it takes over
 *     under its own title stays), and includes the caller's own open subtasks;
 *   - the retired confirm_new and new_reason are accepted, whatever they hold, and change nothing;
 *   - a human (no caller header: the web console, the phone) gets no list;
 *   - a lookup that throws or hangs never holds the create;
 *   - the legacy POST /api/tasks and the task_create op say the same.
 * The harness turns the list off for every other test (vitest config env); this
 * file turns it back on.
 */
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest'
import fs from 'node:fs/promises'
import type { Server as HttpServer } from 'node:http'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-apiv1-taskcreate-related'))
vi.mock('../../../src/core/fork-title.js', async (orig) => ({
  ...(await orig<typeof import('../../../src/core/fork-title.js')>()),
  summarizeGroupLabel: vi.fn(async () => 'Refined Folder'),
}))

import { WALNUT_HOME } from '../../../src/constants.js'
import { startServer, stopServer } from '../../../src/web/server.js'
import { addTask, getTask, listTasks, updateTask, createFolder, addToGroup } from '../../../src/core/task-manager.js'
import { createSessionRecord, updateSessionRecord } from '../../../src/core/session-tracker.js'
import { RELATED_HINT, _injectRelatedLookupForTesting } from '../../../src/core/sessions/related-open-tasks.js'
import { executeOp } from '../../../src/ops/index.js'

let server: HttpServer
let port: number
const api = (p: string): string => `http://localhost:${port}${p}`

async function post(body: unknown, sid?: string, path = '/api/v1/tasks'): Promise<{ status: number; json: Record<string, any> }> {
  const res = await fetch(api(path), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(sid ? { 'x-walnut-caller-sid': sid } : {}) },
    body: JSON.stringify(body),
  })
  return { status: res.status, json: await res.json() as Record<string, any> }
}

const count = async (): Promise<number> => (await listTasks()).length

let seq = 0
async function session(taskId: string, project: string): Promise<string> {
  seq += 1
  const sid = `aaaaaaaa-2222-3333-4444-${String(seq).padStart(12, '0')}`
  await createSessionRecord(sid, taskId, project, `/repo/${project}`, { title: 'caller' })
  return sid
}

let worker: { id: string; sid: string }
let askSid: string
let subtaskId: string
let photoId: string
let parentId: string

beforeAll(async () => {
  process.env.WALNUT_RELATED_CHECK = '1'
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  await fs.mkdir(WALNUT_HOME, { recursive: true })
  server = await startServer({ port: 0, dev: true })
  const addr = server.address()
  if (!addr || typeof addr === 'string') throw new Error('no port')
  port = addr.port

  // A busy project: filler work that shares the common words.
  for (const t of ['Fix iOS widget layout', 'iOS test flake in drawer', 'Fix share sheet crash', 'Test tab bar scroll jump',
    'Fix iOS login screen crash', 'iOS: search bar slow first load', 'Fix dark mode flaky test']) {
    await addTask({ title: t, project: 'marina' })
  }
  // The caller's chain: a parent, the worker itself, and the worker's own subtask.
  parentId = (await addTask({ title: 'Mobile keyboard layout epic', project: 'marina' })).task.id
  const w = (await addTask({ title: 'Keyboard layout work', project: 'marina', parent_task_id: parentId })).task
  const folder = await createFolder('Mobile', 'marina')
  await addToGroup(folder.group_id, [w.id])
  worker = { id: w.id, sid: await session(w.id, 'marina') }
  subtaskId = (await addTask({ title: 'Fix iOS keyboard layout', project: 'marina', parent_task_id: w.id })).task.id
  // Look-alikes that must never be listed: done work, a conversation, a lead.
  const done = (await addTask({ title: 'Fix iOS keyboard layout regression', project: 'marina' })).task
  await updateTask(done.id, { phase: 'COMPLETE' })
  await addTask({ title: 'Fix iOS keyboard layout', project: 'Ask Walnut', walnut_agent: true })
  await addTask({ title: 'Fix iOS keyboard layout', project: 'marina', org_role: 'lead' })
  // An open task someone is working on right now.
  photoId = (await addTask({ title: 'iOS photo picker crash', project: 'marina' })).task.id
  const busy = await session(photoId, 'marina')
  await updateSessionRecord(busy, { process_status: 'running' })
  const ask = (await addTask({ title: 'Chat about the week', project: 'Ask Walnut', walnut_agent: true })).task
  askSid = await session(ask.id, 'Ask Walnut')
}, 60_000)

afterEach(() => { _injectRelatedLookupForTesting(null) })

afterAll(async () => {
  delete process.env.WALNUT_RELATED_CHECK
  await stopServer()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

/** The new task is there, and what its answer lists. */
async function madeWith(r: { status: number; json: Record<string, any> }): Promise<string[]> {
  expect(r.status, JSON.stringify(r.json)).toBe(201)
  expect(await getTask(r.json.task.id)).toBeTruthy()
  const ids = ((r.json.related ?? []) as Array<{ id: string }>).map((c) => c.id)
  expect(ids).not.toContain(r.json.task.id)
  expect(typeof r.json.related_hint).toBe(ids.length ? 'string' : 'undefined')
  return ids
}

describe('a session create that looks like open work is made, and lists it', () => {
  it('own subtask listed; own task, its parent, done work, asks and leads not', async () => {
    const r = await post({ title: 'Fix the iOS keyboard layout bug' }, worker.sid)
    const ids = await madeWith(r)
    expect(ids[0]).toBe(subtaskId)
    expect(ids).not.toContain(worker.id)
    expect(ids).not.toContain(parentId)
    expect(ids.length).toBeLessThanOrEqual(5)
    const titles = r.json.related.map((c: { title: string; project: string }) => `${c.project}:${c.title}`)
    expect(titles).not.toContain('marina:Fix iOS keyboard layout regression')
    expect(titles.filter((t: string) => t === 'marina:Fix iOS keyboard layout')).toHaveLength(1)
    expect(titles.some((t: string) => t.startsWith('Ask Walnut:'))).toBe(false)
    const own = r.json.related[0]
    expect(own).toMatchObject({ title: 'Fix iOS keyboard layout', project: 'marina', phase: 'TODO', session_running: false, your_subtask: true })
    // The words that carried the match; ones most open tasks share are left out.
    expect(own.reason).toContain('"keyboard"')
    expect(own.reason).toContain('your subtask')
    expect(typeof own.updated_at).toBe('string')
    expect(r.json.related_hint).toBe(RELATED_HINT)
  })

  it('a running candidate says so, with its folder-free place', async () => {
    const { json } = await post({ title: 'Photo picker crash on iOS' }, worker.sid)
    const photo = json.related.find((c: { id: string }) => c.id === photoId)
    expect(photo).toMatchObject({ session_running: true, project: 'marina' })
    expect(photo.your_subtask).toBeUndefined()
  })

  it('a Personal AI ask is a session caller too', async () => {
    expect(await madeWith(await post({ title: 'iOS photo picker crash' }, askSid))).toContain(photoId)
  })

  it('work that only shares the common words lists nothing', async () => {
    expect(await madeWith(await post({ title: 'Fix iOS widget timezone label' }, worker.sid))).toEqual([])
  })
})

describe('the retired confirm fields and retries', () => {
  it('confirm_new and new_reason in any shape change nothing: made, listed, not kept', async () => {
    for (const extra of [{ confirm_new: true }, { confirm_new: 'yes' }, { confirm_new: true, new_reason: 'a separate fix from the open one' }]) {
      const r = await post({ title: 'Fix the iOS keyboard layout', description: 'Rotate the phone.', ...extra }, worker.sid)
      expect(await madeWith(r)).toContain(subtaskId)
      expect((await getTask(r.json.task.id)).description).toBe('Rotate the phone.')
    }
  })

  it('a retry with the same key reuses the task, with or without them', async () => {
    const ask = { title: 'iOS photo picker crash fix', idempotency_key: 'picker-fix-1' }
    const first = await post({ ...ask, confirm_new: true, new_reason: 'the crash on rotation, a different bug' }, worker.sid)
    expect(first.status).toBe(201)
    const before = await count()
    const replay = await post(ask, worker.sid)
    expect(replay.status).toBe(200)
    expect(replay.json).toMatchObject({ reused: true, task: { id: first.json.task.id } })
    expect(await count()).toBe(before)
  })
})

describe('the caller\'s own tree is never listed back', () => {
  it('an open grandparent above a COMPLETE parent is the work the caller serves, not a candidate', async () => {
    const top = (await addTask({ title: 'Quarterly ledger close', project: 'books' })).task
    const mid = (await addTask({ title: 'Ledger close first pass', project: 'books', parent_task_id: top.id })).task
    const leaf = (await addTask({ title: 'Ledger close second pass', project: 'books', parent_task_id: mid.id })).task
    await updateTask(mid.id, { phase: 'COMPLETE' })
    const sid = await session(leaf.id, 'books')
    expect(await madeWith(await post({ title: 'Quarterly ledger close checklist' }, sid))).not.toContain(top.id)
  })
})

describe('a task the brief names by id', () => {
  it('as a partner it is not listed back; taken over under its own title it is', async () => {
    const seed = (await addTask({ title: 'Seed tray watering schedule', project: 'garden' })).task
    const lead = (await addTask({ title: 'Greenhouse season plan', project: 'garden' })).task
    const sid = await session(lead.id, 'garden')
    const about = 'the seed tray watering schedule'
    // Without the id the brief reads as that work: the schedule is listed.
    expect(await madeWith(await post({ title: 'Greenhouse sensor dashboard', description: `Coordinate with ${about}: show its readings.` }, sid))).toContain(seed.id)
    // Named by id as other work: the session already knows it.
    expect(await madeWith(await post({ title: 'Greenhouse sensor dashboard', description: `Coordinate with ${seed.id} (${about}): show its readings.` }, sid))).not.toContain(seed.id)
    // Named by id under its own title ("take over X"): that is X's work, listed.
    expect((await madeWith(await post({ title: 'Seed tray watering schedule', description: `Take over ${seed.id}; its session stopped.` }, sid)))[0]).toBe(seed.id)
  })
})

describe('humans and failures', () => {
  it('no caller header (the web console, the phone): the same title is created, nothing looked up', async () => {
    const lookup = vi.fn(async () => { throw new Error('must not be called') })
    _injectRelatedLookupForTesting(lookup)
    const { status } = await post({ title: 'Fix the iOS keyboard layout bug' })
    expect(status).toBe(201)
    expect(lookup).not.toHaveBeenCalled()
  })

  it('a lookup that throws never holds the create', async () => {
    _injectRelatedLookupForTesting(async () => { throw new Error('store busy') })
    const before = await count()
    const { status } = await post({ title: 'iOS photo picker crash again' }, worker.sid)
    expect(status).toBe(201)
    expect(await count()).toBe(before + 1)
  })

  it('a lookup that hangs never holds the create past its deadline', async () => {
    // The lookup never settles: a create that waited on it would outlast the test's
    // own timeout, so only the deadline can answer this POST.
    _injectRelatedLookupForTesting(() => new Promise(() => {}))
    const { status } = await post({ title: 'iOS photo picker crash twice' }, worker.sid)
    expect(status).toBe(201)
  })

  it('WALNUT_RELATED_CHECK=0 turns the list off', async () => {
    process.env.WALNUT_RELATED_CHECK = '0'
    try {
      expect(await madeWith(await post({ title: 'iOS photo picker crash' }, worker.sid))).toEqual([])
    } finally {
      process.env.WALNUT_RELATED_CHECK = '1'
    }
  })
})

describe('the other ways a session creates a task', () => {
  it('the legacy POST /api/tasks with a caller header lists them; without one it does not', async () => {
    const own = await post({ title: 'iOS photo picker crash', project: 'marina', confirm_new: true, new_reason: 'the iPad picker' }, worker.sid, '/api/tasks')
    // Same-word look-alikes made above are listed too; the original may be past the five.
    expect((await madeWith(own)).length).toBeGreaterThan(0)
    expect(own.json.task.description ?? '').not.toContain('the iPad picker')
    expect(await madeWith(await post({ title: 'iOS photo picker crash', project: 'marina' }, undefined, '/api/tasks'))).toEqual([])
  })

  it('the task_create op makes the task and answers with the list and the one line', async () => {
    const before = await count()
    const opts = { apiBase: `http://127.0.0.1:${port}`, callerSid: worker.sid, origin: '__local__' }
    const made = await executeOp('task_create', { title: 'Keyboard layout broken on iOS', record_only: true, confirm_new: true }, opts)
    expect(made.ok, JSON.stringify(made)).toBe(true)
    expect(await count()).toBe(before + 1)
    const result = (made as { result: { outcome: string; related: Array<{ id: string; title: string }> } }).result
    expect(result.related.length).toBeGreaterThan(0)
    expect(result.outcome).toContain(RELATED_HINT)
  })
})

/**
 * A normal team flow with the list ON: a lead files its workers (each brief ends with
 * the same standard paragraph), a long title meets the title brake, a worker files its
 * own subtask, and an ask files an errand. Distinct deliverables in one project: none
 * of them lists another.
 */
describe('a normal multi-task session flow lists nothing', () => {
  it('a lead, its workers and an ask create distinct work in one project', async () => {
    for (const t of ['Bakery logo refresh', 'Supplier invoices for October', 'Fix the till printer']) await addTask({ title: t, project: 'bakery' })
    const lead = (await addTask({ title: 'Bakery website launch', project: 'bakery' })).task
    const leadSid = await session(lead.id, 'bakery')
    const tail = 'Run the tests on the build box before landing. Reply to the lead with the commit.'
    const workers: Array<[string, string]> = [
      ['Menu page with prices', `Build the menu page from the price sheet. ${tail}`],
      ['Order form to the shop mailbox', `Wire the order form so each order reaches the shop mailbox. ${tail}`],
      ['Opening hours banner', `Show the opening hours at the top of every page. ${tail}`],
      ['Photo gallery of the cakes', `A gallery page with the cake photos. ${tail}`],
      ['Accessibility pass over every page of the bakery website before launch', ''],
    ]
    const made: string[] = []
    for (const [title, description] of workers) {
      const { status, json } = await post({ title, ...(description ? { description } : {}) }, leadSid)
      expect({ title, status, related: json.related }).toEqual({ title, status: 201, related: undefined })
      made.push(json.task.id)
    }
    const menuSid = await session(made[0], 'bakery')
    const own = await post({ title: 'Price sheet import script', description: 'Read the price sheet into the menu data.' }, menuSid)
    expect(await madeWith(own)).toEqual([])
    const errand = await post({ title: 'Book the bakery photographer', description: 'For the gallery photos.' }, askSid)
    expect(await madeWith(errand)).toEqual([])
  })
})
