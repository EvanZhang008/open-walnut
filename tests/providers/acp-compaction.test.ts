/**
 * An ACP engine's own compaction is recorded, so what it dropped (the user's words first) rides the next
 * message (acp-compaction.ts, acp-session.ts noteCompaction). No hook of Walnut's runs in these engines.
 */
import fs from 'node:fs/promises'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-acp-compaction'))

import { WALNUT_HOME } from '../../src/constants.js'
import { _resetSessionTrackerForTesting, createSessionRecord, getSessionByClaudeId } from '../../src/core/session-tracker.js'
import { AcpSession } from '../../src/providers/acp-session.js'
import { contextFell, isCompactionUpdate } from '../../src/providers/acp-compaction.js'

beforeEach(async () => {
  _resetSessionTrackerForTesting()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  await fs.mkdir(WALNUT_HOME, { recursive: true })
})

async function open(engine: 'codex' | 'gemini', sid: string) {
  await createSessionRecord(sid, 'task-c', 'Quick Start', '/tmp', { initialProcessStatus: 'running', messageCount: 0, engine, acpRuntimeId: `rt-${sid}` })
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
  return { update, usage, compact }
}

describe('an ACP engine compacts', () => {
  it('a fall of the context in use is a compaction; growth, a small fall and a short conversation are not', () => {
    const at = (used: number) => ({ used, size: 200_000 })
    expect(contextFell(at(150_000), at(30_000))).toBe(true)
    expect(contextFell(at(150_000), at(140_000))).toBe(false)
    expect(contextFell(at(12_000), at(3_000))).toBe(false)
    expect(contextFell(null, at(3_000))).toBe(false)
    expect(contextFell(at(150_000), at(0))).toBe(false)
    expect(isCompactionUpdate({ status: 'completed', _meta: { contextCompaction: {} } })).toBe(true)
    expect(isCompactionUpdate({ status: 'in_progress', _meta: { contextCompaction: {} } })).toBe(false)
  })

  it('an engine that names none is seen by its context use', async () => {
    const s = await open('gemini', 'gem-c-1')
    s.usage(120_000)
    s.usage(150_000)
    s.usage(25_000)
    await vi.waitFor(async () => { expect(await s.compact()).toMatch(/^acp-fall-/) }, { timeout: 5_000, interval: 50 })
  })

  it('Codex names its own, and the fall that follows is not a second one', async () => {
    const s = await open('codex', 'cdx-c-1')
    s.usage(150_000)
    s.update({ sessionUpdate: 'tool_call_update', toolCallId: 'cc-1', status: 'completed', _meta: { contextCompaction: {} } })
    s.usage(25_000)
    await vi.waitFor(async () => { expect(await s.compact()).toBe('acp-cc-1') }, { timeout: 5_000, interval: 50 })
    await new Promise((r) => setTimeout(r, 200))
    expect(await s.compact()).toBe('acp-cc-1')
  })
})
