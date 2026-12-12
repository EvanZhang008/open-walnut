/**
 * Due held notes of a task that waits on the user (NEED_ACTION), for a session its host runs and
 * judges (src/core/sessions/host-quiet-notes.ts): they go to that host as ONE quiet line, alone, in a
 * quiet turn the leader follows from the host's facts, which the host stamps quiet (sessions/quiet-turn.ts
 * stampHostQuietFact, noteHostQuietFact), so the leader's phase, push and hook readers see that turn
 * quiet, whatever generation each fact names, and a real turn's facts real; after a leader restart too. A host that does
 * not name SESSION_QUIET_NOTES_CAP keeps them waiting for the next message, as before; a take with
 * another row is a real turn; a host that declines ends the quiet turn and keeps the row.
 *
 * Real: the held-notes sweep, the send path (queue, SessionRunner and its bus subscription, the
 * host-judged delivery), judge-of, the leader's apply of host facts (sayHostFact). Faked: the leader
 * side's requests to the host (a recorder whose answer each test sets) and the task store's read of
 * the one task (its derived status).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-host-judged-quiet-notes'))
vi.mock('../../src/providers/daemon-connection.js', () => ({ disconnectAllDaemons: vi.fn() }))
vi.mock('../../src/providers/cloud-session-link.js', () => ({ CloudSessionLink: vi.fn() }))
vi.mock('../../src/core/task-manager.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/core/task-manager.js')>()
  return {
    ...actual,
    // The task waits on the user: its derived status (user-status.ts) says so.
    getTask: async (id: string) => (id === 'held-task'
      ? { id, title: 'Held task', phase: 'NEED_ACTION', user_status: { state: 'needs' }, project: 'testproject', session_ids: [] }
      : actual.getTask(id)),
  }
})

import { harness, probeSetup, probeTeardown } from '../helpers/runner-probe-harness.js'
import { _resetHostJudgedRunnerForTesting } from '../../src/providers/host-judged-runner.js'
import { _settleHostJudgedSendForTesting, _waitingForTesting } from '../../src/providers/host-judged-send.js'
import { _resetJudgeOfForTesting, noteHostJudged } from '../../src/core/sessions/judge-of.js'
import { _setActiveLeaderSideForTesting, sayHostFact } from '../../src/core/session-channel/leader-boot.js'
import { _resetHostSessionTasksForTesting } from '../../src/core/session-channel/leader-tasks.js'
import { _resetRemoteJudgedSessionsForTesting } from '../../src/providers/remote-judged-session.js'
import type { LeaderSide } from '../../src/core/session-channel/leader-side.js'
import { applyHanded } from '../helpers/handed-rows.js'
import { bus, EventNames } from '../../src/core/event-bus.js'
import { sessionRunner } from '../../src/providers/claude-code-session.js'
import { enqueueMessage, getQueue } from '../../src/core/session-message-queue.js'
import { HELD_NOTES_ROW_PREFIX, beginQuietTurn, isQuietTurn, quietTurnRow, quietTurnRunning, resetQuietTurnsForTest } from '../../src/core/sessions/quiet-turn.js'
import { _resetHostQuietNotesForTesting, noteHostQuietNotes } from '../../src/core/sessions/host-quiet-notes.js'
import { holdQuietNote } from '../../src/core/sessions/quiet-notes.js'
import { _clearHeldNotices, heldNoteState } from '../../src/core/sessions/held-notices.js'
import { _resetHeldStoreForTesting } from '../../src/core/sessions/held-notices-store.js'
import { HELD_NOTES_SOURCE, NEED_ACTION_WAIT_WHY, _resetQuietDelivery, deliverDueQuietNotes, startHeldNotices, stopHeldNotices } from '../../src/core/sessions/held-notices-sweep.js'
import { COLD_HOLD_MAX_MS } from '../../src/core/sessions/cold-hold.js'
import type { QueuedLine } from '../../src/core/session-channel/host-api.js'

const HOST_SID = '50000000-0000-4000-8000-0000000000f1'
const SENDER = '50000000-0000-4000-8000-0000000000f2'

/** The leader side's send to the host: recorded, answered with `answer`. */
function fakeSide(answer: Record<string, unknown>) {
  const sent: Array<{ host: string; body: Record<string, unknown> }> = []
  const side = { sendToHost: async (host: string, body: Record<string, unknown>) => { sent.push({ host, body }); return answer } }
  _setActiveLeaderSideForTesting(side as unknown as LeaderSide)
  return sent
}

