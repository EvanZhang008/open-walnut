/**
 * An ACP session's own turn-end write (AcpSession's terminal cursor commit, src/providers/acp-session.ts
 * commitTerminal) over a row a person stopped.
 *
 * A person's Stop of an ACP session (sessions/session-lifecycle.ts terminate) asks the worker to stop
 * and writes the row stopped, 'user'. The stopped turn's own end (turn-interrupted, or a turn-ended the
 * worker had already written) is read from the journal after it when the read lags: the commit wrote
 * 'idle' over the stop, a row live for a worker the person ended. A person's end keeps its status now;
 * the read position still moves. The stopped turn's own prompt acceptance read after the Stop keeps
 * it too: the tracker's acceptAcpPrompt judges the row in its own section and writes no running over
 * a person's end the prompt was not sent over.
 *
 * New work after the Stop is not held back: a message this object sends after a person's Stop is new
 * work over that Stop (the Stop it was sent over is remembered at the send), so its turn's end is
 * written in every order its lines are read in. A later Stop of the person during that turn holds again.
 *
 * Not covered here, and not held today (the next change):
 * - a message sent after a person's Stop, then a server restart before its accept is read: the object
 *   the restart attaches (claude-code-session.ts, new AcpSession on attach) has no record of that send,
 *   so an accept and end read in one batch (the accept then writes no status) leave the row stopped;
 * - Stop pressed again on a row already stopped (the new message's accept not yet read): terminate's
 *   write of an unchanged status adds no status_history move (session-tracker.ts applyUpdateToSession).
 *   Its conditional write leaves the row on the first Stop, so the message sent over it has its end
 *   written idle; its branch for a live object also stamps a newer last_status_change, after which the
 *   row reads as no person's end at all. A Stop of a running or idle row is a person's end on both
 *   branches (the last cases here, through the real terminate). This is the only gap of a second Stop.
 *
 * Real: the AcpSession object, its journal line reader, its send (sendAccepted) and its commit chain,
 * the tracker and its SQLite store. Stood in: the worker (its journal lines are fed in by hand) and its
 * link (establish, ensureConn and ask answer at once; ask's acpSend can feed the turn's lines before it
 * answers, as a journal read can beat the RPC answer), and, except in the last cases, the terminate's
 * own call chain (its stopped write is made here as terminate makes it). The last cases call the real
 * terminateSession with the object in the runner's ACP map.
 */
import fs from 'node:fs/promises'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-acp-turn-end-person-stop'))

import { WALNUT_HOME } from '../../src/constants.js'
import { _resetSessionTrackerForTesting, createSessionRecord, getSessionByClaudeId, updateSessionRecordConditionally } from '../../src/core/session-tracker.js'
import { bus, EventNames } from '../../src/core/event-bus.js'
import { AcpSession } from '../../src/providers/acp-session.js'
import { sessionRunner } from '../../src/providers/claude-code-session.js'
import { terminateSession } from '../../src/core/sessions/session-lifecycle.js'
import { endedByPerson } from '../../src/core/sessions/ended-since.js'

beforeEach(async () => {
  _resetSessionTrackerForTesting()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  await fs.mkdir(WALNUT_HOME, { recursive: true })
})
afterEach(() => { bus.unsubscribe('acp-person-stop-test') })

type Line = (v: number, rec: unknown) => void
interface Inner {
  consumeJournalLine(line: string, offset: number): void
  _cursorCommit: Promise<void>
  establish(): Promise<string>
  ensureConn(): Promise<unknown>
  ask(conn: unknown, cmd: string, params: Record<string, unknown>): Promise<Record<string, unknown>>
  sessionContextPrefix(): Promise<string>
}

let seq = 0
async function session() {
  const sessionId = `acp-person-stop-${++seq}`
  const runtimeId = `rt-person-stop-${seq}`
  await createSessionRecord(sessionId, '', 'Quick Start', '/tmp', {
    initialProcessStatus: 'running', messageCount: 0, engine: 'codex', acpRuntimeId: runtimeId,
  })
  const acp = new AcpSession({
    taskId: '', project: 'Quick Start', cwd: '/tmp', mode: 'default',
    providerSessionId: sessionId, runtimeId, consumedOffset: 0,
  })
  const inner = acp as unknown as Inner
  const line: Line = (v, rec) => inner.consumeJournalLine(JSON.stringify(rec), v)
  const settled = async () => {
    // The commit chain settles in order; a commit queued by a line read meanwhile is waited for too.
    for (let i = 0; i < 4; i++) await inner._cursorCommit
    return getSessionByClaudeId(sessionId)
  }
  /** The worker's link, stood in: acpSend answers ok, after `beforeAnswer` (the journal read that beat it). */
  const link = (beforeAnswer?: (commandId: string) => void) => {
    inner.establish = async () => sessionId
    inner.ensureConn = async () => ({})
    inner.sessionContextPrefix = async () => ''
    inner.ask = async (_conn, cmd, params) => {
      if (cmd === 'acpSend') beforeAnswer?.(String(params.commandId))
      return { ok: true }
    }
  }
  return { acp, sessionId, line, settled, link }
}

