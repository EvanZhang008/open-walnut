/**
 * The Stop route takes a held reply out of the live chat (src/core/sessions/reply-sent-back.ts), on a
 * real server, only the CLI faked: the reply streams through the server's real fan-out into its
 * stream buffer, the hook's call holds it, and the buffer a reconnecting browser reads no longer has
 * it while `session:reply-sent-back` goes to the browsers. A reply that passes stays.
 * 2026-12-02, Walnut's lead agent for the user: when the reply is held, he sees nothing of it.
 *
 * The phone's session stream (GET /api/v1/sessions/:id/stream) cannot take back words it sent, so
 * it holds a reply that does not read in the user's language until a tool or the turn's end shows
 * it stays (lib/reply-language-live.ts): a held reply never reaches it, the words around it do.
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
import { primeLiveHoldScript } from '../../src/core/reply-language-gate-setting.js'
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

// Test data in the user's script, as escapes: "The fence is up and the deer stay out."
const REWRITE = '\u56f4\u680f\u5df2\u7ecf\u88c5\u597d\uff0c\u9e7f\u8fdb\u4e0d\u6765\u4e86\u3002'
// "First the posts on the north side, then the gate."
const STEP_ZH = '\u5148\u770b\u5317\u8fb9\u7684\u67f1\u5b50\uff0c\u518d\u770b\u95e8\u3002'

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
  /** Waits for one more `event` frame than there were when called (a stream replays the turn before). */
  const until = async (event: string, seen = 0) => {
    for (let i = 0; i < 200 && count(event) <= seen; i++) await new Promise((r) => setTimeout(r, 25))
    expect(count(event), event).toBeGreaterThan(seen)
  }
  return { frames, until, count, close: () => controller.abort() }
}

/** The words of this turn: the frames after its turn-start (a stream replays the turn before on connect). */
const phoneText = (frames: Frame[]) => {
  const from = frames.map((f) => f.event).lastIndexOf('turn-start')
  return frames.slice(from + 1).filter((f) => f.event === 'text-delta').map((f) => f.data.delta).join('')
}
const startTurn = () => bus.emit(EventNames.SESSION_STATUS_CHANGED, { sessionId: SID, process_status: 'running' }, ['*'], { source: 'session-runner' })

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