/** The leader's copy of the host's row: idle on its host, its task held-task. */
async function hostRow(): Promise<void> {
  await applyHanded({
    hostId: 'devbox', renames: [], cursor: { logId: 'L', seq: 1 },
    rows: [{ sid: HOST_SID, born: true, patch: { claudeSessionId: HOST_SID, taskId: 'held-task', project: 'p', host: 'devbox', judge: 'host', process_status: 'idle', startedAt: 'x', lastActiveAt: 'x', messageCount: 0 } }],
  })
  noteHostJudged(HOST_SID, 'devbox')
}

/** A session's wake=false note to the host's session, held 16 minutes ago: due now. */
async function dueNote(mid: string): Promise<number> {
  const at = Date.now() - COLD_HOLD_MAX_MS - 60_000
  await holdQuietNote(HOST_SID, { key: SENDER, label: 'Walnut VP [50000000]' },
    { at, mid, title: `note ${mid}`, text: `FYI ${mid}: the build is green.`, from: SENDER, whole: true, fromTask: 'gate-task-b', task: 'held-task', by: 'session' })
  return Date.now()
}

const lines = (s: { body: Record<string, unknown> }) => s.body.queued as QueuedLine[]

beforeEach(async () => {
  await probeSetup()
  _resetJudgeOfForTesting()
  _resetRemoteJudgedSessionsForTesting()
  _resetHostJudgedRunnerForTesting()
  _resetHostSessionTasksForTesting()
  _resetHostQuietNotesForTesting()
  resetQuietTurnsForTest()
  _clearHeldNotices()
  _resetQuietDelivery()
  vi.spyOn(sessionRunner, 'isTurnRunning').mockReturnValue(false)
  vi.spyOn(sessionRunner, 'onlyBackgroundRuns').mockReturnValue(false)
  await startHeldNotices()
})
afterEach(async () => {
  await _settleHostJudgedSendForTesting().catch(() => {})
  vi.restoreAllMocks()
  await stopHeldNotices()
  await _resetHeldStoreForTesting()
  resetQuietTurnsForTest()
  _setActiveLeaderSideForTesting(null)
  _resetHostJudgedRunnerForTesting()
  _resetJudgeOfForTesting()
  _resetRemoteJudgedSessionsForTesting()
  _resetHostQuietNotesForTesting()
  await probeTeardown()
})

async function ready(): Promise<void> {
  const h = harness()
  h.runner.init()
  await h.runner.initialized
  await hostRow()
}

