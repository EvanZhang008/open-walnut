/**
 * A subtask left its decision to a card (same_as), and the question goes on waiting on him elsewhere: the card moved to another task,
 * was merged into a card there, or its task put the question back on its own. He sees one question, where it is, and his pick there
 * reaches the subtask (src/core/sessions/pointer-follows.ts). Made-up garden tasks; a real server, the real doors of the card's task.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fs from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'
import { LIVE_THREADS_FLAGS } from '../helpers/live-threads-flags.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-ask-card-follows-e2e'))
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
import { moveThread, readThreads } from '../../src/core/org/threads-store.js'
import { mergeAcrossNodes } from '../../src/core/org/thread-tree-merge.js'
import { replyOnThread } from '../../src/core/org/thread-reply.js'
import { decisionsAsked } from '../../src/core/org/ask-alike.js'
import { ensureProjectLead } from '../../src/core/org/org-store.js'
import { SessionHealthMonitor } from '../../src/core/session-health-monitor.js'
import { sameAskQuestionFor } from '../../src/core/same-ask-tree.js'
import { syncUserStatuses, settleUserStatusSync } from '../../src/core/user-status-sync.js'
import { runCardAnswers } from '../../src/core/sessions/card-answered.js'

const PROJECT = 'Allotment'
let base = '', lead = '', n = 0

async function call(method: string, p: string, body: unknown, sid?: string): Promise<{ status: number; body: any; text: string }> {
  const res = await fetch(`${base}/api/v1${p}`, { method, headers: { 'content-type': 'application/json', ...(sid ? { 'x-walnut-caller-sid': sid } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
  const text = await res.text()
  return { status: res.status, body: JSON.parse(text || '{}'), text }
}
const ok = async (...x: Parameters<typeof call>) => { const r = await call(...x); expect(r.status, r.text).toBeLessThan(300); return r.body }

interface Kept { id: string; sid: string; title: string }
async function task(title: string, over: Record<string, unknown> = {}, parent = lead): Promise<Kept> {
  const sid = `${String(++n).padStart(8, '0')}-aaaa-4bbb-8ccc-dddddddddddd`
  const id = (await addTask({ title, project: PROJECT, parent_task_id: parent } as never)).task.id
  await createSessionRecord(sid, id, PROJECT, WALNUT_HOME)
  await updateSessionRecord(sid, { process_status: 'idle' } as never)
  await updateTaskRaw(id, { phase: 'IN_PROGRESS', session_id: sid, threads_on: true, ...over } as never, { source: 'test' })
  ;(sessionRunner as unknown as { sessions: Map<string, unknown> }).sessions.set(sid, { sessionId: sid, askSideQuestion: vi.fn(async () => ''), detach: () => {}, kill: () => {}, get active() { return false } })
  return { id, sid, title }
}
async function settle(): Promise<void> {
  for (let i = 0; i < 4; i++) { await syncUserStatuses(null, Date.now() + 60_000); await settleUserStatusSync(); await new Promise((r) => setTimeout(r, 120)) }
}
const opens = async (on: Kept, k: string, ask: string): Promise<string> => (await ok('POST', `/tasks/${on.id}/threads/open`, {
  title: `Bed ${k}`, text: `Bed ${k} is dug.`, from: 'node', state: 'needs', reply: `${ask} Both are on the bench.`, ask,
  options: [{ label: 'Tulips', recommended: true }, { label: 'Garlic' }], user_kind: 'user_own', user_kind_why: 'It is his own garden',
}, on.sid)).thread.id
const stored = async (on: string, id: string) => (await readThreads(on)).threads.find((t) => t.id === id)

interface Case { holder: Kept; sub: Kept; th: string; ask: string; askId: string }
/** A card of `holder` asks, and a subtask beside it leaves its own question to that card. */
async function pointing(): Promise<Case> {
  const k = String(n + 1), holder = await task(`Planner ${k}`), sub = await task(`Bed work ${k}`), ask = `Plant bed ${k} with tulips or with garlic?`
  const th = await opens(holder, k, ask)
  await ok('PUT', `/tasks/${sub.id}/report`, {
    state: 'needs', ask: `Bed work ${k} cannot start until you have said how.`, same_as: th, user_kind: 'user_own', user_kind_why: 'It is his own garden',
    ask_more: 'The bed is dug and both are on the bench. I recommend planting on Saturday while the soil is still workable.',
  }, sub.sid)
  await settle()
  expect((await getTask(sub.id)).user_status).toMatchObject({ state: 'waiting', sameAsk: { id: holder.id } })
  return { holder, sub, th, ask, askId: (await stored(holder.id, th))!.askId! }
}
const notes = (c: Case) => sent.filter((m) => m.sid === c.sub.sid).map((m) => m.text)
const endLine = async (c: Case) => (await sameAskQuestionFor(c.sub.id)).split('\n').find((l) => l.startsWith('You had left this decision to')) ?? ''
/** Every place that asks him the question now: cards, and a task's own ask. */
async function asked(c: Case, others: readonly Kept[] = []): Promise<string[]> {
  const out: string[] = []
  for (const t of [c.holder, c.sub, ...others]) {
    for (const card of (await readThreads(t.id)).threads) for (const d of decisionsAsked(card)) out.push(`card ${card.id} of ${t.title}: ${d.ask ?? d.reply}`)
    const s = (await getTask(t.id)).user_status
    if (s?.state === 'needs' && s.ask) out.push(`${t.title}: ${s.ask}`)
  }
  return out
}

