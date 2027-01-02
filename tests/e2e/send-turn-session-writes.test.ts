/**
 * One send and its turn write the session row as few times as the values need.
 *
 * Every session record write takes the store's write lock, a transaction and a SELECT, even
 * when it changes nothing (session-tracker.ts updateSessionRecord: its no-op guard runs inside).
 * A send and its turn wrote the row once per writer, and three of them were redundant:
 *  - the send's pid, host and output file, written on their own beside the send's 'running'
 *    status commit (now one write);
 *  - the turn's consumed watermark, cost watermark and speed, saved one after another in one
 *    synchronous stretch at its result (now one write);
 *  - the turn's NEED_ACTION status commit, which wrote the same status the runner's stamped
 *    turn-end write had just written (now skipped when the row that write left already holds
 *    its values; its event still goes out).
 * In the snapshot gate's enforce mode the runner's stamped write is dropped whole for a covered
 * session (session-snapshot-gate.ts), so there the status commit must still write. What lands
 * while the runner's write waits for the lock: tests/e2e/send-turn-write-races.test.ts.
 *
 * Server, socket and recorders: tests/helpers/send-turn-writes.ts.
 */
import { describe, it, expect, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants())

import * as tracker from '../../src/core/session-tracker.js'
import { bus, EventNames } from '../../src/core/event-bus.js'
import { waitForWsEvent } from '../helpers/ws-event-wait.js'
import { isSnapshotCovered, markSnapshotCovered, setSnapshotModeForTests } from '../../src/core/session-snapshot-gate.js'
import { log } from '../../src/logging/index.js'
import { sessionRunner } from '../../src/providers/claude-code-session.js'
import type { SessionRecord } from '../../src/core/types.js'
import {
  STATUS_COMMIT_FIELDS, connectWs, gated, isInitCommit, isSendCommit, isStatusCommit, listOf, recordNeedActionEvents,
  recordRowWrites, sendAndTurn, startedSession, useSendTurnServer,
} from '../helpers/send-turn-writes.js'

useSendTurnServer(['send-writes-shadow', 'send-writes-default', 'send-writes-enforce', 'send-writes-interrupt', 'send-writes-error', 'send-writes-lost'])

const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/
/** Numbers that differ from run to run (process ids, clock readings, byte offsets). */
const VOLATILE_NUMBER = /(^pid$|Pid$|At$|Ms$|^startedAt$|^consumedOffset$|^ms$|^at$)/

/** A value with what differs from run to run (the session id, times, pids, offsets) replaced. */
function normalized(value: unknown, sid: string, key = ''): unknown {
  if (typeof value === 'string') {
    const s = value.split(sid).join('<sid>')
    return ISO_TIME.test(s) ? '<time>' : s
  }
  if (typeof value === 'number') return VOLATILE_NUMBER.test(key) ? '<n>' : value
  if (Array.isArray(value)) return value.map((v) => normalized(v, sid, key))
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map((k) => [k, normalized((value as Record<string, unknown>)[k], sid, k)]))
  }
  return value
}

/** The row's fields the send's writes and the status path write, by value (absent: '<absent>'). */
function writtenFields(row: SessionRecord): Record<string, unknown> {
  const sid = row.claudeSessionId
  return Object.fromEntries(Object.keys(TRUNK_WRITTEN).map((k) => {
    const v = (row as unknown as Record<string, unknown>)[k]
    return [k, v === undefined ? '<absent>' : normalized(v, sid, k)]
  }))
}

