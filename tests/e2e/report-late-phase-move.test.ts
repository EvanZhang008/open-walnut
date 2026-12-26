/**
 * The phase move a report causes is that report's own, however long after the report it is written
 * (src/core/user-status.ts reportIsCurrent, reportWithOwnMove).
 *
 * The incident of 2026-12-26, on invented garden data: a turn ended asking a decision an open letter
 * already asked, and named that letter. On a busy machine the phase move that followed the stored
 * answer landed 9 s after the answer was stamped, so the answer read as older than its own move, was
 * dropped, and the task asked the user the same decision a second time.
 *
 * `moveLate` moves the clock on by 9 s the moment the report is stored, before its phase move.
 *
 * What's real: server, task store, inbox, threads store, the report route, the store of a status
 * answer, its phase move and the status sync. Mocked: constants, the Claude CLI (no session runs), the
 * send into a session, and the clock between the two writes.
 */
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest'
import fs from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-report-late-phase-move-e2e'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())
vi.mock('../../src/core/session-message-queue.js', async (orig) => ({
  ...(await orig() as object),
  sendMessageToSession: vi.fn(async () => ({ queued: true })),
}))

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { bus, EventNames } from '../../src/core/event-bus.js'
import { applySessionPhase } from '../../src/core/phase.js'
import { addTask, getTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { sessionRunner } from '../../src/providers/claude-code-session.js'
import { createSessionRecord, updateSessionRecord } from '../../src/core/session-tracker.js'
import { writeThreadsFor } from '../../src/core/org/threads-store.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'
import { ensureProjectLead } from '../../src/core/org/org-store.js'
import { SessionHealthMonitor } from '../../src/core/session-health-monitor.js'
import { syncUserStatuses, settleUserStatusSync } from '../../src/core/user-status-sync.js'
import { reportIsCurrent } from '../../src/core/user-status.js'
import { applyStatusAnswer } from '../../src/core/sessions/status-question.js'
import { readStatusReport } from '../../src/core/session-hooks/builtins.js'
import { sendLetter } from '../../src/core/human-inbox/store.js'
import type { NewLetter } from '../../src/core/human-inbox/types.js'
import type { Task, TaskPhase } from '../../src/core/types.js'
import { log } from '../../src/logging/index.js'

const PROJECT = 'Allotment'
const LATE_MS = 9_000
const WHY = 'Seed sown this week cannot be taken back out of the bed'
const MORE = 'The beds are dug and the seed is on the bench. I recommend sowing on Saturday while the soil is still workable; waiting means a later harvest.'

let base = ''
let n = 0
let lead = ''
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString()

async function call(method: string, p: string, body: unknown, sid?: string): Promise<{ status: number; text: string }> {
  const res = await fetch(`${base}${p}`, { method, headers: { 'content-type': 'application/json', ...(sid ? { 'x-walnut-caller-sid': sid } : {}) }, body: JSON.stringify(body) })
  return { status: res.status, text: await res.text() }
}

interface Worker { id: string; sid: string; title: string }
/** A task in `phase` with an idle session of its own. */
async function worker(title: string, phase: TaskPhase = 'IN_PROGRESS'): Promise<Worker> {
  n += 1
  const id = (await addTask({ title, project: PROJECT, parent_task_id: lead } as never)).task.id
  const sid = `${String(n).padStart(8, '0')}-aaaa-4bbb-8ccc-dddddddddddd`
  await createSessionRecord(sid, id, PROJECT, WALNUT_HOME)
  await updateSessionRecord(sid, { process_status: 'idle' } as never)
  await updateTaskRaw(id, { phase, session_id: sid } as never, { source: 'test' })
  ;(sessionRunner as unknown as { sessions: Map<string, unknown> }).sessions.set(sid, { sessionId: sid, askSideQuestion: vi.fn(async () => ''), detach: () => {}, kill: () => {}, get active() { return false } })
  return { id, sid, title }
}

/** `run` with the clock 9 s on from the moment the task's report is stored: its phase move lands late. */
async function moveLate<T>(s: Worker, run: () => Promise<T>): Promise<T> {
  const real = Date.now.bind(Date)
  let skew = 0
  const now = vi.spyOn(Date, 'now').mockImplementation(() => real() + skew)
  bus.subscribe('test-report-stored', (e) => {
    const d = e.data as { task?: Task; fields?: string[] }
    if (e.name === EventNames.TASK_UPDATED && d.task?.id === s.id && d.fields?.includes('status_report')) skew = LATE_MS
  }, { global: true })
  try {
    const out = await run()
    expect(skew, 'the report was stored').toBe(LATE_MS)
    return out
  } finally {
    bus.unsubscribe('test-report-stored')
    now.mockRestore()
  }
}

/** The status answer of a turn that just ended, as its FOR_USER lines. */
const turnEnds = (s: Worker, lines: string) =>
  applyStatusAnswer(s.id, s.sid, readStatusReport(lines)!, Date.now(), { bound: { sid: s.sid, since: new Date().toISOString() } })
const asks = (s: Worker, more = '') =>
  `FOR_USER_STATE: needs-you\nFOR_USER_ASK: ${s.title} cannot start until you have said how.\nFOR_USER_ASK_OWN: irreversible: ${WHY}\nFOR_USER_NOW: ready to start${more}`

async function settle(): Promise<void> {
  for (let i = 0; i < 4; i++) await syncUserStatuses(null, Date.now() + 60_000)
  await settleUserStatusSync()
}
/** The report was stamped more than the clock slack before the phase move it caused. */
async function movedLate(s: Worker, phase: TaskPhase): Promise<Task> {
  const t = await getTask(s.id)
  expect(t.phase).toBe(phase)
  expect(Date.parse(t.phase_changed_at!) - Date.parse(t.status_report!.at)).toBeGreaterThan(8_000)
  return t
}
const current = (t: Task) => reportIsCurrent({ report: t.status_report, phaseChangedAt: t.phase_changed_at })
const info = vi.spyOn(log.task, 'info')
const saidNeeds = (s: Worker) => info.mock.calls.filter(([m, d]) => m === 'user-status: now needs you' && (d as { taskId?: string }).taskId === s.id)

beforeAll(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  vi.spyOn(sessionRunner as unknown as { processNext(sessionId: string, mode?: string): Promise<void> }, 'processNext').mockResolvedValue(undefined)
  vi.spyOn(SessionHealthMonitor.prototype, 'start').mockImplementation(() => {})
  const server = await startServer({ port: 0, dev: true })
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  lead = (await ensureProjectLead(PROJECT)).id
}, 120_000)

