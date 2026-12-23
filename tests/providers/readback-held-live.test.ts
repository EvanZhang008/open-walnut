/**
 * The session names the reply the readback check sent its turn on past.
 *
 * The check is a hook on the session's own host: it calls no server, so the first the Walnut server hears
 * of a hold is the line Claude Code writes after the held reply (a synthetic user line, "Stop hook
 * feedback:" and the reason). The session says `session:reply-held` then, naming the reply; the server logs
 * the hold, and the reply stays in every chat (tests/e2e/readback-held-live.test.ts).
 * The line shapes are those of a real `claude -p --output-format stream-json` run with a holding Stop hook
 * (CLI 2.1.322, a made-up one-word prompt).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants())

import { ClaudeCodeSession } from '../../src/providers/claude-code-session.js'
import { bus, EventNames } from '../../src/core/event-bus.js'
import { WALNUT_HOME, SESSION_STREAMS_DIR } from '../../src/constants.js'
import { HELD_NOTE, QUIET_NOTE } from '../../src/providers/readback-guard-hook.js'
import { replyLanguageStopReason } from '../../src/core/sessions/reply-language-stop.js'
import { HIDDEN_FROM_CHAT_MARK, READBACK_KEPT_SINCE, SENT_BACK_FOR_READBACK } from '../../src/lib/hidden-from-chat.js'
import { endKeptWork } from '../helpers/end-kept-work.js'

const SID = '94876682-adb2-4c98-88aa-6e42d497901b'
const MSG = 'msg_bdrk_heldreply0001'

function feed(session: ClaudeCodeSession, line: Record<string, unknown>): void {
  (session as unknown as { handleStreamLine(line: string): void }).handleStreamLine(JSON.stringify(line))
}

/** One reply as the CLI streams it: its deltas, then the whole message. */
function reply(session: ClaudeCodeSession, id: string, text: string): void {
  const base = { session_id: SID, parent_tool_use_id: null, api_message_id: id }
  feed(session, { type: 'stream_event', event: { type: 'message_start', message: { id, type: 'message', role: 'assistant', content: [] } }, ...base, uuid: `${id}-a` })
  feed(session, { type: 'stream_event', event: { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }, ...base, uuid: `${id}-b` })
  feed(session, { type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } }, ...base, uuid: `${id}-c` })
  feed(session, { type: 'assistant', message: { id, type: 'message', role: 'assistant', content: [{ type: 'text', text }] }, session_id: SID, parent_tool_use_id: null, uuid: `${id}-d` })
  feed(session, { type: 'stream_event', event: { type: 'message_stop' }, ...base, uuid: `${id}-e` })
}

/** The line Claude Code writes when a Stop hook holds the reply before it. */
const feedback = (reason: string, synthetic = true): Record<string, unknown> => ({
  type: 'user', message: { role: 'user', content: [{ type: 'text', text: `Stop hook feedback:\n${reason}` }] },
  parent_tool_use_id: null, session_id: SID, uuid: '02771e45-4bad-4a83-b4f0-12dcef193030', timestamp: '2026-12-14T16:11:48.744Z', ...(synthetic ? { isSynthetic: true } : {}),
})

function start(task: string): { session: ClaudeCodeSession; held: Array<Record<string, unknown>> } {
  const session = new ClaudeCodeSession(task, 'proj')
  feed(session, { type: 'system', subtype: 'init', session_id: SID, cwd: '/tmp', model: 'mock-model', tools: [], mcp_servers: [], permissionMode: 'default' })
  const held: Array<Record<string, unknown>> = []
  bus.subscribe('main-ai', (event) => { if (event.name === EventNames.SESSION_REPLY_HELD) held.push(event.data as Record<string, unknown>) })
  return { session, held }
}

beforeEach(async () => {
  await endKeptWork()
  bus.clear()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(SESSION_STREAMS_DIR, { recursive: true })
})

afterEach(async () => {
  vi.useRealTimers()
  await endKeptWork()
  bus.clear()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }).catch(() => {})
})

