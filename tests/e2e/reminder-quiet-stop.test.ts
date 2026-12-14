/**
 * A turn that Walnut's thread reminder alone started puts no line in his chat
 * (src/core/sessions/reminder-quiet.ts, experiment threads_reminder_quiet), on a real server, only
 * the CLI faked: the reminder's row goes through the real queue (it notes its source), the CLI's word
 * that the turn took that line and the turn's reply go into the real stream buffer, and the Stop
 * hook's call is the real op (`open_items {"hook":"stop"}`).
 * Replays of 2026-12-13's turns (shapes only, garden words):
 *   - flag on, a turn the overdue note started that ends in plain words: held once, with the note;
 *     the reply leaves the live chat and the history every chat reads; the next end goes through
 *     and the turn reads hidden;
 *   - turn C's shape (a reply carrying thread lines): not held;
 *   - a turn that also took a person's message: not held;
 *   - flag off: nothing is held;
 *   - each stop of a reminder turn logs one line of what the check did (ids, never the reply), and
 *     whether a client had that chat open (a live session stream, or a recent attention heartbeat).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-reminder-quiet-stop'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { CLAUDE_HOME, WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { addTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { createSessionRecord, updateSessionRecord } from '../../src/core/session-tracker.js'
import { executeOp } from '../../src/ops/executor.js'
import { LOCAL_ORIGIN } from '../../src/lib/caller-origin.js'
import { HIDDEN_FROM_CHAT_MARK } from '../../src/lib/hidden-from-chat.js'
import { NO_ACTION_TAG, noActionRows } from '../../src/lib/turn-end-marker.js'
import { log } from '../../src/logging/index.js'
import { sessionStreamBuffer } from '../../src/web/session-stream-buffer.js'
import { noteSendRow } from '../../src/core/sessions/reminder-rows.js'
import { notePersonRow } from '../../src/core/sessions/ack-on-person-rows.js'
import { THREAD_RECHECK_SOURCE } from '../../src/core/org/thread-recheck.js'
import { sseConnCount } from '../../src/web/sse-channels.js'
import { sessionChannelKey } from '../../src/web/session-event-sse.js'
import { sessionSeenAt } from '../../src/core/org/user-away.js'
import '../../src/ops/index.js'

const SID = '77777777-5555-6666-7777-000000000001'
let base = ''
let taskId = ''
let turnNo = 0

async function setConfig(body: Record<string, unknown>): Promise<void> {
  const put = await fetch(`${base}/api/config`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  expect(put.status).toBe(200)
}

/** The Stop hook's call (`again`: its second stop of the turn, stop_hook_active). */
async function stop(again = false, lastLines?: string, replyLang?: string): Promise<{ decision?: string; reason?: string }> {
  const args = { hook: 'stop', ...(again ? { again: true } : {}), ...(lastLines ? { last_lines: lastLines } : {}), ...(replyLang ? { reply_lang: replyLang } : {}) }
  const r = await executeOp('open_items', args, { apiBase: `${base}/api/v1`, callerSid: SID, origin: LOCAL_ORIGIN })
  expect(r.ok, JSON.stringify(r)).toBe(true)
  return (r as { result: { decision?: string; reason?: string } }).result
}

const NOTE = '<walnut-message kind="notification" from="Walnut: threads" outcome="threads-overdue">These threads are due a check.</walnut-message>'
const WORDS = 'The orchard card is rewritten, nothing for you to do.'
const CARD = '<walnut-card thread="th-0000000000c1" state="answered"/>'

/**
 * A new turn in the live buffer: the lines it took (each a row id with its source), then the reply.
 * The rows are stored the way the queue stores them (noteSendRow, as sendMessageToSession does).
 */
function turn(rows: Array<{ source: string; person?: boolean }>, reply: string): string[] {
  turnNo++
  sessionStreamBuffer.markStreaming(SID)
  const ids = rows.map((r, i) => {
    const id = `row-${turnNo}-${i}`
    noteSendRow(id, r.source)
    if (r.person) notePersonRow(id, 'how is the hedge')
    return id
  })
  sessionStreamBuffer.appendUserLine(SID, `line-${turnNo}`, ids)
  sessionStreamBuffer.appendTextDelta(SID, reply, `msg-${turnNo}`)
  return ids
}

