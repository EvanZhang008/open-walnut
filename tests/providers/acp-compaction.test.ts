/**
 * An ACP engine's own compaction is recorded, so what it dropped (the user's words first) rides the next
 * message (acp-compaction.ts, acp-session.ts noteCompaction). No hook of Walnut's runs in these engines.
 */
import fs from 'node:fs/promises'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-acp-compaction'))

import { WALNUT_HOME } from '../../src/constants.js'
import { _resetSessionTrackerForTesting, createSessionRecord, getSessionByClaudeId, updateSessionRecord } from '../../src/core/session-tracker.js'
import { AcpSession } from '../../src/providers/acp-session.js'
import { contextFell, isCompactionUpdate, PI_COMPACTED, saysCompacted } from '../../src/providers/acp-compaction.js'

beforeEach(async () => {
  _resetSessionTrackerForTesting()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  await fs.mkdir(WALNUT_HOME, { recursive: true })
})

async function open(engine: 'codex' | 'gemini' | 'pi', sid: string, before: Record<string, unknown> = {}) {
  await createSessionRecord(sid, 'task-c', 'Quick Start', '/tmp', { initialProcessStatus: 'running', messageCount: 0, engine, acpRuntimeId: `rt-${sid}` })
  if (Object.keys(before).length) await updateSessionRecord(sid, before as never)
  const session = new AcpSession({ taskId: 'task-c', project: 'Quick Start', cwd: '/tmp', mode: 'default', engine, providerSessionId: sid, runtimeId: `rt-${sid}`, consumedOffset: 0 })
  ;(session as unknown as { _active: boolean })._active = true
  const consume = (session as unknown as { consumeJournalLine(line: string, offset: number): void }).consumeJournalLine.bind(session)
  let at = 1_000
  const update = (u: Record<string, unknown>) => {
    at += 1_000
    consume(JSON.stringify({ kind: 'acp', ts: at, source: 'live', frame: { method: 'session/update', params: { sessionId: sid, update: u } } }), at)
  }
  const usage = (used: number) => update({ sessionUpdate: 'usage_update', used, size: 200_000 })
  const compact = async () => (await getSessionByClaudeId(sid))?.lastCompactUuid
  // What each report was taken for, decided as its line is read (the record's write comes after).
  const note = vi.spyOn(session as unknown as { noteCompaction(id: string): void }, 'noteCompaction')
  const noted = () => note.mock.calls.map(([id]) => id)
  return { update, usage, compact, noted }
}

describe('an ACP engine compacts', () => {
  it('a fall of the context in use is a compaction; growth, a small fall and a short conversation are not', () => {
    const at = (used: number) => ({ used, size: 200_000 })
    expect(contextFell(at(150_000), at(30_000))).toBe(true)
    expect(contextFell(at(150_000), at(140_000))).toBe(false)
    expect(contextFell(at(12_000), at(3_000))).toBe(false)
    expect(contextFell(null, at(3_000))).toBe(false)
    expect(contextFell(at(150_000), at(0))).toBe(false)
    // A small window compacts below 20,000; another window is another model's count.
    expect(contextFell({ used: 15_000, size: 16_000 }, { used: 2_000, size: 16_000 })).toBe(true)
    expect(contextFell(at(150_000), { used: 60_000, size: 1_000_000 })).toBe(false)
    expect(isCompactionUpdate({ status: 'completed', _meta: { contextCompaction: {} } })).toBe(true)
    expect(isCompactionUpdate({ status: 'in_progress', _meta: { contextCompaction: {} } })).toBe(false)
  })

  it('an engine that names none is seen by its context use', async () => {
    const s = await open('gemini', 'gem-c-1')
    s.usage(120_000)
    s.usage(150_000)
    s.usage(25_000)
    expect(s.noted()).toEqual([expect.stringMatching(/^fall-/)])
    await vi.waitFor(async () => { expect(await s.compact()).toMatch(/^acp-fall-/) }, { timeout: 5_000, interval: 50 })
  })

  it('Pi says it in a line of its adapter, which the installed adapter still sends', async () => {
    const adapter = await fs.readFile('node_modules/pi-acp/dist/index.js', 'utf8')
    for (const line of PI_COMPACTED) expect(adapter).toContain(line)
    expect(saysCompacted('gemini', 'Compaction completed.')).toBe(false)
    expect(saysCompacted('pi', 'Compaction completed.\nTokens before: 900')).toBe(true)
    expect(saysCompacted('pi', 'Compaction completed. Here is what I did next.')).toBe(false)
    const s = await open('pi', 'pi-c-1')
    s.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Reading the plan.' } })
    s.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Automatic compaction finished; context was summarized to continue the session.' } })
    await vi.waitFor(async () => { expect(await s.compact()).toMatch(/^acp-said-/) }, { timeout: 5_000, interval: 50 })
  })

  it('a server that took the session over compares its first report with what the record held', async () => {
    const s = await open('gemini', 'gem-c-2', { contextTokens: 150_000, modelMaxWindow: 200_000 })
    s.usage(25_000)
    await vi.waitFor(async () => { expect(await s.compact()).toMatch(/^acp-fall-/) }, { timeout: 5_000, interval: 50 })
  })

  it('Codex names its own, and the fall that follows is not a second one', async () => {
    const s = await open('codex', 'cdx-c-1')
    s.usage(150_000)
    s.update({ sessionUpdate: 'tool_call_update', toolCallId: 'cc-1', status: 'completed', _meta: { contextCompaction: {} } })
    s.usage(25_000)
    // Both reports are read by now: the fall was taken for no compaction of its own.
    expect(s.noted()).toEqual(['cc-1'])
    await vi.waitFor(async () => { expect(await s.compact()).toBe('acp-cc-1') }, { timeout: 5_000, interval: 50 })
  })
})
