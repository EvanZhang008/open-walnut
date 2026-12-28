/**
 * Each thread of GET /api/v1/tasks/:id/threads and .../threads/:thread says its group and whether a
 * task of it works, while `threads_working_by_task` is on (src/core/org/thread-group-fields.ts): the
 * phone holds no task statuses, so the server tells it. Off, the answers carry neither key.
 *
 * A lead keeps: a pending thread handed to a working task, a working-state thread whose two tasks are
 * parked, a thread that needs him, a closed one, and a thread whose decision a task asks. Invented data.
 *
 * The tasks' statuses are written here by hand, so the server's own status pass is stopped once its
 * start's pass has run: its sweep derives every status again each minute (a task with no turn running
 * reads Waiting, and a session's ask with no session is dropped), and a file that ran past a minute
 * on a loaded host read the busy task as Waiting and the asking task with no askedIn (2026-12-18,
 * red 1 of 5; tests/core/status-by-hand-sync-guard.test.ts).
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-thread-group-fields'))

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { ensureProjectLead } from '../../src/core/org/org-store.js'
import { addTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { settleUserStatusSync, stopUserStatusSync } from '../../src/core/user-status-sync.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'

let base = ''
const ids = { lead: '', busy: '', parked1: '', parked2: '', asker: '' }
const HOUR = 3600_000
const T0 = Date.now()
const iso = (msAgo: number) => new Date(T0 - msAgo).toISOString()

function thread(id: string, state: OrgThread['state'], over: Partial<OrgThread> = {}): OrgThread {
  return {
    id, title: `Thread ${id}`, titled: true, state, reply: `${id}: handed on.`, replyAt: iso(HOUR),
    messages: [{ id: `tm-${id.slice(3)}01`, at: iso(5 * HOUR), text: `ask ${id}`, via: 'chat' } as OrgThread['messages'][number]],
    createdAt: iso(6 * HOUR), updatedAt: iso(HOUR), ...over,
  } as OrgThread
}

type Row = OrgThread & { group?: string; atWork?: true; owner?: { task_id: string }; askedIn?: { answered?: boolean } }
const list = async (): Promise<Row[]> => ((await (await fetch(`${base}/api/v1/tasks/${ids.lead}/threads`)).json()) as { threads: Row[] }).threads
const one = async (id: string): Promise<Row> => ((await (await fetch(`${base}/api/v1/tasks/${ids.lead}/threads/${id}`)).json()) as { thread: Row }).thread
const setSwitch = async (on: boolean) => {
  const res = await fetch(`${base}/api/config`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ experimental: { brief_off: true, threads_pop_up: true, threads_working_by_task: on } }) })
  expect(res.status).toBe(200)
}
/** A task reads Working while its stored status says so; the task store's own row, as the route reads it. */
const work = (id: string, state: 'working' | 'waiting') => updateTaskRaw(id, { phase: state === 'working' ? 'IN_PROGRESS' : 'WAITING', user_status: { state, at: new Date().toISOString() } } as never)

beforeAll(async () => {
  ids.lead = (await ensureProjectLead('Orchard')).id
  for (const key of ['busy', 'parked1', 'parked2', 'asker'] as const) ids[key] = (await addTask({ title: `Task ${key}`, project: 'Orchard' })).task.id
  const threads = [
    thread('th-a00001', 'pending', { tasks: [ids.busy] }),
    thread('th-a00002', 'working', { tasks: [ids.parked1, ids.parked2] }),
    thread('th-a00003', 'needs', { needsAt: iso(HOUR), ask: 'Which size?', options: [{ id: 'a', label: 'Small' }, { id: 'b', label: 'Large' }] } as Partial<OrgThread>),
    // The lead said that a task asks this decision: the thread waits here, and says which task asks (askedIn).
    thread('th-a00005', 'needs', { needsAt: iso(HOUR), ask: 'Which size should the trays be?', tasks: [ids.asker], askOwner: { task: ids.asker, ask: 'Which size should the trays be?', at: iso(HOUR), by: `task:${ids.lead}` } } as Partial<OrgThread>),
    thread('th-a00004', 'answered', { closed: { how: 'acked', at: iso(HOUR), by: 'human' } } as Partial<OrgThread>),
  ]
  const dir = path.join(WALNUT_HOME, 'org', 'threads')
  await fs.mkdir(dir, { recursive: true })
  await fs.writeFile(path.join(dir, `${ids.lead}.json`), JSON.stringify({ version: 1, taskId: ids.lead, threads }))
  const server = await startServer({ port: 0, dev: true })
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  await settleUserStatusSync()
  stopUserStatusSync()
  await work(ids.busy, 'working')
  await work(ids.parked1, 'waiting')
  await work(ids.parked2, 'waiting')
  await updateTaskRaw(ids.asker, { phase: 'NEED_ACTION', user_status: { state: 'needs', ask: 'Which size should the trays be?', source: 'session', at: new Date().toISOString() } } as never)
}, 60_000)