describe('one send and its turn', () => {
  it('write the session row once per needed write, and store what they stored before', async () => {
    // The runner's stamped turn-end write lands (the gate in enforce mode is the next tests).
    setSnapshotModeForTests('shadow')
    const ws = await connectWs()
    const sessionId = await startedSession(ws, 'send-writes-shadow')

    const { writes, sections } = recordRowWrites(sessionId)
    const needAction = recordNeedActionEvents(sessionId)
    await sendAndTurn(ws, sessionId, 'snapshot-clean-turn:follow-up answer')
    await Promise.all(writes.map((w) => w.done))

    const row = (await tracker.getSessionByClaudeId(sessionId))!
    const live = sessionRunner.findSessionByClaudeId(sessionId)!
    console.info('row writes of one send and its turn (shadow)', JSON.stringify(listOf(writes)))
    console.info('write sections of the row (shadow)', JSON.stringify(sections))
    console.info('written fields after the turn (shadow)', JSON.stringify(writtenFields(row)))

    // The writes, by what each writes:
    //   hint state (hint-send.ts, the send's answer waits for it),
    //   the person's input time (syncPhaseAfterSend),
    //   the send's running status with its pid, host and output file (one write),
    //   the turn's own init (Claude Code prints one per line it runs): its record persist (a
    //   create that finds the row), the start-refused check, the MCP mount status, the model and
    //   its IN_PROGRESS status commit (its status read once those are in: here the turn's idle),
    //   the result's watermark, cost watermark and speed (one write),
    //   the result's record persist (persistSessionRecord: a create that finds the row),
    //   the runner's stamped turn end (idle, turn_completed),
    //   the prompt cache (idle-compaction.ts) and the turn's end time (turn-ends.ts).
    // 18 before (trunk 3c0135ddb1, its mock opening each turn with an init), 13 now. Gone: the
    // pid, host and output file alone, two of the three result writes, and the turn-end status
    // commit's write of the values the runner's write had just stored. The process the line was
    // queued in (lineQueuedPid, once per process) is written at the start: its line has an id too.
    expect.soft(listOf(writes).sort()).toEqual(EXPECTED_WRITES_SHADOW)
    // The same, as the store's labelled write sections of the session rows (session-db.ts
    // transactionWhenFree); 'handed-sessions.in-store' is another table's.
    expect.soft(sections.filter((l) => l.startsWith('tracker.')).sort()).toEqual(EXPECTED_ROW_SECTIONS)
    // The fields these writes and the status path write, by value, as trunk stored them; the
    // rest of the row by its keys only.
    expect.soft(writtenFields(row)).toEqual(TRUNK_WRITTEN)
    expect.soft(Object.keys(row).filter((k) => (row as unknown as Record<string, unknown>)[k] !== undefined).sort()).toEqual(TRUNK_KEYS)
    // The placeholders above hide these values: they are the live session's.
    expect.soft(row.consumedOffset).toBe(live.consumedOffset)
    expect.soft(row.pid).toBe(live.processPid)
    expect.soft(row.costWatermarkPid).toBe(live.processPid)
    expect.soft(row.lineQueuedPid).toBe(live.processPid)
    // The turn-end status event still goes out, once, from the runner, on the stored row.
    expect.soft(needAction).toEqual([{ source: 'session-runner', process_status: 'idle', activity: null, errorMessage: null }])
  }, 60_000)

  it('in the default mode (enforce, the session covered by its snapshots), write the row as listed', async () => {
    // The default (session-snapshot-gate.ts readModeFromEnv), named so an environment that sets another does not change it.
    setSnapshotModeForTests('enforce')
    const ws = await connectWs()
    const sessionId = await startedSession(ws, 'send-writes-default')
    // Covered, as a session is once a status snapshot of it was applied. The mock daemon sends
    // none for this session, so the projection writes nothing here (production adds its writes).
    expect(isSnapshotCovered(sessionId)).toBe(false)
    markSnapshotCovered(sessionId)

    const { writes, sections } = recordRowWrites(sessionId)
    const needAction = recordNeedActionEvents(sessionId)
    await sendAndTurn(ws, sessionId, 'snapshot-clean-turn:follow-up answer')
    await Promise.all(writes.map((w) => w.done))
    console.info('row writes of one send and its turn (enforce)', JSON.stringify(listOf(writes)))
    console.info('write sections of the row (enforce)', JSON.stringify(sections))

    // The gate drops the runner's stamped write and the send's status (its pid, host and output
    // file still land); the turn-end status commit writes only if the row that write left lacks
    // its values. Here it holds them (the status the gate kept is the first turn's idle, the
    // activity was never set), so the list is shadow mode's: 18 before, 13 now. A turn whose
    // activity is on the row makes the commit write (the next test).
    expect.soft(listOf(writes).sort()).toEqual(EXPECTED_WRITES_ENFORCE)
    expect.soft(sections.filter((l) => l.startsWith('tracker.')).sort()).toEqual(EXPECTED_ROW_SECTIONS)
    const row = (await tracker.getSessionByClaudeId(sessionId))!
    expect.soft([row.process_status, row.activity ?? null, row.errorMessage ?? null]).toEqual(['idle', null, null])
    expect.soft(needAction).toHaveLength(1)
  }, 60_000)

  it('in enforce mode, the turn-end status commit still writes what the gate dropped', async () => {
    setSnapshotModeForTests('enforce')
    const ws = await connectWs()
    const sessionId = await startedSession(ws, 'send-writes-enforce')
    // Covered: a snapshot of it was applied (marked here so the test does not wait on the first one).
    markSnapshotCovered(sessionId)

    const { writes } = recordRowWrites(sessionId)
    const needAction = recordNeedActionEvents(sessionId)
    const suppressed: Array<Record<string, unknown>> = []
    const note = (msg: string, data?: Record<string, unknown>) => {
      if (msg === 'legacy status write suppressed' && data?.sessionId === sessionId) suppressed.push(data)
    }
    const info = log.session.info.bind(log.session)
    vi.spyOn(log.session, 'info').mockImplementation(((msg: string, data?: Record<string, unknown>) => { note(msg, data); return info(msg, data) }) as never)
    vi.spyOn(log.session, 'debug').mockImplementation(((msg: string, data?: Record<string, unknown>) => { note(msg, data) }) as never)

    // A turn that shows what it does: its activity is on the row when the turn ends, as a
    // mid-turn status commit leaves it ('plan complete'). Set while the turn is held open by its
    // gate, once the send's own status commit (which writes the activity the send starts with)
    // landed ...; the turn ends only once it is in.
    const { gate, message } = gated('enforce')
    await sendAndTurn(ws, sessionId, message, {
      gate,
      beforeEnd: async () => {
        // ... and the turn's init status commit (it writes the session's activity then).
        await vi.waitFor(() => expect(writes.find(isSendCommit) && writes.find(isInitCommit)).toBeDefined(), { timeout: 10_000, interval: 5 })
        await writes.find(isSendCommit)!.done
        await writes.find(isInitCommit)!.done
        await tracker.updateSessionRecord(sessionId, { activity: 'plan complete' })
      },
    })
    await Promise.all(writes.map((w) => w.done))

    // The runner's stamped write was dropped whole by the gate ...
    expect(suppressed.some((s) => s.statusReason === 'turn_completed' && s.shape === 'category-1-pair')).toBe(true)
    // ... so the turn-end status commit wrote (its status stripped by the gate, its activity kept) ...
    const commits = writes.filter((w) => isStatusCommit(w, 'idle'))
    expect(commits).toHaveLength(1)
    expect(commits[0].fields).toBe(STATUS_COMMIT_FIELDS)
    expect(commits[0].patch.activity).toBeUndefined()
    // ... and the row no longer shows the turn's activity.
    const row = (await tracker.getSessionByClaudeId(sessionId))!
    expect(row.activity ?? null).toBeNull()
    // Its event went out as before.
    expect(needAction).toHaveLength(1)
    expect(needAction[0].activity).toBeNull()
  }, 60_000)

  it('a merged write that fails says which fields it lost', async () => {
    setSnapshotModeForTests('shadow')
    const ws = await connectWs()
    const sessionId = await startedSession(ws, 'send-writes-lost')
    const update = tracker.updateSessionRecord
    vi.spyOn(tracker, 'updateSessionRecord').mockImplementation(((sid: string, patch: Record<string, unknown>) => (
      sid === sessionId && 'consumedOffset' in patch ? Promise.reject(new Error('database is locked')) : update(sid, patch as never)
    )) as never)
    const warned: Array<Record<string, unknown>> = []
    const warn = log.session.warn.bind(log.session)
    vi.spyOn(log.session, 'warn').mockImplementation(((msg: string, data?: Record<string, unknown>) => {
      if (msg === 'session record fields not saved' && data?.sessionId === sessionId) warned.push(data)
      return warn(msg, data)
    }) as never)
    await sendAndTurn(ws, sessionId, 'snapshot-clean-turn:follow-up answer')
    expect(warned.map((w) => [w.fields, w.error])).toEqual([[['consumedOffset', 'costWatermark', 'costWatermarkPid', 'lastTurnSpeed'], 'database is locked']])
  }, 60_000)

  it('an interrupted turn: the runner\'s write says so, and the commit writes nothing more', async () => {
    setSnapshotModeForTests('shadow')
    const ws = await connectWs()
    const sessionId = await startedSession(ws, 'send-writes-interrupt')
    const { writes } = recordRowWrites(sessionId)
    const needAction = recordNeedActionEvents(sessionId)
    const { gate, message } = gated('interrupt')
    await sendAndTurn(ws, sessionId, message, {
      gate,
      beforeEnd: async () => {
        // The turn's init status commit is in first: it writes the status of then ('running').
        await vi.waitFor(() => expect(writes.find(isInitCommit)).toBeDefined(), { timeout: 10_000, interval: 5 })
        await writes.find(isInitCommit)!.done
        const ended = waitForWsEvent(ws, 'session:result', { sessionId })
        bus.emit(EventNames.SESSION_INTERRUPT, { sessionId }, ['session-runner'], { source: 'ui' })
        await ended
      },
    })
    await Promise.all(writes.map((w) => w.done))
    const row = (await tracker.getSessionByClaudeId(sessionId))!
    expect([row.process_status, row.status_reason, row.activity ?? null, row.errorMessage ?? null]).toEqual(['idle', 'turn_interrupted', null, null])
    expect(writes.filter((w) => isStatusCommit(w, 'idle'))).toEqual([])
    expect(needAction).toHaveLength(1)
  }, 60_000)

  it('a turn that fails with a long error text: the commit writes the whole text the runner cut at 1000', async () => {
    setSnapshotModeForTests('shadow')
    const ws = await connectWs()
    const sessionId = await startedSession(ws, 'send-writes-error')
    const { writes } = recordRowWrites(sessionId)
    await sendAndTurn(ws, sessionId, 'snapshot-error-turn:1500', { status: 'error' })
    await Promise.all(writes.map((w) => w.done))
    const row = (await tracker.getSessionByClaudeId(sessionId))!
    expect(row.process_status).toBe('error')
    expect(row.errorMessage).toMatch(/^Mock turn failed: x+$/)
    expect(row.errorMessage).toHaveLength(1500)
    const commits = writes.filter((w) => isStatusCommit(w, 'error'))
    expect(commits).toHaveLength(1)
  }, 60_000)

})