describe('a session says which reply the readback check held', () => {
  it('the check\'s note after a reply names that reply, once', () => {
    const { session, held } = start('task-held-1')
    reply(session, 'msg_bdrk_step0001', 'Looking at the gate first.')
    reply(session, MSG, 'The gate fails because the hinge is rusted.')
    expect(held).toEqual([])
    feed(session, feedback(`${HELD_NOTE}Walnut readback: your reply gives a cause ("because the hinge is rusted"), and nothing was read at the source.`))
    // `heldFor`: what the hold was for, the note's words before any word of the reply (the server's log names it).
    expect(held).toEqual([{ sessionId: SID, msgId: MSG, heldFor: 'your reply gives a cause' }])
  })

  // Review 2026-12-14: another check that took the reply out first (dropSentBack) left the reply before it as
  // the turn's last, and the note then named that one.
  it('names the turn\'s newest reply although another check sent it back first; with no reply this turn, none', () => {
    const { session, held } = start('task-held-3')
    feed(session, feedback(`${HELD_NOTE}Walnut readback: your reply gives a cause.`))
    expect(held).toEqual([])
    reply(session, 'msg_bdrk_step0001', 'The fence posts are in.')
    reply(session, MSG, 'The gate fails because the hinge is rusted.')
    session.dropSentBack([MSG])
    feed(session, feedback(`${HELD_NOTE}Walnut readback: your reply gives a cause.`))
    expect(held).toEqual([{ sessionId: SID, msgId: MSG, heldFor: 'your reply gives a cause' }])
  })

  // 2026-12-15: the hold of an update nobody asked for opens with the shorter note, and is said the same way.
  it('the hold of one more update before the looking is done names its reply too', () => {
    const { session, held } = start('task-held-4')
    reply(session, MSG, 'I am waiting for a helper to verify the hinge.')
    feed(session, feedback(`${QUIET_NOTE}Walnut readback: one more update before the looking is done ("waiting for a helper to verify the hinge"), after 1 in a row in turns the person did not start.`))
    expect(held).toEqual([{ sessionId: SID, msgId: MSG, heldFor: 'one more update before the looking is done' }])
  })

  // Review 2026-12-23: whoever keeps the turn's answer (the phone's chat, a request's notice) read the result alone.
  it('the turn\'s result carries the reply it was sent on past; the turns after it carry none', async () => {
    const { session } = start('task-held-6')
    const results: Array<Record<string, unknown>> = []
    bus.subscribe('session-runner', (event) => { if (event.name === EventNames.SESSION_RESULT) results.push(event.data as Record<string, unknown>) })
    let cost = 0
    const end = (text: string) => feed(session, { type: 'result', subtype: 'success', is_error: false, result: text, session_id: SID, duration_ms: 1, total_cost_usd: (cost += 0.01) })
    reply(session, MSG, 'The gate fails because the hinge is rusted.')
    feed(session, feedback(`${HELD_NOTE}Walnut readback: your reply gives a cause.`))
    reply(session, 'msg_bdrk_added0001', 'Read the log: that holds.')
    end('Read the log: that holds.')
    feed(session, { type: 'system', subtype: 'init', session_id: SID, cwd: '/tmp', model: 'mock-model', tools: [], mcp_servers: [], permissionMode: 'default' })
    reply(session, 'msg_bdrk_next00001', 'The latch is new.')
    end('The latch is new.')
    // His next message as it is really sent: the write opens the turn, and no init or running edge clears anything.
    ;(session as unknown as { _transport: unknown })._transport = {
      isRemote: true, hasPipe: true, processName: 'claude', pid: null, outputFile: null, host: null, fileSize: 0,
      imageCache: new Map(), lastEventAt: 0, tailOffset: 0, detach() {}, stopTail() {}, kill() {}, renameForSession() {}, processInbound: (t: string) => t,
      writeMessage: async (_m: string, o?: { onDispatch?: () => void }) => { o?.onDispatch?.(); return true },
    }
    reply(session, 'msg_bdrk_hold20001', 'The post leans because the soil is wet.')
    feed(session, feedback(`${HELD_NOTE}Walnut readback: your reply gives a cause.`))
    // That turn was cut off with no result; the one he opens now carries nothing of it.
    ;(session as unknown as { _processStatus: string })._processStatus = 'idle'
    expect(await session.writeMessage('and the post?', { stopFence: null })).toBe(true)
    reply(session, 'msg_bdrk_next00002', 'The post is straight.')
    end('The post is straight.')
    expect(results.map((r) => [r.result, r.answerBefore])).toEqual([
      ['Read the log: that holds.', ['The gate fails because the hinge is rusted.']],
      ['The latch is new.', undefined], ['The post is straight.', undefined]])
  })

  // A session started before 2026-12-23 still asks for the whole reply: its thread cards take that one alone.
  it('says when the note asked for the whole reply again', () => {
    // From READBACK_KEPT_SINCE on such a reply stays; an older one is taken out as it was then.
    vi.useFakeTimers({ toFake: ['Date'], now: READBACK_KEPT_SINCE + 1000 })
    const { session, held } = start('task-held-5')
    reply(session, MSG, 'The gate fails because the hinge is rusted.')
    feed(session, feedback(`${HIDDEN_FROM_CHAT_MARK} The reply you just wrote ${SENT_BACK_FOR_READBACK}, so the user does not see it. Walnut readback: your reply gives a cause.`))
    expect(held).toEqual([{ sessionId: SID, msgId: MSG, heldFor: 'your reply gives a cause', wholeAgain: true }])
  })

  it('another Stop hook\'s note names the reply it sent on, with no reason of the check; a rewrite taken back and a message with the same words say nothing', () => {
    const { session, held } = start('task-held-2')
    reply(session, MSG, 'The gate fails because the hinge is rusted.')
    // The reply-language rewrite is taken out where its check runs (the server's Stop route).
    feed(session, feedback(replyLanguageStopReason('Talk to the user in Chinese.')))
    // The same words in a message someone sent (no synthetic flag) are a message.
    feed(session, feedback(`${HELD_NOTE}Walnut readback: your reply gives a cause.`, false))
    expect(held).toEqual([])
    feed(session, feedback('Walnut: before this turn ends, you hold a request that waits for your reply.'))
    expect(held).toEqual([{ sessionId: SID, msgId: MSG }])
  })
})
