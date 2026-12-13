/**
 * A Walnut subagent that is closing never keeps its caller's process alive (registry.ts
 * hasRunningLightSubagents, read by the idle exit as work that outlives the caller's turn).
 *
 * A message sent while a turn ran waits in `pending`; a run stopped or failed then closes, and a
 * closing run never runs what waits (runNext returns). Those messages stayed counted until the close
 * settled, so the caller was held for as long as the close took, and for good when it never returned
 * (2026-12-13: a session kept 85 minutes past its idle exit by in-memory state; this was one way).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import os from 'node:os'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('light-subagent-closing'))
// The panel update and the end notice reach the caller's runner and send queue: neither is under test.
vi.mock('../../../src/providers/claude-code-session.js', () => ({ sessionRunner: { findByClaudeId: () => null } }))
vi.mock('../../../src/core/sessions/session-send-core.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  deliverToSession: async () => ({ delivery: 'queued' }),
}))

import { WALNUT_HOME } from '../../../src/constants.js'
import { createSessionRecord, updateSessionRecord } from '../../../src/core/session-tracker.js'
import {
  _resetLightSubagentsForTest, _setLightRunnerForTest, _setTellGraceMsForTest, _skipEngineCheckForTest,
  hasRunningLightSubagents, isLightSubagentLive, sendLightSubagent, startLightSubagent, stopLightSubagent,
} from '../../../src/core/subagents/registry.js'

const SID = '5ab0a6e1-9999-4bbb-8ccc-dddddddddd09'
const until = async (ok: () => boolean) => { for (let i = 0; i < 200 && !ok(); i++) await new Promise((r) => setTimeout(r, 10)) }

beforeEach(async () => {
  await fsp.mkdir(WALNUT_HOME, { recursive: true })
  _skipEngineCheckForTest(true)
  _setTellGraceMsForTest(10 * 60_000)
  await createSessionRecord(SID, '', 'proj', os.tmpdir())
  await updateSessionRecord(SID, { process_status: 'idle' } as never)
})

afterEach(() => {
  _resetLightSubagentsForTest()
  _setLightRunnerForTest(null)
  _setTellGraceMsForTest(null)
  _skipEngineCheckForTest(false)
})

describe('a closing subagent holds nothing of its caller', () => {
  it('stopped with a message waiting and a close that never returns: its caller is free at once', async () => {
    let started = 0
    // An engine whose turn never ends, not even when told to stop: the run's close waits on it forever.
    _setLightRunnerForTest(() => { started++; return new Promise(() => {}) })
    const run = await startLightSubagent(SID, { prompt: 'A long job.', background: true })
    await until(() => started > 0)
    sendLightSubagent(SID, run.id, { message: 'And then this.' })
    expect(hasRunningLightSubagents(SID)).toBe(true)

    stopLightSubagent(SID, run.id, 'the test')

    // Still closing (its close never settles), and the waiting message will never run.
    expect(isLightSubagentLive(run.id)).toBe(true)
    expect(run.status).toBe('stopped')
    expect(hasRunningLightSubagents(SID)).toBe(false)
  })
})