afterEach(() => { bus.unsubscribe('test-report-stored') })

afterAll(async () => {
  await stopServer()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('a report whose own phase move lands 9 s after it was stamped', () => {
  it('names an open letter: the task waits on that letter and never reads Needs you', async () => {
    const l = await sendLetter({ subject: 'Set a new greenhouse door code', type: 'review', markdown: 'The greenhouse door code has run out. Please set a new one.', sender: { sessionId: 'external', host: 'local' }, credentialAsk: { host: '__local__', kind: 'login' } } as NewLetter)
    const s = await worker('Tomato upload', 'WAITING')
    expect(await moveLate(s, () => turnEnds(s, asks(s, `\nFOR_USER_ASK_SAME: ${l.id}`)))).toBe(true)
    await settle()
    const t = await movedLate(s, 'NEED_ACTION')
    expect(t.user_status).toMatchObject({ state: 'waiting', sameAsk: { id: l.id, letter: true } })
    expect(t.user_status?.ask).toBeUndefined()
    expect(saidNeeds(s)).toEqual([])
  })

  it('names a card of its lead: the task waits on that card', async () => {
    const id = 'th-00aa11bb22cc'
    const card = {
      id, title: 'Sow the beans', titled: true, ask: 'Sow the beans on Saturday?', state: 'needs', askId: 'ask-beans', tasks: [], needsAt: ago(30), createdAt: ago(31), updatedAt: ago(30), by: `task:${lead}`,
      reply: 'The details are on this card. Say which you want.', replyAt: ago(30), reply_by: `task:${lead}`,
      opener: { text: 'A decision about the beds.', at: ago(31), from: 'node', by: `task:${lead}` }, messages: [],
    } as unknown as OrgThread
    await writeThreadsFor(lead, (cur) => ({ file: { ...cur, threads: [...cur.threads, card] }, out: null, changed: { kind: 'updated', threadId: id } }))
    const s = await worker('Bean sowing')
    expect(await moveLate(s, () => turnEnds(s, asks(s, `\nFOR_USER_ASK_SAME: ${id}`)))).toBe(true)
    await settle()
    const t = await movedLate(s, 'NEED_ACTION')
    expect(t.status_report?.decision_owner).toMatchObject({ taskId: lead, thread: id })
    expect(t.user_status).toMatchObject({ state: 'waiting', sameAsk: { id: lead } })
    expect(saidNeeds(s)).toEqual([])
  })

  it('names another task that asks him: the task waits on that task', async () => {
    const owner = await worker('Path digging')
    const put = await call('PUT', `/api/v1/tasks/${owner.id}/report`, { state: 'needs', ask: 'Cover the paths with bark or straw?', user_kind: 'irreversible', user_kind_why: WHY, ask_more: MORE }, owner.sid)
    expect(put.status, put.text).toBe(200)
    await settle()
    const s = await worker('Path edging')
    expect(await moveLate(s, () => turnEnds(s, asks(s, `\nFOR_USER_ASK_SAME: ${owner.id}`)))).toBe(true)
    await settle()
    const t = await movedLate(s, 'NEED_ACTION')
    expect(t.user_status).toMatchObject({ state: 'waiting', sameAsk: { id: owner.id } })
    expect(saidNeeds(s)).toEqual([])
  })

  it('asks him itself: its words and options are what he is shown', async () => {
    const s = await worker('Hedge cutting')
    expect(await moveLate(s, () => turnEnds(s, asks(s, '\nFOR_USER_ASK_KIND: single\nFOR_USER_ASK_OPTIONS: Cut in May (recommended) | Cut in August')))).toBe(true)
    await settle()
    const t = await movedLate(s, 'NEED_ACTION')
    expect(t.user_status).toMatchObject({ state: 'needs', ask: 'Hedge cutting cannot start until you have said how.' })
    expect(t.user_status?.askForm?.options?.map((o) => o.label)).toEqual(['Cut in May', 'Cut in August'])
  })

  it('waits on something outside: its wait words are shown', async () => {
    const s = await worker('Frost watch')
    expect(await moveLate(s, () => turnEnds(s, 'FOR_USER_STATE: waiting\nFOR_USER_WAITING_ON: outside: the last frost of the spring\nFOR_USER_NOW: the seedlings are ready'))).toBe(true)
    await settle()
    const t = await movedLate(s, 'WAITING')
    expect(t.user_status).toMatchObject({ state: 'waiting', waitingOn: 'the last frost of the spring' })
  })

  it('set through the report route: its words are shown too', async () => {
    const s = await worker('Pond digging')
    const put = await moveLate(s, () => call('PUT', `/api/v1/tasks/${s.id}/report`, { state: 'waiting', waiting_kind: 'outside', waiting_on: 'the liner delivery' }, s.sid))
    expect(put.status, put.text).toBe(200)
    await settle()
    const t = await movedLate(s, 'WAITING')
    expect(t.user_status).toMatchObject({ state: 'waiting', waitingOn: 'the liner delivery' })
  })
})

describe('a phase someone else moves after the report\'s own late move', () => {
  const parked = async (title: string): Promise<Worker> => {
    const s = await worker(title)
    await moveLate(s, () => turnEnds(s, 'FOR_USER_STATE: waiting\nFOR_USER_WAITING_ON: outside: the seed order\nFOR_USER_NOW: the beds are ready'))
    expect(current(await movedLate(s, 'WAITING'))).toBe(true)
    return s
  }

  it('a person moves it: the report is stale', async () => {
    const s = await parked('Seed buying')
    const put = await call('PATCH', `/api/tasks/${s.id}`, { phase: 'NEED_ACTION' })
    expect(put.status, put.text).toBe(200)
    const t = await getTask(s.id)
    expect(t.phase).toBe('NEED_ACTION')
    expect(current(t)).toBe(false)
  })

  it('a new turn starts: the report is stale, and stays so when that turn ends', async () => {
    const s = await parked('Seed sorting')
    await applySessionPhase(s.id, 'session:input', s.sid)
    expect((await getTask(s.id)).phase).toBe('IN_PROGRESS')
    expect(current(await getTask(s.id))).toBe(false)
    await updateTaskRaw(s.id, { phase: 'WAITING' } as never, { source: 'test' })
    expect(current(await getTask(s.id))).toBe(false)
  })
})