describe('the phone\'s session stream holds a reply until it is known to stay', () => {
  it('a held reply never reaches it; words before a tool in his language and the rewrite do, in their order', async () => {
    await primeLiveHoldScript()
    const phone = await phoneStream()
    try {
      await phone.until('snapshot')
      const starts = phone.count('turn-start')
      startTurn()
      await phone.until('turn-start', starts)
      // 2026-12-02: a progress line in another language never goes out (his setting names progress lines too).
      streamReply('Let me look at the posts on the north side first, then at the gate itself.', 'msg_step_en')
      bus.emit(EventNames.SESSION_TOOL_USE, { sessionId: SID, toolName: 'Bash', toolUseId: 'tu-posts' }, ['main-ai'], { source: 'session-runner' })
      await phone.until('tool')
      // Words before a tool in his language are no final reply: they go out ahead of the tool.
      streamReply(`${STEP_ZH}${STEP_ZH}`, 'msg_before_tool')
      bus.emit(EventNames.SESSION_TOOL_USE, { sessionId: SID, toolName: 'Bash', toolUseId: 'tu-fence' }, ['main-ai'], { source: 'session-runner' })
      await phone.until('tool', 1)
      // The final reply, in English: held, then sent back; its rewrite streams in its place.
      streamReply(HELD, 'msg_held_phone')
      expect((await stop('0:120')).decision).toBe('block')
      bus.emit(EventNames.SESSION_TEXT_DELTA, { sessionId: SID, taskId, delta: 'late words of the held reply', msgId: 'msg_held_phone' }, ['main-ai'], { source: 'session-runner' })
      streamReply(REWRITE, 'msg_rewrite_phone')
      const ends = phone.count('turn-end')
      bus.emit(EventNames.SESSION_RESULT, { sessionId: SID, result: REWRITE }, ['*'], { source: 'session-runner' })
      await phone.until('turn-end', ends)
      const text = phoneText(phone.frames)
      expect(text).not.toContain('deer stay out')
      expect(text).not.toContain('late words')
      expect(text).not.toContain('north side')
      expect(text).toContain(STEP_ZH)
      expect(text).toContain(REWRITE)
      const order = phone.frames.map((f) => f.event === 'text-delta' ? (String(f.data.delta).includes('\u5317') ? 'before' : String(f.data.delta).includes('\u56f4') ? 'rewrite' : 'text') : f.event)
      expect(order.indexOf('before')).toBeLessThan(order.lastIndexOf('tool'))
      expect(order.lastIndexOf('tool')).toBeLessThan(order.indexOf('rewrite'))
      // A phone that attaches now gets no word of the English progress line in its snapshot either.
      const late = await phoneStream()
      try {
        await late.until('snapshot')
        const snap = JSON.stringify(late.frames.find((f) => f.event === 'snapshot')!.data)
        expect(bufferText()).toContain('north side')
        expect(snap).not.toContain('north side')
      } finally {
        late.close()
      }
    } finally {
      phone.close()
    }
  })

  it('an English reply the check lets pass shows at the turn end', async () => {
    await primeLiveHoldScript()
    const phone = await phoneStream()
    try {
      await phone.until('snapshot')
      const starts = phone.count('turn-start')
      startTurn()
      await phone.until('turn-start', starts)
      streamReply(HELD, 'msg_kept_phone')
      expect(await stop('60:20')).toEqual({})
      expect(phoneText(phone.frames)).not.toContain('deer stay out')
      const ends = phone.count('turn-end')
      bus.emit(EventNames.SESSION_RESULT, { sessionId: SID, result: HELD }, ['*'], { source: 'session-runner' })
      await phone.until('turn-end', ends)
      expect(phoneText(phone.frames)).toBe(HELD)
      // Its words go out before the turn's end frame.
      const events = phone.frames.map((f) => f.event)
      expect(events.lastIndexOf('text-delta')).toBeLessThan(events.lastIndexOf('turn-end'))
    } finally {
      phone.close()
    }
  })

  it('a reply in the user\'s language streams as it comes', async () => {
    await primeLiveHoldScript()
    const phone = await phoneStream()
    try {
      await phone.until('snapshot')
      const starts = phone.count('turn-start')
      startTurn()
      await phone.until('turn-start', starts)
      streamReply(REWRITE.repeat(3), 'msg_zh_phone')
      for (let i = 0; i < 100 && !phoneText(phone.frames).includes(REWRITE); i++) await new Promise((r) => setTimeout(r, 20))
      expect(phoneText(phone.frames)).toContain(REWRITE)
      const ends = phone.count('turn-end')
      bus.emit(EventNames.SESSION_RESULT, { sessionId: SID, result: REWRITE }, ['*'], { source: 'session-runner' })
      await phone.until('turn-end', ends)
    } finally {
      phone.close()
    }
  })

  // Review 2026-12-02: a phone that opens the chat while the reply is written got it in its snapshot.
  it('a phone that attaches while the reply is written gets no word of it in its snapshot', async () => {
    await primeLiveHoldScript()
    startTurn()
    streamReply(HELD, 'msg_held_attach')
    expect(bufferText()).toContain('deer stay out')
    const phone = await phoneStream()
    try {
      await phone.until('snapshot')
      const snap = phone.frames.find((f) => f.event === 'snapshot')!
      expect(JSON.stringify(snap.data)).not.toContain('deer stay out')
      expect((await stop('0:120')).decision).toBe('block')
      streamReply(REWRITE + REWRITE, 'msg_rewrite_attach')
      const ends = phone.count('turn-end')
      bus.emit(EventNames.SESSION_RESULT, { sessionId: SID, result: REWRITE + REWRITE }, ['*'], { source: 'session-runner' })
      await phone.until('turn-end', ends)
      expect(JSON.stringify(phone.frames)).not.toContain('deer stay out')
      expect(phoneText(phone.frames)).toContain(REWRITE)
    } finally {
      phone.close()
    }
  })
})

// 2026-12-02: a progress line in another language is shown translated where he reads it
// (core/sessions/step-translate.ts); the route a web view asks. No model runs under a test: nothing is
// translated, and the view leaves the line out.
describe('the progress-line translation route', () => {
  it('answers what is translated, and refuses a body that is not a short list of lines', async () => {
    const ok = await fetch(`${base}/api/v1/progress-lines/translate`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ texts: ['Running the focused tests now, then I will land it.'] }) })
    expect(ok.status).toBe(200)
    expect(await ok.json()).toEqual({ translations: {} })
    const bad = await fetch(`${base}/api/v1/progress-lines/translate`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ texts: 'one line' }) })
    expect(bad.status).toBe(400)
  })
})
