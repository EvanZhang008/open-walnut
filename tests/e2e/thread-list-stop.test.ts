/**
 * An agent's own list of thread ids and states never reaches his chat (experiment threads_list_hidden;
 * src/core/sessions/thread-list-stop.ts, src/lib/thread-list-lines.ts), on a real server, only the CLI faked:
 * the turn's reply goes into the real stream buffer, and the Stop hook's call is the real op
 * (`open_items {"hook":"stop"}`). Shapes only, garden words:
 *   - flag off: a reply ending in the list is not held;
 *   - flag on: held once with a hidden note, the reply leaves the live chat; the rewrite that still holds
 *     the list is never sent back (the hook's second stop, and a hook that does not say `again`);
 *   - the next turn's list is held again (once a turn); a reply with no list, or one in code, is not held;
 *   - the transcript with the note: the first reply and the note are in no chat (web and phone reads), the
 *     rewrite shows without its list, a line that waits on him included: the send-back adds no row.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-thread-list-stop'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { CLAUDE_HOME, WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { addTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { createSessionRecord, updateSessionRecord } from '../../src/core/session-tracker.js'
import { executeOp } from '../../src/ops/executor.js'
import { LOCAL_ORIGIN } from '../../src/lib/caller-origin.js'
import { HIDDEN_FROM_CHAT_MARK, SENT_BACK_FOR_THREAD_LIST } from '../../src/lib/hidden-from-chat.js'
import { sessionStreamBuffer } from '../../src/web/session-stream-buffer.js'
import { _clearThreadListHeldForTest, THREAD_LIST_BARE_REASON } from '../../src/core/sessions/thread-list-stop.js'
import '../../src/ops/index.js'

const SID = '77777777-5555-6666-7777-0000000000b1'
let base = ''
let turnNo = 0

async function setConfig(body: Record<string, unknown>): Promise<void> {
  const put = await fetch(`${base}/api/config`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  expect(put.status).toBe(200)
}

/** The Stop hook's call (`again`: its second stop of the turn, stop_hook_active). */
async function stop(again = false): Promise<{ decision?: string; reason?: string }> {
  const r = await executeOp('open_items', { hook: 'stop', ...(again ? { again: true } : {}) }, { apiBase: `${base}/api/v1`, callerSid: SID, origin: LOCAL_ORIGIN })
  expect(r.ok, JSON.stringify(r)).toBe(true)
  return (r as { result: { decision?: string; reason?: string } }).result
}

const LIST = 'th-00000000bb01: needs | wire or wood for the trellis | unknown\nth-00000000bb02: answered | title Seed order | seeds ordered | unknown'
const FIRST = 'TL_FIRST The beds are dug.\n\nThe edging is done too.'
const REWRITE = 'TL_REWRITE The beds are dug, and the edging is done too.'

/** A new turn in the live buffer: the line it took, then the reply. */
function turn(reply: string): void {
  turnNo++
  sessionStreamBuffer.markStreaming(SID)
  sessionStreamBuffer.appendUserLine(SID, `line-${turnNo}`, [`row-${turnNo}`])
  sessionStreamBuffer.appendTextDelta(SID, reply, `msg-${turnNo}`)
}

beforeAll(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  const server = await startServer({ port: 0, dev: true })
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const taskId = (await addTask({ title: 'Tomato beds', project: 'Garden' })).task.id
  await updateTaskRaw(taskId, { phase: 'IN_PROGRESS', session_id: SID }, { source: 'test' })
  await createSessionRecord(SID, taskId, 'Garden', '/repo/garden', { title: 'Tomato beds' })
  await updateSessionRecord(SID, { process_status: 'idle' })
  _clearThreadListHeldForTest()
}, 120_000)

