/**
 * A question he did not answer stays before him, though another one is answered in the same turn, the same words or by an
 * older Walnut's record (2026-12-28, a review of "one decision by its id or the agent's own word"):
 *  - a turn's end that names a card for another question than the one the task put up itself (own-ask-write.ts cardForOwnAsk);
 *  - a fold an older Walnut stored because two tasks asked in equal words (same-ask.ts foldSameAsk);
 *  - an answer given to the task's earlier question in the same words, under another decision id (same-ask.ts answerHolds).
 *
 * What's real: server, task store, threads store, the report route, the status sync, the status answer. Mocked: constants,
 * the Claude CLI (no session runs), the send into a session. Invented garden data.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fs from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-unanswered-stays-asked-e2e'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())
const sent: Array<{ sid: string; text: string }> = []
vi.mock('../../src/core/session-message-queue.js', async (orig) => ({
  ...(await orig() as object),
  sendMessageToSession: vi.fn(async (sid: string, text: string) => { sent.push({ sid, text }); return { queued: true } }),
}))

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { addTask, getTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { sessionRunner } from '../../src/providers/claude-code-session.js'
import { createSessionRecord, updateSessionRecord } from '../../src/core/session-tracker.js'
import { writeThreadsFor } from '../../src/core/org/threads-store.js'
import { replyOnThread } from '../../src/core/org/thread-reply.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'
import { ensureProjectLead } from '../../src/core/org/org-store.js'
import { SessionHealthMonitor } from '../../src/core/session-health-monitor.js'
import { syncUserStatuses, settleUserStatusSync } from '../../src/core/user-status-sync.js'
import { applyStatusAnswer } from '../../src/core/sessions/status-question.js'
import { runCardAnswers } from '../../src/core/sessions/card-answered.js'
import { ridingKeys } from '../../src/core/sessions/status-riding.js'
import { readStatusReport } from '../../src/core/session-hooks/builtins.js'
import { exactWords } from '../../src/core/same-ask.js'
import { besideAsks } from '../../src/core/ask-decision.js'
import type { Task } from '../../src/core/types.js'

const PROJECT = 'Allotment'
const KIND = { user_kind: 'irreversible', user_kind_why: 'Seed sown this week cannot be taken back out of the bed' }
const MORE = 'The beds are dug and the seed is on the bench. I recommend sowing on Saturday while the soil is still workable; waiting means a later harvest.'
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString()

let base = ''
let n = 0
let lead = ''
interface Sub { id: string; sid: string }

async function own(s: Sub, ask: string, extra: Record<string, unknown> = {}): Promise<{ status: number; text: string }> {
  const res = await fetch(`${base}/api/v1/tasks/${s.id}/report`, { method: 'PUT', headers: { 'content-type': 'application/json', 'x-walnut-caller-sid': s.sid }, body: JSON.stringify({ state: 'needs', ask, ...KIND, ask_more: MORE, ...extra }) })
  return { status: res.status, text: await res.text() }
}

/** A subtask of the lead with an idle session of its own. */
async function subtask(title: string): Promise<Sub> {
  n += 1
  const id = (await addTask({ title, project: PROJECT, parent_task_id: lead } as never)).task.id
  const sid = `${String(n).padStart(8, '0')}-aaaa-4bbb-8ccc-dddddddddddd`
  await createSessionRecord(sid, id, PROJECT, WALNUT_HOME)
  await updateSessionRecord(sid, { process_status: 'idle' } as never)
  await updateTaskRaw(id, { phase: 'IN_PROGRESS', session_id: sid } as never, { source: 'test' })
  const fake = { sessionId: sid, askSideQuestion: vi.fn(async () => ''), detach: () => {}, kill: () => {}, get active() { return false } }
  ;(sessionRunner as unknown as { sessions: Map<string, unknown> }).sessions.set(sid, fake)
  return { id, sid }
}

