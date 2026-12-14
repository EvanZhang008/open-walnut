/**
 * The server takes a reply the readback check held out of the live chat, on a real server with only
 * the CLI faked: the reply streams through the server's own fan-out into its stream buffer, the
 * session says `session:reply-held` (tests/providers/readback-held-live.test.ts), and the buffer a
 * reconnecting browser reads no longer has the reply while `session:reply-sent-back` goes to the
 * browsers; the saved history a reload reads leaves it out too. 2026-12-14, Walnut VP for the user:
 * the held first draft stayed in his chat, so he read the unchecked reply and then the rewrite.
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
import { parseSessionMessages } from '../../src/core/history-parse.js'
import { HELD_NOTE } from '../../src/providers/readback-guard-hook.js'

const SID = '66666666-5555-6666-7777-000000000014'
const HELD = 'The gate fails because the hinge is rusted, so the deer get in at night.'
const REWRITE = 'I read the hinge: it turns freely. Why the gate fails is not known yet.'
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

describe('a reply the readback check held leaves the live chat', () => {
  it('the held reply leaves the stream buffer, the browsers are told, and the rewrite streams in its place', async () => {
    streamReply('Looking at the gate.', 'msg_step')
    streamReply(HELD, 'msg_held')
    expect(bufferText()).toContain('hinge is rusted')
    held('msg_held')
    await vi.waitFor(() => expect(sentBack.map((e) => e.data)).toEqual([{ sessionId: SID, msgIds: ['msg_held'] }]))
    expect(bufferText()).not.toContain('hinge is rusted')
    expect(bufferText()).toContain('Looking at the gate.')
    // A late word of the held reply stays out; the rewrite is the reply.
    streamReply(' and a late tail', 'msg_held')
    streamReply(REWRITE, 'msg_rewrite')
    await vi.waitFor(() => expect(bufferText()).toContain('not known yet'))
    expect(bufferText()).not.toContain('late tail')
  })

  // Review 2026-12-14: two turn-end checks held the same reply (the reply-language rewrite's Stop route took it
  // out first), and the hold that came second took the reply before it, which the person should read.
  it('a reply another check took out already, or one no longer last, takes nothing more and tells no chat', async () => {
    const { takeHeldReplyLive } = await import('../../src/core/sessions/reply-sent-back.js')
    streamReply('The fence posts are in.', 'msg_before')
    streamReply(HELD, 'msg_both')
    expect(sessionStreamBuffer.dropSentBackReply(SID, 'msg_both')).toEqual({ msgIds: ['msg_both'], dropped: 1 })
    expect(await takeHeldReplyLive(SID, 'msg_both')).toEqual({ msgIds: [], dropped: 0 })
    held('msg_both')
    streamReply(HELD, 'msg_old')
    streamReply(REWRITE, 'msg_next')
    expect(await takeHeldReplyLive(SID, 'msg_old')).toEqual({ msgIds: [], dropped: 0 })
    held('msg_old')
    // The server took both events (a later one of this session went through after them).
    streamReply(' Done.', 'msg_next')
    await vi.waitFor(() => expect(bufferText()).toContain('Done.'))
    expect(bufferText()).toContain('The fence posts are in.')
    expect(bufferText()).toContain('not known yet')
    expect(sentBack).toEqual([])
  })

  // Review 2026-12-14: the reply's first half streamed before any phone listened, so the phone drew it
  // from its attach snapshot; the frame names the whole reply, not only the half that streamed after.
  // Stands before every other phone test: a stream that lingers after a phone left would hear the deltas.
  it('a phone that attaches part way through the held reply is told all of it', async () => {
    bus.emit(EventNames.SESSION_STATUS_CHANGED, { sessionId: SID, process_status: 'running' }, ['*'], { source: 'session-runner' })
    const half = HELD.slice(0, 40)
    streamReply(half, 'msg_held_mid')
    await vi.waitFor(() => expect(bufferText()).toContain(half.slice(0, 20)))
    const phone = await phoneStream()
    try {
      await phone.until('snapshot')
      const snapshot = phone.frames.find((f) => f.event === 'snapshot')!.data
      expect(snapshot.isStreaming).toBe(true)
      expect(JSON.stringify(snapshot.blocks)).toContain(half)
      streamReply(HELD.slice(40), 'msg_held_mid')
      held('msg_held_mid')
      await phone.until('reply-sent-back')
      expect(phone.frames.filter((f) => f.event === 'reply-sent-back').map((f) => f.data)).toEqual([{ text: HELD }])
      expect(phone.frames.filter((f) => f.event === 'text-delta').map((f) => f.data.delta).join('')).toBe(HELD.slice(40))
      const ends = phone.count('turn-end')
      bus.emit(EventNames.SESSION_RESULT, { sessionId: SID, result: REWRITE }, ['*'], { source: 'session-runner' })
      await phone.until('turn-end', ends)
    } finally { phone.close() }
  })

  // The phone cannot take back words it drew: the stream names them in a frame of its own, once, and the
  // app takes them off its live turn (ios-native SessionConversationStore `reply-sent-back`).
  it('the phone\'s stream says which words it sent of the held reply, once, and the rewrite follows', async () => {
    const phone = await phoneStream()
    try {
      await phone.until('snapshot')
      const starts = phone.count('turn-start')
      bus.emit(EventNames.SESSION_STATUS_CHANGED, { sessionId: SID, process_status: 'running' }, ['*'], { source: 'session-runner' })
      await phone.until('turn-start', starts)
      streamReply('Looking at the gate.', 'msg_step_phone')
      bus.emit(EventNames.SESSION_TOOL_USE, { sessionId: SID, toolName: 'Read', toolUseId: 'tu-gate' }, ['main-ai'], { source: 'session-runner' })
      await phone.until('tool')
      streamReply(HELD, 'msg_held_phone')
      held('msg_held_phone')
      await phone.until('reply-sent-back')
      // Said again by another path (the session's own word of the hold): no second frame.
      held('msg_held_phone')
      streamReply(' and a late tail', 'msg_held_phone')
      streamReply(REWRITE, 'msg_rewrite_phone')
      const ends = phone.count('turn-end')
      bus.emit(EventNames.SESSION_RESULT, { sessionId: SID, result: REWRITE }, ['*'], { source: 'session-runner' })
      await phone.until('turn-end', ends)
      const from = phone.frames.map((f) => f.event).lastIndexOf('turn-start')
      const turn = phone.frames.slice(from + 1)
      expect(turn.filter((f) => f.event === 'reply-sent-back').map((f) => f.data)).toEqual([{ text: HELD }])
      const at = turn.findIndex((f) => f.event === 'reply-sent-back')
      const words = (fs: Frame[]) => fs.filter((f) => f.event === 'text-delta').map((f) => f.data.delta).join('')
      expect(words(turn.slice(0, at))).toBe(`Looking at the gate.${HELD}`)
      expect(words(turn.slice(at))).toBe(REWRITE)
    } finally { phone.close() }
  })

  it('the saved history a reload reads holds the rewrite and no row of the held reply', () => {
    const line = (o: Record<string, unknown>) => JSON.stringify(o)
    const jsonl = [
      line({ type: 'user', uuid: 'u1', parentUuid: null, timestamp: '2026-12-14T10:00:00.000Z', message: { role: 'user', content: 'Why does the gate fail?' } }),
      line({ type: 'assistant', uuid: 'a1', parentUuid: 'u1', timestamp: '2026-12-14T10:00:01.000Z', message: { id: 'msg_held', role: 'assistant', content: [{ type: 'text', text: HELD }] } }),
      line({ type: 'user', isMeta: true, uuid: 'f1', parentUuid: 'a1', timestamp: '2026-12-14T10:00:02.000Z', message: { role: 'user', content: `Stop hook feedback:\n${HELD_NOTE}Walnut readback: your reply gives a cause.` } }),
      line({ type: 'assistant', uuid: 'a2', parentUuid: 'f1', timestamp: '2026-12-14T10:00:03.000Z', message: { id: 'msg_read', role: 'assistant', content: [{ type: 'tool_use', id: 'tu_1', name: 'Read', input: { file_path: '/repo/garden/gate.log' } }] } }),
      line({ type: 'user', uuid: 'r1', parentUuid: 'a2', timestamp: '2026-12-14T10:00:04.000Z', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu_1', content: 'hinge: turns freely' }] } }),
      line({ type: 'assistant', uuid: 'a3', parentUuid: 'r1', timestamp: '2026-12-14T10:00:05.000Z', message: { id: 'msg_rewrite', role: 'assistant', content: [{ type: 'text', text: REWRITE }] } }),
    ].join('\n')
    const rows = parseSessionMessages(jsonl)
    expect(rows.some((r) => r.text?.includes('hinge is rusted'))).toBe(false)
    expect(rows.some((r) => r.text?.includes('Walnut readback'))).toBe(false)
    const rewrite = rows.find((r) => r.text === REWRITE)
    expect(rewrite?.sentBack).toBe(HELD)
  })
})
