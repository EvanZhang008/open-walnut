/**
 * A question a task asked before it was closed never comes back when the task is reopened
 * (src/core/org/ask-taken-report.ts reportAfterReopen, phase.ts phaseDerivedFields and its twin in
 * task-manager.ts), on a real server with only the Claude CLI faked.
 *
 * A replay of 2026-12-23 on invented garden data: a task closed weeks before was woken by another
 * task's late note. Its stored report still held the question of weeks ago, so it read Needs you
 * again and, with ask_threads on, Walnut opened a new thread for it, titled with the old question.
 *
 *   1. closed two days ago, reopened by a peer's message (the session-input door): no ask in its
 *      status, no ask in its report, no new thread, and the thread Walnut had opened for the
 *      question closes;
 *   2. the same through the update door (a phase written by a route);
 *   3. answered while it was closed (recorded, the task not woken), reopened, and the session asks
 *      the decision again under its id in other words: still answered, never Needs you again
 *      (2026-12-23 review: the first version dropped the decision's id with the ask);
 *   4. closed five minutes ago by a slip and reopened: the ask stands, as before;
 *   5. the guard: every place that clears the completion time or keeps the first completion when a
 *      task leaves COMPLETE also retires the old ask, so a new reopen path fails here until it does.
 *
 * Not covered here, and still open after a reopen: a Board choice and a needs card the task's own
 * session put up before the close (they are not the report's ask).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fs from 'node:fs/promises'
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-reopen-old-ask-e2e'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { addTask, getTask, updateTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { applySessionPhase } from '../../src/core/phase.js'
import { sessionRunner } from '../../src/providers/claude-code-session.js'
import { createSessionRecord, updateSessionRecord } from '../../src/core/session-tracker.js'
import { askStatus, settleStatusQuestion } from '../../src/core/sessions/status-question.js'
import { syncUserStatuses, settleUserStatusSync } from '../../src/core/user-status-sync.js'
import { askThreadsNow } from '../../src/core/org/keeps-threads.js'
import { readThreads } from '../../src/core/org/threads-store.js'
import { REOPEN_ASK_GRACE_MS, reportAfterReopen } from '../../src/core/org/ask-taken-report.js'
import type { StatusReport } from '../../src/core/user-status.js'
import type { Task } from '../../src/core/types.js'

let base = ''
let leadId = ''
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString()
const ASK = 'Order the rose bushes from the nursery now, or wait for the autumn list?'
/** Each task asks about its own bed: the same words from two tasks of one team would be one decision (and an answer to one would answer the other). */
const askOf = (title: string) => `Order the rose bushes for the ${title.toLowerCase()} from the nursery now, or wait for the autumn list?`
const linesOf = (title: string) => ['FOR_USER_STATE: needs-you', `FOR_USER_ASK: ${askOf(title)}`, 'FOR_USER_ASK_OWN: user_own: it is his own garden plan', 'FOR_USER_ASK_KIND: single', 'FOR_USER_ASK_OPTIONS: Now (recommended) | Autumn list', 'FOR_USER_ASK_MORE: The nursery holds the price until Friday.', 'FOR_USER_NOW: The rose bed is dug.', 'FOR_USER_NEXT: Order once he picks.']

async function derive(...ids: string[]): Promise<void> {
  await settleUserStatusSync()
  await syncUserStatuses(new Set(ids))
  await settleUserStatusSync()
}
function scripted(sid: string, lines: string[]) {
  const fake = { sessionId: sid, askSideQuestion: vi.fn(async () => lines.join('\n')), detach: () => {}, kill: () => {}, get active() { return false } }
  ;(sessionRunner as unknown as { sessions: Map<string, unknown> }).sessions.set(sid, fake)
  return fake
}
const SIDS: string[] = []
/** A task that asked him its question, was closed `closedMinAgo` minutes ago, and whose report is older than the close. */
async function closedAsking(title: string, sid: string, closedMinAgo: number): Promise<string> {
  SIDS.push(sid)
  const id = (await addTask({ title, project: 'Garden', parent_task_id: leadId })).task.id
  await createSessionRecord(sid, id, 'Garden', WALNUT_HOME)
  await updateSessionRecord(sid, { process_status: 'stopped' })
  await updateTaskRaw(id, { phase: 'IN_PROGRESS', session_id: sid, threads_on: false } as never, { source: 'test' })
  scripted(sid, linesOf(title))
  expect(await askStatus(id, sid, Date.now())).toBe(true)
  await derive(id)
  expect((await getTask(id)).user_status).toMatchObject({ state: 'needs', source: 'session' })
  expect((await readThreads(id)).threads.filter((t) => t.askThread && !t.closed)).toHaveLength(1)
  // Closed through the real door, then moved back in time: the report is from before the close.
  await updateTask(id, { phase: 'COMPLETE' } as never)
  const report = (await getTask(id)).status_report!
  const closedAt = ago(closedMinAgo)
  await updateTaskRaw(id, { completed_at: closedAt, status_report: { ...report, at: ago(closedMinAgo + 30) } } as never, { source: 'test' })
  await derive(id)
  expect((await getTask(id)).user_status?.state).toBe('done')
  return id
}
const openAskThreads = async (id: string) => (await readThreads(id)).threads.filter((t) => t.askThread && !t.closed)
const asksNothing = (t: Task) => {
  expect(t.phase).not.toBe('COMPLETE')
  expect(t.user_status?.state).not.toBe('needs')
  expect((t.user_status?.actions ?? []).filter((i) => i.kind === 'ask')).toEqual([])
  expect(t.status_report?.ask).toBeUndefined()
  expect(t.status_report?.state).toBeUndefined()
  expect(t.status_report?.now).toBe('The rose bed is dug.')
}