describe('due held notes of a task that waits on the user, its session run by its host', () => {
  it('a host that carries quiet notes gets them as ONE quiet line, alone; only the turn its delivery names reads quiet here', async () => {
    await ready()
    noteHostQuietNotes('devbox', true)
    const sent = fakeSide({ ok: true, quiet: true })
    await dueNote('qm-hq-1')
    await deliverDueQuietNotes(Date.now())
    await vi.waitFor(() => expect(sent).toHaveLength(1))
    const [line, ...more] = lines(sent[0]!)
    expect(more).toEqual([])
    expect(line!.quiet).toBe('held-notes')
    expect(line!.id!.startsWith(HELD_NOTES_ROW_PREFIX)).toBe(true)
    expect(line!.message).toContain('FYI qm-hq-1')
    expect(sent[0]!.body.busSource).toBe(HELD_NOTES_SOURCE)
    await vi.waitFor(async () => expect(await getQueue(HOST_SID)).toEqual([]))
    expect(await heldNoteState('qm-hq-1')).toMatchObject({ state: 'delivered', row: line!.id })
    expect(quietTurnRow(HOST_SID)).toBe(line!.id)

    // The host's facts, stamped there as its quiet turn's: the row went out under generation 7, and
    // the host's runner raised it again at the CLI's turn start, so the result names 8.
    sayHostFact(EventNames.SESSION_MESSAGES_DELIVERED, { sessionId: HOST_SID, count: 1, messageIds: [line!.id], turnGen: 7, quiet: 'held-notes' }, { late: false, to: ['main-ai'] })
    expect(isQuietTurn(HOST_SID)).toBe(true)
    // A delivery's generation is not the turn's: only a stamped turn end names a quiet one.
    expect(isQuietTurn(HOST_SID, 7)).toBe(false)
    sayHostFact(EventNames.SESSION_RESULT, { sessionId: HOST_SID, turnGen: 8, result: 'noted', isError: false, quiet: 'held-notes' }, { late: false, to: ['main-ai'] })
    // The result's late readers (phase, push, hooks) read it quiet; no other generation is.
    expect(quietTurnRunning(HOST_SID)).toBe(false)
    expect(isQuietTurn(HOST_SID, 8)).toBe(true)
    expect(isQuietTurn(HOST_SID)).toBe(true)
    expect(isQuietTurn(HOST_SID, 9)).toBe(false)
    // The runner respawned there and counts from the start again: a real turn's result under 8 is real.
    sayHostFact(EventNames.SESSION_RESULT, { sessionId: HOST_SID, turnGen: 8, result: 'his answer', isError: false }, { late: false, to: ['main-ai'] })
    expect(isQuietTurn(HOST_SID, 8)).toBe(false)
    expect(isQuietTurn(HOST_SID)).toBe(false)
  })

  it('a host that does not name the capability: the due notes wait for the next message, as before', async () => {
    await ready()
    noteHostQuietNotes('devbox', false)
    const sent = fakeSide({ ok: true })
    await dueNote('qm-hq-old')
    await deliverDueQuietNotes(Date.now())
    await _settleHostJudgedSendForTesting()
    expect(sent).toEqual([])
    expect(quietTurnRow(HOST_SID)).toBeUndefined()
    expect(await heldNoteState('qm-hq-old')).toMatchObject({ state: 'waiting', why: NEED_ACTION_WAIT_WHY })
  })

  it('a take that carries other rows with the quiet one is a real turn: its quiet turn ends first and no line is marked quiet', async () => {
    await ready()
    noteHostQuietNotes('devbox', true)
    const sent = fakeSide({ ok: true })
    const rowId = `${HELD_NOTES_ROW_PREFIX}with-other`
    await enqueueMessage(HOST_SID, 'his words', { id: 'qm-hq-person', sentBy: 'person' })
    await enqueueMessage(HOST_SID, 'the notes', { id: rowId })
    beginQuietTurn(HOST_SID, 'held-notes', HELD_NOTES_SOURCE, Date.now(), rowId)
    bus.emit(EventNames.SESSION_SEND, { sessionId: HOST_SID, message: '' }, ['*'], { source: HELD_NOTES_SOURCE })
    await vi.waitFor(() => expect(sent).toHaveLength(1))
    expect(lines(sent[0]!).map((l) => l.id).sort()).toEqual(['qm-hq-person', rowId].sort())
    expect(lines(sent[0]!).some((l) => l.quiet)).toBe(false)
    expect(quietTurnRow(HOST_SID)).toBeUndefined()
    expect(isQuietTurn(HOST_SID)).toBe(false)
  })

  it('the host declines (quiet: false): the quiet turn ends here, and the row stays with the host, sent once', async () => {
    await ready()
    noteHostQuietNotes('devbox', true)
    const sent = fakeSide({ ok: true, quiet: false })
    await dueNote('qm-hq-no')
    await deliverDueQuietNotes(Date.now())
    await vi.waitFor(() => expect(sent).toHaveLength(1))
    expect(lines(sent[0]!)[0]!.quiet).toBe('held-notes')
    await vi.waitFor(() => expect(quietTurnRow(HOST_SID)).toBeUndefined())
    await _settleHostJudgedSendForTesting()
    expect(isQuietTurn(HOST_SID)).toBe(false)
    // The host has it (kept there for the next message): nothing waits here, nothing goes again.
    expect(await getQueue(HOST_SID)).toEqual([])
    expect(_waitingForTesting(HOST_SID)).toMatchObject({ sessions: 0, scheduled: false })
    expect(sent).toHaveLength(1)
  })

  it('a fact the host did not stamp is a real turn: the quiet turn ends before its readers hear it', async () => {
    await ready()
    noteHostQuietNotes('devbox', true)
    const sent = fakeSide({ ok: true, quiet: true })
    await dueNote('qm-hq-real')
    await deliverDueQuietNotes(Date.now())
    await vi.waitFor(() => expect(sent).toHaveLength(1))
    await _settleHostJudgedSendForTesting()
    const id = lines(sent[0]!)[0]!.id!
    sayHostFact(EventNames.SESSION_MESSAGES_DELIVERED, { sessionId: HOST_SID, count: 1, messageIds: [id], turnGen: 2, quiet: 'held-notes' }, { late: false, to: ['main-ai'] })
    // A person wrote on the host meanwhile: the host's result is of a real turn, unstamped.
    let seen: boolean | undefined
    bus.subscribe('quiet-probe', (e) => { if (e.name === EventNames.SESSION_RESULT) seen = isQuietTurn(HOST_SID, (e.data as { turnGen?: number }).turnGen) }, { global: true, interest: [EventNames.SESSION_RESULT] })
    sayHostFact(EventNames.SESSION_RESULT, { sessionId: HOST_SID, turnGen: 3, result: 'his answer', isError: false }, { late: false, to: ['main-ai'] })
    bus.unsubscribe('quiet-probe')
    expect(seen).toBe(false)
    expect(quietTurnRow(HOST_SID)).toBeUndefined()
    expect(isQuietTurn(HOST_SID)).toBe(false)
  })

  it('a turn the CLI began by itself on the host that only settles (no result) ends the quiet turn too', async () => {
    await ready()
    sayHostFact(EventNames.SESSION_MESSAGES_DELIVERED, { sessionId: HOST_SID, count: 1, messageIds: [`${HELD_NOTES_ROW_PREFIX}settle`], turnGen: 2, quiet: 'held-notes' }, { late: false, to: ['main-ai'] })
    expect(isQuietTurn(HOST_SID)).toBe(true)
    sayHostFact(EventNames.SESSION_TURN_SETTLED, { sessionId: HOST_SID, source: 'followup-result', result: 'a job woke it', turnGen: 3 }, { late: false, to: ['*'] })
    expect(isQuietTurn(HOST_SID)).toBe(false)
    expect(isQuietTurn(HOST_SID, 3)).toBe(false)
  })

  it('a late host fact of a session taken back never ends this server\'s own quiet turn', async () => {
    await ready()
    const OWN_SID = '30000000-0000-4000-8000-0000000000a1'
    beginQuietTurn(OWN_SID, 'idle-compact', 'idle-compact', Date.now())
    sayHostFact(EventNames.SESSION_RESULT, { sessionId: OWN_SID, turnGen: 1, result: 'late', isError: false }, { late: true, to: ['main-ai'] })
    expect(isQuietTurn(OWN_SID)).toBe(true)
  })

  it('a host replica\'s copy that lacks the task reads it held for the user; the leader does not', async () => {
    const { heldForUserNow } = await import('../../src/core/sessions/held-for-user.js')
    const { createSessionRecord } = await import('../../src/core/session-tracker.js')
    await createSessionRecord('50000000-0000-4000-8000-0000000000f3', 'no-such-task', 'p', '/tmp', { initialProcessStatus: 'idle' })
    expect(await heldForUserNow('50000000-0000-4000-8000-0000000000f3')).toBe(false)
  })

  it('a leader restart mid host quiet turn: the host\'s stamped turn start and tool use keep the phase where it is, and its stamped result reads quiet', async () => {
    await ready()
    const { applySessionPhase } = await import('../../src/core/phase.js')
    const { log } = await import('../../src/logging/index.js')
    const debug = vi.spyOn(log.session, 'debug')
    // No quiet turn here (the leader just started); the host's quiet turn is under way.
    sayHostFact(EventNames.SESSION_USER_LINE, { sessionId: HOST_SID, uuid: 'line-1', rowIds: [`${HELD_NOTES_ROW_PREFIX}mid`], quiet: 'held-notes' }, { late: false, to: ['main-ai'] })
    sayHostFact(EventNames.SESSION_TOOL_USE, { sessionId: HOST_SID, toolName: 'Bash', toolUseId: 'tu-1', input: {}, quiet: 'held-notes' }, { late: false, to: ['main-ai'] })
    expect(isQuietTurn(HOST_SID)).toBe(true)
    expect((await applySessionPhase('held-task', 'session:turn-start', 'test', { sessionId: HOST_SID })).changed).toBe(false)
    expect(debug.mock.calls.some((c) => c[0] === 'applySessionPhase: skip (quiet turn)')).toBe(true)
    sayHostFact(EventNames.SESSION_RESULT, { sessionId: HOST_SID, turnGen: 6, result: 'noted', isError: false, quiet: 'held-notes' }, { late: false, to: ['main-ai'] })
    expect(isQuietTurn(HOST_SID, 6)).toBe(true)
  })

  it('after a leader restart (no quiet turn here) the host\'s stamped facts still read quiet, with and without a generation', async () => {
    await ready()
    expect(isQuietTurn(HOST_SID)).toBe(false)
    sayHostFact(EventNames.SESSION_MESSAGES_DELIVERED, { sessionId: HOST_SID, count: 1, messageIds: [`${HELD_NOTES_ROW_PREFIX}before-restart`], turnGen: 4, quiet: 'held-notes' }, { late: false, to: ['main-ai'] })
    expect(isQuietTurn(HOST_SID)).toBe(true)
    expect(isQuietTurn(HOST_SID, 4)).toBe(false)
    sayHostFact(EventNames.SESSION_RESULT, { sessionId: HOST_SID, turnGen: 5, result: 'noted', isError: false, quiet: 'held-notes' }, { late: false, to: ['main-ai'] })
    expect(quietTurnRunning(HOST_SID)).toBe(false)
    expect(isQuietTurn(HOST_SID)).toBe(true)
    expect(isQuietTurn(HOST_SID, 5)).toBe(true)
    expect(isQuietTurn(HOST_SID, 6)).toBe(false)
  })
})