afterAll(async () => {
  await stopServer()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('a reply that holds the agent\'s own thread list, at the turn end', () => {
  it('flag off: it is not held', async () => {
    await setConfig({ experimental: { threads_list_hidden: false } })
    turn(`${FIRST}\n\n${LIST}`)
    expect(await stop()).toEqual({})
    sessionStreamBuffer.markDone(SID)
  })

  it('flag on: held once with a hidden note, out of the live chat; the rewrite with the list again is never sent back', async () => {
    await setConfig({ experimental: { threads_list_hidden: true } })
    turn(`${FIRST}\n\n${LIST}`)
    const held = await stop()
    expect(held.decision).toBe('block')
    expect(held.reason!.startsWith(HIDDEN_FROM_CHAT_MARK)).toBe(true)
    expect(held.reason).toContain(SENT_BACK_FOR_THREAD_LIST)
    // The held reply left the live buffer: a browser subscribing now never gets it.
    expect(sessionStreamBuffer.lastReplyText(SID)).toBeUndefined()
    // The rewrite still holds the list: the hook's second stop, and one that does not say `again`, go through.
    sessionStreamBuffer.appendTextDelta(SID, `${REWRITE}\n\n${LIST}`, `msg-${turnNo}-b`)
    expect(await stop(true)).toEqual({})
    expect(await stop()).toEqual({})
    sessionStreamBuffer.markDone(SID)
  })

  it('the next turn\'s list is held again: once a turn', async () => {
    turn(`${FIRST}\n\n${LIST}`)
    expect((await stop()).reason).toContain(SENT_BACK_FOR_THREAD_LIST)
    sessionStreamBuffer.markDone(SID)
  })

  it('a reply with no list, or with one inside code, is not held', async () => {
    turn(FIRST)
    expect(await stop()).toEqual({})
    sessionStreamBuffer.markDone(SID)
    turn(`${FIRST}\n\n\`\`\`\n${LIST}\n\`\`\``)
    expect(await stop()).toEqual({})
    sessionStreamBuffer.markDone(SID)
  })

  it('one rule with the hide: a line today already hides, or prose naming a thread, is never sent back', async () => {
    turn(`${FIRST}\n<walnut-about thread="th-00000000bb01"/>`)
    expect(await stop()).toEqual({})
    sessionStreamBuffer.markDone(SID)
    turn(`${FIRST}\n\nGarden lights (th-00000000bb01): working on the wiring now, half done.`)
    expect(await stop()).toEqual({})
    sessionStreamBuffer.markDone(SID)
  })

  it('a list that is the whole answer (he asked for it) is not sent back: it shows without its ids', async () => {
    turn(`Here is where your threads stand:\n${LIST}`)
    expect(await stop()).toEqual({})
    sessionStreamBuffer.markDone(SID)
  })

  // The lead, 2026-12-15: lines of only an id and a state read as nothing once the hide drops them.
  it('a reply that is only lines of an id and a state goes back once to say in words what each is; held again, it goes through', async () => {
    const BARE = 'th-00000000bb01: done | known\nth-00000000bb02: working | unknown'
    turn(BARE)
    const held = await stop()
    expect(held.decision).toBe('block')
    expect(held.reason).toBe(THREAD_LIST_BARE_REASON)
    expect(sessionStreamBuffer.lastReplyText(SID)).toBeUndefined()
    sessionStreamBuffer.appendTextDelta(SID, BARE, `msg-${turnNo}-b`)
    expect(await stop()).toEqual({})
    sessionStreamBuffer.markDone(SID)
  })

  // Review listkept r2 H1 (the owner, 2026-12-15): words of the reply's own do not change it: a list whose every kept
  // line is only an id and a state reads as nothing under its lead-in, and goes back the same way.
  it('words of its own, then a list he asked for of only ids and states: it goes back once the same way', async () => {
    turn('I fixed the hose.\n\nHere is where they stand:\n- th-00000000bb01: waiting | known\n- th-00000000bb02: done | unknown')
    const held = await stop()
    expect(held.decision).toBe('block')
    expect(held.reason).toBe(THREAD_LIST_BARE_REASON)
    sessionStreamBuffer.markDone(SID)
  })

  it('the transcript with the note: the send-back adds no row, and the rewrite shows without its list', async () => {
    turn(`${FIRST}\n\n${LIST}`)
    const note = (await stop()).reason!
    sessionStreamBuffer.markDone(SID)
    const project = path.join(CLAUDE_HOME, 'projects', '-repo-garden')
    await fs.mkdir(project, { recursive: true })
    const at = (s: number) => `2026-12-14T10:00:0${s}.000Z`
    const lines = [
      { type: 'user', uuid: 'u1', parentUuid: null, timestamp: at(0), sessionId: SID, message: { role: 'user', content: 'TL_ASK are the beds dug?' } },
      { type: 'assistant', uuid: 'a1', parentUuid: 'u1', timestamp: at(1), sessionId: SID, message: { role: 'assistant', content: [{ type: 'text', text: `${FIRST}\n\n${LIST}` }] } },
      { type: 'user', isMeta: true, uuid: 'f1', parentUuid: 'a1', timestamp: at(2), sessionId: SID, message: { role: 'user', content: `Stop hook feedback:\n${note}` } },
      { type: 'assistant', uuid: 'a2', parentUuid: 'f1', timestamp: at(3), sessionId: SID, message: { role: 'assistant', content: [{ type: 'text', text: `${REWRITE}\n\n${LIST}` }] } },
    ]
    await fs.writeFile(path.join(project, `${SID}.jsonl`), lines.map((l) => JSON.stringify(l)).join('\n') + '\n')
    for (const [what, url] of [['web', `${base}/api/sessions/${SID}/history`], ['phone', `${base}/api/v1/sessions/${SID}/transcript?fresh=1`]] as const) {
      let text = ''
      await vi.waitFor(async () => {
        const r = await fetch(url)
        text = await r.text()
        expect(r.status, `${what}: ${text.slice(0, 300)}`).toBe(200)
        expect(text, what).toContain('TL_REWRITE')
      }, { timeout: 20_000, interval: 200 })
      const rows = (JSON.parse(text) as { messages: Array<{ role: string; text?: string }> }).messages
      expect(rows.map((r) => [r.role, (r.text ?? '').slice(0, 10)]), what).toEqual([['user', 'TL_ASK are'], ['assistant', 'TL_REWRITE']])
      expect(rows[1].text, what).toBe(REWRITE)
      // The first reply rides the row only in its developer fold (`hidden`, `sentBack`: ui.show_hidden_lines), never as words.
      expect(rows.some((r) => r.text?.includes('TL_FIRST') || r.text?.includes('th-00000000bb0')), what).toBe(false)
      expect(text, what).not.toContain(HIDDEN_FROM_CHAT_MARK)
    }
  })
})
