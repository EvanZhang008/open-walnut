/**
 * Task status scenarios, end to end on a real server: after every step of a real flow, every
 * surface shows the same state (2026-10-30, the user, after a snoozed task still showed as a red
 * Needs you card on the Org page: "fix the real root cause, the foundation ... testing is the most
 * important thing"). One place decides (src/core/user-status.ts deriveUserStatus, stored as
 * task.user_status); this suite reads what each surface would show from the same server:
 *
 *   stored   task.user_status.state                       (the one decision)
 *   phone    GET /api/v1/tasks row's user_status.state    (iOS and the v1 projection)
 *   org      GET /api/v1/org/reports needs_you of its project (the Org page cards and counts)
 *   brief    briefSectionLines of its lead lists it under Needs you iff needs
 *   board    buildStatusBoard groups (the Board's Status view)
 *   web      taskUserState / taskNeedsAction               (the panel, phone strip, search rows)
 *   check    status_check finds nothing wrong with it      (src/core/status-consistency.ts)
 *
 * Flows: ask -> answer, snooze -> the date passes, park on CI -> the trigger fires, a report that
 * waits on the user, a worker done -> its lead, a finished task reopened, the task's own line set by
 * itself, its lead and a person. Only the Claude CLI is
 * mocked; session records are written directly, as the session runtime would.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fs from 'node:fs/promises'
import type { Server as HttpServer } from 'node:http'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-task-status-scenarios'))

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { addTask, getTask, listTasks, updateTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { createSessionRecord, getSessionByClaudeId, updateSessionRecord } from '../../src/core/session-tracker.js'
import { syncUserStatuses } from '../../src/core/user-status-sync.js'
import { applyReportPhase } from '../../src/core/sessions/report-phase.js'
import { applySessionPhase } from '../../src/core/phase.js'
import { readStatusReport } from '../../src/core/session-hooks/builtins.js'
import { briefSectionLines } from '../../src/core/sessions/brief.js'
import { checkStatuses } from '../../src/core/status-consistency.js'
import { createRoutine } from '../../src/core/routines/routines-core.js'
import { recheckDue } from '../../src/core/sessions/needs-recheck.js'
import { snoozeEndedMs } from '../../src/core/snooze.js'
import { buildStatusBoard } from '../../web/src/components/board/board-status-model.js'
import { taskNeedsAction, taskUserState } from '../../web/src/utils/session-status.js'
import { askAnswerText, shownState, type StatusReport } from '../../src/core/user-status.js'
import { readStatusReport } from '../../src/core/session-hooks/builtins.js'
import type { Task } from '../../src/core/types.js'
import { bus, EventNames } from '../../src/core/event-bus.js'
import { getSessionAutoContinue } from '../../src/core/session-auto-continue.js'

type State = 'needs' | 'read' | 'working' | 'waiting' | 'done'

let server: HttpServer
let port: number

async function v1<T>(p: string): Promise<T> {
  const res = await fetch(`http://localhost:${port}/api/v1${p}`)
  return await res.json() as T
}

/** Every surface's reading of one task, after a sync pass. */
/** What the consistency check found on the last read, for a failing step's message. */
let lastMismatches: string[] = []

async function surfaces(taskId: string, leadId: string): Promise<Record<string, State | boolean>> {
  await syncUserStatuses(null)
  const task = await getTask(taskId)
  const all = await listTasks()
  const lead = all.find((t) => t.id === leadId)!
  const { tasks: phoneRows } = await v1<{ tasks: { id: string; user_status?: { state: State } }[] }>('/tasks?include_done=1')
  const reports = await v1<{ rows: { project?: string; needs_you: number; to_read?: number }[] }>('/org/reports')
  // Needs you counts only what asks the user; To read is its own count (2026-11-19).
  const orgRow = reports.rows.find((r) => (r.project ?? '').toLowerCase() === (task.project ?? '').toLowerCase())
  const brief = briefSectionLines(lead, all)
  const board = buildStatusBoard({ ownerId: leadId, tasks: all as never, now: Date.now(), doneWindowDays: 30 })
  const boardState = (Object.keys(board.groups) as State[]).find((s) => board.groups[s].some((r) => r.task.id === taskId))
  const mismatches = (await checkStatuses(Date.now(), { settleMs: 0 })).filter((m) => m.taskId === taskId)
  lastMismatches = mismatches.map((m) => `${m.kind}: ${m.detail}`)
  return {
    stored: task.phase === 'COMPLETE' ? 'done' : task.user_status!.state,
    phone: task.phase === 'COMPLETE' ? 'done' : phoneRows.find((r) => r.id === taskId)?.user_status?.state ?? 'missing' as never,
    web: taskUserState(task as never),
    board: boardState ?? ('missing' as never),
    orgNeedsYou: (orgRow?.needs_you ?? 0) > 0,
    orgToRead: (orgRow?.to_read ?? 0) > 0,
    webNeedsYou: taskNeedsAction(task as never),
    briefNeedsYou: brief.needs.some((l) => l.includes(`id="${taskId}"`)),
    briefToRead: brief.needs.some((l) => l.includes('only something to read')),
    checkClean: mismatches.length === 0,
  }
}

