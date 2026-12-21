/**
 * An ACP session's own turn-end write (AcpSession's terminal cursor commit, src/providers/acp-session.ts
 * commitTerminal) over a row a person stopped.
 *
 * A person's Stop of an ACP session (sessions/session-lifecycle.ts terminate) asks the worker to stop
 * and writes the row stopped, 'user'. The stopped turn's own end (turn-interrupted, or a turn-ended the
 * worker had already written) is read from the journal after it when the read lags: the commit wrote
 * 'idle' over the stop, a row live for a worker the person ended. A person's end keeps its status now;
 * the read position still moves.
 *
 * Real: the AcpSession object, its journal line reader, the tracker and its SQLite store. Stood in: the
 * worker (its journal lines are fed in by hand) and the terminate's own call chain (its stopped write
 * is made here as terminate makes it).
 */
import fs from 'node:fs/promises'
import { beforeEach, describe, expect, it } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'
import { vi } from 'vitest'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-acp-turn-end-person-stop'))

import { WALNUT_HOME } from '../../src/constants.js'
import { _resetSessionTrackerForTesting, createSessionRecord, getSessionByClaudeId, updateSessionRecordConditionally } from '../../src/core/session-tracker.js'
import { AcpSession } from '../../src/providers/acp-session.js'

beforeEach(async () => {
  _resetSessionTrackerForTesting()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  await fs.mkdir(WALNUT_HOME, { recursive: true })
})

let seq = 0
async function turnRuns() {
  const sessionId = `acp-person-stop-${++seq}`
  const runtimeId = `rt-person-stop-${seq}`
  const commandId = 'acp-prompt:qm-stop'
  await createSessionRecord(sessionId, '', 'Quick Start', '/tmp', {
    initialProcessStatus: 'running', messageCount: 0, engine: 'codex', acpRuntimeId: runtimeId,
  })
  const session = new AcpSession({
    taskId: '', project: 'Quick Start', cwd: '/tmp', mode: 'default',
    providerSessionId: sessionId, runtimeId, consumedOffset: 0,
  })
  const inner = session as unknown as { consumeJournalLine(line: string, offset: number): void; _cursorCommit: Promise<void> }
  const line = (v: number, rec: unknown) => inner.consumeJournalLine(JSON.stringify(rec), v)
  line(100, { kind: 'meta', ts: 1, event: { type: 'prompt-accepted', commandId, walnutMessageId: 'qm-stop', text: 'Prune the hedge.' } })
  line(200, { kind: 'meta', ts: 2, event: { type: 'turn-started', commandId } })
  await inner._cursorCommit
  const settled = async () => {
    // The commit chain settles in order; a commit queued by a line read meanwhile is waited for too.
    for (let i = 0; i < 3; i++) await inner._cursorCommit
    return getSessionByClaudeId(sessionId)
  }
  return { sessionId, commandId, line, settled }
}

/** The person's Stop as terminate writes it (sessions/session-lifecycle.ts). */
async function personStopped(sessionId: string): Promise<void> {
  const stopped = await updateSessionRecordConditionally(sessionId, {
    process_status: 'stopped', errorMessage: undefined, activity: undefined, pid: undefined,
    status_reason: 'user_terminated', status_changed_by: 'user',
  } as Record<string, unknown>, () => true, { judgeStub: true })
  expect(stopped).toMatchObject({ process_status: 'stopped', status_changed_by: 'user' })
}

describe('an ACP turn end over a row a person stopped', () => {
  it('the stopped turn\'s interruption, read after the Stop: the row stays stopped, and the read position moves', async () => {
    const t = await turnRuns()
    await personStopped(t.sessionId)
    t.line(300, { kind: 'meta', ts: 3, event: { type: 'turn-interrupted', reason: 'cancelled', commandId: t.commandId } })
    const row = await t.settled()
    expect(row).toMatchObject({ process_status: 'stopped', status_reason: 'user_terminated' })
    expect(row?.status_history?.[0]).toMatchObject({ process_status: 'stopped', changed_by: 'user' })
    expect(row?.consumedOffset).toBe(300)
  })

  it('a turn end the worker wrote before the Stop landed, read after it: the row stays stopped', async () => {
    const t = await turnRuns()
    await personStopped(t.sessionId)
    t.line(300, { kind: 'meta', ts: 3, event: { type: 'turn-ended', stopReason: 'end_turn', commandId: t.commandId } })
    expect(await t.settled()).toMatchObject({ process_status: 'stopped', status_reason: 'user_terminated' })
  })

  it('control: with no Stop, the turn end writes idle', async () => {
    const t = await turnRuns()
    t.line(300, { kind: 'meta', ts: 3, event: { type: 'turn-ended', stopReason: 'end_turn', commandId: t.commandId } })
    expect(await t.settled()).toMatchObject({ process_status: 'idle', status_reason: 'turn_completed', consumedOffset: 300 })
  })
})
