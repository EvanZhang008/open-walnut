/**
 * The turn-end reply-language rewrite on a real server, only the CLI faked
 * (src/core/sessions/reply-language-stop.ts): the Stop hook's call `open_items {"hook":"stop",
 * "reply_lang":"<han>:<latin>"}` (tests/core/sessions/reply-language-stop.test.ts runs the hook's own
 * shell) is held once with a note no chat draws, and the session's history as every chat reads it
 * (GET /api/sessions/:id/history: web and Mac app; GET /api/v1 transcript: the phone) holds no trace.
 *
 *   - the gate off, or no Reply language set: nothing is held;
 *   - a reply mostly in Chinese, or too few words: nothing is held;
 *   - a reply of words enough with little or no Chinese: held, the note opens with the mark;
 *   - the transcript with that note in it reads in no chat.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-reply-language-stop'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { CLAUDE_HOME, WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { addTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { createSessionRecord, updateSessionRecord } from '../../src/core/session-tracker.js'
import { executeOp } from '../../src/ops/executor.js'
import { LOCAL_ORIGIN } from '../../src/lib/caller-origin.js'
import { HIDDEN_FROM_CHAT_MARK } from '../../src/lib/hidden-from-chat.js'
import '../../src/ops/index.js'

const SID = '66666666-5555-6666-7777-000000000001'
let base = ''
let taskId = ''

async function setConfig(body: Record<string, unknown>): Promise<void> {
  const put = await fetch(`${base}/api/config`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  expect(put.status).toBe(200)
}

/** The Stop hook's call with these counts (none: an older hook's call). */
async function stop(counts?: string, again = false): Promise<{ decision?: string; reason?: string }> {
  const args = { hook: 'stop', ...(counts === undefined ? {} : { reply_lang: counts }), ...(again ? { again: true } : {}) }
  const r = await executeOp('open_items', args, { apiBase: `${base}/api/v1`, callerSid: SID, origin: LOCAL_ORIGIN })
  expect(r.ok, JSON.stringify(r)).toBe(true)
  return (r as { result: { decision?: string; reason?: string } }).result
}

const TRIGGER_TURN = '<walnut-message kind="trigger" from="Trigger: fence build live" note="fired 2026-12-01T15:52:00.420Z, 1 new item">The build is live.</walnut-message>'
const ENGLISH_REPLY = 'The fence is up on all four sides and the gate closes properly now, so the deer stay out of the orchard this winter.'
// Test data in his language, as escapes: "Orchard fence: replace the gate latch and check every post again".
const ZH_TITLE = '\u679c\u56ed\u56f4\u680f\uff1a\u6362\u6389\u95e8\u95e9\u5e76\u91cd\u65b0\u68c0\u67e5\u6bcf\u4e00\u6839\u67f1\u5b50'

/** A transcript of one turn: who started it, and the reply it ended on. */
async function writeTurn(start: string, reply: string): Promise<void> {
  const project = path.join(CLAUDE_HOME, 'projects', '-repo-garden')
  await fs.mkdir(project, { recursive: true })
  await fs.writeFile(path.join(project, `${SID}.jsonl`), [
    { type: 'user', uuid: 'w1', parentUuid: null, timestamp: new Date().toISOString(), sessionId: SID, message: { role: 'user', content: start } },
    { type: 'assistant', uuid: 'w2', parentUuid: 'w1', timestamp: new Date().toISOString(), sessionId: SID, message: { role: 'assistant', content: [{ type: 'text', text: reply }] } },
  ].map((l) => JSON.stringify(l)).join('\n') + '\n')
}

beforeAll(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  const server = await startServer({ port: 0, dev: true })
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  taskId = (await addTask({ title: 'Orchard fence', project: 'Garden' })).task.id
  await updateTaskRaw(taskId, { phase: 'IN_PROGRESS', session_id: SID }, { source: 'test' })
  await createSessionRecord(SID, taskId, 'Garden', '/repo/garden', { title: 'Orchard fence' })
  await updateSessionRecord(SID, { process_status: 'idle' })
}, 30_000)