/** The row writes of one send and its turn, sorted (shadow mode). */
const EXPECTED_WRITES_SHADOW: string[] = [
  'createSessionRecord()',
  'createSessionRecord()',
  'updateSessionRecord(activity,errorMessage,mode,modeFromLaunch,outputFile,pid,planCompleted,process_status)',
  'updateSessionRecord(consumedOffset,costWatermark,costWatermarkPid,lastTurnSpeed)',
  'updateSessionRecord(mcpMountStatus)',
  'updateSessionRecord(model)',
  'updateSessionRecord(turnEnds)',
  // The runner's stamped turn-end write: judged on the row, it writes no status over a row a person
  // ended (core/sessions/ended-since.ts endedByPerson).
  'updateSessionRecordConditionally(activity,errorMessage,last_status_change,process_status,status_changed_by,status_reason)',
  // The init's IN_PROGRESS status commit: judged on the row, it leaves a row another writer ended
  // since the init line (core/sessions/ended-since.ts).
  'updateSessionRecordConditionally(activity,errorMessage,mode,modeFromLaunch,planCompleted,process_status)',
  // When he wrote, with the row his message went as, merged into the list the row holds (core/sessions/person-input-stamp.ts).
  'updateSessionRecordConditionally(chatInputAt,humanInputAt,personInputs)',
  'updateSessionRecordConditionally(hintState)',
  'updateSessionRecordConditionally(promptCache)',
  'updateSessionRecordConditionally(startRefused)',
]

