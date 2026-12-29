/**
 * A host's own thread reads while the leader is away (web/routes/threads-copy-read.ts): the same two
 * routes answer from this host's copy, and say it is one and as of when. A node it holds no copy of,
 * and a thread no copied node holds, wait for the leader (`threads_need_leader`), never "no thread".
 * A phone or a browser hears what it heard before there was a copy.
 */
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import express from 'express'
import request from 'supertest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-threads-copy-read', { CLOUD_MODE: false }))

import { WALNUT_HOME } from '../../../src/constants.js'
import { _resetServerRoleForTesting } from '../../../src/core/server-role.js'
import { sha12 } from '../../../src/core/replication/kind.js'
import { threadParts, threadsRowKey, type ThreadsRow } from '../../../src/core/replication/kinds/threads-wire.js'
import { emptyThreads, openThread, updateThread } from '../../../src/core/org/threads-model.js'
import { getSelfCallToken, setSelfApiRoot } from '../../../src/lib/self-api-root.js'

const ENV = ['WALNUT_ROLE', 'WALNUT_PLACEMENT', 'WALNUT_HOST_SERVER'] as const
const saved: Record<string, string | undefined> = {}
const AS_OF = Date.parse('2026-12-29T08:30:00.000Z')
const FIRST = 'th-111111111111', LARGE = 'th-222222222222'
let app: express.Express
let mine = '', elsewhere = ''

const get = (path: string, own = true) => {
  const r = request(app).get(`/api/v1${path}`).set('x-walnut-caller-sid', 's-acme-1')
  return own ? r.set('authorization', `Bearer ${getSelfCallToken()}`) : r
}

beforeAll(async () => {
  for (const k of ENV) { saved[k] = process.env[k]; delete process.env[k] }
  _resetServerRoleForTesting()
  await fsp.mkdir(WALNUT_HOME, { recursive: true })
  const { addTask } = await import('../../../src/core/task-manager.js')
  mine = (await addTask({ title: 'Import the venue rows', project: 'Acme' } as never)).task.id
  elsewhere = (await addTask({ title: 'Price the venue', project: 'Acme' } as never)).task.id
  Object.assign(process.env, { WALNUT_ROLE: 'replica', WALNUT_PLACEMENT: 'host', WALNUT_HOST_SERVER: '1' })
  _resetServerRoleForTesting()
  setSelfApiRoot('http://127.0.0.1:1', { credential: true })

  let file = openThread(emptyThreads(mine), { title: 'Which rows go first', text: 'Start with the north hall?', from: 'node', state: 'needs', ask: 'North hall first?', user_kind: 'user_own', user_kind_why: 'It is his own event.', id: FIRST } as never, `task:${mine}`, '2026-12-29T08:00:00.000Z').file
  file = updateThread(file, FIRST, { tldr: 'The north hall is ready to import.' } as never, `task:${mine}`, '2026-12-29T08:10:00.000Z').file
  const parts = file.threads.flatMap((t) => threadParts(mine, t)!)
  const rows: ThreadsRow[] = [...parts.map((p) => p.row), { t: mine, threads: [[FIRST, parts.map((p) => p.hash)]], absent: [LARGE] }]
  // The leader's switches come with the settings copy: every task keeps Threads.
  const settings = { key: 'experimental', value: { threads: true, task_threads: true } }
  const { configFollower } = await import('../../../src/core/replication/kinds/config.js')
  const c = configFollower()
  expect(await c.step('sync', { kind: 'config', schemaVersion: c.schemaVersion, entries: [{ k: 'experimental', h: sha12(JSON.stringify(settings)) }], asOf: AS_OF })).toMatchObject({ ok: true })
  expect(await c.step('put', { kind: 'config', schemaVersion: c.schemaVersion, rows: [settings], last: true })).toMatchObject({ ok: true, stored: 1 })
  const { threadsFollower } = await import('../../../src/core/replication/kinds/threads-follower.js')
  const entries = rows.map((r) => ({ k: threadsRowKey(r), h: sha12(JSON.stringify(r)) }))
  const f = threadsFollower()
  expect(await f.step('sync', { kind: 'threads', schemaVersion: 1, entries, asOf: AS_OF })).toMatchObject({ ok: true })
  expect(await f.step('put', { kind: 'threads', schemaVersion: 1, rows, last: true })).toMatchObject({ ok: true })

  const { orgThreadsV1Router } = await import('../../../src/web/routes/org-threads-v1.js')
  app = express().use(express.json()).use('/api/v1', orgThreadsV1Router)
}, 60_000)
afterAll(async () => {
  setSelfApiRoot(null)
  for (const k of ENV) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k] }
  _resetServerRoleForTesting()
  try { (await import('../../../src/core/task-db.js')).closeDb() } catch { /* never opened */ }
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

