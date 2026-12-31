/**
 * Due quiet notes to a task held for the user resume its stopped session in a quiet turn
 * A task that waits on the user's reply gets held notes by the same rule as any other, at most 15
 * minutes or 10 notes, so notes do not pile up. A stopped session is resumed first, then runs a quiet
 * turn: the board does not move, nothing is marked unread, nothing is pushed to the phone, because the
 * notes need no reply. A snoozed task follows the same rule.
 *
 * src/core/sessions/held-notices-sweep.ts lookAtQuiet: a stopped NEED_ACTION or snoozed target whose
 * notes fell due gets ONE quiet row (quiet-turn.ts beginQuietTurn, KEPT_QUIET_ROW_PREFIX); the runner
 * resumes the session for that row, and the turn it runs reads as quiet to the phase machine
 * (phase.ts applySessionPhase), the runner's own send bookkeeping (claude-code-session.ts
 * syncPhaseAfterSend: no Recent touch), the unread mark and the push (push-notification.ts).
 *
 * What's real: server, bus, queue, session store, task store, held-notices file, the runner and its
 * resume. Mocked: constants, the daemon (MockDaemon), the CLI (mock-claude.mjs), and the push
 * transport (deliverPush), so a push that would go out is seen.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { createMockConstants } from '../helpers/mock-constants.js'
import { untilSessionSettled } from '../helpers/session-settled.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-quiet-notes-resume'))

const pushes = vi.hoisted(() => [] as Array<{ title: string }>)
vi.mock('../../src/core/push/deliver.js', () => ({
  deliverPush: async (_tokens: unknown, payload: { title: string }) => {
    pushes.push({ title: payload.title })
    return { apns: 1, expo: 0, sent: 1, failed: 0, unpaired: 0 }
  },
}))

import { WALNUT_HOME } from '../../src/constants.js'
import { bus, EventNames } from '../../src/core/event-bus.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { sessionRunner } from '../../src/providers/claude-code-session.js'
import { createMockDaemon, type MockDaemon } from '../helpers/mock-daemon.js'
import { addTask, getTask, updateTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { getSessionByClaudeId, updateSessionRecord } from '../../src/core/session-tracker.js'
import { getQueue } from '../../src/core/session-message-queue.js'
import { updateConfig } from '../../src/core/config-manager.js'
import { syncUserStatuses } from '../../src/core/user-status-sync.js'
import { applyStatusAnswer } from '../../src/core/sessions/status-question.js'
import { holdQuietNote } from '../../src/core/sessions/quiet-notes.js'
import { heldNoteState } from '../../src/core/sessions/held-notices.js'
import { deliverDueQuietNotes, _resetQuietDelivery } from '../../src/core/sessions/held-notices-sweep.js'
import { readDeliveryLines } from '../../src/core/sessions/delivery-ledger.js'
import { isQuietRowId } from '../../src/core/sessions/quiet-turn.js'
import { COLD_HOLD_MAX_MS } from '../../src/core/sessions/hold-limits.js'
import type { StatusReport } from '../../src/core/user-status.js'

const MOCK_CLI = path.resolve(import.meta.dirname, '../providers/mock-claude.mjs')
let daemon: MockDaemon

async function startOn(title: string): Promise<{ taskId: string; sid: string }> {
  const taskId = (await addTask({ title, project: 'Test' })).task.id
  const sid = (await sessionRunner.startSession({ taskId, cwd: WALNUT_HOME, message: 'Ready', project: 'Test', preassignedSessionId: randomUUID() })).claudeSessionId
  await untilSessionSettled(sid)
  return { taskId, sid }
}

/** Its CLI is gone: the next message needs a resume. */
async function stop(sid: string): Promise<void> {
  daemon.simulateDeath(sid, 0)
  await updateSessionRecord(sid, { process_status: 'stopped' })
  await vi.waitFor(async () => expect((await getSessionByClaudeId(sid))?.process_status).toBe('stopped'), { timeout: 20_000 })
}

const startsOf = (sid: string) => daemon.getCommandHistoryFor('start').filter((c) => c.payload.sid === sid).length

/** A script's "No reply needed" note, held 16 minutes ago: due by the 15-minute rule. */
async function dueNote(sid: string, taskId: string, mid: string, text: string): Promise<void> {
  await holdQuietNote(sid, { key: 'automation: watchdog@local', label: 'automation: watchdog (on local, not your user)' },
    { at: Date.now() - COLD_HOLD_MAX_MS - 60_000, mid, text, task: taskId, by: 'script' })
}

/** What the user sees of the task: phase, status, unread mark, its place in Recent. */
async function seen(taskId: string): Promise<{ phase: string; status?: string; unread: boolean; recent?: string }> {
  // The status as the sync derives it now (a snooze or an answer just written included).
  for (let i = 0; i < 4; i++) await syncUserStatuses(null, Date.now() + 60_000)
  const t = await getTask(taskId)
  return { phase: t.phase, status: t.user_status?.state, unread: t.unread === true, recent: (t as { last_session_update?: string }).last_session_update }
}

