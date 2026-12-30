/**
 * /api/v1 session talk endpoints — real startServer({ port: 0 }) with an
 * isolated temp OPEN_WALNUT_HOME. Covers:
 *   POST /sessions/:id/messages: 202 + queue persistence, 404, 400
 *   GET  /sessions/:id/stream: snapshot event, live bus → SSE mapping,
 *     turn-start reset (incl. daemon-reconnect guard), subagent-lane filtering,
 *     Last-Event-ID replay, 404
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fs from 'node:fs/promises'
import type { Server as HttpServer } from 'node:http'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-apiv1-session-talk'))

import { WALNUT_HOME, IMAGES_DIR } from '../../../src/constants.js'
import { startServer, stopServer } from '../../../src/web/server.js'
import { bus, EventNames } from '../../../src/core/event-bus.js'
import { createSessionRecord } from '../../../src/core/session-tracker.js'
import { sessionRunner } from '../../../src/providers/claude-code-session.js'
import { createMockDaemon, type MockDaemon } from '../../helpers/mock-daemon.js'

// A message POSTed here is really delivered, so a daemon resumes the session.
// On the server's own local daemon that ran the REAL `claude -p --resume
// talk-test-...`. The daemon owns the spawn (sessionRunner.setCliCommand never
// reaches it), so sessions go to a mock daemon, which spawns mock-claude.
let daemon: MockDaemon

// 1×1 red PNG for image-attachment cases.
const TINY_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

let server: HttpServer
let port: number

function apiUrl(path: string): string {
  return `http://localhost:${port}${path}`
}

// ── Minimal SSE client over fetch (same shape as api-v1.test.ts) ──

interface SseEvt { id?: number; event: string; data: Record<string, unknown> }

interface SseConn {
  events: SseEvt[]
  waitFor: (pred: (e: SseEvt) => boolean, timeoutMs?: number) => Promise<SseEvt>
  close: () => void
}

async function connectSse(url: string, headers?: Record<string, string>): Promise<SseConn> {
  const controller = new AbortController()
  const res = await fetch(url, { headers, signal: controller.signal })
  if (res.status !== 200 || !res.body) {
    controller.abort()
    throw new Error(`SSE connect failed: ${res.status}`)
  }
  const events: SseEvt[] = []
  const waiters: Array<{ pred: (e: SseEvt) => boolean; resolve: (e: SseEvt) => void }> = []
  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  void (async () => {
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true })
        let sep: number
        while ((sep = buffer.indexOf('\n\n')) !== -1) {
          const frame = buffer.slice(0, sep)
          buffer = buffer.slice(sep + 2)
          let id: number | undefined
          let event = ''
          let data = ''
          for (const line of frame.split('\n')) {
            if (line.startsWith(':')) continue
            if (line.startsWith('id: ')) id = Number(line.slice(4))
            else if (line.startsWith('event: ')) event = line.slice(7)
            else if (line.startsWith('data: ')) data = line.slice(6)
          }
          if (!event) continue
          const evt: SseEvt = { id, event, data: data ? JSON.parse(data) : {} }
          events.push(evt)
          for (let i = waiters.length - 1; i >= 0; i--) {
            if (waiters[i].pred(evt)) {
              waiters[i].resolve(evt)
              waiters.splice(i, 1)
            }
          }
        }
      }
    } catch { /* aborted */ }
  })()

  return {
    events,
    waitFor: (pred, timeoutMs = 10_000) => {
      const existing = events.find(pred)
      if (existing) return Promise.resolve(existing)
      return new Promise<SseEvt>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('SSE waitFor timed out')), timeoutMs)
        waiters.push({ pred, resolve: (e) => { clearTimeout(timer); resolve(e) } })
      })
    },
    close: () => controller.abort(),
  }
}

const SID = 'talk-test-session-0001'

beforeAll(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  await fs.mkdir(WALNUT_HOME, { recursive: true })
  daemon = await createMockDaemon()
  sessionRunner.setTestDaemonUrl(`ws://127.0.0.1:${daemon.port}`)
  server = await startServer({ port: 0, dev: true })
  const addr = server.address()
  if (!addr || typeof addr === 'string') throw new Error('no port')
  port = addr.port
  await createSessionRecord(SID, 'task-talk-1', 'test-project', '/tmp', { title: 'talk test' })
}, 30_000)

