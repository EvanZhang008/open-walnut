/**
 * On a real server with only the CLI faked: a task's session sets its own line with task_report_set
 * (PUT /api/v1/tasks/:id/report, its own caller id) during a turn, and that turn's status answer reads
 * a needs ask out of the turn's chat; the task still reads what it wrote, and its phase follows that
 * (src/core/sessions/own-ask-write.ts ownWriteOfTurn; 2026-12-09, twice in a task).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fs from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-own-report-write-turn-end'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { addTask, getTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { sessionRunner } from '../../src/providers/claude-code-session.js'
import { askStatus, settleStatusQuestion } from '../../src/core/sessions/status-question.js'
import { createSessionRecord, updateSessionRecord } from '../../src/core/session-tracker.js'
import { noteTurnEnd } from '../../src/core/sessions/turn-ends.js'

const SID = '4c5d6e7f-8091-4a23-b4c5-d6e7f8091a2b'
const WAITING_ON = 'The nursery calls back on Friday at 10:00 about the hedge delivery'
// The turn's chat held a reminder; the side question read it as an ask ("Take the nursery's call on Friday at 10:00, ok?").
const ANSWER = 'FOR_USER_STATE: needs-you\nFOR_USER_ASK: \u5468\u4e94 10:00 \u63a5\u82d7\u5703\u6765\u7535\uff0c\u53ef\u4ee5\u5417\uff1f\nFOR_USER_ASK_OWN: user_own: his own phone call\nFOR_USER_NOW: Set a reminder for the call.'

let base = ''
let taskId = ''

beforeAll(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  const server = await startServer({ port: 0, dev: true })
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  taskId = (await addTask({ title: 'Order the hedge plants', project: 'Garden' })).task.id
  await createSessionRecord(SID, taskId, 'Garden', WALNUT_HOME)
  await updateTaskRaw(taskId, { phase: 'IN_PROGRESS', session_id: SID }, { source: 'test' })
})

afterAll(async () => {
  await settleStatusQuestion(SID, 10_000)
  ;(sessionRunner as unknown as { sessions: Map<string, unknown> }).sessions.delete(SID)
  await stopServer()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('a line the task wrote itself in its turn', () => {
  it('is what the task reads after that turn\'s status answer, and moves its phase', async () => {
    noteTurnEnd(SID, Date.now() - 60_000)
    await updateSessionRecord(SID, { process_status: 'running' })
    const put = await fetch(`${base}/api/v1/tasks/${taskId}/report`, {
      method: 'PUT', headers: { 'content-type': 'application/json', 'x-walnut-caller-sid': SID },
      body: JSON.stringify({ state: 'waiting', waiting_kind: 'outside', waiting_on: WAITING_ON }),
    })
    expect(put.status).toBe(200)
    await updateSessionRecord(SID, { process_status: 'idle' })
    const end = Date.now() + 500
    noteTurnEnd(SID, end)
    const fake = { sessionId: SID, askSideQuestion: vi.fn(async () => ANSWER), detach: () => {}, kill: () => {}, get active() { return false } }
    ;(sessionRunner as unknown as { sessions: Map<string, unknown> }).sessions.set(SID, fake)
    expect(await askStatus(taskId, SID, end)).toBe(true)
    // The unclear-ask check may ask once more (unclear-ask.ts); the own write stands either way.
    expect(fake.askSideQuestion).toHaveBeenCalled()

    const t = await getTask(taskId)
    expect(t.status_report).toMatchObject({ state: 'waiting', waiting_kind: 'outside', waiting_on: WAITING_ON, session_id: SID })
    expect(t.status_report?.ask).toBeUndefined()
    expect(t.phase).toBe('WAITING')
    // The status the board and the phone read, as its sync writes it (about 2 s later in a running server).
    await (await import('../../src/core/user-status-sync.js')).syncUserStatuses(new Set([taskId]))
    const v1 = (await (await fetch(`${base}/api/v1/tasks/${taskId}`)).json()) as { task?: { user_status?: Record<string, unknown> }; user_status?: Record<string, unknown> }
    const status = v1.task?.user_status ?? v1.user_status ?? {}
    expect(status.ask).toBeUndefined()
    expect(status.state).toBe('waiting')
    expect(JSON.stringify(status)).toContain('The nursery calls back')
  })

  // 2026-12-25, a top-level task: after its turn its idle session's stream gained a few lines, which dated
  // the row; the reconcile took that for a new turn, asked, and stored "lead: ..." over its own words. With
  // no lead above it that read as an ask of the user, which the re-check and its VP reminded it of all day.
  it('stands while no turn ends, and its next turn\'s "lead" answer is a wait on another task, never Needs you', async () => {
    const { runStatusReconcile, __resetStatusReconcile } = await import('../../src/core/sessions/status-reconcile.js')
    const { syncUserStatuses } = await import('../../src/core/user-status-sync.js')
    const { applySnapshot, setSnapshotModeForTests } = await import('../../src/core/session-snapshot-apply.js')
    const { getSessionByClaudeId } = await import('../../src/core/session-tracker.js')
    const answer = vi.fn(async () => 'FOR_USER_STATE: waiting\nFOR_USER_WAITING_ON: lead: the platform lead swaps the plugin, nothing for you to do')
    ;(sessionRunner as unknown as { sessions: Map<string, unknown> }).sessions.set(SID, { sessionId: SID, askSideQuestion: answer, detach: () => {}, kill: () => {}, get active() { return false }, setProcessStatusFromReconciler: () => {} })
    setSnapshotModeForTests('enforce')
    await __resetStatusReconcile()
    const about = (await getTask(taskId)).status_report!.turn_ended_at!
    await updateSessionRecord(SID, { process_status: 'idle', last_status_change: about, consumedOffset: 1_000, pid: process.pid })
    const read = (v: number, endOffset: number) => applySnapshot(SID, { v, cliState: 'idle', turnActive: false, pendingPermission: null, gatingBgCount: 0, teamActive: false, lastResult: { isError: false, endOffset }, pid: process.pid, exitCode: null }, 'test')
    const later = Date.now() + 70 * 60_000

    expect((await read(1_400, 1_000)).outcome).toBe('applied')
    expect((await getSessionByClaudeId(SID))?.last_status_change).toBe(about)
    expect(await runStatusReconcile(later)).toEqual([])
    expect(answer).not.toHaveBeenCalled()
    expect((await getTask(taskId)).status_report?.waiting_on).toBe(WAITING_ON)

    // A turn that ended while nobody listened (the server was down) is still asked for.
    await updateTaskRaw(taskId, (cur) => ({ status_report: { ...cur.status_report!, turn_ended_at: new Date(Date.now() - 60 * 60_000).toISOString(), at: new Date(Date.now() - 60 * 60_000).toISOString(), own_write_at: new Date(Date.now() - 61 * 60_000).toISOString() } }), { source: 'test' })
    expect((await read(3_000, 2_900)).outcome).toBe('applied')
    expect(await runStatusReconcile(later)).toEqual([taskId])
    expect(answer).toHaveBeenCalled()
    await syncUserStatuses(new Set([taskId]))
    const t = await getTask(taskId)
    expect(t.status_report).toMatchObject({ state: 'waiting', waiting_kind: 'lead' })
    expect(t.phase).toBe('WAITING')
    expect(t.user_status).toMatchObject({ state: 'waiting', kind: 'task', waitingOn: 'the platform lead swaps the plugin, nothing for you to do' })
    expect(t.user_status?.ask).toBeUndefined()
  })
})
