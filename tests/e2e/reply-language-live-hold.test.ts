/**
 * The Stop route takes a held reply out of the live chat (src/core/sessions/reply-sent-back.ts), on a
 * real server, only the CLI faked: the reply streams through the server's real fan-out into its
 * stream buffer, the hook's call holds it, and the buffer a reconnecting browser reads no longer has
 * it while `session:reply-sent-back` goes to the browsers. A reply that passes stays.
 * 2026-12-02, CEO for the user: when the reply is held, he sees nothing of it.
 */
import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest'
import fs from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-reply-language-live-hold'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { addTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { createSessionRecord, updateSessionRecord } from '../../src/core/session-tracker.js'
import { bus, EventNames, type BusEvent } from '../../src/core/event-bus.js'
import { sessionStreamBuffer } from '../../src/web/session-stream-buffer.js'
import { executeOp } from '../../src/ops/executor.js'
import { LOCAL_ORIGIN } from '../../src/lib/caller-origin.js'
import '../../src/ops/index.js'

const SID = '66666666-5555-6666-7777-000000000002'
const HELD = 'The fence is up on all four sides and the gate closes properly now, so the deer stay out.'
let base = ''
let taskId = ''
const sentBack: BusEvent[] = []

async function stop(counts: string, again = false): Promise<{ decision?: string }> {
  const r = await executeOp('open_items', { hook: 'stop', reply_lang: counts, ...(again ? { again: true } : {}) }, { apiBase: `${base}/api/v1`, callerSid: SID, origin: LOCAL_ORIGIN })
  expect(r.ok, JSON.stringify(r)).toBe(true)
  return (r as { result: { decision?: string } }).result
}

/** The reply streams as the CLI's deltas do: through the server's own fan-out into its buffer. */
function streamReply(text: string, msgId: string): void {
  for (const delta of text.match(/.{1,20}/g)!) {
    bus.emit(EventNames.SESSION_TEXT_DELTA, { sessionId: SID, taskId, delta, msgId }, ['main-ai'], { source: 'session-runner' })
  }
}

const bufferText = () => JSON.stringify(sessionStreamBuffer.getSnapshot(SID).blocks)

beforeAll(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  const server = await startServer({ port: 0, dev: true })
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  taskId = (await addTask({ title: 'Orchard fence', project: 'Garden' })).task.id
  await updateTaskRaw(taskId, { phase: 'IN_PROGRESS', session_id: SID }, { source: 'test' })
  await createSessionRecord(SID, taskId, 'Garden', '/repo/garden', { title: 'Orchard fence' })
  await updateSessionRecord(SID, { process_status: 'running' })
  const put = await fetch(`${base}/api/config`, { method: 'PUT', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ session: { reply_language: 'Talk to the user in Chinese.' }, experimental: { reply_language_gate: true } }) })
  expect(put.status).toBe(200)
  bus.subscribe('live-hold-test-watch', (e) => { if (e.name === EventNames.SESSION_REPLY_SENT_BACK) sentBack.push(e) }, { global: true })
}, 30_000)

afterEach(() => { sentBack.length = 0; sessionStreamBuffer.clear(SID) })

afterAll(async () => {
  bus.unsubscribe('live-hold-test-watch')
  await stopServer()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('the Stop route takes a held reply out of the live chat', () => {
  it('a held reply leaves the stream buffer and the browsers are told, on the first hold and on the again hold', async () => {
    streamReply(HELD, 'msg_held_1')
    expect(bufferText()).toContain('deer stay out')
    expect((await stop('0:120')).decision).toBe('block')
    expect(bufferText()).not.toContain('deer stay out')
    expect(sentBack.map((e) => e.data)).toEqual([{ sessionId: SID, msgIds: ['msg_held_1'] }])

    // Its rewrite is still English: held again, and that one leaves too.
    streamReply(HELD, 'msg_held_2')
    expect((await stop('0:120', true)).decision).toBe('block')
    expect(bufferText()).not.toContain('deer stay out')
    expect(sentBack.map((e) => (e.data as { msgIds: string[] }).msgIds)).toEqual([['msg_held_1'], ['msg_held_2']])
  })

  it('a reply that passes stays where it is', async () => {
    streamReply(HELD, 'msg_kept')
    expect(await stop('60:20')).toEqual({})
    expect(bufferText()).toContain('deer stay out')
    expect(sentBack).toEqual([])
  })
})