afterAll(async () => {
  await stopServer()
  sessionRunner.setTestDaemonUrl(undefined)
  await daemon?.stop()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('POST /api/v1/sessions/:id/messages', () => {
  it('202 + messageId for a known session, and the message is enqueued', async () => {
    const res = await fetch(apiUrl(`/api/v1/sessions/${SID}/messages`), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: 'hello from the phone' }),
    })
    expect(res.status).toBe(202)
    const body = await res.json() as { messageId: string }
    expect(typeof body.messageId).toBe('string')
    expect(body.messageId.length).toBeGreaterThan(0)

    const { getQueue } = await import('../../../src/core/session-message-queue.js')
    const queue = await getQueue(SID)
    // The human's words are the START of the enqueued text. They are no longer
    // the WHOLE of it: a phone send carries the message hints the console's do
    // (see the output-mode describe block below), as blocks AFTER the message.
    const queued = queue.find((m) => m.id === body.messageId)
    expect(queued?.message.startsWith('hello from the phone')).toBe(true)
  })

  it('a saved message sent under its claim is removed with the accepted send; a refused one stays', async () => {
    const post = (path: string, body: unknown) => fetch(apiUrl(path), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    const saved = await (await post(`/api/v1/sessions/${SID}/saved`, { text: 'saved words' })).json() as { item: { id: string } }
    const id = saved.item.id
    expect((await post(`/api/v1/sessions/${SID}/saved/${id}/claim`, { version: 1, token: 'token-talk-1' })).status).toBe(200)
    // Refused (no words): the saved one is untouched.
    expect((await post(`/api/v1/sessions/${SID}/messages`, { text: '', savedClaim: { id, token: 'token-talk-1' } })).status).toBe(400)
    const list = async () => ((await (await fetch(apiUrl(`/api/v1/sessions/${SID}/saved`))).json()) as { items: Array<{ id: string }> }).items.map((m) => m.id)
    expect(await list()).toEqual([id])
    // Accepted: it goes with the send, no client removal needed.
    expect((await post(`/api/v1/sessions/${SID}/messages`, { text: 'saved words', savedClaim: { id, token: 'token-talk-1' } })).status).toBe(202)
    await vi.waitFor(async () => expect(await list()).toEqual([]), { timeout: 5_000 })
  })

  it('404 for an unknown session', async () => {
    const res = await fetch(apiUrl('/api/v1/sessions/does-not-exist/messages'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: 'hi' }),
    })
    expect(res.status).toBe(404)
    const body = await res.json() as { error: { code: string } }
    expect(body.error.code).toBe('not_found')
  })

  it('400 for empty text', async () => {
    const res = await fetch(apiUrl(`/api/v1/sessions/${SID}/messages`), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: '   ' }),
    })
    expect(res.status).toBe(400)
  })

  it('images (non-cloud): enqueues the [Images attached …] prefix + a saved file path', async () => {
    const res = await fetch(apiUrl(`/api/v1/sessions/${SID}/messages`), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        text: 'look at this',
        images: [{ data: TINY_PNG_BASE64, mediaType: 'image/png' }],
      }),
    })
    expect(res.status).toBe(202)
    const { messageId } = await res.json() as { messageId: string }

    const { getQueue } = await import('../../../src/core/session-message-queue.js')
    const queue = await getQueue(SID)
    const msg = queue.find((m) => m.id === messageId)!
    expect(msg).toBeDefined()
    // The ENQUEUED text (what the CLI reads) carries the prefix + a real path;
    // the file was actually written under IMAGES_DIR.
    expect(msg.message).toContain('[Images attached — use the Read tool to view them]')
    expect(msg.message).toContain('look at this')
    const pathLine = msg.message.split('\n').find((l) => l.startsWith('- '))!
    expect(pathLine).toBeDefined()
    const filePath = pathLine.slice(2).trim()
    expect(filePath).toContain(IMAGES_DIR)
    await expect(fs.stat(filePath)).resolves.toBeDefined()
  })

  it('images with empty text (non-cloud) is accepted', async () => {
    const res = await fetch(apiUrl(`/api/v1/sessions/${SID}/messages`), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        text: '',
        images: [{ data: TINY_PNG_BASE64, mediaType: 'image/png' }],
      }),
    })
    expect(res.status).toBe(202)
  })
})