beforeAll(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  vi.spyOn(sessionRunner as unknown as { processNext(sessionId: string, mode?: string): Promise<void> }, 'processNext').mockResolvedValue(undefined)
  const server = await startServer({ port: 0, dev: true })
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  leadId = (await addTask({ title: 'Garden lead', project: 'Garden' })).task.id
  const put = await fetch(`${base}/api/config`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ experimental: { ask_threads: true } }) })
  expect(put.status).toBe(200)
  await vi.waitFor(() => expect(askThreadsNow()).toBe(true), { timeout: 5000 })
}, 120_000)

afterAll(async () => {
  for (const sid of SIDS) await settleStatusQuestion(sid, 10_000).catch(() => {})
  await stopServer()
  vi.restoreAllMocks()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('a task closed two days ago is reopened', () => {
  it('by a peer\'s message: its old question is not in Needs you, not in its report, and gets no new thread', async () => {
    const id = await closedAsking('Rose bed', 'reopen-old-ask-1', 2 * 24 * 60)
    const before = (await readThreads(id)).threads.length
    const moved = await applySessionPhase(id, 'session:input', 'peer', { sessionId: 'reopen-old-ask-1', reopenTerminal: true, sendSource: 'peer' })
    expect(moved.changed).toBe(true)
    await derive(id)
    await derive(id)
    asksNothing(await getTask(id))
    // The place comes off in the status write's follow-up, which the derive does not wait for.
    await vi.waitFor(async () => expect(await openAskThreads(id)).toEqual([]), { timeout: 10_000 })
    expect((await readThreads(id)).threads).toHaveLength(before)
  })

  it('by a phase written through the update door: the same', async () => {
    const id = await closedAsking('Rose arch', 'reopen-old-ask-2', 2 * 24 * 60)
    const before = (await readThreads(id)).threads.length
    await updateTask(id, { phase: 'IN_PROGRESS' } as never, { source: 'api' })
    await derive(id)
    await derive(id)
    asksNothing(await getTask(id))
    // The place comes off in the status write's follow-up, which the derive does not wait for.
    await vi.waitFor(async () => expect(await openAskThreads(id)).toEqual([]), { timeout: 10_000 })
    expect((await readThreads(id)).threads).toHaveLength(before)
  })
})

describe('he answered it while the task was closed', () => {
  it('reopened, the session asks the decision again under its id in other words: still answered', async () => {
    const sid = 'reopen-old-ask-4'
    const id = await closedAsking('Rose border', sid, 120)
    const askId = (await getTask(id)).status_report!.ask_id
    expect(askId).toBeTruthy()
    const r = await fetch(`${base}/api/v1/messages`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ to: id, title: 'Answer', text: 'Now.', answers_ask: true, expect_reply: false }) })
    expect(r.status).toBeLessThan(300)
    expect((await getTask(id)).phase).toBe('COMPLETE')
    await applySessionPhase(id, 'session:input', 'peer', { sessionId: sid, reopenTerminal: true, sendSource: 'peer' })
    await derive(id)
    await derive(id)
    expect((await getTask(id)).status_report?.last_ask).toBeTruthy()
    scripted(sid, linesOf('Rose border').map((l) => (l.startsWith('FOR_USER_ASK:') ? 'FOR_USER_ASK: Which way with the rose bushes: buy them at once, or hold off until the autumn list?' : l)).concat(`FOR_USER_ASK_ID: ${askId}`))
    await updateTaskRaw(id, { phase: 'NEED_ACTION' } as never, { source: 'test' })
    expect(await askStatus(id, sid, Date.now())).toBe(true)
    await derive(id)
    await derive(id)
    const t = await getTask(id)
    expect(t.status_report?.ask_id).toBe(askId)
    expect(t.user_status?.state).not.toBe('needs')
  })
})