/** The row writes of one send and its turn, sorted (enforce mode, the session covered). The same
 *  list as shadow mode's on purpose: the mock daemon sends no status snapshots, so the projection
 *  writes nothing, the row the gate keeps already holds the commit's values, and the commit skips.
 *  Production enforce mode adds the projection's writes (not measured here). */
const EXPECTED_WRITES_ENFORCE: string[] = EXPECTED_WRITES_SHADOW

/** The labelled write sections of the session rows of one send and its turn, sorted. */
const EXPECTED_ROW_SECTIONS: string[] = [
  'tracker.create-record', 'tracker.create-record',
  'tracker.update-conditionally', 'tracker.update-conditionally', 'tracker.update-conditionally',
  'tracker.update-conditionally', 'tracker.update-conditionally', 'tracker.update-conditionally',
  'tracker.update-record', 'tracker.update-record', 'tracker.update-record',
  'tracker.update-record', 'tracker.update-record',
]

/** What trunk (597f0ac7fe) stored in the fields these writes and the status path write, after
 *  the same send and turn (normalized; '<absent>': no value). */
const TRUNK_WRITTEN: Record<string, unknown> = {
  process_status: 'idle',
  status_reason: 'turn_completed',
  status_changed_by: 'session-runner',
  status_history: [
    { changed_by: 'session-runner', message: null, process_status: 'idle', reason: 'turn_completed', timestamp: '<time>' },
    { changed_by: 'unknown', message: null, process_status: 'running', reason: 'unknown', timestamp: '<time>' },
    { changed_by: 'session-runner', message: null, process_status: 'idle', reason: 'turn_completed', timestamp: '<time>' },
  ],
  statusRevision: 5,
  last_status_change: '<time>',
  mode: 'default',
  modeFromLaunch: true,
  planCompleted: false,
  pid: '<n>',
  host: '<absent>',
  outputFile: 'remote://__local__/<sid>',
  costWatermark: 0.002,
  costWatermarkPid: '<n>',
  consumedOffset: '<n>',
  lastTurnSpeed: {
    costUsd: 0.001, durationMs: '<n>', endedAt: '<n>', final: true, generationMs: '<n>', inFlight: false,
    inFlightChars: 0, inFlightMs: '<n>', inFlightVisibleMs: '<n>', messages: 0, outputTokens: 0,
    startedAt: '<n>', ttftMs: null, turnOutputTokens: 8,
  },
  activity: '<absent>',
  errorMessage: '<absent>',
}

/** The keys of the row trunk stored after the same send and turn, with `personInputs` and `modeFromLaunch` (a start that named no mode) since. */
const TRUNK_KEYS: string[] = [
  'appliedAppendSystemPrompt', 'appliedHooksVersion', 'chatInputAt', 'claudeSessionId', 'consumedOffset', 'costWatermark',
  'costWatermarkPid', 'cwd', 'description', 'firstTurnAt', 'hintState', 'humanInputAt', 'lastActiveAt', 'lastTurnSpeed',
  'last_status_change', 'lineLifecyclePid', 'lineQueuedPid', 'mcpMountStatus', 'messageCount', 'mode', 'modeFromLaunch', 'model', 'outputFile',
  'output_mode_injected', 'personInputs', 'pid', 'planCompleted', 'process_status', 'project', 'promptCache', 'startedAt', 'statusRevision',
  'statusUpdatedAt', 'status_changed_by', 'status_history', 'status_reason', 'taskId', 'title', 'turnEnds', 'type',
]
