/**
 * A reply the readback check held stays in the live chat, on a real server with only the CLI faked: the
 * reply streams through the server's own fan-out into its stream buffer, the session says
 * `session:reply-held` (tests/providers/readback-held-live.test.ts), and the buffer a reconnecting browser
 * reads, the phone's stream and the saved history all keep the reply, the words after it below.
 * 2026-12-23, the user: an answer shown for ten seconds, gone, then ten seconds of tool calls before nearly
 * the same answer came again.
 */
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest'
import fs from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-readback-held-live'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { addTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { createSessionRecord, updateSessionRecord } from '../../src/core/session-tracker.js'
import { bus, EventNames, type BusEvent } from '../../src/core/event-bus.js'
import { sessionStreamBuffer } from '../../src/web/session-stream-buffer.js'

const SID = '66666666-5555-6666-7777-000000000014'
const HELD = 'The gate fails because the hinge is rusted, so the deer get in at night.'
const ADDED = 'I read the hinge: it turns freely. Why the gate fails is not known yet.'
let taskId = ''
let base = ''
const sentBack: BusEvent[] = []

interface Frame { event: string; data: Record<string, unknown> }

/** The phone's session stream, read as frames (the app's own SSE read). */
async function phoneStream(): Promise<{ frames: Frame[]; until: (event: string, seen?: number) => Promise<void>; count: (event: string) => number; close: () => void }> {
  const controller = new AbortController()
  const res = await fetch(`${base}/api/v1/sessions/${SID}/stream`, { signal: controller.signal })
  expect(res.status).toBe(200)
  const frames: Frame[] = []
  const reader = res.body!.getReader()
  const decoder = new TextDecoder()
  let buf = ''
  void (async () => {
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        buf += decoder.decode(value, { stream: true })
        let sep: number
        while ((sep = buf.indexOf('\n\n')) !== -1) {
          const raw = buf.slice(0, sep)
          buf = buf.slice(sep + 2)
          const event = /^event: (.*)$/m.exec(raw)?.[1]
          const data = /^data: (.*)$/m.exec(raw)?.[1]
          if (event) frames.push({ event, data: data ? JSON.parse(data) as Record<string, unknown> : {} })
        }
      }
    } catch { /* closed */ }
  })()
  const count = (event: string) => frames.filter((f) => f.event === event).length
  /** Waits for one more `event` frame than there were when called. */
  const until = async (event: string, seen = 0) => {
    await vi.waitFor(() => expect(count(event), event).toBeGreaterThan(seen), { timeout: 10_000 })
  }
  return { frames, until, count, close: () => controller.abort() }
}

/** The reply streams as the CLI's deltas do: through the server's own fan-out into its buffer. */
function streamReply(text: string, msgId: string): void {
  for (const delta of text.match(/.{1,20}/g)!) {
    bus.emit(EventNames.SESSION_TEXT_DELTA, { sessionId: SID, taskId, delta, msgId }, ['main-ai'], { source: 'session-runner' })
  }
}
/** What the session says when the check's note follows a reply in its stream. */
const held = (msgId: string) => bus.emit(EventNames.SESSION_REPLY_HELD, { sessionId: SID, msgId }, ['main-ai'], { source: 'session-runner', urgency: 'urgent' })
const bufferText = () => JSON.stringify(sessionStreamBuffer.getSnapshot(SID).blocks)

beforeAll(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  const server = await startServer({ port: 0, dev: true })
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  taskId = (await addTask({ title: 'Orchard gate', project: 'Garden' })).task.id
  await updateTaskRaw(taskId, { phase: 'IN_PROGRESS', session_id: SID }, { source: 'test' })
  await createSessionRecord(SID, taskId, 'Garden', '/repo/garden', { title: 'Orchard gate' })
  await updateSessionRecord(SID, { process_status: 'running' })
  bus.subscribe('readback-held-test-watch', (e) => { if (e.name === EventNames.SESSION_REPLY_SENT_BACK) sentBack.push(e) }, { global: true })
}, 120_000)

afterEach(() => { sentBack.length = 0; sessionStreamBuffer.clear(SID) })

afterAll(async () => {
  bus.unsubscribe('readback-held-test-watch')
  await stopServer()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('a reply the readback check held stays in the live chat', () => {
  it('the buffer keeps it, no browser is told to drop it, and the words after it come below', async () => {
    streamReply('Looking at the gate.', 'msg_step')
    streamReply(HELD, 'msg_held')
    held('msg_held')
    streamReply(ADDED, 'msg_added')
    await vi.waitFor(() => expect(bufferText()).toContain('not known yet'))
    const text = bufferText()
    expect(text).toContain('Looking at the gate.')
    expect(text.indexOf(HELD)).toBeGreaterThan(0)
    expect(text.indexOf(HELD)).toBeLessThan(text.indexOf(ADDED))
    // A browser that joins late reads from the snapshot which reply stays an answer.
    expect(sessionStreamBuffer.getSnapshot(SID).blocks.filter((b) => b.type === 'text' && b.stays).map((b) => (b as { msgId?: string }).msgId)).toEqual(['msg_held'])
    expect(sentBack).toEqual([])
  })

  it('the phone\'s stream takes nothing back', async () => {
    const phone = await phoneStream()
    try {
      await phone.until('snapshot')
      const starts = phone.count('turn-start')
      bus.emit(EventNames.SESSION_STATUS_CHANGED, { sessionId: SID, process_status: 'running' }, ['*'], { source: 'session-runner' })
      await phone.until('turn-start', starts)
      streamReply(HELD, 'msg_held_phone')
      held('msg_held_phone')
      streamReply(ADDED, 'msg_added_phone')
      const ends = phone.count('turn-end')
      bus.emit(EventNames.SESSION_RESULT, { sessionId: SID, result: ADDED }, ['*'], { source: 'session-runner' })
      await phone.until('turn-end', ends)
      expect(phone.frames.filter((f) => f.event === 'reply-sent-back')).toEqual([])
      // The words after a kept answer begin a paragraph of their own (src/web/session-event-sse.ts).
      expect(phone.frames.filter((f) => f.event === 'text-delta').map((f) => f.data.delta).join('')).toBe(`${HELD}\n\n${ADDED}`)
    } finally { phone.close() }
  })
})
