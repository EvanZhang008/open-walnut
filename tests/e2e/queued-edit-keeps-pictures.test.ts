/**
 * A queued message that carries pictures is edited over the real routes, then goes out: the session's
 * CLI is given the new words with every picture, in order, and the envelope still says who sent it and
 * which request it asks. An agent's edit dropped all of that, because its pictures stand inside the
 * envelope (core/sessions/queue-edit-frame.ts).
 *
 * What's real: server, HTTP routes, the WS call the web console edits with, queue, picture files, runner.
 * Mocked: constants, the daemon (MockDaemon: a start that times out keeps the message waiting), the CLI.
 */
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import type { Server } from 'node:http'
import { WebSocket } from 'ws'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-queued-edit-pictures'))

import { WALNUT_HOME } from '../../src/constants.js'
import { untilSessionSettled } from '../helpers/session-settled.js'
import { createMockDaemon, type MockDaemon } from '../helpers/mock-daemon.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { sessionRunner } from '../../src/providers/claude-code-session.js'
import { addTask } from '../../src/core/task-manager.js'
import { getQueue, resetCache } from '../../src/core/session-message-queue.js'
import { updateSessionRecord } from '../../src/core/session-tracker.js'
import { attachmentHeaderBlock } from '../../src/lib/attachment-headers.js'
import { parseWalnutMessage } from '../../src/core/peers/walnut-message-tag.js'
import { readsAsPerson } from '../../src/core/sessions/send-frame.js'

let server: Server
let daemon: MockDaemon
let port: number
let asker: { taskId: string; sid: string }

const PNG = ['iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==']

async function startOn(title: string): Promise<{ taskId: string; sid: string }> {
  const taskId = (await addTask({ title, project: 'Test' })).task.id
  const sid = (await sessionRunner.startSession({ taskId, cwd: WALNUT_HOME, message: 'Ready', project: 'Test', preassignedSessionId: randomUUID() })).claudeSessionId
  await untilSessionSettled(sid)
  return { taskId, sid }
}

const startsOf = (sid: string): number => daemon.getCommandHistoryFor('start').filter((c) => c.payload.sid === sid).length
let startsBefore = 0

/** A session whose host does not start it: what is sent to it waits in its queue. */
async function stuck(title: string): Promise<{ taskId: string; sid: string }> {
  daemon.injectStartFault(null)
  const target = await startOn(title)
  startsBefore = startsOf(target.sid)
  daemon.simulateDeath(target.sid, 0)
  await updateSessionRecord(target.sid, { process_status: 'stopped' })
  daemon.injectStartFault('daemon command timeout: start (30000ms) [traceId=d324a031]')
  return target
}