beforeAll(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  vi.spyOn(sessionRunner as unknown as { processNext(sessionId: string, mode?: string): Promise<void> }, 'processNext').mockResolvedValue(undefined)
  vi.spyOn(SessionHealthMonitor.prototype, 'start').mockImplementation(() => {})
  const server = await startServer({ port: 0, dev: true })
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const put = await fetch(`${base}/api/config`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ experimental: LIVE_THREADS_FLAGS }) })
  expect(put.status).toBe(200)
  lead = (await ensureProjectLead(PROJECT)).id
}, 120_000)
afterAll(async () => { await stopServer(); await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {}) })

const PICKS = [{ label: 'Tulips', description: 'They flower in April.', consequence: 'I plant the tulips.', recommended: true }, { label: 'Garlic', description: 'It is ready in July.', consequence: 'I plant the garlic.' }]
/** `c` asks it by its own report, on no card of its own. */
const reports = (c: Kept, ask: string) => ok('PUT', `/tasks/${c.id}/report`, { state: 'needs', ask, ask_more: 'The bed is dug and both are on the bench for it.', ask_kind: 'single', ask_options: PICKS, user_kind: 'user_own', user_kind_why: 'It is his own garden' }, c.sid)
const moves = (c: Case, from: Kept, to: Kept) => moveThread({ threadId: c.th, from: { task: from.id, title: from.title }, to: { task: to.id, title: to.title }, by: 'human', kind: 'hand' })
/** He picks on the card where it is now. */
const picks = async (on: Kept, th: string, askId: string) => { await replyOnThread({ viewer: on.id, node: on.id, threadId: th, text: 'Garlic', askId, by: 'human', at: new Date().toISOString() }); await settle(); await runCardAnswers() }
const waitsFor = async (c: Case, on: Kept) => expect((await getTask(c.sub.id)).user_status).toMatchObject({ state: 'waiting', sameAsk: { id: on.id } })

