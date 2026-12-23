/**
 * A session closing its OWN task after it shipped a change (a land, a deploy, a publish) closes it at
 * once, by every route, and with nothing naming what real use should show the close is recorded as
 * unwatched (src/core/usage-watch/closed-unwatched.ts). A watch, an exemption, a task that shipped
 * nothing, and the experiment switched off leave no such record.
 * Only the Claude CLI is absent; session records and the ship are written directly.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fs from 'node:fs/promises'
import type { Server as HttpServer } from 'node:http'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-ship-watch-close'))

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { addTask, getTask, updateTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { createSessionRecord, updateSessionRecord } from '../../src/core/session-tracker.js'
import { recordShip } from '../../src/core/usage-watch/ships.js'
import { listWatches } from '../../src/core/usage-watch/watches.js'
import type { Task } from '../../src/core/types.js'

let server: HttpServer
let base: string
let n = 0

const json = (method: string, url: string, body: unknown, sid?: string) => fetch(`${base}${url}`, {
  method, headers: { 'content-type': 'application/json', ...(sid ? { 'x-walnut-caller-sid': sid } : {}) },
  body: JSON.stringify(body),
})

type Route = { name: string; close: (t: Task, sid?: string) => Promise<Response> }
const ROUTES: Route[] = [
  { name: 'v1 POST complete', close: (t, sid) => json('POST', `/api/v1/tasks/${t.id}/complete`, { result: 'Shipped the fix.' }, sid) },
  { name: 'v1 PATCH phase', close: (t, sid) => json('PATCH', `/api/v1/tasks/${t.id}`, { phase: 'COMPLETE' }, sid) },
  { name: 'v1 batch phase', close: (t, sid) => json('POST', '/api/v1/tasks/batch/phase', { task_ids: [t.id], phase: 'COMPLETE' }, sid) },
  { name: 'PATCH phase', close: (t, sid) => json('PATCH', `/api/tasks/${t.id}`, { phase: 'COMPLETE' }, sid) },
  { name: 'POST complete', close: (t, sid) => json('POST', `/api/tasks/${t.id}/complete`, { result: 'Shipped the fix.' }, sid) },
  { name: 'toggle complete', close: (t, sid) => json('POST', `/api/tasks/${t.id}/toggle-complete`, {}, sid) },
]

async function withSession(title: string, shipped: boolean): Promise<{ task: Task; sid: string }> {
  const task = (await addTask({ title: `${title} ${++n}`, project: 'Ships' })).task
  const sid = `sess-ship-${n}`
  await createSessionRecord(sid, task.id, 'Ships')
  await updateSessionRecord(sid, { process_status: 'idle' })
  await updateTaskRaw(task.id, { session_id: sid } as never, { emitEvent: true })
  await updateTask(task.id, { phase: 'IN_PROGRESS' })
  if (shipped) recordShip({ taskId: task.id, key: `tu-${n}`, at: Date.now() - 60_000, how: 'walnut-dev land', state: 'done' })
  return { task: await getTask(task.id), sid }
}

async function setFlag(on: boolean | null): Promise<void> {
  const res = await json('PUT', '/api/config', { experimental: { real_use_watch: on } })
  expect(res.status, await res.clone().text()).toBe(200)
}

async function expectClosed(res: Response, id: string): Promise<void> {
  const text = await res.text()
  expect(res.status, text).toBe(200)
  expect((JSON.parse(text) as { failed?: unknown[] }).failed ?? [], text).toEqual([])
  expect((await getTask(id)).phase).toBe('COMPLETE')
}

beforeAll(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  server = await startServer({ port: 0, dev: true })
  const addr = server.address()
  base = `http://localhost:${typeof addr === 'object' && addr ? addr.port : 0}`
  await setFlag(true)
})

afterAll(async () => {
  await stopServer()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

const states = (id: string) => listWatches({ taskId: id }).map((w) => w.state)

describe('its own session closing a task that shipped', () => {
  for (const route of ROUTES) {
    it(`${route.name}: goes through, recorded as closed unwatched`, async () => {
      const { task, sid } = await withSession('Worker', true)
      await expectClosed(await route.close(task, sid), task.id)
      await vi.waitFor(() => expect(states(task.id)).toEqual(['unwatched']), { timeout: 10_000, interval: 50 })
    }, 60_000)
  }

  it('a watch or an exemption leaves no gap; a lead closing it, or a person, is recorded the same', async () => {
    const watched = await withSession('Worker', true)
    expect((await json('POST', '/api/v1/usage-watch', { action: 'set', targets: ['op:thread_update'], check_after: '24h' }, watched.sid)).status).toBe(200)
    await expectClosed(await ROUTES[0]!.close(watched.task, watched.sid), watched.task.id)
    const copy = await withSession('Copy', true)
    expect((await json('POST', '/api/v1/usage-watch', { action: 'exempt', kind: 'copy', reason: 'Only two button labels changed, no behaviour.' }, copy.sid)).status).toBe(200)
    await expectClosed(await ROUTES[0]!.close(copy.task, copy.sid), copy.task.id)
    const lead = await withSession('Lead', false)
    const a = await withSession('Worker', true)
    await expectClosed(await ROUTES[0]!.close(a.task, lead.sid), a.task.id)
    const b = await withSession('Worker', true)
    await expectClosed(await ROUTES[0]!.close(b.task), b.task.id)
    await vi.waitFor(() => { for (const t of [a, b]) expect(states(t.task.id)).toEqual(['unwatched']) }, { timeout: 10_000, interval: 50 })
    expect(states(watched.task.id)).toEqual(['watching'])
    expect(states(copy.task.id)).toEqual(['exempt'])
  }, 60_000)

  it('another task cannot arm or exempt a task it does not lead', async () => {
    const other = await withSession('Other', false)
    const a = await withSession('Worker', true)
    const res = await json('POST', '/api/v1/usage-watch', { action: 'exempt', task: a.task.id, kind: 'copy', reason: 'Only two button labels changed, no behaviour.' }, other.sid)
    expect(res.status, await res.clone().text()).toBe(403)
  }, 60_000)

  it('a task that shipped nothing, or with the experiment off, leaves no record', async () => {
    const none = await withSession('Reader', false)
    await expectClosed(await ROUTES[0]!.close(none.task, none.sid), none.task.id)
    await setFlag(null)
    try {
      const off = await withSession('Worker', true)
      await expectClosed(await ROUTES[0]!.close(off.task, off.sid), off.task.id)
      // A close recorded after these two shows both were handled.
      await setFlag(true)
      const on = await withSession('Worker', true)
      await expectClosed(await ROUTES[0]!.close(on.task, on.sid), on.task.id)
      await vi.waitFor(() => expect(states(on.task.id)).toEqual(['unwatched']), { timeout: 10_000, interval: 50 })
      expect([...states(none.task.id), ...states(off.task.id)]).toEqual([])
    } finally { await setFlag(true) }
  }, 60_000)
})