/** A card of the lead waiting on him. */
const putCard = (id: string, askId: string, ask: string) => writeThreadsFor(lead, (cur) => ({
  file: { ...cur, threads: [...cur.threads, {
    id, title: ask.slice(0, 40), titled: true, ask, state: 'needs', askId, tasks: [], needsAt: ago(30), createdAt: ago(31), updatedAt: ago(30), by: `task:${lead}`,
    reply: 'The details are on this card. Say which you want.', replyAt: ago(30), reply_by: `task:${lead}`,
    opener: { text: 'A decision about the beds.', at: ago(31), from: 'node', by: `task:${lead}` }, messages: [],
  } as OrgThread] }, out: null, changed: { kind: 'updated', threadId: id },
}))

async function settle(): Promise<void> {
  for (let i = 0; i < 4; i++) await syncUserStatuses(null, Date.now() + 60_000)
  await settleUserStatusSync()
}
const status = async (s: Sub) => { await settle(); return (await getTask(s.id)).user_status }

/** The session's status answer at the end of a turn after everything written so far. */
const turnEnds = (s: Sub, answer: string) => applyStatusAnswer(s.id, s.sid, { ...readStatusReport(answer)!, at: new Date().toISOString(), session_id: s.sid } as never, Date.now() + 10_000, { bound: { sid: s.sid, since: new Date().toISOString() } } as never)

beforeAll(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  vi.spyOn(sessionRunner as unknown as { processNext(sessionId: string, mode?: string): Promise<void> }, 'processNext').mockResolvedValue(undefined)
  // The sessions here have no process: a tick of the monitor marks them failed in the middle of a test.
  vi.spyOn(SessionHealthMonitor.prototype, 'start').mockImplementation(() => {})
  const server = await startServer({ port: 0, dev: true })
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  lead = (await ensureProjectLead(PROJECT)).id
}, 120_000)