/** The turn ended (the CLI's result): the next turn's data starts afresh. */
function endTurn(): void {
  sessionStreamBuffer.markDone(SID)
}

beforeAll(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  const server = await startServer({ port: 0, dev: true })
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  taskId = (await addTask({ title: 'Orchard hedge', project: 'Garden' })).task.id
  await updateTaskRaw(taskId, { phase: 'IN_PROGRESS', session_id: SID }, { source: 'test' })
  await createSessionRecord(SID, taskId, 'Garden', '/repo/garden', { title: 'Orchard hedge' })
  await updateSessionRecord(SID, { process_status: 'idle' })
}, 120_000)

afterAll(async () => {
  await stopServer()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('a turn the threads reminder alone started, at the turn end', () => {
  it('flag off: a reply of plain words is not held', async () => {
    await setConfig({ experimental: { threads_reminder_quiet: false } })
    turn([{ source: THREAD_RECHECK_SOURCE }], WORDS)
    expect(await stop()).toEqual({})
    endTurn()
  })

  it('flag on: words on no thread are held once with the note, and leave the live chat', async () => {
    await setConfig({ experimental: { threads_reminder_quiet: true } })
    turn([{ source: THREAD_RECHECK_SOURCE }], WORDS)
    const held = await stop()
    expect(held.decision).toBe('block')
    expect(held.reason!.startsWith(HIDDEN_FROM_CHAT_MARK)).toBe(true)
    expect(held.reason).toContain('thread reminder')
    expect(held.reason).toContain(NO_ACTION_TAG)
    // The held reply left the live buffer: a browser subscribing now never gets it.
    expect(sessionStreamBuffer.lastReplyText(SID)).toBeUndefined()
    // Asked once: the hook's second stop, and a hook that does not say `again`, go through.
    sessionStreamBuffer.appendTextDelta(SID, NO_ACTION_TAG, `msg-${turnNo}-b`)
    expect(await stop(true)).toEqual({})
    sessionStreamBuffer.appendTextDelta(SID, WORDS, `msg-${turnNo}-c`)
    expect(await stop()).toEqual({})
    endTurn()
  })

  it('turn C\'s shape: a reply carrying thread lines is not held', async () => {
    turn([{ source: THREAD_RECHECK_SOURCE }], `${WORDS}\n${CARD}`)
    expect(await stop(false, `x\n${CARD}`)).toEqual({})
    endTurn()
  })

  it('a reply that is only the ack line is not held', async () => {
    turn([{ source: THREAD_RECHECK_SOURCE }], NO_ACTION_TAG)
    expect(await stop()).toEqual({})
    endTurn()
  })

  it('a turn that also took a person\'s message, or another notice, is not held', async () => {
    turn([{ source: THREAD_RECHECK_SOURCE }, { source: 'chat', person: true }], WORDS)
    expect((await stop()).reason ?? '').not.toContain('thread reminder')
    endTurn()
    turn([{ source: THREAD_RECHECK_SOURCE }, { source: 'thread-audit' }], WORDS)
    expect(await stop()).toEqual({})
    endTurn()
  })

  it('with the reply-language gate on too: the reminder\'s note alone, no translation asked of a reply that leaves the chat', async () => {
    await setConfig({ session: { reply_language: 'Talk to the user in Chinese.' }, experimental: { threads_reminder_quiet: true, reply_language_gate: true } })
    turn([{ source: THREAD_RECHECK_SOURCE }], WORDS)
    const held = await stop(false, undefined, '0:120')
    expect(held.decision).toBe('block')
    expect(held.reason).toContain('thread reminder')
    expect(held.reason).not.toContain('Translate')
    endTurn()
    await setConfig({ session: { reply_language: null }, experimental: { threads_reminder_quiet: true, reply_language_gate: false } })
  })

  it('the transcript with the note in it: the held reply is in no chat, and the turn reads hidden', async () => {
    const reason = (() => { turn([{ source: THREAD_RECHECK_SOURCE }], WORDS); return stop() })()
    const note = (await reason).reason!
    endTurn()
    const project = path.join(CLAUDE_HOME, 'projects', '-repo-garden')
    await fs.mkdir(project, { recursive: true })
    const at = (s: number) => `2026-12-13T10:00:0${s}.000Z`
    const lines = [
      { type: 'user', uuid: 'u1', parentUuid: null, timestamp: at(0), sessionId: SID, message: { role: 'user', content: NOTE } },
      { type: 'assistant', uuid: 'a1', parentUuid: 'u1', timestamp: at(1), sessionId: SID, message: { role: 'assistant', content: [{ type: 'tool_use', id: 'tu1', name: 'mcp__walnut__thread_update', input: { id: 'th-0000000000c1' } }] } },
      { type: 'user', uuid: 'r1', parentUuid: 'a1', timestamp: at(2), sessionId: SID, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu1', is_error: true, content: 'bad_input: the summary sends him to another card.' }] } },
      { type: 'assistant', uuid: 'a2', parentUuid: 'r1', timestamp: at(3), sessionId: SID, message: { role: 'assistant', content: [{ type: 'tool_use', id: 'tu2', name: 'mcp__walnut__thread_update', input: { id: 'th-0000000000c1' } }] } },
      { type: 'user', uuid: 'r2', parentUuid: 'a2', timestamp: at(4), sessionId: SID, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu2', content: 'ok' }] } },
      { type: 'assistant', uuid: 'a3', parentUuid: 'r2', timestamp: at(5), sessionId: SID, message: { role: 'assistant', content: [{ type: 'text', text: WORDS }] } },
      { type: 'user', isMeta: true, uuid: 'f1', parentUuid: 'a3', timestamp: at(6), sessionId: SID, message: { role: 'user', content: `Stop hook feedback:\n${note}` } },
      { type: 'assistant', uuid: 'a4', parentUuid: 'f1', timestamp: at(7), sessionId: SID, message: { role: 'assistant', content: [{ type: 'text', text: NO_ACTION_TAG }] } },
    ]
    await fs.writeFile(path.join(project, `${SID}.jsonl`), lines.map((l) => JSON.stringify(l)).join('\n') + '\n')
    // fresh=1, as the phone's open view asks: without it the route may serve the file a transcript
    // sweep wrote before these lines existed (one sweep a minute at most).
    for (const [what, url] of [['web', `${base}/api/sessions/${SID}/history`], ['phone', `${base}/api/v1/sessions/${SID}/transcript?fresh=1`]] as const) {
      let text = ''
      await vi.waitFor(async () => {
        const r = await fetch(url)
        text = await r.text()
        expect(r.status, `${what}: ${text.slice(0, 300)}`).toBe(200)
        expect(text, what).toContain('agent-ack')
      }, { timeout: 20_000, interval: 200 })
      const rows = (JSON.parse(text) as { messages: Array<{ role: 'user' | 'assistant' | 'system'; text?: string; injected?: boolean; tools?: { name: string; isError?: boolean; input?: unknown }[] }> }).messages
      expect(rows.some((r) => r.text?.includes(WORDS)), what).toBe(false)
      expect(text, what).not.toContain(HIDDEN_FROM_CHAT_MARK)
      if (what === 'web') {
        // The turn as the chat folds it with the experiment on (the web passes it): the notice, a
        // refusal the same thread's next write made good, the ack line alone. Off: the refusal keeps it drawn.
        const read = rows.map((r) => ({ ...r, text: r.text ?? '' }))
        const shape = JSON.stringify(rows.map((r) => [r.role, r.text?.slice(0, 40), r.tools?.map((t) => `${t.name}${t.isError ? '!' : ''}`)]))
        expect([...noActionRows(read, false, undefined, undefined, undefined, undefined, { madeGood: true })], shape).toEqual([rows.length - 1])
        expect([...noActionRows(read, false)], shape).toEqual([])
      }
    }
  })
})

describe('a deployed build shows what the check did', () => {
  it('flag on and every row the reminder\'s: one info line per stop, with the ids and never the reply; mixed rows: none', async () => {
    await setConfig({ experimental: { threads_reminder_quiet: true } })
    const info = vi.spyOn(log.session, 'info')
    const lines = () => info.mock.calls.filter((c) => c[0] === 'threads reminder turn stop').map((c) => c[1] as Record<string, unknown>)
    try {
      const ids = turn([{ source: THREAD_RECHECK_SOURCE }], WORDS)
      await stop()
      sessionStreamBuffer.appendTextDelta(SID, WORDS, `msg-${turnNo}-b`)
      await stop()
      endTurn()
      turn([{ source: THREAD_RECHECK_SOURCE }], NO_ACTION_TAG)
      await stop()
      endTurn()
      turn([{ source: THREAD_RECHECK_SOURCE }], `${WORDS}\n${CARD}`)
      await stop()
      endTurn()
      const seen = lines()
      expect(seen.map((l) => [l.held, l.why])).toEqual([
        [true, 'it ended in words on no thread'],
        [false, 'already held'],
        [false, 'ack line only'],
        [false, 'the reply carries a thread line'],
      ])
      expect(seen[0]).toMatchObject({ sessionId: SID, rows: ids })
      expect(JSON.stringify(seen)).not.toContain(WORDS)
      info.mockClear()
      turn([{ source: THREAD_RECHECK_SOURCE }, { source: 'thread-audit' }], WORDS)
      await stop()
      endTurn()
      expect(lines()).toEqual([])
    } finally {
      info.mockRestore()
    }
  })

  it('the line says whether a client had that chat open: a live session stream, then none, then a console heartbeat', async () => {
    await setConfig({ experimental: { threads_reminder_quiet: true } })
    const info = vi.spyOn(log.session, 'info')
    const last = () => info.mock.calls.filter((c) => c[0] === 'threads reminder turn stop').map((c) => c[1] as Record<string, unknown>).at(-1)
    const key = sessionChannelKey(SID)
    const heldTurn = async () => {
      info.mockClear()
      turn([{ source: THREAD_RECHECK_SOURCE }], WORDS)
      expect((await stop()).decision).toBe('block')
      endTurn()
      return last()
    }
    try {
      // The phone's open session screen: the real stream route, read until its snapshot arrived.
      const ac = new AbortController()
      const res = await fetch(`${base}/api/v1/sessions/${SID}/stream`, { signal: ac.signal })
      expect(res.status).toBe(200)
      const reader = res.body!.getReader()
      let got = ''
      while (!got.includes('event: snapshot')) {
        const { value, done } = await reader.read()
        if (done) break
        got += new TextDecoder().decode(value)
      }
      await vi.waitFor(() => expect(sseConnCount(key)).toBe(1))
      const watched = await heldTurn()
      expect(watched).toMatchObject({ sessionId: SID, held: true, watched: true })
      expect(watched!.viewers as number).toBeGreaterThanOrEqual(1)
      ac.abort()
      await reader.cancel().catch(() => {})
      await vi.waitFor(() => expect(sseConnCount(key)).toBe(0))
      expect(await heldTurn()).toMatchObject({ held: true, watched: false, viewers: 0 })
      // The console's attention heartbeat on that chat: watched, with no stream open.
      const beat = await fetch(`${base}/api/time/heartbeats`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ samples: [{ ts: new Date(Date.now() - 5_000).toISOString(), durationMs: 4_000, kind: 'session', sessionId: SID }] }),
      })
      expect(beat.status).toBe(204)
      await vi.waitFor(() => expect(sessionSeenAt(SID)).toBeGreaterThan(0))
      expect(await heldTurn()).toMatchObject({ held: true, watched: true, viewers: 0 })
      expect(JSON.stringify(info.mock.calls)).not.toContain(WORDS)
    } finally {
      info.mockRestore()
    }
  })
})