/** The worker's lines of one turn. */
const accepted = (line: Line, v: number, commandId: string) =>
  line(v, { kind: 'meta', ts: v, event: { type: 'prompt-accepted', commandId, walnutMessageId: commandId.replace('acp-prompt:', ''), text: 'Prune the hedge.' } })
const started = (line: Line, v: number, commandId: string) => line(v, { kind: 'meta', ts: v, event: { type: 'turn-started', commandId } })
const ended = (line: Line, v: number, commandId: string) => line(v, { kind: 'meta', ts: v, event: { type: 'turn-ended', stopReason: 'end_turn', commandId } })
const failed = (line: Line, v: number, commandId: string, message: string) => {
  line(v, { kind: 'meta', ts: v, event: { type: 'error', errorKind: 'connection', message, commandId } })
  line(v + 1, { kind: 'meta', ts: v + 1, event: { type: 'turn-interrupted', reason: 'worker-crash', commandId } })
}

/** A turn the worker runs, its accept and start read (the turn the person then stops). */
async function turnRuns() {
  const s = await session()
  const commandId = 'acp-prompt:qm-stop'
  accepted(s.line, 100, commandId)
  started(s.line, 200, commandId)
  await s.settled()
  return { ...s, commandId }
}

/** The person's Stop as terminate writes it (sessions/session-lifecycle.ts). */
async function personStopped(sessionId: string): Promise<void> {
  // A Stop after the previous write's millisecond, as a person's click is.
  await new Promise((r) => setTimeout(r, 2))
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
    ended(t.line, 300, t.commandId)
    expect(await t.settled()).toMatchObject({ process_status: 'stopped', status_reason: 'user_terminated', consumedOffset: 300 })
  })

  it('control: with no Stop, the turn end writes idle', async () => {
    const t = await turnRuns()
    ended(t.line, 300, t.commandId)
    expect(await t.settled()).toMatchObject({ process_status: 'idle', status_reason: 'turn_completed', consumedOffset: 300 })
  })
})

describe('the stopped turn\'s own acceptance, read after the Stop', () => {
  it('a turn the worker had taken: its accept and start read after the Stop keep it, and so does its end', async () => {
    const s = await session()
    const commandId = 'acp-prompt:qm-taken-before-stop'
    await personStopped(s.sessionId)
    accepted(s.line, 100, commandId)
    started(s.line, 200, commandId)
    expect(await s.settled()).toMatchObject({ process_status: 'stopped', status_reason: 'user_terminated', lastAcceptedAcpCommandId: commandId })
    s.line(300, { kind: 'meta', ts: 3, event: { type: 'turn-interrupted', reason: 'cancelled', commandId } })
    expect(await s.settled()).toMatchObject({ process_status: 'stopped', status_reason: 'user_terminated', consumedOffset: 300 })
  })

  it('a turn this object sent before the Stop: the same', async () => {
    const s = await session()
    s.link()
    await s.acp.sendAccepted('Prune the hedge.', 'qm-sent-before-stop')
    const commandId = 'acp-prompt:qm-sent-before-stop'
    await personStopped(s.sessionId)
    accepted(s.line, 100, commandId)
    started(s.line, 200, commandId)
    expect((await s.settled())?.process_status).toBe('stopped')
    ended(s.line, 300, commandId)
    expect(await s.settled()).toMatchObject({ process_status: 'stopped', status_reason: 'user_terminated', consumedOffset: 300 })
  })
})