/**
 * Output mode on the PHONE's send path.
 *
 * The model learns its reply STYLE only from the conversation, and for a long
 * time only the web `session:send` RPC injected it. So a rich session answered
 * the console in HTML and answered the phone in plain markdown, and a phone turn
 * in the middle of a rich session dropped the standing reminder that stops the
 * model drifting back to markdown. Both paths now go through the message-hint
 * pipeline (core/hints/hint-send.ts), so the semantics pinned in
 * session-output-mode.test.ts apply here too: the full instruction at session
 * start (no reminder every few messages by default since 2026-11-06), nothing at
 * all in markdown mode, and never a hint on a slash command.
 *
 * Would-fail-if-reverted: drop the prepareHintedSend call in session-send-v1.ts
 * and the first assertions break; skip the commit() and the second send sees a
 * second full instruction instead.
 */
describe('POST /api/v1/sessions/:id/messages — output mode', () => {
  async function freshSession(id: string, patch?: Record<string, unknown>): Promise<void> {
    await createSessionRecord(id, `task-${id}`, 'test-project', '/tmp', { title: id })
    if (patch) {
      const { updateSessionRecord } = await import('../../../src/core/session-tracker.js')
      await updateSessionRecord(id, patch)
    }
  }

  async function send(id: string, text: string): Promise<string> {
    const res = await fetch(apiUrl(`/api/v1/sessions/${id}/messages`), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text }),
    })
    expect(res.status).toBe(202)
    const { messageId } = await res.json() as { messageId: string }
    return messageId
  }

  async function enqueued(id: string, messageId: string): Promise<string> {
    const { getQueue } = await import('../../../src/core/session-message-queue.js')
    const queue = await getQueue(id)
    return queue.find((m) => m.id === messageId)?.message ?? ''
  }

  it('first send carries the full instruction and records it; the later ones nothing', async () => {
    const sid = 'talk-output-mode-edge-01'
    await freshSession(sid)
    const { RICH_OUTPUT_MODE_ON_INSTRUCTION } = await import('../../../src/core/sessions/output-mode.js')
    const { renderHintBlock } = await import('../../../src/core/hints/hint-format.js')
    const { getSessionByClaudeId } = await import('../../../src/core/session-tracker.js')

    const first = await enqueued(sid, await send(sid, 'explain the daemon'))
    expect(first).toBe(`explain the daemon\n\n${renderHintBlock('rich-output', RICH_OUTPUT_MODE_ON_INSTRUCTION)}`)
    // What was told is recorded on the RECORD, so a second device cannot inject
    // a second copy of the instruction.
    expect((await getSessionByClaudeId(sid))?.output_mode_injected).toBe('rich')

    const second = await enqueued(sid, await send(sid, 'and the reconnect path?'))
    expect(second).toBe('and the reconnect path?')
    // No reminder every 5 messages by default (2026-11-06): message 6 is as typed too.
    for (const n of [3, 4, 5, 6]) expect(await enqueued(sid, await send(sid, `msg ${n}`))).toBe(`msg ${n}`)
  })

  it('markdown mode leaves the phone message byte-identical', async () => {
    const sid = 'talk-output-mode-md-01'
    await freshSession(sid, { output_mode: 'markdown', output_mode_injected: 'markdown' })
    const text = await enqueued(sid, await send(sid, 'plain please'))
    expect(text).toBe('plain please')
  })

  it('a slash command reaches the CLI byte-exact and stays owed', async () => {
    const sid = 'talk-output-mode-slash-01'
    await freshSession(sid)
    const { getSessionByClaudeId } = await import('../../../src/core/session-tracker.js')
    // The CLI only treats input as a command when the raw string starts with
    // '/', and appended text rides into the command's argument string — so the
    // wrapper is skipped entirely and the edge ships with the next real message.
    expect(await enqueued(sid, await send(sid, '/compact'))).toBe('/compact')
    expect((await getSessionByClaudeId(sid))?.output_mode_injected).toBeUndefined()
  })
})