/** All surfaces agree on `state`: the stored one, and where it is drawn (To read under Needs you,
 *  shownState); only a real ask is listed or counted as Needs you (webNeedsYou, orgNeedsYou,
 *  briefNeedsYou), and a task with only something to read is counted as To read instead. */
async function expectEverywhere(taskId: string, leadId: string, state: State, step: string): Promise<void> {
  const s = await surfaces(taskId, leadId)
  const shown = shownState(state)
  expect(s, `${step}${lastMismatches.length ? ` (check: ${lastMismatches.join('; ')})` : ''}`).toEqual({
    stored: state, phone: state, web: state, board: shown,
    orgNeedsYou: state === 'needs', orgToRead: state === 'read', webNeedsYou: state === 'needs',
    briefNeedsYou: state === 'needs', briefToRead: state === 'read', checkClean: true,
  })
}

const at = (offsetMs = 1_000) => new Date(Date.now() + offsetMs).toISOString()
const report = (r: Partial<StatusReport>): StatusReport => ({ at: at(), turn_ended_at: at(), ...r })

let teamSeq = 0

/**
 * What a record that says its CLI runs (or idles) names as that CLI: a live process, this test's
 * own. Walnut's stale-record sweep (session-tracker.ts fixStaleRecords, run by the capacity check
 * on a send and the health monitor's pull) rightly stops a 'running' or 'idle' record whose
 * process is gone, and on a loaded machine it landed between a step and its read ("stored
 * working, the facts say waiting/stuck", 2026-11-13).
 */
const LIVE_CLI = { pid: process.pid }

/** The answer an overloaded model endpoint gives, the way the CLI reports it. */
const OVERLOADED = 'API Error: 529 Overloaded'

/** A lead and one worker in a project of their own, the worker's session stopped after a turn. */
async function team(name: string): Promise<{ lead: Task; worker: Task; sid: string }> {
  const lead = (await addTask({ title: `${name} lead`, project: name })).task
  await updateTaskRaw(lead.id, { org_role: 'lead' } as never, { emitEvent: true })
  const worker = (await addTask({ title: `${name} worker`, project: name })).task
  await updateTask(worker.id, { parent_task_id: lead.id })
  // One per call: a retried test must not meet the session state of its first run (Walnut's retry budget).
  const sid = `sess-${name.toLowerCase()}-${++teamSeq}`
  await createSessionRecord(sid, worker.id, name)
  await updateSessionRecord(sid, { process_status: 'stopped' })
  await updateTaskRaw(worker.id, { session_id: sid } as never, { emitEvent: true })
  // Its first turn ran: a report only moves a task that started (a TODO stays not started).
  await updateTask(worker.id, { phase: 'IN_PROGRESS' })
  return { lead, worker, sid }
}

/** A message reaches its session and a turn runs, as the delivery path moves the phase. */
async function turnStarts(task: Task, sid: string, source: string, reopen = false): Promise<void> {
  await applySessionPhase(task.id, 'session:input', source, { sessionId: sid, ...(reopen ? { reopenTerminal: true } : {}) })
  await updateSessionRecord(sid, { process_status: 'running', ...LIVE_CLI })
}

/** A turn ends with this report, as the session runtime and report-phase.ts do it. */
async function turnEnds(task: Task, sid: string, r: Partial<StatusReport>): Promise<void> {
  await updateSessionRecord(sid, { process_status: 'stopped', pid: undefined })
  const rep = report(r)
  await updateTaskRaw(task.id, { status_report: rep }, { emitEvent: true })
  await applyReportPhase(task.id, sid, rep, Date.now())
}