/** The push spy sees a push: a turn end that is not quiet, of a session that is not the target's, pushes. */
async function pushesWork(taskId: string): Promise<void> {
  pushes.length = 0
  bus.emit(EventNames.SESSION_RESULT, { sessionId: randomUUID(), taskId, result: 'Done.', isError: false }, ['*'], { source: 'session-runner' })
  await vi.waitFor(() => expect(pushes.length).toBeGreaterThan(0), { timeout: 20_000 })
  pushes.length = 0
}

/** Run the quiet lap, then wait for the resumed turn to end and its readers to run. */
async function lapAndSettle(sid: string, mid: string): Promise<void> {
  _resetQuietDelivery()
  await deliverDueQuietNotes(Date.now())
  await vi.waitFor(async () => expect((await heldNoteState(mid)).state).toBe('delivered'), { timeout: 20_000 })
  await untilSessionSettled(sid)
  // The turn end's readers (unread mark, push, phase) run behind the result.
  await new Promise((r) => setTimeout(r, 2_000))
}

beforeAll(async () => {
  await fs.mkdir(WALNUT_HOME, { recursive: true })
  daemon = await createMockDaemon()
  sessionRunner.setTestDaemonUrl(`ws://127.0.0.1:${daemon.port}`)
  daemon.setCliCommand(MOCK_CLI)
  await startServer({ port: 0, dev: true })
  // A phone is paired, so a push that would go out reaches deliverPush.
  await updateConfig({ push_tokens: [{ token: 'd'.repeat(64), key_name: 'phone', platform: 'ios' }] } as never)
}, 120_000)

afterAll(async () => {
  sessionRunner.setTestDaemonUrl(undefined)
  await stopServer()
  await daemon?.stop()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
}, 60_000)

describe('due quiet notes resume a stopped task held for the user in a quiet turn', () => {
  it('NEED_ACTION: the session is resumed, the note is carried, and phase, status, unread mark, Recent and the phone stay as they were', async () => {
    const { taskId, sid } = await startOn('Waits on his answer')
    await updateTask(taskId, { phase: 'NEED_ACTION' })
    const report: StatusReport = { state: 'needs', ask: 'Pick the oven time', ask_own: { kind: 'spending', why: 'Only he can approve it' }, at: new Date().toISOString() } as StatusReport
    expect(await applyStatusAnswer(taskId, sid, report, Date.now())).toBe(true)
    for (let i = 0; i < 4; i++) await syncUserStatuses(null, Date.now() + 60_000)
    // Start from a read task, so a new unread mark would show.
    await updateTaskRaw(taskId, { unread: false } as never, { source: 'test' })
    await stop(sid)
    const before = await seen(taskId)
    expect(before).toMatchObject({ phase: 'NEED_ACTION', status: 'needs', unread: false })

    await pushesWork(taskId)
    const starts = startsOf(sid)
    await dueNote(sid, taskId, 'qm-resume-na', 'Paused your job. No reply needed.')
    await lapAndSettle(sid, 'qm-resume-na')

    // Resumed for the quiet row, which went out alone.
    expect(startsOf(sid)).toBeGreaterThan(starts)
    const state = await heldNoteState('qm-resume-na')
    expect(isQuietRowId(state.row ?? '')).toBe(true)
    const carried = (await readDeliveryLines(1)).filter((l) => l.step === 'carried' && (l as { ids?: string[] }).ids?.includes('qm-resume-na'))
    expect(carried).toHaveLength(1)
    expect(await getQueue(sid)).toEqual([])
    // Nothing the user sees moved.
    expect(await seen(taskId)).toEqual(before)
    expect(pushes).toEqual([])
  }, 180_000)

  it('snoozed: the same, the task stays snoozed and nothing is pushed', async () => {
    const { taskId, sid } = await startOn('Snoozed till next week')
    const day = new Date(Date.now() + 5 * 24 * 3_600_000).toISOString().slice(0, 10)
    await updateTaskRaw(taskId, { start_date: day, unread: false } as never, { source: 'test' })
    await stop(sid)
    const before = await seen(taskId)

    await pushesWork(taskId)
    const starts = startsOf(sid)
    await dueNote(sid, taskId, 'qm-resume-sz', 'Backup finished. No reply needed.')
    await lapAndSettle(sid, 'qm-resume-sz')

    expect(startsOf(sid)).toBeGreaterThan(starts)
    expect(isQuietRowId((await heldNoteState('qm-resume-sz')).row ?? '')).toBe(true)
    expect((await readDeliveryLines(1)).some((l) => l.step === 'carried' && (l as { ids?: string[] }).ids?.includes('qm-resume-sz'))).toBe(true)
    expect(await seen(taskId)).toEqual(before)
    expect((await getTask(taskId) as { start_date?: string }).start_date).toBe(day)
    expect(pushes).toEqual([])
  }, 180_000)
})