describe('a task closed by a slip five minutes ago is reopened', () => {
  it('its question stands: Needs you again, on its thread', async () => {
    const id = await closedAsking('Rose hedge', 'reopen-old-ask-3', 5)
    await applySessionPhase(id, 'session:input', 'peer', { sessionId: 'reopen-old-ask-3', reopenTerminal: true, sendSource: 'peer' })
    await derive(id)
    await derive(id)
    const t = await getTask(id)
    expect(t.status_report).toMatchObject({ state: 'needs', ask: askOf('Rose hedge') })
    expect(t.user_status).toMatchObject({ state: 'needs', source: 'session' })
    expect(await openAskThreads(id)).toHaveLength(1)
  })
})

describe('the rule', () => {
  const at = '2026-11-24T10:00:00.000Z'
  const closed = '2026-11-24T12:00:00.000Z'
  const later = new Date(Date.parse(closed) + REOPEN_ASK_GRACE_MS + 1).toISOString()
  const asking: StatusReport = { state: 'needs', ask: ASK, ask_id: 'ask-0001', ask_options: [{ label: 'Now' }, { label: 'Autumn list' }], needs_since: at, now: 'The rose bed is dug.', next: 'Order once he picks.', at } as StatusReport

  it('an ask, a wait and a taken ask from before a close that stood are gone; the words and the time stay', () => {
    const out = reportAfterReopen(asking, closed, later)!
    expect(out).toMatchObject({ now: 'The rose bed is dug.', next: 'Order once he picks.', at })
    for (const gone of ['state', 'ask', 'ask_id', 'ask_options', 'needs_since'] as const) expect(out[gone], gone).toBeUndefined()
    // The decision it asked is remembered: asked again under its id, it is the one answered meanwhile.
    expect(out.last_ask).toMatchObject({ id: 'ask-0001' })
    // A close time holding only a day: a report of that same day is from before it.
    expect(reportAfterReopen({ ...asking, at: '2026-11-24T15:00:00.000Z' }, '2026-11-24T00:00:00.000Z', '2026-11-27T09:00:00.000Z')).toBeTruthy()
    expect(reportAfterReopen({ ...asking, at: '2026-11-24T15:00:00.000Z' }, '2026-11-24', '2026-11-27T09:00:00.000Z')).toBeTruthy()
    expect(reportAfterReopen({ state: 'waiting', waiting_kind: 'you', waiting_on: 'your pick of the roses', now: 'Dug.', at } as StatusReport, closed, later)).toEqual({ now: 'Dug.', at })
    const taken = { state: 'working', now: 'Dug.', at, ask_taken: { thread: 'th-0a0a0a0a', at, ask: { ask: ASK, ask_id: 'ask-0001' } } } as unknown as StatusReport
    expect(reportAfterReopen(taken, closed, later)).toEqual({ now: 'Dug.', at })
  })

  it('kept as stored: within the grace, a report newer than the close, a report that asks nothing, no close time', () => {
    expect(reportAfterReopen(asking, closed, new Date(Date.parse(closed) + REOPEN_ASK_GRACE_MS).toISOString())).toBeUndefined()
    expect(reportAfterReopen({ ...asking, at: later }, closed, new Date(Date.parse(later) + 10 * REOPEN_ASK_GRACE_MS).toISOString())).toBeUndefined()
    expect(reportAfterReopen({ state: 'working', now: 'Dug.', at } as StatusReport, closed, later)).toBeUndefined()
    expect(reportAfterReopen(asking, undefined, later)).toBeUndefined()
    expect(reportAfterReopen(null, closed, later)).toBeUndefined()
  })
})

describe('the guard: every way out of COMPLETE retires the old ask', () => {
  const ROOT = path.resolve(__dirname, '../..')
  const code = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')
  function files(dir: string): string[] {
    return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
      const p = path.join(dir, e.name)
      return e.isDirectory() ? files(p) : /\.ts$/.test(e.name) && !/\.d\.ts$/.test(e.name) ? [p] : []
    })
  }
  // A reopen clears completed_at (a `clear` list naming it, or the field set to null), and keeps the
  // first completion before it goes: any file doing either is a way out of COMPLETE.
  const REOPENS = /first_completed_at\s*=\s*task\.completed_at\b|\.completed_at\s*=\s*(?:null|undefined)\b|clear:[^\n]*\[\s*'completed_at'/
  const withReopen = files(path.join(ROOT, 'src')).filter((f) => REOPENS.test(code(readFileSync(f, 'utf8')))).map((f) => path.relative(ROOT, f)).sort()

  it('the reopen paths are the two known ones', () => {
    expect(withReopen).toEqual(['src/core/phase.ts', 'src/core/task-manager.ts'])
  })

  it.each(withReopen)('%s retires the ask of before the close', (file) => {
    expect(code(readFileSync(path.join(ROOT, file), 'utf8'))).toMatch(/reportAfterReopen\(task\.status_report, task\.completed_at, /)
  })
})