/**
 * `voice: true` — the phone's voice mode. The person spoke the message and will
 * HEAR the answer, so the CLI also gets the voice-reply hint, LAST (after the
 * rich-output hint it overrides for this reply), and every display strips it.
 *
 * Would-fail-if-reverted: drop the voice-reply request in session-send-v1.ts and
 * the first case breaks; drop the hint parse from the history projection and the
 * history case shows the machine block in the bubble.
 */
describe('POST /api/v1/sessions/:id/messages — voice', () => {
  async function post(id: string, body: Record<string, unknown>): Promise<Response> {
    return fetch(apiUrl(`/api/v1/sessions/${id}/messages`), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
  }
  async function enqueued(id: string, messageId: string): Promise<string> {
    const { getQueue } = await import('../../../src/core/session-message-queue.js')
    return (await getQueue(id)).find((m) => m.id === messageId)?.message ?? ''
  }

  it('appends the voice hint after the text and after the rich-output hint', async () => {
    const sid = 'talk-voice-01'
    await createSessionRecord(sid, `task-${sid}`, 'test-project', '/tmp', { title: sid })
    const { voiceReplyBlock } = await import('../../../src/core/sessions/voice-reply.js')
    const { RICH_OUTPUT_MODE_ON_INSTRUCTION } = await import('../../../src/core/sessions/output-mode.js')
    // Non-ASCII words (a spoken Chinese request) as test data.
    const words = '\u628a\u6d4b\u8bd5\u8dd1\u4e00\u4e0b'
    const res = await post(sid, { text: words, voice: true })
    expect(res.status).toBe(202)
    const text = await enqueued(sid, ((await res.json()) as { messageId: string }).messageId)
    expect(text.startsWith(words)).toBe(true)
    expect(text.endsWith(voiceReplyBlock())).toBe(true)
    expect(text.indexOf(RICH_OUTPUT_MODE_ON_INSTRUCTION)).toBeLessThan(text.indexOf(voiceReplyBlock()))
  })

  it('voice:false and absent leave the send as it was; a non-boolean is a 400', async () => {
    const sid = 'talk-voice-02'
    await createSessionRecord(sid, `task-${sid}`, 'test-project', '/tmp', { title: sid })
    const { updateSessionRecord } = await import('../../../src/core/session-tracker.js')
    await updateSessionRecord(sid, { output_mode: 'markdown', output_mode_injected: 'markdown' })
    const off = await post(sid, { text: 'typed', voice: false })
    expect(off.status).toBe(202)
    expect(await enqueued(sid, ((await off.json()) as { messageId: string }).messageId)).toBe('typed')
    const bad = await post(sid, { text: 'typed', voice: 'yes' })
    expect(bad.status).toBe(400)
    expect(((await bad.json()) as { error: { code: string } }).error.code).toBe('bad_request')
  })

  it('a spoken slash command still reaches the CLI byte-exact', async () => {
    const sid = 'talk-voice-03'
    await createSessionRecord(sid, `task-${sid}`, 'test-project', '/tmp', { title: sid })
    const { updateSessionRecord } = await import('../../../src/core/session-tracker.js')
    await updateSessionRecord(sid, { output_mode: 'markdown', output_mode_injected: 'markdown' })
    const res = await post(sid, { text: '/compact', voice: true })
    expect(await enqueued(sid, ((await res.json()) as { messageId: string }).messageId)).toBe('/compact')
  })

  it('history shows only what the person said', async () => {
    const { voiceReplyBlock } = await import('../../../src/core/sessions/voice-reply.js')
    const { RICH_OUTPUT_MODE_REMINDER } = await import('../../../src/core/sessions/output-mode.js')
    const { composeHinted, renderHintBlock } = await import('../../../src/core/hints/hint-format.js')
    const { toDisplayedUserText } = await import('../../../src/core/sessions/reference-cards.js')
    const { stripOutputModeWrappers: clientStrip } = await import('../../../web/src/hooks/useSessionSend')
    const sent = composeHinted('run the tests', { before: [], after: [renderHintBlock('rich-output', RICH_OUTPUT_MODE_REMINDER), voiceReplyBlock()] })
    expect(toDisplayedUserText(sent)).toBe('run the tests')
    expect(clientStrip(sent)).toBe('run the tests')
    // A person quoting the old marker keeps their words, mid-sentence or on a line of its own.
    const quoted = 'what does [Voice reply: x] mean in the log'
    expect(toDisplayedUserText(quoted)).toBe(quoted)
    const ownLine = 'look at this\n\n[Voice reply: x]'
    expect(toDisplayedUserText(ownLine)).toBe(ownLine)
    expect(clientStrip(ownLine)).toBe(ownLine)
  })
})

describe('GET /api/v1/sessions/:id/stream', () => {
  it('404 for an unknown session', async () => {
    const res = await fetch(apiUrl('/api/v1/sessions/does-not-exist/stream'))
    expect(res.status).toBe(404)
    await res.body?.cancel()
  })

  it('sends a snapshot on attach, then maps bus events to SSE', async () => {
    const sse = await connectSse(apiUrl(`/api/v1/sessions/${SID}/stream`))
    try {
      const snap = await sse.waitFor((e) => e.event === 'snapshot')
      expect(Array.isArray(snap.data.blocks)).toBe(true)
      expect(typeof snap.data.isStreaming).toBe('boolean')

      // Turn start (real turn from session-runner) → turn-start + status.
      bus.emit(EventNames.SESSION_STATUS_CHANGED, {
        sessionId: SID, process_status: 'running',
      }, ['*'], { source: 'session-runner' })
      await sse.waitFor((e) => e.event === 'turn-start')
      await sse.waitFor((e) => e.event === 'status' && e.data.processStatus === 'running')

      // Main-lane delta arrives; subagent-lane delta is filtered out.
      bus.emit(EventNames.SESSION_TEXT_DELTA, {
        sessionId: SID, delta: 'Hello ', msgId: 'm1',
      }, ['main-ai'], { source: 'session-runner' })
      bus.emit(EventNames.SESSION_TEXT_DELTA, {
        sessionId: SID, delta: 'SUBAGENT', msgId: 'm2', parentToolUseId: 'tu-1',
      }, ['main-ai'], { source: 'session-runner' })
      bus.emit(EventNames.SESSION_TEXT_DELTA, {
        sessionId: SID, delta: 'world', msgId: 'm1',
      }, ['main-ai'], { source: 'session-runner' })
      await sse.waitFor((e) => e.event === 'text-delta' && e.data.delta === 'world')
      const deltas = sse.events.filter((e) => e.event === 'text-delta').map((e) => e.data.delta)
      expect(deltas).toEqual(['Hello ', 'world'])

      // Tool events (main lane only).
      bus.emit(EventNames.SESSION_TOOL_USE, {
        sessionId: SID, toolName: 'Bash', toolUseId: 'tu-9',
      }, ['main-ai'], { source: 'session-runner' })
      const tool = await sse.waitFor((e) => e.event === 'tool')
      expect(tool.data.name).toBe('Bash')
      bus.emit(EventNames.SESSION_TOOL_RESULT, {
        sessionId: SID, toolUseId: 'tu-9', result: 'ok',
      }, ['main-ai'], { source: 'session-runner' })
      await sse.waitFor((e) => e.event === 'tool-result' && e.data.toolUseId === 'tu-9')

      // Turn end.
      bus.emit(EventNames.SESSION_RESULT, {
        sessionId: SID, result: 'done',
      }, ['*'], { source: 'session-runner' })
      await sse.waitFor((e) => e.event === 'turn-end')
    } finally {
      sse.close()
    }
  })

  it.each(['daemon-reconnect', 'session-tracker'])('%s running does NOT produce a turn-start', async (source) => {
    const sid2 = `talk-test-session-${source}`
    await createSessionRecord(sid2, `task-talk-2-${source}`, 'test-project', '/tmp', { title: 'talk test 2' })
    const sse = await connectSse(apiUrl(`/api/v1/sessions/${sid2}/stream`))
    try {
      await sse.waitFor((e) => e.event === 'snapshot')
      bus.emit(EventNames.SESSION_STATUS_CHANGED, {
        sessionId: sid2, process_status: 'running',
      }, ['*'], { source })
      // Status still flows (useful signal), but no turn-start reset.
      await sse.waitFor((e) => e.event === 'status' && e.data.processStatus === 'running')
      expect(sse.events.some((e) => e.event === 'turn-start')).toBe(false)
    } finally {
      sse.close()
    }
  })

  it('says a turn\'s start once, whatever is queued during it, and again after each way a turn ends', async () => {
    const sid3 = 'talk-test-session-one-start'
    await createSessionRecord(sid3, 'task-talk-one-start', 'test-project', '/tmp', { title: 'talk test 3' })
    const say = (name: string, d: Record<string, unknown> = {}) => bus.emit(name, { sessionId: sid3, ...d }, ['*'], { source: 'session-runner' })
    const running = () => say(EventNames.SESSION_STATUS_CHANGED, { process_status: 'running' })
    const text = (delta: string) => say(EventNames.SESSION_TEXT_DELTA, { delta, msgId: 'm1' })
    const sse = await connectSse(apiUrl(`/api/v1/sessions/${sid3}/stream`))
    try {
      await sse.waitFor((e) => e.event === 'snapshot')
      running(); running(); text('The gate is'); running(); text(' green.')
      const ends = [
        () => say(EventNames.SESSION_RESULT, { result: 'done' }),
        () => say(EventNames.SESSION_ERROR, { error: 'It failed.' }),
        () => say(EventNames.SESSION_STATUS_CHANGED, { process_status: 'stopped' }),
      ]
      for (const [n, end] of ends.entries()) { end(); running(); text(`turn ${n + 2}`) }
      await sse.waitFor((e) => e.event === 'text-delta' && e.data.delta === 'turn 4')
      const seen = sse.events.filter((e) => e.event === 'turn-start' || e.event === 'text-delta').map((e) => e.data.delta ?? 'start')
      expect(seen).toEqual(['start', 'The gate is', ' green.', 'start', 'turn 2', 'start', 'turn 3', 'start', 'turn 4'])
    } finally {
      sse.close()
    }
  })

  it('turn-start resets the replay window; Last-Event-ID replays only later events', async () => {
    // Seed a turn: turn-start + two deltas.
    bus.emit(EventNames.SESSION_STATUS_CHANGED, {
      sessionId: SID, process_status: 'running',
    }, ['*'], { source: 'session-runner' })
    bus.emit(EventNames.SESSION_TEXT_DELTA, { sessionId: SID, delta: 'A', msgId: 'm3' }, ['main-ai'], { source: 'session-runner' })
    bus.emit(EventNames.SESSION_TEXT_DELTA, { sessionId: SID, delta: 'B', msgId: 'm3' }, ['main-ai'], { source: 'session-runner' })

    // Late joiner (no Last-Event-ID) replays the whole current window.
    const sse1 = await connectSse(apiUrl(`/api/v1/sessions/${SID}/stream`))
    let lastSeq: number
    try {
      const b = await sse1.waitFor((e) => e.event === 'text-delta' && e.data.delta === 'B')
      const replayed = sse1.events.filter((e) => e.event === 'text-delta').map((e) => e.data.delta)
      expect(replayed).toEqual(['A', 'B'])
      lastSeq = b.id!
    } finally {
      sse1.close()
    }

    // Reconnect with Last-Event-ID → only events after it.
    bus.emit(EventNames.SESSION_TEXT_DELTA, { sessionId: SID, delta: 'C', msgId: 'm3' }, ['main-ai'], { source: 'session-runner' })
    const sse2 = await connectSse(apiUrl(`/api/v1/sessions/${SID}/stream`), {
      'Last-Event-ID': String(lastSeq),
    })
    try {
      await sse2.waitFor((e) => e.event === 'text-delta' && e.data.delta === 'C')
      const replayed = sse2.events.filter((e) => e.event === 'text-delta').map((e) => e.data.delta)
      expect(replayed).toEqual(['C'])
    } finally {
      sse2.close()
    }
  })
})
