/**
 * The look at one record per message on a real server (src/core/org/one-record-look-run.ts): nothing
 * before it is made, then its counts on the route, with no word of the thread and the thread as it was.
 * Mocked: constants.
 */
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import type { Server } from 'node:http'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-one-record-look-e2e'))

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { addTask } from '../../src/core/task-manager.js'
import { createSessionRecord } from '../../src/core/session-tracker.js'
import { runLook } from '../../src/core/org/one-record-look-run.js'

let server: Server
let root = ''
let task = ''
const SID = '0b0b0b0b-1111-4222-8333-444455556666'
const call = async (method: string, path: string, body?: unknown, sid?: string) => {
  const res = await fetch(`${root}${path}`, { method, headers: { 'content-type': 'application/json', ...(sid ? { 'x-walnut-caller-sid': sid } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) })
  return { status: res.status, text: await res.text() }
}

beforeAll(async () => {
  server = await startServer({ port: 0, dev: true })
  root = `http://127.0.0.1:${(server.address() as { port: number }).port}`
  // Two tasks: a project of one has no lead of its own, and only a lead keeps threads.
  for (const title of ['Look after the orchard', 'Mend the ladder']) await addTask({ title, source: 'local', project: 'Orchard' })
  task = (JSON.parse((await call('POST', '/api/v1/org/contact', { to: 'Orchard' })).text) as { task: { id: string } }).task.id
  await createSessionRecord(SID, task, 'Orchard', WALNUT_HOME)
}, 120_000)
afterAll(async () => { await stopServer() })

it('is null, then counts the store once made, and changes no thread', async () => {
  expect(JSON.parse((await call('GET', '/api/v1/org/threads-one-record')).text)).toEqual({ report: null })
  const opened = await call('POST', `/api/v1/tasks/${task}/threads/open`, { title: 'Pruning the pears', text: 'The pears are bare now and can be pruned.', from: 'node', state: 'answered' })
  expect(opened.status, opened.text).toBeLessThan(300)
  // A text and a summary of one opening write of the lead's: one message, so the coming conversion joins nothing (thread-one-body.ts).
  const both = await call('POST', `/api/v1/tasks/${task}/threads/open`, { title: 'The plum tree', text: 'You asked how the plums do.', reply: 'The plums set well after the pear blossom.', from: 'node', state: 'answered' }, SID)
  expect(both.status, both.text).toBeLessThan(300)
  const list = async () => JSON.stringify((JSON.parse((await call('GET', `/api/v1/tasks/${task}/threads`)).text) as { threads: Array<{ messages: unknown; opener?: unknown; state: string }> }).threads.map((t) => [t.state, t.messages, t.opener]))
  const before = await list()
  await runLook()
  const { report } = JSON.parse((await call('GET', '/api/v1/org/threads-one-record?all=1')).text) as { report: { threads: number; rows: Array<{ thread: string; node: string }>; totals: Record<string, unknown> } }
  expect(report).toMatchObject({ threads: 2, totals: { lost: 0, extra: 0, back: 0, joined: 0, messages: [2, 2] } })
  expect(report.rows[0]!.node).toBe(task)
  // One page of rows, over counts of the whole store.
  const second = JSON.parse((await call('GET', '/api/v1/org/threads-one-record?all=1&limit=1&offset=1')).text) as { report: unknown }
  expect(second.report).toMatchObject({ threads: 2, page: { offset: 1, shown: 1, total: 2 }, rows: [report.rows[1]] })
  expect(JSON.stringify(report)).not.toMatch(/pear/i)
  expect(await list()).toBe(before)
})