afterAll(async () => {
  await stopServer()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('a card named for another question', () => {
  const PAINT = 'Approve 400 for the bench paint and the varnish?'
  const SPRINKLER = 'Restart the sprinkler tonight or wait for Monday?'
  const asksSprinkler = (id: string) => `FOR_USER_STATE: needs-you\nFOR_USER_ASK: ${SPRINKLER}\nFOR_USER_ASK_OWN: irreversible: the seed bed dries out\nFOR_USER_ASK_SAME: ${id}\nFOR_USER_NOW: waiting on the sprinkler`

  it('with no id in the answer it is another question, left to that card: the one the task put up itself stays before him, through his answer on that card and the next turn', async () => {
    const s = await subtask('Paint bench')
    await putCard('th-ca0e0001', 'ask-spri0001', SPRINKLER)
    expect((await own(s, PAINT)).status).toBe(200)
    const mine = (await getTask(s.id)).status_report!.ask_id
    expect(await turnEnds(s, asksSprinkler('th-ca0e0001'))).toBe(true)
    expect(await status(s)).toMatchObject({ state: 'needs', ask: PAINT })
    expect((await getTask(s.id)).status_report).toMatchObject({ ask: SPRINKLER, decision_owner: { taskId: lead } })
    await replyOnThread({ viewer: lead, node: lead, threadId: 'th-ca0e0001', text: 'Restart it tonight', askId: 'ask-spri0001', by: 'human', at: new Date().toISOString() })
    await settle()
    await runCardAnswers()
    expect(await turnEnds(s, 'FOR_USER_STATE: waiting\nFOR_USER_WAITING_ON: the sprinkler to come back up\nFOR_USER_NOW: restarting the sprinkler')).toBe(true)
    expect(await status(s)).toMatchObject({ state: 'needs', ask: PAINT })
    // On its report again once that one asks nothing, or beside it: its id either way.
    const r = (await getTask(s.id)).status_report!
    expect([r.ask_id, ...besideAsks(r).map((q) => q.ask_id)]).toContain(mine)
    // It is told his answer on that card, and nothing of the question he has not answered.
    expect(sent.filter((m) => m.sid === s.sid && m.text.includes(PAINT))).toEqual([])
  }, 60_000)

  it('with the id of that question, it waits on the card', async () => {
    const s = await subtask('Paint door')
    await putCard('th-ca0e0002', 'ask-spri0002', SPRINKLER)
    expect((await own(s, 'The sprinkler shed cannot be painted before you say when it restarts.')).status).toBe(200)
    const mine = (await getTask(s.id)).status_report!.ask_id
    expect(await turnEnds(s, `${asksSprinkler('th-ca0e0002')}\nFOR_USER_ASK_ID: ${mine}`)).toBe(true)
    expect(await status(s)).toMatchObject({ state: 'waiting', sameAsk: { id: lead } })
    expect(ridingKeys(s.sid)).not.toContain(`same-as:${s.id}`)
  }, 60_000)
})

describe('a fold an older Walnut stored by equal words', () => {
  it('the second task\'s question is on him again after the upgrade, and his answer to the first is none to it', async () => {
    const a = await subtask('Pump one'), b = await subtask('Pump two')
    const W = 'Merge the finished pump change into the main line now?'
    for (const s of [a, b]) expect((await own(s, W)).status).toBe(200)
    await settle()
    const first = (await getTask(a.id)).status_report!, second = (await getTask(b.id)).status_report!
    expect(second.ask_id).not.toBe(first.ask_id)
    // The row as the build before this one left it: folded, with no word on why.
    await updateTaskRaw(b.id, { user_status: {
      state: 'waiting', kind: 'task', waitingOn: 'the same decision', at: second.at,
      sameAsk: { id: a.id, title: 'Pump one', ask: W, key: exactWords(W), stamp: `report:${second.at}`, at: ago(5), team: true, decision: first.ask_id },
    } } as never, { source: 'test' })
    expect(await status(b)).toMatchObject({ state: 'needs', ask: W })
    await updateTaskRaw(a.id, (cur: Task) => ({ asks_answered: [...(cur.asks_answered ?? []), { key: exactWords(W), ask: W, askId: first.ask_id, text: 'Yes, merge pump one', by: 'human', byTitle: 'You', at: new Date().toISOString() }] }) as never, { source: 'test' })
    expect(await status(b)).toMatchObject({ state: 'needs', ask: W })
    expect((await getTask(b.id)).user_status?.sameAsk).toBeUndefined()
    expect(sent.filter((m) => m.sid === b.sid)).toEqual([])
  }, 60_000)
})

describe('the same words about a second change', () => {
  it('an answer in his place to the first is none to the second, in a status answer, at the report route, and after a quiet turn', async () => {
    const a = await subtask('Gate')
    const W = 'Merge the finished gate change into the main line now?'
    expect((await own(a, W)).status).toBe(200)
    const first = (await getTask(a.id)).status_report!.ask_id
    await updateTaskRaw(a.id, { asks_answered: [{ key: exactWords(W), ask: W, askId: first, text: 'Yes for the first one', by: lead, byTitle: 'Lead', at: new Date().toISOString() }], status_report: null } as never, { source: 'test' })
    expect(await turnEnds(a, `FOR_USER_STATE: needs-you\nFOR_USER_ASK: ${W}\nFOR_USER_ASK_OWN: irreversible: it ships\nFOR_USER_ASK_ID: new\nFOR_USER_NOW: second change is ready`)).toBe(true)
    const second = (await getTask(a.id)).status_report!.ask_id
    expect(second).not.toBe(first)
    expect(await status(a)).toMatchObject({ state: 'needs', ask: W })
    const again = await own(a, W, { ask_id: 'new' })
    expect(again.status, again.text).toBe(200)
    expect(await turnEnds(a, 'FOR_USER_STATE: working\nFOR_USER_NOW: testing the second change')).toBe(true)
    expect(await status(a)).toMatchObject({ state: 'needs', ask: W })
  }, 60_000)
})
