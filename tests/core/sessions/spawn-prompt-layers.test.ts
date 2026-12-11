/**
 * The spawn records where each layer of its start prompt begins and ends, beside the prompt it stores
 * (SessionRecord.appliedPromptLayers; prompt-layers.ts), tested against the REAL handleStart: the
 * record splits that exact prompt end to end, a caller's own prompt ahead of Walnut's included.
 *
 * SAFETY: `ClaudeCodeSession.prototype.send` is stubbed before any test body: no `claude` process
 * is ever spawned.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-spawn-prompt-layers'))
process.env.WALNUT_FLEET_PROMPT_REFRESH = '0'

import { WALNUT_HOME } from '../../../src/constants.js'
import { createSessionRecord, getSessionByClaudeId } from '../../../src/core/session-tracker.js'
import { addTask } from '../../../src/core/task-manager.js'
import { ClaudeCodeSession, sessionRunner } from '../../../src/providers/claude-code-session.js'
import { splitByRecord } from '../../../src/core/sessions/prompt-layers.js'

const runner = sessionRunner as unknown as { handleStart(data: Record<string, unknown>): Promise<void> }

beforeEach(async () => {
  vi.spyOn(ClaudeCodeSession.prototype, 'send').mockImplementation((() => undefined) as never)
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(WALNUT_HOME, { recursive: true })
  const [sessionDb, sessionTracker] = await Promise.all([
    import('../../../src/core/session-db.js'),
    import('../../../src/core/session-tracker.js'),
  ])
  sessionDb.closeDb()
  sessionTracker._resetSessionTrackerForTesting()
})

afterEach(async () => {
  vi.restoreAllMocks()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true, maxRetries: 3 }).catch(() => {})
})

async function start(sid: string, extra: Record<string, unknown> = {}) {
  const { task } = await addTask({ title: 'Sort the seed list', project: 'Garden' })
  await createSessionRecord(sid, task.id, 'Garden', WALNUT_HOME, { initialProcessStatus: 'idle', initialStatusReason: 'awaiting_spawn' })
  await runner.handleStart({ preassignedSessionId: sid, taskId: task.id, message: '', cwd: WALNUT_HOME, project: 'Garden', ...extra })
  await expect.poll(async () => !!(await getSessionByClaudeId(sid))?.appliedPromptLayers, { timeout: 10_000 }).toBe(true)
  return (await getSessionByClaudeId(sid))!
}

describe('the spawn records its start prompt\'s layers', () => {
  it('beside the prompt it stores, splitting it end to end', async () => {
    const record = await start('5a5a5a5a-2222-4222-8333-444455556601')
    const prompt = record.appliedAppendSystemPrompt!
    const layers = splitByRecord(prompt, record.appliedPromptLayers)!
    expect(layers).not.toBeNull()
    expect(layers.map((l) => l.id)).toContain('charter')
    expect(layers.reduce((n, l) => n + l.chars, 0)).toBe(prompt.length)
    // Which start stored it, and when: its first launch.
    expect(record.appliedPromptLayers).toMatchObject({ by: 'launch' })
    expect(Date.parse(record.appliedPromptLayers!.at!)).toBeGreaterThan(0)
    // Boundaries only: nothing of the text is stored twice.
    expect(JSON.stringify(record.appliedPromptLayers).length).toBeLessThan(1_000)
  })

  it('with a caller\'s own prompt as its first layer', async () => {
    const record = await start('5a5a5a5a-2222-4222-8333-444455556602', { appendSystemPrompt: 'A plugin\'s own prompt.' })
    const layers = splitByRecord(record.appliedAppendSystemPrompt!, record.appliedPromptLayers)!
    expect(layers[0]).toMatchObject({ id: 'caller' })
    expect(layers[0]!.text.startsWith('A plugin\'s own prompt.')).toBe(true)
  })
})