beforeAll(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  // Walnut's own retry of a failed turn fires in a second here, not three minutes.
  process.env.WALNUT_AUTO_CONTINUE_DELAY_MS = '1000'
  // That retry really runs: the mock CLI resumes the session, and its "continue" turn fails with
  // this answer (tests/providers/mock-claude.mjs). Set before the server starts its local daemon,
  // whose CLIs inherit it.
  process.env.WALNUT_MOCK_CONTINUE_ERROR = OVERLOADED
  server = await startServer({ port: 0, dev: true })
  const addr = server.address()
  port = typeof addr === 'object' && addr ? addr.port : 0
})

afterAll(async () => {
  delete process.env.WALNUT_AUTO_CONTINUE_DELAY_MS
  delete process.env.WALNUT_MOCK_CONTINUE_ERROR
  await stopServer()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('every surface shows the same state after every step', () => {
  it('ask -> the user answers -> its turn runs', async () => {
    const { lead, worker, sid } = await team('Askflow')
    await turnEnds(worker, sid, { state: 'needs', ask: 'Pick the release name' })
    expect((await getTask(worker.id)).phase).toBe('NEED_ACTION')
    await expectEverywhere(worker.id, lead.id, 'needs', 'asked')
    // The user's answer starts a turn.
    await turnStarts(worker, sid, 'web')
    await expectEverywhere(worker.id, lead.id, 'working', 'answered, turn running')
  }, 120_000)

  it('snooze -> nothing asks the user -> the date passes -> it asks again, with a fresh re-check clock', async () => {
    const { lead, worker, sid } = await team('Snoozeflow')
    await turnEnds(worker, sid, { state: 'needs', ask: 'Sign in on the phone' })
    await expectEverywhere(worker.id, lead.id, 'needs', 'asked')
    const until = new Date(Date.now() + 6_000).toISOString()
    await updateTask(worker.id, { start_date: until })
    await expectEverywhere(worker.id, lead.id, 'waiting', 'snoozed')
    expect((await getTask(worker.id)).user_status?.snoozed).toMatchObject({ until, ask: 'Sign in on the phone' })
    // Its session ends another turn still asking: the snooze holds (a report cannot undo it).
    await turnEnds(worker, sid, { state: 'needs', ask: 'Sign in on the phone, snoozed or not' })
    await expectEverywhere(worker.id, lead.id, 'waiting', 'report while snoozed')
    // The date passes.
    await new Promise((r) => setTimeout(r, Math.max(0, Date.parse(until) - Date.now()) + 200))
    await expectEverywhere(worker.id, lead.id, 'needs', 'the date passed')
    const back = await getTask(worker.id)
    expect(back.user_status?.snoozed).toBeUndefined()
    // The 4-hour re-check counts from the date, not from the ask two weeks (here: seconds) ago.
    expect(recheckDue({ ...back, user_status: { ...back.user_status!, checkedAt: new Date(0).toISOString() } }, {
      nowMs: Date.now(), snoozeEndedMs: snoozeEndedMs(back, undefined, Date.now()),
    })).toBe(false)
  }, 120_000)

  it('a snoozed task\'s session raises it only with a stated reason', async () => {
    const { worker, sid } = await team('Letterflow')
    await updateTask(worker.id, { start_date: new Date(Date.now() + 3_600_000).toISOString() })
    const send = (extra: Record<string, unknown>) => fetch(`http://localhost:${port}/api/v1/human-inbox`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-walnut-caller-sid': sid },
      body: JSON.stringify({ type: 'review', subject: 'Review the plan', markdown: 'A or B?', ...extra }),
    })
    const refused = await send({})
    expect(refused.status).toBe(409)
    expect(JSON.stringify(await refused.json())).toContain('task_snoozed')
    expect((await send({ snooze_reason: 'short' })).status).toBe(409)
    const raised = await send({ snooze_reason: 'The vendor deadline moved to tomorrow morning' })
    expect(raised.status, await raised.clone().text()).toBe(201)
    // The reason leads the letter, so the user reads why it came before the date.
    const { id } = await raised.json() as { id: string }
    const stored = await fetch(`http://localhost:${port}/api/v1/human-inbox/${id}`).then((r) => r.text())
    expect(stored).toContain('raised now because: The vendor deadline moved')
    // The user asked for this one ("tell me when"): no reason needed. Its own subject, since the
    // same subject again within minutes is a duplicate (human-inbox/duplicate-letter.ts).
    expect((await send({ user_asked: true, subject: 'Review the revised plan' })).status).toBe(201)
  }, 120_000)

  it('a subtask of a snoozed task sleeps with it', async () => {
    const { lead, worker, sid } = await team('Inheritflow')
    await turnEnds(worker, sid, { state: 'needs', ask: 'Review the draft' })
    await updateTask(lead.id, { start_date: new Date(Date.now() + 3_600_000).toISOString() })
    await expectEverywhere(worker.id, lead.id, 'waiting', 'parent snoozed')
  }, 120_000)

  it('park on CI -> the trigger fires -> its turn runs', async () => {
    const { lead, worker, sid } = await team('Ciflow')
    await turnEnds(worker, sid, { state: 'waiting', waiting_kind: 'outside', waiting_on: 'The CI run on the release branch' })
    expect((await getTask(worker.id)).phase).toBe('WAITING')
    await expectEverywhere(worker.id, lead.id, 'waiting', 'parked on CI')
    // The trigger fires: its note reaches the session and a turn runs.
    await turnStarts(worker, sid, 'trigger')
    await expectEverywhere(worker.id, lead.id, 'working', 'fired')
  }, 120_000)

  it('a report that waits on the user is Needs you, never a park', async () => {
    const { lead, worker, sid } = await team('Userwaitflow')
    await turnEnds(worker, sid, { state: 'waiting', waiting_kind: 'other', waiting_on: 'you: the meeting notes and the deadline' })
    expect((await getTask(worker.id)).phase).toBe('NEED_ACTION')
    await expectEverywhere(worker.id, lead.id, 'needs', 'waits on the user')
  }, 120_000)

  // 2026-11-01 org review: a worker whose own words said the next move was its lead's (written
  // with a full-width colon, then "it waits for your call") read Needs you while its lead held the
  // same questions. The next move belongs to its lead or another task: Waiting on it, everywhere.
  it('a report that waits on its lead or another task is Waiting on it, whatever it says of the user', async () => {
    for (const [name, line, kind] of [
      ['Leadwaitflow', 'lead\uff1a the lead brings you four open questions; it waits for your call', 'lead'],
      ['Taskwaitflow', 'task: the review task asks you to pick a date, then I go on', 'task'],
      // The same wait written as an ask (2026-11-01: a worker's land ask to its lead read Needs you).
      ['Leadaskflow', 'ASK lead\uff1a merge these fixes and rerun the new-user flow on the Mac', 'lead'],
    ] as const) {
      const { lead, worker, sid } = await team(name)
      const r = readStatusReport(line.startsWith('ASK ')
        ? `FOR_USER_STATE: needs-you\nFOR_USER_ASK: ${line.slice(4)}`
        : `FOR_USER_STATE: waiting\nFOR_USER_WAITING_ON: ${line}`)!
      expect(r.waiting_kind).toBe(kind)
      await turnEnds(worker, sid, r)
      expect((await getTask(worker.id)).phase, name).toBe('WAITING')
      await expectEverywhere(worker.id, lead.id, 'waiting', `waits on its ${kind}`)
    }
  }, 120_000)

  it('a worker done -> waits on its lead, not on the user', async () => {
    const { lead, worker, sid } = await team('Doneflow')
    await turnEnds(worker, sid, { state: 'done', now: 'Shipped the fix.' })
    await expectEverywhere(worker.id, lead.id, 'waiting', 'done, on its lead')
    expect((await getTask(worker.id)).user_status?.kind).toBe('lead')
  }, 120_000)

  // 2026-11-09, the CEO for the user: two sessions failed on ECONNRESET, Walnut's own retries failed
  // too, and both read Needs you with "Retry it or open it". Retrying what an agent broke is never his.
  // A dropped connection (ECONNRESET) waits on the endpoint instead (sessions/endpoint-wait.ts); its
  // give-up goes the same way (tests/core/sessions/session-error-owner.test.ts).
  it('a turn fails on an overloaded answer -> Walnut retries it -> the retry fails too -> its lead retries, never the user', async () => {
    const { lead, worker, sid } = await team('Resetflow')
    await turnStarts(worker, sid, 'web-ui')
    // The CLI's own result of a turn names its turn (turnGen); the failure this test writes does not.
    let cliFailed = false
    bus.subscribe('test-resetflow-cli-result', (e) => {
      const d = e.data as { sessionId?: string; isError?: boolean; turnGen?: number }
      if (d.sessionId === sid && d.isError && typeof d.turnGen === 'number') cliFailed = true
    }, { global: true, interest: [EventNames.SESSION_RESULT] })
    try {
      await updateSessionRecord(sid, { process_status: 'error', errorMessage: OVERLOADED, pid: undefined })
      bus.emit(EventNames.SESSION_RESULT, { sessionId: sid, taskId: worker.id, result: OVERLOADED, isError: true }, ['*'], { source: 'session-runner' })
      await expect.poll(async () => (await getTask(worker.id)).phase, { timeout: 10_000 }).toBe('NEED_ACTION')
      expect(getSessionAutoContinue()?.retryAt(sid)).toBeGreaterThan(Date.now())
      await expectEverywhere(worker.id, lead.id, 'waiting', 'Walnut retries it')
      expect((await getTask(worker.id)).user_status).toMatchObject({ kind: 'machine', waitingOn: expect.stringContaining('Walnut, retrying its failed turn by itself') })
      // The retry goes out and its turn really runs in the CLI, which fails it the same way
      // (WALNUT_MOCK_CONTINUE_ERROR): no retry is left, so it is its lead's. The test waits for that
      // turn's own result; a failure written beside the live retry raced the retry's real answer, and
      // on a busy machine the answer landed last and cleared the error (CI, 2026-11-13).
      await expect.poll(() => getSessionAutoContinue()?.firedCount(sid), { timeout: 15_000 }).toBe(1)
      await expect.poll(() => cliFailed, { timeout: 30_000 }).toBe(true)
    } finally {
      bus.unsubscribe('test-resetflow-cli-result')
    }
    // The failed turn and its process ending settle in a few writes (phase, record, status sync);
    // every surface reads its lead's once they have, whatever their order.
    await vi.waitFor(async () => {
      expect((await getTask(worker.id)).phase).toBe('NEED_ACTION')
      expect((await getSessionByClaudeId(sid))?.process_status).toBe('error')
      expect(getSessionAutoContinue()?.retryAt(sid)).toBeNull()
      await expectEverywhere(worker.id, lead.id, 'waiting', 'its lead retries it')
      expect((await getTask(worker.id)).user_status).toMatchObject({
        kind: 'lead', waitingOn: `Its lead, to retry it: its session failed again after Walnut's own retry (${OVERLOADED})`,
      })
    }, { timeout: 15_000, interval: 250 })
    // An error only the user can fix still reaches him. Written again on each read: a late write of
    // the ended retry (its process end) may land after it, and only the record's error is under test.
    await vi.waitFor(async () => {
      await updateSessionRecord(sid, { errorMessage: 'Invalid API key \u00b7 Please run /login' })
      await expectEverywhere(worker.id, lead.id, 'needs', 'a sign-in is his')
    }, { timeout: 10_000, interval: 250 })
  }, 120_000)

  // 2026-11-02, the user, on a task parked on its own build: "if it is runnig it shoud be i
  // progress right?", "it is working". Its own build is its work: Working everywhere, parked or not.
  it('parked on its own build with its session idle -> Working everywhere -> the build ends', async () => {
    const { lead, worker, sid } = await team('Ownbuildflow')
    await updateSessionRecord(sid, { process_status: 'idle', ...LIVE_CLI })
    // The trigger on the build parks it (trigger_create wait:true), then its turn ends saying so.
    await createRoutine({
      name: 'Ownbuildflow build watch', schedule: { kind: 'every', everyMs: 600_000 },
      check: { run: `echo '{"fire": false}'`, host: '__local__' },
      executor: { type: 'session', config: { target: worker.id, prompt: 'The build finished: read its result.' } },
    } as never)
    await updateTask(worker.id, { phase: 'WAITING', wait_until: at(2 * 60 * 60_000) } as never)
    const r = readStatusReport('FOR_USER_STATE: working\nFOR_USER_NOW: The build of my change is running')!
    await updateTaskRaw(worker.id, { status_report: { ...r, at: at(), turn_ended_at: at() } }, { emitEvent: true })
    expect((await getTask(worker.id)).phase).toBe('WAITING')
    await expectEverywhere(worker.id, lead.id, 'working', 'its own build runs')
    // Written as a wait of its own work, the same.
    const own = readStatusReport('FOR_USER_STATE: waiting\nFOR_USER_WAITING_ON: own: the build of my change')!
    await updateTaskRaw(worker.id, { status_report: { ...own, at: at(2_000), turn_ended_at: at(2_000) } }, { emitEvent: true })
    await expectEverywhere(worker.id, lead.id, 'working', 'waits on its own build')
    // The build ends: the trigger fires and a turn runs.
    await turnStarts(worker, sid, 'trigger')
    await expectEverywhere(worker.id, lead.id, 'working', 'fired')
  }, 120_000)

  // 2026-11-02, the user: finished work under Waiting "looks kike they are waiting for my
  // input". Something to read with nothing asked is To read, drawn under Needs you (2026-11-03: "I
  // dont wnat serpeate to read"), never Waiting.
  it('a turn that answered the user -> To read under Needs you everywhere -> the user writes again', async () => {
    const { lead, worker, sid } = await team('Readflow')
    await turnEnds(worker, sid, { state: 'waiting', waiting_kind: 'outside', waiting_on: 'the code review', answered_person: true })
    expect((await getTask(worker.id)).phase).toBe('NEED_ACTION')
    await expectEverywhere(worker.id, lead.id, 'read', 'answered the user')
    expect((await getTask(worker.id)).user_status).toMatchObject({ toRead: 'answer', category: 'look' })
    // Snoozed, it sleeps under Waiting.
    await updateTask(worker.id, { start_date: '2099-01-01' } as never)
    await expectEverywhere(worker.id, lead.id, 'waiting', 'to read, snoozed')
    await updateTask(worker.id, { start_date: '' } as never)
    await turnStarts(worker, sid, 'web')
    await expectEverywhere(worker.id, lead.id, 'working', 'the user wrote again')
  }, 120_000)

  it('a finished task reads Done, and reopened it is working again', async () => {
    const { lead, worker, sid } = await team('Reopenflow')
    await updateTask(worker.id, { phase: 'COMPLETE' })
    await expectEverywhere(worker.id, lead.id, 'done', 'completed')
    // A message from the user reopens it and runs a turn.
    await turnStarts(worker, sid, 'web', true)
    await expectEverywhere(worker.id, lead.id, 'working', 'reopened')
  }, 120_000)

  it('each task writes what it waits on next; its lead may change it; its own next report replaces that', async () => {
    const { lead, worker, sid } = await team('Lineflow')
    const leadSid = 'sess-lineflow-lead'
    await createSessionRecord(leadSid, lead.id, 'Lineflow')
    const line = async () => {
      await syncUserStatuses(new Set([worker.id]))
      return (await getTask(worker.id)).user_status
    }
    const put = (body: unknown, caller?: string) => fetch(`http://localhost:${port}/api/v1/tasks/${worker.id}/report`, {
      method: 'PUT', headers: { 'content-type': 'application/json', ...(caller ? { 'x-walnut-caller-sid': caller } : {}) },
      body: JSON.stringify(body),
    })
    // Its own turn-end report: the ask, by itself.
    await turnEnds(worker, sid, { state: 'needs', ask: 'Pick A or B for the parser output' })
    expect((await line())?.line).toMatchObject({ text: 'Pick A or B for the parser output', by: 'self' })
    await expectEverywhere(worker.id, lead.id, 'needs', 'its own ask')
    // Its lead changes it: waiting on the lead to land it. Recorded as the lead's, the phase follows.
    const set = await put({ state: 'waiting', waiting_kind: 'lead', waiting_on: 'Its lead, to land commit abc123' }, leadSid)
    expect(set.status, await set.clone().text()).toBe(200)
    expect((await getTask(worker.id)).phase).toBe('WAITING')
    expect(await line()).toMatchObject({ state: 'waiting', kind: 'lead', line: { text: 'Its lead, to land commit abc123', by: `task:${lead.id}`, byName: 'Lineflow lead' } })
    await expectEverywhere(worker.id, lead.id, 'waiting', 'its lead changed it')
    // Needs you always names the ask, whoever sets it.
    expect((await put({ state: 'needs' }, leadSid)).status).toBe(400)
    expect((await put({ state: 'waiting' }, leadSid)).status).toBe(400)
    // A person sets it.
    expect((await put({ state: 'needs', ask: 'Sign the release form' })).status).toBe(200)
    const byPerson = await line()
    expect(byPerson?.line, JSON.stringify({ phase: (await getTask(worker.id)).phase, byPerson, report: (await getTask(worker.id)).status_report })).toMatchObject({ text: 'Sign the release form', by: 'human' })
    // Its own next report replaces the change.
    await turnStarts(worker, sid, 'web')
    await turnEnds(worker, sid, { state: 'needs', ask: 'Review the draft' })
    expect((await line())?.line).toMatchObject({ text: 'Review the draft', by: 'self' })
  }, 120_000)

  it('an ask in a one-click shape reaches every reader, from the task itself or its lead', async () => {
    const { lead, worker, sid } = await team('Askflow')
    const leadSid = 'sess-askflow-lead'
    await createSessionRecord(leadSid, lead.id, 'Askflow')
    const stored = async () => {
      await syncUserStatuses(new Set([worker.id]))
      return (await getTask(worker.id)).user_status
    }
    // Its own turn-end self-report, read the way the session runtime reads it.
    const own = readStatusReport([
      'FOR_USER_STATE: needs-you',
      'FOR_USER_ASK: Which plan do we run first?',
      'FOR_USER_ASK_OWN: irreversible: the plan decides which work is dropped',
      'FOR_USER_ASK_KIND: single',
      'FOR_USER_ASK_OPTIONS: Fix the sync first (recommended) | Ship the new view',
      'FOR_USER_ASK_MORE: The sync bug loses edits.',
    ].join('\n'))!
    await turnEnds(worker, sid, own)
    const form = { summary: 'Which plan do we run first?', kind: 'single', more: 'The sync bug loses edits.',
      options: [{ id: 'o1', label: 'Fix the sync first', recommended: true }, { id: 'o2', label: 'Ship the new view' }] }
    expect(await stored()).toMatchObject({ state: 'needs', ask: 'Which plan do we run first?', askForm: form })
    await expectEverywhere(worker.id, lead.id, 'needs', 'its own one-click ask')
    const { tasks: phoneRows } = await v1<{ tasks: { id: string; user_status?: { askForm?: unknown } }[] }>('/tasks')
    expect(phoneRows.find((r) => r.id === worker.id)?.user_status?.askForm).toEqual(form)
    // Its lead rewrites it; a bad shape is refused and changes nothing.
    const put = (body: unknown) => fetch(`http://localhost:${port}/api/v1/tasks/${worker.id}/report`, {
      method: 'PUT', headers: { 'content-type': 'application/json', 'x-walnut-caller-sid': leadSid }, body: JSON.stringify(body),
    })
    // A choice with nothing to pick (one option is a valid single: one button, ask-choice-count.ts).
    const badRes = await put({ state: 'needs', ask: 'Pick one', ask_kind: 'single', ask_options: [] })
    expect(badRes.status).toBe(400)
    expect((await stored())?.askForm).toEqual(form)
    // A Needs you its lead puts on the user names which of their kinds it is, or changes nothing.
    expect((await put({ state: 'needs', ask: 'Ship the sync fix today?', ask_kind: 'yes_no' })).status).toBe(409)
    expect((await stored())?.askForm).toEqual(form)
    const why = { ask_more: 'The sync bug loses edits; the fix passed its tests on the staging server.', user_kind: 'outward', user_kind_why: 'It deploys a fix to the live server' }
    // Bare [Yes] [No] keys say nothing of what a click does: refused, nothing changed (ask-clarity.ts bareCardRefusal).
    expect((await put({ state: 'needs', ask: 'Ship the sync fix today?', ask_kind: 'yes_no', ...why })).status).toBe(409)
    expect((await stored())?.askForm).toEqual(form)
    expect((await put({ state: 'needs', ask: 'Ship the sync fix today?', ask_kind: 'single', ask_options: ['Ship the sync fix today', 'Wait until tomorrow'], ...why })).status).toBe(200)
    expect(await stored()).toMatchObject({ askForm: { summary: 'Ship the sync fix today?', kind: 'single' }, line: { by: `task:${lead.id}` } })
    // The answer goes in as one message and its turn runs; the next report has no ask.
    const shipped = (await stored())!.askForm!
    expect(askAnswerText(shipped, { picked: [shipped.options![0]!.id] })).toBe('Answer to "Ship the sync fix today?": Ship the sync fix today')
    await turnStarts(worker, sid, 'web')
    await turnEnds(worker, sid, { state: 'working', next: 'Deploy the sync fix' })
    expect((await stored())?.askForm).toBeUndefined()
  }, 120_000)
})