async function api(method: string, p: string, body?: unknown, callerSid?: string): Promise<{ status: number; json: Record<string, unknown> }> {
  const res = await fetch(`http://127.0.0.1:${port}/api/v1${p}`, {
    method,
    headers: { 'content-type': 'application/json', ...(callerSid ? { 'x-walnut-caller-sid': callerSid } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  })
  return { status: res.status, json: await res.json().catch(() => ({})) as Record<string, unknown> }
}

/** The web console's own Edit. */
async function consoleEdit(sessionId: string, messageId: string, text: string): Promise<unknown> {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`)
  try {
    await new Promise((resolve, reject) => { ws.on('open', resolve); ws.on('error', reject) })
    return await new Promise((resolve) => {
      ws.on('message', (raw) => { const f = JSON.parse(String(raw)) as { type: string; id?: string; payload?: unknown }; if (f.type === 'res' && f.id === 'edit') resolve(f.payload) })
      ws.send(JSON.stringify({ type: 'req', id: 'edit', method: 'session:edit-queued', payload: { sessionId, messageId, text } }))
    })
  } finally { ws.close() }
}

/** The row once it rests in the queue, its start refused. */
async function waiting(sid: string, id: string): Promise<string> {
  return vi.waitFor(async () => {
    resetCache()
    const row = (await getQueue(sid)).find((m) => m.id === id)
    expect(row?.status).toBe('pending')
    expect(startsOf(sid)).toBeGreaterThan(startsBefore)
    return row!.message
  }, { timeout: 10_000 })
}

/** The line its CLI is given for the row. */
async function delivered(sid: string, id: string, words: string): Promise<string> {
  daemon.injectStartFault(null)
  const sent = await api('POST', `/messages/${id}/send-now`, { sessionId: sid })
  expect(sent.status, JSON.stringify(sent.json)).toBe(200)
  return vi.waitFor(() => {
    const lines = [
      ...daemon.getCommandHistoryFor('start').filter((c) => c.payload.sid === sid).map((c) => String(c.payload.message ?? '')),
      ...daemon.getFifoWrites().filter((w) => w.sid === sid).map((w) => w.message),
    ].filter((m) => m.includes(words))
    expect(lines).toHaveLength(1)
    return lines[0]!
  }, { timeout: 15_000 })
}

const picturesIn = (row: string): string[] => [...row.matchAll(/^- (\/.+\.(?:png|jpe?g|webp))$/gm)].map((m) => m[1]!)

async function expectPictures(line: string, paths: string[]): Promise<void> {
  expect(paths).toHaveLength(2)
  expect(picturesIn(line)).toEqual(paths)
  for (const p of paths) expect((await fs.stat(p)).size).toBeGreaterThan(0)
}

beforeAll(async () => {
  await fs.mkdir(WALNUT_HOME, { recursive: true })
  daemon = await createMockDaemon()
  sessionRunner.setTestDaemonUrl(`ws://127.0.0.1:${daemon.port}`)
  daemon.setCliCommand(path.resolve(import.meta.dirname, '../providers/mock-claude.mjs'))
  server = await startServer({ port: 0, dev: true })
  port = (server.address() as { port: number }).port
  asker = await startOn('Plan the rye order')
}, 120_000)

afterAll(async () => {
  daemon?.injectStartFault(null)
  sessionRunner.setTestDaemonUrl(undefined)
  await stopServer()
  await daemon?.stop()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
}, 60_000)

const images = PNG.map((data) => ({ data, mediaType: 'image/png' }))

it('an agent edits its own waiting message with two pictures: both reach the session, in order', async () => {
  const t = await stuck('Bake the order')
  const sent = await api('POST', `/sessions/${t.sid}/messages`, { text: 'Bake ten loaves like these', images }, asker.sid)
  expect(sent.status).toBe(202)
  const id = String(sent.json.messageId)
  const before = await waiting(t.sid, id)
  expect(readsAsPerson(before)).toBe(false)
  expect((await api('PATCH', `/sessions/${t.sid}/queue/${id}`, { text: 'Bake twelve loaves like these' }, asker.sid)).status).toBe(200)
  const line = await delivered(t.sid, id, 'Bake twelve loaves')
  await expectPictures(line, picturesIn(before))
  expect(line).not.toContain('ten loaves')
}, 90_000)

it('a task edits its own request: the files, its name and the request id reach the session', async () => {
  const t = await stuck('Bake the second order')
  const paths = [path.join(WALNUT_HOME, 'loaf-2.png'), path.join(WALNUT_HOME, 'loaf-1.png')]
  for (const [i, p] of paths.entries()) await fs.writeFile(p, Buffer.from(PNG[i]!, 'base64'))
  const sent = await api('POST', '/messages', { to: t.taskId, title: 'Ten loaves', text: `${attachmentHeaderBlock('images', paths)}Bake ten loaves`, expect_reply: true }, asker.sid)
  expect(sent.status).toBe(202)
  const id = String(sent.json.messageId), request = String(sent.json.requestId)
  await waiting(t.sid, id)
  expect((await api('PATCH', `/sessions/${t.sid}/queue/${id}`, { text: 'Bake twelve loaves' }, asker.sid)).status).toBe(200)
  const line = await delivered(t.sid, id, 'Bake twelve loaves')
  await expectPictures(line, paths)
  const at = line.indexOf('<walnut-message kind="peer-note"')
  expect(parseWalnutMessage(line.slice(at))!.attrs).toMatchObject({ 'from-task': asker.taskId, 'from-session': asker.sid, request })
  expect(line).toContain(`"in_reply_to":"${request}"`)
}, 90_000)

it('the person edits from the console, his own message and an agent\'s: the pictures stay', async () => {
  for (const caller of [undefined, asker.sid]) {
    const t = await stuck(`Bake the order of ${caller ? 'a task' : 'a person'}`)
    const sent = await api('POST', `/sessions/${t.sid}/messages`, { text: 'Bake ten loaves like these', images }, caller)
    expect(sent.status).toBe(202)
    const id = String(sent.json.messageId)
    const before = await waiting(t.sid, id)
    expect(await consoleEdit(t.sid, id, 'Bake twelve loaves like these')).toEqual({ ok: true })
    const line = await delivered(t.sid, id, 'Bake twelve loaves')
    await expectPictures(line, picturesIn(before))
    expect(readsAsPerson(line)).toBe(true)
  }
}, 120_000)
