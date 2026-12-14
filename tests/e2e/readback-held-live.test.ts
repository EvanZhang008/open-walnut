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
const sentBack: BusEvent[] = []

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
  await startServer({ port: 0, dev: true })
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