describe('the question a subtask left to a card waits elsewhere now', () => {
  it.each([['a task of its team', {}], ['a task kept local', { sync_hold: { target: 'local', state: 'private', by: 'user', at: '2026-12-20T00:00:00.000Z' } }]] as Array<[string, Record<string, unknown>]>)('the card moved to %s: one question, there, and his pick reaches the subtask; taken back before, it is at home again', async (_to, over) => {
    const c = await pointing(), to = await task(`Greenhouse ${c.th}`, over)
    await moves(c, c.holder, to)
    await settle(); await runCardAnswers(); await settle()
    await waitsFor(c, to)
    expect((await asked(c, [to])).filter((x) => !x.startsWith('card '))).toEqual([`${to.title}: ${c.ask}`])
    expect([await endLine(c), notes(c)]).toEqual(['', []])
    await moves(c, to, c.holder)
    await settle()
    await waitsFor(c, c.holder)
    await moves(c, c.holder, to)
    await settle()
    await picks(to, c.th, c.askId)
    expect(notes(c)).toHaveLength(1)
    expect(notes(c)[0]).toContain('He wrote there: "Garlic"')
    expect(notes(c)[0]).toContain(`He replied to your question ${(await getTask(c.sub.id)).status_report!.ask_id}`)
  })

  it('the card merged into a card of another task, which asks too: one question, there, and his pick of it reaches the subtask', async () => {
    const to = await task(`Bulb order ${n}`), into = await opens(to, 'order', 'Order the bulbs from the market?'), c = await pointing()
    await mergeAcrossNodes({ from: c.holder.id, threadId: c.th, intoId: into, by: 'human', opts: { sameDecision: true } })
    await settle(); await runCardAnswers(); await settle()
    const kept = (await readThreads(to.id)).threads.find((t) => !t.closed && !t.mergedInto && !t.movedTo)!
    await waitsFor(c, to)
    expect((await asked(c, [to])).filter((x) => x.startsWith(c.sub.title))).toEqual([])
    await picks(to, kept.id, c.askId)
    expect(notes(c)).toHaveLength(1)
    expect(notes(c)[0]).toContain('He wrote there: "Garlic"')
  })

  it('the card handed to the subtask itself: its own card asks, its report does not beside it', async () => {
    const c = await pointing()
    await moves(c, c.holder, c.sub)
    await settle(); await runCardAnswers(); await settle()
    const report = (await getTask(c.sub.id)).status_report!
    expect([report.ask, report.decision_owner]).toEqual([undefined, undefined])
    expect(await asked(c)).toEqual([expect.stringContaining(`card ${c.th} of ${c.sub.title}`), expect.stringContaining(`${c.sub.title}: ${c.ask}`)])
    await picks(c.sub, c.th, c.askId)
    expect(await asked(c)).toEqual([])
  })

  it('the card names the ask of another task (ask_owner): the subtask waits there, and is not told that it asks him nothing any more', async () => {
    const c = await pointing(), to = await task(`Head gardener ${c.th}`)
    await reports(to, c.ask); await settle()
    await ok('PATCH', `/tasks/${c.holder.id}/threads/${c.th}`, { ask_owner: to.id }, c.holder.sid)
    await settle(); await runCardAnswers(); await settle()
    await waitsFor(c, to)
    expect((await asked(c, [to])).filter((x) => x.startsWith(c.sub.title))).toEqual([])
    expect([await endLine(c), notes(c)]).toEqual(['', []])
    // The very pointer of a task that names that one itself, so his answer there reaches it as theirs does (answered-decision-twins.test.ts).
    const left = (await getTask(c.sub.id)).status_report!, asks = (await getTask(to.id)).status_report!
    expect(left).toMatchObject({ same_as: to.id, decision_owner: { taskId: to.id, decisionId: asks.ask_id, askKey: c.ask.toLowerCase() } })
    expect(left.decision_owner!.thread).toBeUndefined()
  })

  it.each([['back to the task it came from', false], ['on to a third task', true]])('the card handed to the subtask, then %s: the subtask waits on it there, and his pick reaches it', async (_where, third) => {
    const c = await pointing(), to = third ? await task(`Greenhouse ${c.th}`) : c.holder
    await moves(c, c.holder, c.sub)
    await settle()
    await moves(c, c.sub, to)
    await settle(); await runCardAnswers(); await settle()
    await waitsFor(c, to)
    expect((await asked(c, third ? [to] : [])).filter((x) => x.startsWith(c.sub.title))).toEqual([])
    await picks(to, c.th, c.askId)
    expect(notes(c)).toHaveLength(1)
    expect(notes(c)[0]).toContain('He wrote there: "Garlic"')
  })

  it('a place of another area is not followed: its own ask is back, and the line says where the card is', async () => {
    const c = await pointing(), to = await task(`Kitchen ${c.th}`, { router_area_id: 'area-kitchen' })
    await moves(c, c.holder, to)
    await settle(); await runCardAnswers(); await settle()
    expect((await getTask(c.sub.id)).user_status?.state).toBe('needs')
    expect(await endLine(c)).toContain(`was moved to the task ${to.id}`)
  })
})