afterAll(async () => {
  await stopServer()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('a reply mostly in another language than his, at the turn end', () => {
  it('nothing is held while the gate is off or no language is set', async () => {
    await setConfig({ session: { reply_language: 'Talk to the user in Chinese.' }, experimental: { reply_language_gate: false } })
    expect(await stop('0:200')).toEqual({})
    await setConfig({ session: { reply_language: null }, experimental: { reply_language_gate: true } })
    expect(await stop('0:200')).toEqual({})
  })

  it('a reply mostly in Chinese, or a short one, ends its turn', async () => {
    await setConfig({ session: { reply_language: 'Talk to the user in Chinese.' }, experimental: { reply_language_gate: true } })
    expect(await stop('40:60')).toEqual({})
    expect(await stop('0:7')).toEqual({})
  })

  it('a reply of words enough with little or no Chinese goes back, with a note that opens with the mark', async () => {
    // 2026-12-01: 13 Chinese characters (a task title) beside 276 English words.
    expect((await stop('13:276')).decision).toBe('block')
    const held = await stop('0:120')
    expect(held.decision).toBe('block')
    expect(held.reason!.startsWith(HIDDEN_FROM_CHAT_MARK)).toBe(true)
    expect(held.reason).toContain('"Talk to the user in Chinese."')
  })

  it('the transcript with the note in it reads in no chat, web and phone alike', async () => {
    const reason = (await stop('0:120')).reason!
    const project = path.join(CLAUDE_HOME, 'projects', '-repo-garden')
    await fs.mkdir(project, { recursive: true })
    const lines = [
      { type: 'user', uuid: 'u1', parentUuid: null, timestamp: '2026-11-30T10:00:00.000Z', sessionId: SID, message: { role: 'user', content: 'How tall is the fence?' } },
      { type: 'assistant', uuid: 'a1', parentUuid: 'u1', timestamp: '2026-11-30T10:00:01.000Z', sessionId: SID, message: { role: 'assistant', content: [{ type: 'text', text: 'Two metres, as measured.' }] } },
      { type: 'user', isMeta: true, uuid: 'f1', parentUuid: 'a1', timestamp: '2026-11-30T10:00:02.000Z', sessionId: SID, message: { role: 'user', content: `Stop hook feedback:\n${reason}` } },
      { type: 'assistant', uuid: 'a2', parentUuid: 'f1', timestamp: '2026-11-30T10:00:03.000Z', sessionId: SID, message: { role: 'assistant', content: [{ type: 'text', text: 'Rewritten.' }] } },
    ]
    await fs.writeFile(path.join(project, `${SID}.jsonl`), lines.map((l) => JSON.stringify(l)).join('\n') + '\n')
    for (const [what, url] of [['web', `${base}/api/sessions/${SID}/history`], ['phone', `${base}/api/v1/sessions/${SID}/transcript`]] as const) {
      // The server reads the new transcript when it next looks: wait for the reply that follows the note.
      let text = ''
      await vi.waitFor(async () => {
        const r = await fetch(url)
        text = await r.text()
        expect(r.status, `${what}: ${text.slice(0, 300)}`).toBe(200)
        expect(text, what).toContain('Rewritten.')
      }, { timeout: 10_000, interval: 200 })
      // The reply the note sent back is no reply: only a developer's fold under the rewrite holds it.
      const rows = (JSON.parse(text) as { messages: Array<{ text?: string; hidden?: string; rewroteSentBack?: true; sentBack?: string }> }).messages
      expect(rows.some((r) => r.text?.includes('Two metres, as measured.')), what).toBe(false)
      const rewrite = rows.find((r) => r.text === 'Rewritten.')!
      expect(rewrite.sentBack ?? rewrite.rewroteSentBack, what).toBeTruthy()
      expect(text, what).not.toContain(HIDDEN_FROM_CHAT_MARK)
      expect(text, what).not.toContain('Stop hook feedback')
    }
  })

  // 2026-12-01: a trigger started the turn; the session, held, wrote the same English reply again and
  // the hook asked nothing more. Who started a turn is no input of the check; the rewrite is judged too.
  it('a turn a trigger started: held, its rewrite still English is held once more, never a third time', async () => {
    // The turn as the transcript has it (a trigger's line, then the English reply), read by the server.
    await writeTurn(TRIGGER_TURN, ENGLISH_REPLY)
    let first: { decision?: string; reason?: string } = {}
    await vi.waitFor(async () => { first = await stop(); expect(first.decision).toBe('block') }, { timeout: 10_000, interval: 300 })
    expect(first.reason).not.toContain('still not')
    const second = await stop('0:120', true)
    expect(second.decision).toBe('block')
    expect(second.reason!.startsWith(HIDDEN_FROM_CHAT_MARK)).toBe(true)
    expect(second.reason).toContain('still not in the language')
    expect(await stop('0:120', true)).toEqual({})
    // Another hook may hold the turn on: this check stays quiet till the next turn.
    expect(await stop('0:120', true)).toEqual({})
    expect(await stop('0:120', true)).toEqual({})
    // The next turn starts over.
    expect((await stop('0:120')).decision).toBe('block')
    expect(await stop('60:20', true)).toEqual({})
  })

  it('a stop that follows another check\'s hold judges the reply; a stop that follows a hold asks no other check', async () => {
    expect(await stop('60:20')).toEqual({})
    const held = await stop('0:120', true)
    expect(held.decision).toBe('block')
    expect(held.reason).not.toContain('still not')
    expect(await stop('60:20', true)).toEqual({})
  })

  // 2026-12-01: a CLI whose hook still counted tags sent 38 Chinese characters (a task title in a tag)
  // beside 136 English words, and the reply passed.
  it('a hook count that only just passes is read again from the transcript, by today\'s rules', async () => {
    await writeTurn(TRIGGER_TURN, `<task-ref id="t1" label="${ZH_TITLE}"/> ${ENGLISH_REPLY}`)
    await vi.waitFor(async () => { expect((await stop('20:40')).decision).toBe('block') }, { timeout: 10_000, interval: 300 })
    // A reply that is his language with English terms stays.
    await writeTurn(TRIGGER_TURN, `${ZH_TITLE}${ZH_TITLE} with some English terms like rebase and land and review here`)
    await vi.waitFor(async () => { expect(await stop('20:40')).toEqual({}) }, { timeout: 10_000, interval: 300 })
  })

  // 2026-12-01: a CLI started before the hook counted calls with none; the server reads the turn's reply.
  it('an older hook\'s call without counts: the reply the turn ended on is read from the transcript', async () => {
    const project = path.join(CLAUDE_HOME, 'projects', '-repo-garden')
    await fs.mkdir(project, { recursive: true })
    const write = (final: { role: string; text: string; tool?: boolean }) => fs.writeFile(path.join(project, `${SID}.jsonl`), [
      { type: 'user', uuid: 'v1', parentUuid: null, timestamp: '2026-12-01T10:00:00.000Z', sessionId: SID, message: { role: 'user', content: 'How is the orchard?' } },
      { type: 'assistant', uuid: 'v2', parentUuid: 'v1', timestamp: '2026-12-01T10:00:01.000Z', sessionId: SID,
        message: { role: 'assistant', content: final.tool ? [{ type: 'tool_use', id: 'tu1', name: 'Bash', input: { command: 'ls' } }] : [{ type: 'text', text: final.text }] } },
    ].map((l) => JSON.stringify(l)).join('\n') + '\n')
    await write({ role: 'assistant', text: 'The fence is up on all four sides and the gate closes properly now, so the deer stay out of the orchard.' })
    await vi.waitFor(async () => { expect((await stop()).decision).toBe('block') }, { timeout: 10_000, interval: 300 })
    // A turn that ended on a tool step has no reply to judge.
    await write({ role: 'assistant', text: '', tool: true })
    await vi.waitFor(async () => { expect(await stop()).toEqual({}) }, { timeout: 10_000, interval: 300 })
  })
})