afterAll(async () => { await stopServer() })

describe('the group and atWork fields of a thread', () => {
  it('with the switch off neither key is written, in the list or in the single read', async () => {
    await setSwitch(false)
    for (const t of await list()) { expect(t, t.id).not.toHaveProperty('group'); expect(t, t.id).not.toHaveProperty('atWork') }
    const t = await one('th-a00001')
    expect(t).not.toHaveProperty('group')
    expect(t).not.toHaveProperty('atWork')
  })

  it('with it on: a pending thread with a working task is Working and atWork', async () => {
    await setSwitch(true)
    const t = (await list()).find((x) => x.id === 'th-a00001')!
    expect(t.group).toBe('working')
    expect(t.atWork).toBe(true)
  })

  it('a working-state thread whose tasks are parked is Waiting, and has no atWork key', async () => {
    const t = (await list()).find((x) => x.id === 'th-a00002')!
    expect(t.group).toBe('waiting')
    expect(t).not.toHaveProperty('atWork')
  })

  it('a thread that needs him is needs, and a closed one is done', async () => {
    const rows = await list()
    expect(rows.find((x) => x.id === 'th-a00003')!.group).toBe('needs')
    expect(rows.find((x) => x.id === 'th-a00004')!.group).toBe('done')
  })

  it('the single read agrees with the list, thread by thread', async () => {
    const rows = await list()
    for (const row of rows) {
      const t = await one(row.id)
      expect(t.group, row.id).toBe(row.group)
      expect(t.atWork, row.id).toBe(row.atWork)
    }
  })

  it('a task starting moves the thread in both reads', async () => {
    await work(ids.parked2, 'working')
    expect((await list()).find((x) => x.id === 'th-a00002')!.group).toBe('working')
    const t = await one('th-a00002')
    expect([t.group, t.atWork]).toEqual(['working', true])
    await work(ids.parked2, 'waiting')
    expect((await one('th-a00002')).group).toBe('waiting')
  })

  it('a lead in a turn backs none of its threads: the working-state thread with parked tasks stays Waiting', async () => {
    await work(ids.lead, 'working')
    const t = (await list()).find((x) => x.id === 'th-a00002')!
    expect(t.group).toBe('waiting')
    expect((await one('th-a00002')).group).toBe('waiting')
    await work(ids.lead, 'waiting')
  })

  it('the single read of a thread that moved to another lead: its group is judged over that thread alone, by the same rule', async () => {
    const other = (await ensureProjectLead('Meadow')).id
    const at = iso(HOUR)
    const moved = (id: string, task: string) => thread(id, 'working', { tasks: [task] })
    await fs.writeFile(path.join(WALNUT_HOME, 'org', 'threads', `${other}.json`), JSON.stringify({ version: 1, taskId: other, threads: [moved('th-a00006', ids.busy), moved('th-a00007', ids.parked1)] }))
    // Here only a closed pointer is left, saying where each went.
    const pointer = (id: string) => thread(id, 'working', { closed: { how: 'dropped', at, by: 'human' }, movedTo: { task: other, title: 'Meadow', at, by: 'human', kind: 'hand' } } as Partial<OrgThread>)
    const mine = JSON.parse(await fs.readFile(path.join(WALNUT_HOME, 'org', 'threads', `${ids.lead}.json`), 'utf8')) as { threads: OrgThread[] }
    await fs.writeFile(path.join(WALNUT_HOME, 'org', 'threads', `${ids.lead}.json`), JSON.stringify({ ...mine, threads: [...mine.threads, pointer('th-a00006'), pointer('th-a00007')] }))
    const backed = await one('th-a00006')
    expect([backed.owner?.task_id, backed.group, backed.atWork]).toEqual([other, 'working', true])
    const stale = await one('th-a00007')
    expect([stale.owner?.task_id, stale.group]).toEqual([other, 'waiting'])
    expect(stale).not.toHaveProperty('atWork')
  })

  it('a thread whose decision a task asks carries askedIn, and waits here (the v1 answers already carry it)', async () => {
    const t = (await list()).find((x) => x.id === 'th-a00005')!
    expect(t.askedIn).toMatchObject({ task: ids.asker, via: 'owner' })
    expect(t.group).toBe('waiting')
    const single = await one('th-a00005')
    expect(single.askedIn).toMatchObject({ task: ids.asker })
    expect(single.group).toBe('waiting')
  })
})