describe('a new ACP message after a person\'s Stop', () => {
  it('its accept and its end read in one batch, before the send\'s answer: the turn ends idle, and its status event says so', async () => {
    const t = await turnRuns()
    ended(t.line, 300, t.commandId)
    await t.settled()
    await personStopped(t.sessionId)
    const events: Array<{ process_status?: string }> = []
    bus.subscribe('acp-person-stop-test', (e) => {
      const d = e.data as { sessionId?: string; process_status?: string }
      if (e.name === EventNames.SESSION_STATUS_CHANGED && d.sessionId === t.sessionId) events.push(d)
    }, { global: true, interest: ['session:status-changed'] })
    t.link((commandId) => { accepted(t.line, 400, commandId); started(t.line, 500, commandId); ended(t.line, 600, commandId) })
    await t.acp.sendAccepted('One more row of the hedge.', 'qm-after-stop')
    const row = await t.settled()
    expect(row).toMatchObject({ process_status: 'idle', status_reason: 'turn_completed', consumedOffset: 600 })
    // The status event sent after the turn's end commit carries the row's status, not the Stop's.
    expect(events.at(-1)?.process_status).toBe('idle')
  })

  it('the same for a failed turn: error, with its words', async () => {
    const t = await turnRuns()
    ended(t.line, 300, t.commandId)
    await t.settled()
    await personStopped(t.sessionId)
    const words = 'Codex could not reach its model (network error).'
    t.link((commandId) => { accepted(t.line, 400, commandId); started(t.line, 500, commandId); failed(t.line, 600, commandId, words) })
    await t.acp.sendAccepted('One more row of the hedge.', 'qm-after-stop-fails')
    const row = await t.settled()
    expect(row).toMatchObject({ process_status: 'error', status_reason: 'api_error', errorMessage: words })
  })

  it('its accept read first (the send answered), then the turn runs and ends: idle', async () => {
    const t = await turnRuns()
    ended(t.line, 300, t.commandId)
    await t.settled()
    await personStopped(t.sessionId)
    t.link()
    await t.acp.sendAccepted('One more row of the hedge.', 'qm-after-stop-slow')
    const commandId = 'acp-prompt:qm-after-stop-slow'
    accepted(t.line, 400, commandId)
    started(t.line, 500, commandId)
    expect((await t.settled())?.process_status).toBe('running')
    ended(t.line, 600, commandId)
    expect(await t.settled()).toMatchObject({ process_status: 'idle', status_reason: 'turn_completed' })
  })

  it('a send that fails or is refused leaves no mark of the Stop it went over', async () => {
    const t = await turnRuns()
    await personStopped(t.sessionId)
    const marks = () => (t.acp as unknown as { _sentOverPersonEnd: Map<string, unknown> })._sentOverPersonEnd.size
    t.link()
    const inner = t.acp as unknown as Inner
    inner.ask = async () => { throw new Error('the daemon link closed') }
    await expect(t.acp.sendAccepted('One more row of the hedge.', 'qm-send-fails')).rejects.toThrow('the daemon link closed')
    expect(marks()).toBe(0)
    inner.ask = async () => ({ ok: false, error: 'the worker refused it' })
    await expect(t.acp.sendAccepted('One more row of the hedge.', 'qm-send-refused')).rejects.toThrow('the worker refused it')
    expect(marks()).toBe(0)
  })

  it('a second Stop of the person during that new turn, its end read after it: the row stays stopped', async () => {
    const t = await turnRuns()
    ended(t.line, 300, t.commandId)
    await t.settled()
    await personStopped(t.sessionId)
    t.link()
    await t.acp.sendAccepted('One more row of the hedge.', 'qm-stopped-again')
    const commandId = 'acp-prompt:qm-stopped-again'
    accepted(t.line, 400, commandId)
    started(t.line, 500, commandId)
    expect((await t.settled())?.process_status).toBe('running')
    await personStopped(t.sessionId)
    ended(t.line, 600, commandId)
    const row = await t.settled()
    expect(row).toMatchObject({ process_status: 'stopped', status_reason: 'user_terminated', consumedOffset: 600 })
  })
})

describe('a person\'s Stop through terminate (sessions/session-lifecycle.ts terminateSession) of a live ACP session', () => {
  for (const from of ['running', 'idle'] as const) {
    it(`from a ${from} row: the row reads as a person's end, and the stopped turn's end read after it keeps it`, async () => {
      const t = await turnRuns()
      if (from === 'idle') {
        ended(t.line, 300, t.commandId)
        expect((await t.settled())?.process_status).toBe('idle')
      }
      const runner = sessionRunner as unknown as { acpSessions: Map<string, unknown> }
      runner.acpSessions.set(t.sessionId, t.acp)
      try {
        expect(await terminateSession(t.sessionId)).toMatchObject({ status: 'terminated' })
        const row = await getSessionByClaudeId(t.sessionId)
        expect(row).toMatchObject({ process_status: 'stopped', status_changed_by: 'user' })
        expect(endedByPerson(row!)).toBe(true)
        if (from === 'running') {
          t.line(400, { kind: 'meta', ts: 4, event: { type: 'turn-interrupted', reason: 'cancelled', commandId: t.commandId } })
          expect(await t.settled()).toMatchObject({ process_status: 'stopped', status_changed_by: 'user', consumedOffset: 400 })
        }
      } finally { runner.acpSessions.delete(t.sessionId) }
    })
  }
})