it('the list: the copied threads, that it is a copy, as of when, and what is too large to be in it', async () => {
  const r = await get(`/tasks/${mine}/threads`)
  expect(r.status, JSON.stringify(r.body)).toBe(200)
  expect(r.body.threads.map((t: { id: string }) => t.id)).toEqual([FIRST])
  expect(r.body.copy).toEqual({ as_of: '2026-12-29T08:30:00.000Z', absent: [LARGE] })
})

it('one thread, with its messages', async () => {
  const r = await get(`/tasks/${mine}/threads/${FIRST}`)
  expect(r.status, JSON.stringify(r.body)).toBe(200)
  expect(r.body.thread).toMatchObject({ id: FIRST, title: 'Which rows go first' })
  expect(JSON.stringify(r.body.thread)).toContain('Start with the north hall?')
  expect(r.body.copy.as_of).toBe('2026-12-29T08:30:00.000Z')
})

it.each([
  ['a node with no copy here', () => `/tasks/${elsewhere}/threads`],
  ['a thread of a node with no copy here', () => `/tasks/${elsewhere}/threads/${FIRST}`],
  ['a task this host does not know', () => '/tasks/t-unknown/threads'],
  ['a thread too large for the copy', () => `/tasks/${mine}/threads/${LARGE}`],
  ['a thread the copy does not hold', () => `/tasks/${mine}/threads/th-333333333333`],
])('%s waits for the leader', async (_label, path) => {
  const r = await get(path())
  expect(r.status, JSON.stringify(r.body)).toBe(503)
  expect(r.body.error).toMatchObject({ code: 'needs_leader', why: 'threads_need_leader' })
})

it('a phone or a browser is answered as before', async () => {
  for (const path of [`/tasks/${mine}/threads`, `/tasks/${mine}/threads/${FIRST}`]) {
    const r = await get(path, false)
    expect(r.status).toBe(503)
    expect(r.body.error?.code ?? r.body.code).toBe('primary_only')
  }
})

it('what a session wrote here since: on its thread and on one it opened, marked; what cannot be shown is listed', async () => {
  const MADE = 'th-aaaaaaaaaaaa', at = Date.parse('2026-12-29T09:00:00.000Z')
  const { installHeldThreadWrites } = await import('../../../src/replica/threads-overlay.js')
  const w = (seq: number, op: string, args: Record<string, unknown>, more: Record<string, unknown> = {}) => ({ opId: `held-${seq}`, seq, at: at + seq * 1_000, op, args, forTask: mine, callerSid: 's-acme-1', state: 'pending' as const, ...more })
  installHeldThreadWrites(async () => [
    w(1, 'thread_update', { id: FIRST, reply: 'The north hall is imported.', state: 'done' }),
    w(2, 'thread_create', { title: 'South hall rows', text: 'They have no prices.', from: 'node', state: 'wip' }, { newThread: MADE }),
    w(3, 'thread_update', { id: MADE, tldr: 'No prices yet' }),
    // Its task named by a shorter id, as a route takes one.
    w(6, 'thread_create', { title: 'East hall rows', text: 'Not looked at.', from: 'node', state: 'wip', task: mine.slice(0, -1) }, { newThread: 'th-bbbbbbbbbbbb', forTask: mine.slice(0, -1) }),
    w(4, 'thread_split', { id: FIRST, title: 'The prices' }),
    w(5, 'thread_update', { id: 'th-444444444444', reply: 'x' }, { forTask: elsewhere }),
  ])
  try {
    const list = await get(`/tasks/${mine}/threads`)
    expect(list.status, JSON.stringify(list.body)).toBe(200)
    const row = (id: string) => list.body.threads.find((t: { id: string }) => t.id === id)
    expect(row(FIRST)).toMatchObject({ pending: true, state: 'answered', reply: 'The north hall is imported.' })
    expect(row(MADE)).toMatchObject({ pending: true, title: 'South hall rows', latest: 'No prices yet' })
    expect(row('th-bbbbbbbbbbbb')).toMatchObject({ pending: true, title: 'East hall rows' })
    expect(list.body.copy.pending_writes).toEqual([{ op: 'thread_split', at: '2026-12-29T09:00:04.000Z', thread: FIRST, words: 'The prices' }])
    const one = await get(`/tasks/${mine}/threads/${MADE}`)
    expect(one.status, JSON.stringify(one.body)).toBe(200)
    expect(one.body.thread).toMatchObject({ id: MADE, pending: true })
    expect(one.body.copy.pending_writes).toBeUndefined()
    // A node with no copy here still needs the leader, and says what is kept for it.
    const other = await get(`/tasks/${elsewhere}/threads`)
    expect(other.status).toBe(503)
    expect(JSON.stringify(other.body)).toContain('1 thread write made here for it since is kept')
  } finally { installHeldThreadWrites(null) }
  // With nothing held the copy reads as it is.
  const after = await get(`/tasks/${mine}/threads`)
  expect(after.body.threads.map((t: { id: string }) => t.id)).toEqual([FIRST])
  expect(JSON.stringify(after.body)).not.toContain('"pending"')
})
