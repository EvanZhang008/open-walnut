/**
 * Organize on a real server (experiment threads_organize, core/org/organize/ and its routes): the
 * four actions of the key at the top of a node's Threads, each through its route.
 *
 *   - switch off: every route answers 409 organize_off;
 *   - the actions with their prompts; the preview counts and changes nothing, sends nothing;
 *   - compact through the action, then its undo gives the stored thread back;
 *   - close: threads he has seen close with their reason, a thread with one unseen reply survives a
 *     model that says CLOSE, a model's KEEP keeps one open, and reopen opens a closed one again;
 *   - merge: a run merges the pairs its read is sure of, as Walnut, and each has an Undo; a pair it is
 *     not sure of is kept for a session; a decision thread is refused at the read AND at
 *     Apply (made a decision between the two calls); Apply merges and the moved card's unseen reply
 *     is unseen on the kept card with the same marks; a skip is remembered; split-back gives the
 *     merged thread back under its own id, with its summary, and leaves no closed record of it;
 *   - stale: the preview sends nothing; the send delivers one message per agent session, the same
 *     run id sends once, a prompt he edited is used by the next run and a reset restores the default;
 *   - a session caller is taken like a person and recorded;
 *   - after review round 2: a compact he undid stays undone for Organize's run and its preview, and
 *     an Undo names its record (C5, C6); a close is taken back through the server's own check, only
 *     while it is still that Organize close (O1); a new run id whose cards were all asked answers its
 *     own empty rows (O3); a flag with a close in one thread_update is refused whole (O4);
 *   - outdated: set by the op, shown in the thread payload, cleared by a new answer; with another
 *     field in the same call and Organize off, the whole call is refused and nothing is written.
 * Invented garden data.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import { createMockConstants } from '../helpers/mock-constants.js'
import { messagesOn } from '../helpers/numbered-threads.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-thread-organize'))

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { addTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { createSessionRecord } from '../../src/core/session-tracker.js'
import { bus, EventNames } from '../../src/core/event-bus.js'
import { executeOp } from '../../src/ops/index.js'
import * as store from '../../src/core/org/threads-store.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'
import { _resetOrgEnabledForTesting } from '../../src/core/org/org-enabled.js'
import { exchangesOf, unreadReplyOf } from '../../src/core/org/thread-view.js'
import { replyIsCardNow } from '../../src/core/org/reply-is-card-switch.js'
import { setAuditReadOverride } from '../../src/core/org/thread-audit-call.js'
import { compactOn, resetCompactRunForTests } from '../../src/core/org/thread-compact-run.js'
import { setCompactAutoWaitsForTests } from '../../src/core/org/thread-compact-auto.js'
import { organizeOn } from '../../src/core/org/organize/switch.js'
import { CLOSE_WHY } from '../../src/core/org/organize/closed-words.js'
import { clearStaleRecordsForTests, ORGANIZE_STALE_SOURCE, resetStaleSentForTests, STALE_PROMPT_DEFAULT } from '../../src/core/org/organize/stale.action.js'
import { resumeLeaderClocks, stopLeaderClocks } from '../../src/lib/leader-clocks.js'
import { ORGANIZE_ACTION_IDS } from '../../src/core/org/organize/types.js'

let base = ''
let lead = ''
let below = ''
const LEAD_SID = 'organize-lead-session'
const BELOW_SID = 'organize-below-session'
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString()
const DAY = 24 * 60
const id = (n: string) => `th-00000000${n}`
const SEEN_A = id('0a01'), SEEN_B = id('0a02'), UNSEEN = id('0a03'), KEEP = id('0a04'), COMPACT = id('0a05'), DECISION = id('0a06')
const M_FROM = id('0b01'), M_INTO = id('0b02'), S_ONE = id('0b03'), S_TWO = id('0b04'), STALE = id('0c01'), STALE_BELOW = id('0c02'), FLAG = id('0c03')

let n = 0
/** His message asked `min` minutes ago with the node's answer a minute later; `seen`: he read it. */
const q = (min: number, asked: string, said?: string, seen = false) => ({
  id: `tm-0000${(++n).toString(16).padStart(6, '0')}`, at: ago(min), text: asked, via: 'chat', readsNothing: true,
  ...(said ? { answer: { text: said, at: ago(min - 1), part: true } } : {}), ...(seen && said ? { readAt: ago(min - 2) } : {}),
})
const thread = (tid: string, title: string, messages: unknown[], extra: Record<string, unknown> = {}, idle = 90): OrgThread => ({
  id: tid, title, titled: true, state: 'answered', createdAt: ago(idle + 600), updatedAt: ago(idle), by: 'task:lead', messages, ...extra,
}) as unknown as OrgThread

const SEED = (): OrgThread[] => [
  thread(SEEN_A, 'Hedge trimming', [q(300, 'Is the hedge cut?', 'The hedge is cut.', true)]),
  thread(SEEN_B, 'Lawn mower blade', [q(290, 'Is the blade sharp?', 'The blade is sharpened.', true)]),
  thread(UNSEEN, 'Pond liner', [q(280, 'Is the liner sound?', 'The liner has one small tear, patched today.')]),
  thread(KEEP, 'Apple harvest', [q(270, 'When do we pick the apples?', 'We pick them next Saturday.', true)]),
  thread(COMPACT, 'Cold frame', [q(260, 'Is the cold frame built?', 'The frame is half built.'), q(250, 'And now?', 'The cold frame is built, 2 panes are still missing.')]),
  thread(DECISION, 'Shed roof decision', [q(240, 'What about the shed roof?', 'Two ways, your call.', true)], { state: 'needs', reply: 'Decide: patch the shed roof or replace it.', replyAt: ago(239), options: [{ label: 'Patch it' }, { label: 'Replace it' }] }),
  // One subject told twice: the moving card holds a reply he has not seen.
  thread(M_FROM, 'Greenhouse heater trips again', [q(200, 'Does the greenhouse heater still trip?', 'It tripped once more on Tuesday night.')], { reply: 'The greenhouse heater tripped once more on Tuesday night.', replyAt: ago(199) }),
  thread(M_INTO, 'Greenhouse heater trips at night', [q(230, 'Why does the heater trip?', 'The breaker is too small.', true), q(220, 'What do we do?', 'A bigger breaker is ordered.', true)], { reply: 'The greenhouse heater trips at night because the breaker is too small.', replyAt: ago(219) }),
  thread(S_ONE, 'Compost bins turning schedule', [q(190, 'When are the compost bins turned?', 'Every second Monday.', true)]),
  thread(S_TWO, 'Compost bins turning by hand', [q(180, 'Who turns the compost bins?', 'The Monday crew turns them.', true)]),
  // Nothing moved on them for four days, and he has not reacted to their reply.
  thread(STALE, 'Rain gauge readings', [q(5 * DAY, 'What did the rain gauge read?', 'It read 12 mm last week.')], {}, 4 * DAY),
  thread(FLAG, 'Seed order status', [q(6 * DAY, 'Are the seeds ordered?', 'The bean seeds are ordered.')], {}, 4 * DAY),
]

type Json = Record<string, any>
async function api<T = Json>(method: string, p: string, body?: unknown, headers: Record<string, string> = {}): Promise<{ status: number; json: T }> {
  const res = await fetch(`${base}${p}`, { method, headers: { 'content-type': 'application/json', ...headers }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) })
  return { status: res.status, json: await res.json().catch(() => ({})) as T }
}
/** When a node's agent last ended a turn. Each such end closes the cards with nothing left for him, so a case that presses Close waits it out first. */
const TURN_ENDS = 'organize-turn-ends'
let turnEndedAt = 0
const agentsIdle = () => vi.waitFor(() => { expect(Date.now() - turnEndedAt).toBeGreaterThan(1_500) }, { timeout: 20_000, interval: 100 })
const run = (action: string, more: Json = {}, headers: Record<string, string> = {}) => api('POST', '/api/v1/org/organize/run', { node: lead, action, ...more }, headers)
const stored = async (tid: string, node = lead): Promise<OrgThread> => (await store.readThreads(node)).threads.find((t) => t.id === tid)!
const served = async (tid: string): Promise<OrgThread> => (await api<{ thread: OrgThread }>('GET', `/api/v1/tasks/${lead}/threads/${tid}`)).json.thread
const setThread = (tid: string, patch: Partial<OrgThread>) =>
  store.writeThreadsFor(lead, (cur) => ({ file: { ...cur, threads: cur.threads.map((t) => (t.id === tid ? { ...t, ...patch } : t)) }, out: undefined }))
const marksOf = (t: OrgThread) => ({ known: t.known, entriesRead: t.entriesRead, ackedAt: t.ackedAt, ackedResult: t.ackedResult, reactedAt: t.reactedAt, readAt: t.messages.map((m) => [m.id, m.readAt]) })
const unseenIds = (t: OrgThread): string[] => exchangesOf(t).filter(unreadReplyOf).flatMap((x) => x.messages.map((m) => m.id))
// Walnut's own notification under the action's source (stale.action.ts staleMessage), never his words.
// Every row a session was sent under the action's source, as queued (a row leaves the queue once its session takes it).
const staleSent: Array<{ sid: string; message: string }> = []
const STALE_ROWS = 'thread-organize-e2e-stale-rows'
const staleNotes = (sid: string) => staleSent.filter((m) => m.sid === sid)
const numbered = (input: string, word: (i: number, line: string) => string): string =>
  input.split('\n').map((l) => /^\s*(\d+)\. /.exec(l)).filter((m): m is RegExpExecArray => !!m).map((m) => `${m[1]} ${word(Number(m[1]), m.input)}`).join('\n')

async function switches(on: boolean, organize = on): Promise<void> {
  const put = await api('PUT', '/api/config', { experimental: { threads_reply_is_card: on, threads_reply_tag: on, threads_one_matter: on, threads_card_boxes: on, threads_compact: on, threads_organize: organize } })
  expect(put.status).toBe(200)
  await vi.waitFor(async () => { expect(replyIsCardNow()).toBe(on); expect(await compactOn()).toBe(on); expect(await organizeOn()).toBe(organize) }, { timeout: 5000 })
}

beforeAll(async () => {
  _resetOrgEnabledForTesting(true)
  lead = (await addTask({ title: 'Allotment VP', project: 'Allotment', source: 'local', org_role: 'lead' } as never)).task.id
  // A task below the lead that keeps Threads of its own, with its own agent session.
  below = (await addTask({ title: 'Water system', project: 'Allotment', source: 'local', parent_task_id: lead } as never)).task.id
  await updateTaskRaw(below, { phase: 'IN_PROGRESS', threads_on: true } as never, { source: 'test' })
  const dir = path.join(WALNUT_HOME, 'org', 'threads')
  await fs.mkdir(dir, { recursive: true })
  await fs.writeFile(path.join(dir, `${lead}.json`), JSON.stringify({ version: 1, taskId: lead, threads: SEED() }))
  await fs.writeFile(path.join(dir, `${below}.json`), JSON.stringify({ version: 1, taskId: below, threads: [
    thread(STALE_BELOW, 'Drip line pressure', [q(5 * DAY, 'Is the drip line pressure right?', 'The pressure was 1.5 bar on Monday.')], { by: `task:${below}` }, 4 * DAY),
  ] }))
  // Compact never runs by itself here.
  setCompactAutoWaitsForTests({ soon: 3_600_000, floor: 3_600_000 })
  const server = await startServer({ port: 0, dev: true })
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  // Each node's agent, idle between turns: a request to it is an ordinary queued row.
  bus.subscribe(STALE_ROWS, (event) => {
    const d = event.data as { sessionId?: string; message?: string; source?: string } | undefined
    if (d?.source === ORGANIZE_STALE_SOURCE && d.sessionId && typeof d.message === 'string') staleSent.push({ sid: d.sessionId, message: d.message })
  }, { global: true, interest: [EventNames.SESSION_MESSAGE_QUEUED] })
  bus.subscribe(TURN_ENDS, () => { turnEndedAt = Date.now() }, { global: true, interest: [EventNames.SESSION_ENDED] })
  await createSessionRecord(LEAD_SID, lead, 'Allotment', undefined, { initialProcessStatus: 'idle' })
  await createSessionRecord(BELOW_SID, below, 'Allotment', undefined, { initialProcessStatus: 'idle' })
  await switches(true, false)
}, 90_000)

afterAll(async () => {
  bus.unsubscribe(STALE_ROWS)
  bus.unsubscribe(TURN_ENDS)
  for (const read of ['compact', 'organize-close', 'organize-merge', 'propose'] as const) setAuditReadOverride(read, null)
  setCompactAutoWaitsForTests(null)
  resetCompactRunForTests()
  resetStaleSentForTests()
  _resetOrgEnabledForTesting()
  await switches(false).catch(() => {})
  await stopServer()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
}, 60_000)

describe('with the switch off', () => {
  it('every route answers 409 organize_off and nothing changes', async () => {
    const before = await store.readThreads(lead)
    const pair = { node: lead, from: M_FROM, into: M_INTO }
    const calls: Array<[string, string, unknown?]> = [
      ['GET', '/api/v1/org/organize/actions'], ['PUT', '/api/v1/org/organize/prompts/close', { text: 'x' }], ['DELETE', '/api/v1/org/organize/prompts/close'],
      ['GET', `/api/v1/org/organize/preview?node=${lead}`], ['GET', `/api/v1/org/organize/merges?node=${lead}`],
      ['POST', '/api/v1/org/organize/merges/apply', pair], ['POST', '/api/v1/org/organize/merges/skip', pair], ['POST', '/api/v1/org/organize/merges/split-back', pair],
      ['POST', '/api/v1/org/organize/outdated', { node: lead, thread: FLAG, why: 'x' }],
      ['POST', '/api/v1/org/organize/reopen', { node: lead, thread: SEEN_A, at: ago(1) }],
      ...ORGANIZE_ACTION_IDS.map((a): [string, string, unknown] => ['POST', '/api/v1/org/organize/run', { node: lead, action: a, run: 'run-off' }]),
    ]
    for (const [method, p, body] of calls) {
      const r = await api(method, p, body)
      expect(r.status, `${method} ${p}`).toBe(409)
      expect(r.json.error?.code ?? r.json.code, `${method} ${p}`).toBe('organize_off')
    }
    expect(await store.readThreads(lead)).toEqual(before)
    expect(staleNotes(LEAD_SID)).toEqual([])
  })
})

describe('with the switch on', () => {
  beforeAll(async () => { await switches(true) })

  it('the actions come with their prompts and what the server never lets them do', async () => {
    const r = await api<{ actions: Json[] }>('GET', '/api/v1/org/organize/actions')
    expect(r.status).toBe(200)
    expect(r.json.actions.map((a) => a.id)).toEqual([...ORGANIZE_ACTION_IDS])
    for (const a of r.json.actions) {
      expect(a.prompt).toBe(a.default)
      expect(a.overridden).toBe(false)
      expect(a.never.slice(0, 3)).toEqual(['Marks nothing as seen.', 'Never closes a thread that holds words you have not seen.', 'Never merges a thread that waits on your decision.'])
    }
    expect((await api('PUT', '/api/v1/org/organize/prompts/nope', { text: 'x' })).status).toBe(404)
    expect((await api('PUT', '/api/v1/org/organize/prompts/close', { text: 'x'.repeat(4001) })).status).toBe(400)
  })

  it('the preview counts what a run would touch, changes nothing and sends nothing', async () => {
    const before = await store.readThreads(lead)
    const r = await api('GET', `/api/v1/org/organize/preview?node=${lead}`)
    expect(r.status).toBe(200)
    // The cold frame's two unseen replies, and the heater card's summary with the reply under it.
    expect(r.json.compact).toEqual({ threads: 2, replies: 4 })
    // Seen and waiting on no one: the hedge, the mower, the apples, the two heater-free compost threads.
    expect(r.json.close.threads).toBeGreaterThanOrEqual(5)
    expect(r.json.merge.pairs).toBeGreaterThanOrEqual(2)
    expect(r.json.stale).toEqual({ agents: 2, cards: 3, unreached: 0 })
    // Who a send would reach, by name, for the confirm: the node's own agent first, then the task below it.
    expect(r.json.who).toEqual({ stale: { agents: [{ title: 'Allotment VP', cards: 2 }, { title: 'Water system', cards: 1 }], unreached: [] } })
    expect(r.json.partial).toBeUndefined()
    expect(await store.readThreads(lead)).toEqual(before)
    expect([...staleNotes(LEAD_SID), ...staleNotes(BELOW_SID)]).toEqual([])
    expect((await api('GET', '/api/v1/org/organize/preview')).status).toBe(400)
  })

  it('compact combines the replies he has not seen, and its undo gives the thread back', async () => {
    // Numbered first, as every thread is at its first write, so the run's own write is all that differs.
    await store.writeThreadsFor(lead, (cur) => ({ file: { ...cur, threads: cur.threads.map((t) => ({ ...t })) }, out: null }))
    const all = await store.readThreads(lead)
    const before = await stored(COMPACT)
    const r = await run('compact')
    expect(r.status).toBe(200)
    expect(r.json.action).toBe('compact')
    const compacted = r.json.result.compacted as Array<{ thread: string; at: string }>
    expect(compacted).toEqual(expect.arrayContaining([{ thread: COMPACT, title: 'Cold frame', parts: 2, model: false, at: expect.any(String) }]))
    expect(compacted.map((c) => c.thread).sort()).toEqual([COMPACT, M_FROM].sort())
    const now = await stored(COMPACT)
    expect(now.compact?.by).toBe('human')
    expect(marksOf(now)).toEqual(marksOf(before))
    // Each row names the record it wrote, and the undo of this run names it back.
    for (const c of compacted) expect((await stored(c.thread)).compact!.at).toBe(c.at)
    for (const c of compacted) expect((await api('POST', '/api/v1/org/threads-compact/undo', { node: lead, thread: c.thread, at: c.at })).json).toEqual({ undone: true })
    // The thread is as it was; Compact may keep a record that says he undid it (never drawn, no words).
    const undone = (t: OrgThread): OrgThread => { const { compact, ...rest } = t; return (compact && !compact.undone ? t : rest) as OrgThread }
    expect(undone(await stored(COMPACT))).toEqual(before)
    expect((await store.readThreads(lead)).threads.map(undone)).toEqual(all.threads)
  })

  it('compact after his Undo: Organize\'s run and its preview leave the thread, a session\'s ask too; his own ask combines; an Undo of an older record is refused', async () => {
    // He undid both compacts in the test above.
    const undid = { compact: (await stored(COMPACT)).compact, from: (await stored(M_FROM)).compact }
    expect([undid.compact?.undone, undid.from?.undone]).toEqual([true, true])
    expect((await api('GET', `/api/v1/org/organize/preview?node=${lead}`)).json.compact).toEqual({ threads: 0, replies: 0 })
    const again = await run('compact')
    expect(again.status).toBe(200)
    expect(again.json.result.compacted).toEqual([])
    expect(again.json.result.skipped).toEqual(expect.arrayContaining([{ thread: COMPACT, why: 'undone' }, { thread: M_FROM, why: 'undone' }]))
    // A session's run of the action, and its ask for the one thread: the same.
    const bySession = await run('compact', {}, { 'x-walnut-caller-sid': LEAD_SID })
    expect(bySession.json.result.compacted).toEqual([])
    const one = await api('POST', '/api/v1/org/threads-compact/run', { node: lead, thread: COMPACT }, { 'x-walnut-caller-sid': LEAD_SID })
    expect(one.status).toBe(200)
    expect(one.json).toEqual({ compacted: [], skipped: [{ thread: COMPACT, why: 'undone' }] })
    expect([(await stored(COMPACT)).compact, (await stored(M_FROM)).compact]).toEqual([undid.compact, undid.from])

    // His own ask for the one thread (the thread menu's Compact) goes over his Undo.
    const own = await api('POST', '/api/v1/org/threads-compact/run', { node: lead, thread: COMPACT })
    expect(own.json.compacted).toEqual([{ thread: COMPACT, title: 'Cold frame', parts: 2, model: false, at: expect.any(String) }])
    const first = own.json.compacted[0].at as string
    expect((await stored(COMPACT)).compact).toMatchObject({ by: 'human', at: first })
    // He undoes it and combines again: a newer record stands. An Undo that names the older one (a
    // result of Organize still open on a page) takes nothing off.
    expect((await api('POST', '/api/v1/org/threads-compact/undo', { node: lead, thread: COMPACT, at: first })).json).toEqual({ undone: true })
    await new Promise((r) => setTimeout(r, 5))
    const second = (await api('POST', '/api/v1/org/threads-compact/run', { node: lead, thread: COMPACT })).json.compacted[0].at as string
    expect(second).not.toBe(first)
    const old = await api('POST', '/api/v1/org/threads-compact/undo', { node: lead, thread: COMPACT, at: first })
    expect(old.status).toBe(409)
    expect(old.json.error.code).toBe('stale')
    expect((await stored(COMPACT)).compact).toMatchObject({ at: second, text: expect.stringContaining('cold frame') })
    // As the test above left it: undone.
    expect((await api('POST', '/api/v1/org/threads-compact/undo', { node: lead, thread: COMPACT, at: second })).json).toEqual({ undone: true })
  })

  it('close: seen threads close with their reason; an unseen reply survives a model that says CLOSE; KEEP keeps one; reopen opens one again', async () => {
    const before = { a: await stored(SEEN_A), unseen: await stored(UNSEEN), keep: await stored(KEEP) }
    let asked = ''
    // The worst answer for every card it is shown, but the apples, which it keeps with a reason.
    setAuditReadOverride('organize-close', async (input) => { asked = input; return numbered(input, (_i, line) => (line.includes('Apple harvest') ? 'KEEP: the picking day is still to come' : 'CLOSE: finished')) })
    const r = await run('close')
    expect(r.status).toBe(200)
    const closed = r.json.result.closed as Array<{ thread: string; title: string; why: string; at: string }>
    expect(closed).toEqual(expect.arrayContaining([{ thread: SEEN_A, title: 'Hedge trimming', why: CLOSE_WHY, at: expect.any(String) }, { thread: SEEN_B, title: 'Lawn mower blade', why: CLOSE_WHY, at: expect.any(String) }]))
    // Each closed row carries the close's own time, as stored.
    for (const c of closed) expect((await stored(c.thread)).closed!.at, c.title).toBe(c.at)
    expect(r.json.result.kept).toEqual([{ thread: KEEP, title: 'Apple harvest', why: 'the picking day is still to come' }])
    // The model read every card the rule allows: none is left for the next press.
    expect(r.json.result).toMatchObject({ left: 0, model: true, outdatedDropped: 0 })
    // The model never saw the thread with an unseen reply, the decision, or the stale unread ones: the rule left them out.
    for (const title of ['Pond liner', 'Shed roof decision', 'Rain gauge readings', 'Cold frame', 'Greenhouse heater trips again']) expect(asked).not.toContain(title)
    // Each card it read came with the node's latest words on it, never as a bare title, and never with his own message.
    expect(asked).toMatch(/Title: Hedge trimming \| Latest reply \(\d{4}-\d\d-\d\d\): The hedge is cut\./)
    expect(asked).toMatch(/Title: Apple harvest \| Latest reply \(\d{4}-\d\d-\d\d\): We pick them next Saturday\./)
    for (const his of ['Is the hedge cut?', 'When do we pick the apples?']) expect(asked).not.toContain(his)
    for (const tid of [UNSEEN, DECISION, COMPACT, STALE, M_FROM, KEEP]) expect(closed.map((c) => c.thread)).not.toContain(tid)
    const a = await stored(SEEN_A)
    // A close by rule, never his Acknowledge: who pressed the key is kept apart.
    expect(a.closed).toMatchObject({ how: 'acked', by: 'agent', settled: 'organize', why: CLOSE_WHY, pressedBy: 'human' })
    expect(exchangesOf(a).map((x) => x.known)).toEqual(exchangesOf(before.a).map((x) => x.known))
    // Only the close: no read mark, no time the list sorts by.
    expect({ ...a, closed: undefined }).toEqual({ ...before.a, closed: undefined })
    expect(await stored(UNSEEN)).toEqual(before.unseen)
    expect(await stored(KEEP)).toEqual(before.keep)
    // A person reopens it with the thread's ordinary write.
    const reopen = await api('PATCH', `/api/v1/tasks/${lead}/threads/${SEEN_A}`, { reopen: true })
    expect(reopen.status).toBe(200)
    const open = await stored(SEEN_A)
    expect(open.closed).toBeUndefined()
    expect(open.state).toBe('answered')
    expect(marksOf(open)).toEqual(marksOf(before.a))
    setAuditReadOverride('organize-close', null)
  })

  it('close: a model that answers with no line for any card read nothing: nothing closes and the result says why; with no answer at all the rule alone closes what the preview counted, and each close is reopened by its own key', async () => {
    const preview = async (): Promise<number> => (await api('GET', `/api/v1/org/organize/preview?node=${lead}`)).json.close.threads
    const counted = await preview()
    // The hedge (reopened above) and the apples (kept above) at least.
    expect(counted).toBeGreaterThanOrEqual(2)
    const before = { unseen: await stored(UNSEEN), keep: await stored(KEEP), hedge: await stored(SEEN_A) }
    try {
      let calls = 0
      // What a CLI that is no model answers: its own words around what it was sent.
      setAuditReadOverride('organize-close', async (input) => { calls++; return `Hello! I processed your message: ${input}` })
      const unread = await run('close')
      expect(unread.status).toBe(200)
      // Asked once more, then left: nothing is closed in the model's place, and the answer says the cards could not be read.
      expect(calls).toBe(2)
      expect(unread.json.result).toEqual({ closed: [], kept: [], left: counted, model: false, unreadable: counted, outdatedDropped: 0 })
      expect(await stored(SEEN_A)).toEqual(before.hedge)
      expect(await stored(KEEP)).toEqual(before.keep)
      expect(await preview()).toBe(counted)
      // No answer at all (this server makes no model call of its own): the rule alone decides.
      setAuditReadOverride('organize-close', null)
      const r = await run('close')
      expect(r.status).toBe(200)
      const closed = r.json.result.closed as Array<{ thread: string; title: string; why: string; at: string }>
      expect(r.json.result).toMatchObject({ kept: [], left: 0, model: false, unreadable: 0 })
      expect(closed.length).toBe(counted)
      expect(closed.map((c) => c.thread)).toEqual(expect.arrayContaining([SEEN_A, KEEP]))
      expect(await preview()).toBe(0)
      for (const c of closed) expect((await stored(c.thread)).closed, c.title).toMatchObject({ how: 'acked', by: 'agent', settled: 'organize', why: CLOSE_WHY, pressedBy: 'human', at: c.at })
      // The rule still holds: the thread with a reply he has not seen stays as it was.
      expect(await stored(UNSEEN)).toEqual(before.unseen)
      // Each close goes back by its own Reopen, naming the close's time; nothing is marked read by either.
      for (const c of closed) expect((await api('POST', '/api/v1/org/organize/reopen', { node: lead, thread: c.thread, at: c.at })).status, c.title).toBe(200)
      const keep = await stored(KEEP)
      expect(keep.closed).toBeUndefined()
      expect(marksOf(keep)).toEqual(marksOf(before.keep))
      expect(await preview()).toBe(counted)
    } finally {
      setAuditReadOverride('organize-close', null)
    }
  })

  it('merge, not sure: merges nothing and keeps the pairs for a session; a decision thread is refused at the read and at Apply; Apply keeps the unseen reply unseen; skip is remembered; split-back gives the merged thread back under its own id', async () => {
    // Reopen the compost pair the close above took, so both pairs stand open.
    for (const tid of [S_ONE, S_TWO, SEEN_B]) if ((await stored(tid)).closed) expect((await api('PATCH', `/api/v1/tasks/${lead}/threads/${tid}`, { reopen: true })).status).toBe(200)
    let asked = ''
    setAuditReadOverride('organize-merge', async (input) => { asked = input; return numbered(input, () => 'UNSURE: one subject told twice | both summaries and every message') })
    const before = await store.readThreads(lead)
    const r = await run('merge')
    expect(r.status).toBe(200)
    const proposals = r.json.result.proposals as Array<{ from: Json; into: Json; sure: boolean; why: string; keeps: string }>
    const heater = proposals.find((p) => [p.from.id, p.into.id].sort().join() === [M_FROM, M_INTO].sort().join())!
    expect(heater).toMatchObject({ from: { id: M_FROM, title: 'Greenhouse heater trips again', task: lead }, into: { id: M_INTO, task: lead }, sure: false, why: 'one subject told twice', keeps: 'both summaries and every message' })
    expect(proposals.some((p) => [p.from.id, p.into.id].sort().join() === [S_ONE, S_TWO].sort().join())).toBe(true)
    expect(r.json.result.read).toBe(proposals.length)
    expect(r.json.result.merged).toEqual([])
    // Nothing merged by the run, and the decision is on no side of a proposal (the model was never shown it).
    expect(await store.readThreads(lead)).toEqual(before)
    expect(asked).not.toContain('Shed roof decision')
    for (const p of proposals) expect([p.from.id, p.into.id]).not.toContain(DECISION)
    expect((await api('GET', `/api/v1/org/organize/merges?node=${lead}`)).json.proposals).toEqual(proposals)

    // The kept card became a decision between the proposal and his Apply: refused, nothing written, and no longer listed.
    const into = await stored(M_INTO)
    await setThread(M_INTO, { state: 'needs', options: [{ label: 'Bigger breaker' }, { label: 'New heater' }] } as Partial<OrgThread>)
    const held = await store.readThreads(lead)
    const refused = await api('POST', '/api/v1/org/organize/merges/apply', { node: lead, from: M_FROM, into: M_INTO })
    expect(refused.status).toBe(409)
    expect(refused.json.error?.code ?? refused.json.code).toBe('organize_refused')
    // The sentence names the thread by its title; its id is beside it, never in it.
    expect(refused.json.error.message).toBe('Not merged. The thread "Greenhouse heater trips at night" stays as it is: it waits on your decision. A thread that waits on your decision is never merged by Organize.')
    expect(refused.json.error.message).not.toMatch(/th-[0-9a-f]{8}/)
    expect(refused.json).toMatchObject({ rule: 'decision_merged', thread: M_INTO })
    expect(await store.readThreads(lead)).toEqual(held)
    expect(((await api('GET', `/api/v1/org/organize/merges?node=${lead}`)).json.proposals as typeof proposals).some((p) => p.into.id === M_INTO)).toBe(false)
    // A decision thread named directly is refused too, either side.
    for (const [from, to] of [[DECISION, SEEN_B], [SEEN_B, DECISION]]) expect((await api('POST', '/api/v1/org/organize/merges/apply', { node: lead, from, into: to })).status).toBe(409)
    await setThread(M_INTO, { state: into.state, options: undefined } as Partial<OrgThread>)

    // His Apply: one card, the moved reply still unseen with the same marks, the source a closed record.
    const from = await stored(M_FROM)
    const moved = from.messages[0]!
    expect(unseenIds(from)).toEqual([moved.id])
    const applied = await api('POST', '/api/v1/org/organize/merges/apply', { node: lead, from: M_FROM, into: M_INTO }, { 'x-walnut-caller-sid': LEAD_SID })
    expect(applied.status).toBe(200)
    expect(applied.json.merged).toBe(M_FROM)
    const kept = await stored(M_INTO)
    const there = kept.messages.find((m) => m.id === moved.id)!
    expect(there).toMatchObject({ mergedFrom: M_FROM, text: moved.text })
    expect(there.readAt).toBe(moved.readAt)
    expect(there.readAt).toBeUndefined()
    expect(unseenIds(kept)).toContain(moved.id)
    // The kept card's own marks are as they were, and both summaries are on it, each a message of its own once.
    expect(marksOf({ ...kept, messages: kept.messages.filter((m) => m.id !== moved.id) })).toEqual(marksOf(into))
    expect(kept.reply).toBe(from.reply)
    const said = messagesOn(kept, new Date().toISOString()).map(([words]) => words)
    for (const words of [from.reply, into.reply]) expect(said.filter((x) => x === words)).toEqual([words])
    const record = await stored(M_FROM)
    expect(record.mergedInto).toMatchObject({ id: M_INTO, by: `task:${lead}` })
    expect(record.messages).toEqual([])
    // What the record keeps for a split back (the merged thread's own words) is the store's: no read serves it.
    expect(record.mergeKept?.from).toMatchObject({ id: M_FROM, reply: from.reply })
    for (const p of [`/api/v1/tasks/${lead}/threads`, `/api/v1/tasks/${lead}/threads?closed=1`, `/api/v1/tasks/${lead}/threads/${M_FROM}`, `/api/v1/tasks/${lead}/threads/${M_INTO}`]) {
      const read = await api('GET', p)
      expect(read.status, p).toBe(200)
      expect(JSON.stringify(read.json), p).not.toContain('mergeKept')
    }
    expect((await api<{ threads: OrgThread[] }>('GET', `/api/v1/tasks/${lead}/threads?closed=1`)).json.threads.find((t) => t.id === M_FROM)?.mergedInto?.id).toBe(M_INTO)
    expect(JSON.stringify(applied.json)).not.toContain('mergeKept')
    // The applied proposal is gone from the list, and the merge is listed with what a split back needs.
    const listed = (await api('GET', `/api/v1/org/organize/merges?node=${lead}`)).json
    expect((listed.proposals as typeof proposals).some((p) => p.from.id === M_FROM)).toBe(false)
    expect(listed.merged).toEqual([{ from: M_FROM, into: M_INTO, title: 'Greenhouse heater trips again', intoTitle: 'Greenhouse heater trips at night', at: expect.any(String) }])

    // Skip is remembered: the compost pair is not proposed again while both cards are unchanged.
    expect((await api('POST', '/api/v1/org/organize/merges/skip', { node: lead, from: S_ONE, into: S_TWO })).json).toEqual({ skipped: true })
    const again = await run('merge')
    expect((again.json.result.proposals as typeof proposals).some((p) => [p.from.id, p.into.id].includes(S_ONE))).toBe(false)
    // A card that changed since is proposed again.
    await setThread(S_TWO, { title: 'Compost bins turning by hand each week' })
    const later = await run('merge')
    expect((later.json.result.proposals as typeof proposals).some((p) => [p.from.id, p.into.id].includes(S_ONE))).toBe(true)

    // Split back: the merged thread is a thread again under its own id, with its message still unseen,
    // its summary as it was, and no closed record of it beside it (2026-12-23 QA: a new id, no summary,
    // and the record left in Closed, two cards of one title).
    const back = await api('POST', '/api/v1/org/organize/merges/split-back', { node: lead, from: M_FROM, into: M_INTO })
    expect(back.status, JSON.stringify(back.json)).toBe(200)
    expect(back.json.messages).toEqual([moved.id])
    expect(back.json.thread.id).toBe(M_FROM)
    const restored = await stored(back.json.thread.id)
    expect(restored.title).toBe('Greenhouse heater trips again')
    expect(restored.closed).toBeUndefined()
    expect([restored.mergedInto, restored.mergeKept]).toEqual([undefined, undefined])
    expect([restored.reply, restored.replyAt, restored.state, restored.latest]).toEqual([from.reply, from.replyAt, from.state, from.latest])
    expect(restored.reply).toBe('The greenhouse heater tripped once more on Tuesday night.')
    // As the API serves the node's threads: one thread of that title, none saying it was merged.
    const all = (await api<{ threads: OrgThread[] }>('GET', `/api/v1/tasks/${lead}/threads`)).json.threads
    expect((await api<{ threads: OrgThread[] }>('GET', `/api/v1/tasks/${lead}/threads?closed=1`)).json.threads.filter((t) => t.title === 'Greenhouse heater trips again' || t.mergedInto?.id === M_INTO)).toEqual([])
    expect(all.filter((t) => t.title === 'Greenhouse heater trips again').map((t) => [t.id, t.mergedInto])).toEqual([[M_FROM, undefined]])
    expect((await store.readThreads(lead)).threads.filter((t) => t.id === M_FROM || t.mergedInto?.id === M_INTO).map((t) => [t.id, !!t.mergedInto])).toEqual([[M_FROM, false]])
    expect((await served(M_FROM)).id).toBe(M_FROM)
    // The kept card: its own summary again, and the id no longer names it.
    expect([(await stored(M_INTO)).reply, (await stored(M_INTO)).was]).toEqual([into.reply, undefined])
    expect(restored.messages.map((m) => m.id)).toEqual([moved.id])
    expect(restored.messages[0]!.readAt).toBeUndefined()
    expect(unseenIds(restored)).toEqual([moved.id])
    const target = await stored(M_INTO)
    expect(target.closed).toBeUndefined()
    expect(target.messages.map((m) => m.id)).toEqual(into.messages.map((m) => m.id))
    expect(target.messages.map((m) => m.readAt)).toEqual(into.messages.map((m) => m.readAt))
    const none = await api('POST', '/api/v1/org/organize/merges/split-back', { node: lead, from: M_FROM, into: M_INTO })
    expect(none.status).toBe(409)
    expect(none.json.error.message).not.toMatch(/th-[0-9a-f]{8}/)
    expect(none.json).toMatchObject({ thread: M_INTO, from: M_FROM })
    expect((await api('GET', `/api/v1/org/organize/merges?node=${lead}`)).json.merged).toEqual([])
    // Apply takes a pair that is no stored proposal (a session may ask for a merge), under the same rules: here the one he skipped.
    const direct = await api('POST', '/api/v1/org/organize/merges/apply', { node: lead, from: S_TWO, into: S_ONE }, { 'x-walnut-caller-sid': LEAD_SID })
    expect(direct.status).toBe(200)
    expect(direct.json.merged).toBe(S_TWO)
    expect(((await api('GET', `/api/v1/org/organize/merges?node=${lead}`)).json.merged as Json[]).map((m) => [m.from, m.into])).toEqual([[S_TWO, S_ONE]])
    setAuditReadOverride('organize-merge', null)
  })

  it('merge, sure: the run merges the pair as Walnut; the row says so, and its Undo is refused once taken back', async () => {
    expect((await api('POST', '/api/v1/org/organize/merges/split-back', { node: lead, from: S_TWO, into: S_ONE })).status).toBe(200)
    // The pair just taken apart is never joined again: the other pair is what a run may merge.
    setAuditReadOverride('organize-merge', async (input) => numbered(input, () => 'SURE: one subject told twice | both summaries and every message'))
    const r = await run('merge')
    setAuditReadOverride('organize-merge', null)
    expect(r.status).toBe(200)
    const merged = r.json.result.merged as Array<{ from: string; into: string }>
    expect(merged.some((m) => [m.from, m.into].includes(S_ONE) || [m.from, m.into].includes(S_TWO))).toBe(false)
    for (const m of merged) {
      expect((await stored(m.from)).mergedInto).toMatchObject({ id: m.into, by: 'agent' })
      const row = ((await api('GET', `/api/v1/tasks/${lead}/threads`)).json.threads as Json[]).find((t) => t.id === m.into)!
      const change = (row.undoable as Json[]).find((c) => c.kind === 'merge' && c.thread === m.from)!
      expect(change).toMatchObject({ by: 'agent' })
      const back = await api('POST', `/api/v1/tasks/${lead}/threads/${m.into}/undo`, { kind: 'merge', at: change.at, thread: m.from })
      expect(back.status).toBe(200)
      expect(back.json.thread.id).toBe(m.from)
      expect((await stored(m.from)).closed).toBeUndefined()
      const twice = await api('POST', `/api/v1/tasks/${lead}/threads/${m.into}/undo`, { kind: 'merge', at: change.at, thread: m.from })
      expect(twice.status).toBe(409)
      expect(twice.json.error.code ?? twice.json.code).toBe('undo_gone')
    }
  })

  it('stale: the send delivers one request per agent session, the same run id sends once, and his own prompt is used until he resets it', async () => {
    const before = await store.readThreads(lead)
    expect((await run('stale')).status).toBe(400)
    const first = await run('stale', { run: 'run-garden-1' })
    expect(first.status).toBe(200)
    expect(first.json.result).toMatchObject({ agents: 2, cards: 3, failed: [], unreached: [] })
    expect((first.json.result.sent as Json[]).map((s) => [s.task, s.session, s.cards])).toEqual([[lead, LEAD_SID, 2], [below, BELOW_SID, 1]])
    expect(first.json.result.already).toBeUndefined()
    const [mine, theirs] = [staleNotes(LEAD_SID), staleNotes(BELOW_SID)]
    expect(mine.length).toBe(1)
    expect(theirs.length).toBe(1)
    expect(mine[0]!.message).toContain(STALE_PROMPT_DEFAULT)
    expect(mine[0]!.message).toContain(`${STALE} "Rain gauge readings"`)
    expect(mine[0]!.message).toContain(`${FLAG} "Seed order status"`)
    expect(mine[0]!.message).toContain('outcome="threads-stale"')
    expect(mine[0]!.message).not.toContain(STALE_BELOW)
    expect(theirs[0]!.message).toContain(`${STALE_BELOW} "Drip line pressure"`)
    // The same run id: nothing more goes out, and it answers that press's rows.
    const same = await run('stale', { run: 'run-garden-1' })
    expect(same.json.result.already).toBe(true)
    expect(same.json.result.sent).toEqual(first.json.result.sent)
    expect(same.json.result.unsure).toBeUndefined()
    // The same pile under another id: nothing goes out either, and it answers its OWN rows, none
    // sent, with how many cards were asked within the hour and whose Organize asked them.
    const other = await run('stale', { run: 'run-garden-2' })
    expect(other.json.result).toMatchObject({ already: true, sent: [], agents: 0, cards: 0, failed: [], askedBefore: 3, askedBy: [{ node: lead, title: 'Allotment VP', cards: 3 }] })
    expect(staleNotes(LEAD_SID).length).toBe(1)
    expect(staleNotes(BELOW_SID).length).toBe(1)
    // No thread was written by the request.
    expect(await store.readThreads(lead)).toEqual(before)

    // A press is a real delivery: each agent's session starts and takes the request, and a session
    // that just ended in an error takes none until it has settled (a press then names it as not
    // reached). So a later press waits for what the preview says a send reaches: both agents, every card.
    const bothReached = () => vi.waitFor(async () => {
      expect((await api('GET', `/api/v1/org/organize/preview?node=${lead}`)).json.stale).toEqual({ agents: 2, cards: 3, unreached: 0 })
    }, { timeout: 20_000, interval: 250 })
    // His own prompt is what the next run sends; a reset restores the default.
    const own = 'Look at each garden card below and say in one line whether it still holds.'
    const saved = await api('PUT', '/api/v1/org/organize/prompts/stale', { text: own }, { 'x-walnut-caller-sid': LEAD_SID })
    expect(saved.json.prompt).toMatchObject({ text: own, overridden: true, by: `task:${lead}`, default: STALE_PROMPT_DEFAULT })
    expect(((await api<{ actions: Json[] }>('GET', '/api/v1/org/organize/actions')).json.actions.find((a) => a.id === 'stale'))).toMatchObject({ prompt: own, overridden: true, default: STALE_PROMPT_DEFAULT })
    await clearStaleRecordsForTests()
    await bothReached()
    await run('stale', { run: 'run-garden-3' })
    const second = staleNotes(LEAD_SID)[1]!
    expect(second.message).toContain(own)
    expect(second.message).not.toContain(STALE_PROMPT_DEFAULT)
    // Saving the default again, or an empty text, takes his version off, as the reset does.
    expect((await api('PUT', '/api/v1/org/organize/prompts/stale', { text: STALE_PROMPT_DEFAULT })).json.prompt.overridden).toBe(false)
    await api('PUT', '/api/v1/org/organize/prompts/stale', { text: own })
    const reset = await api('DELETE', '/api/v1/org/organize/prompts/stale')
    expect(reset.json.prompt).toEqual({ text: STALE_PROMPT_DEFAULT, default: STALE_PROMPT_DEFAULT, overridden: false })
    await clearStaleRecordsForTests()
    await bothReached()
    await run('stale', { run: 'run-garden-4' })
    expect(staleNotes(LEAD_SID)[2]!.message).toContain(STALE_PROMPT_DEFAULT)
  })

  it('stale: a press while the server is stopping hands nothing over and names each agent, and the same press sends once the server takes it', async () => {
    await clearStaleRecordsForTests()
    await vi.waitFor(async () => {
      expect((await api('GET', `/api/v1/org/organize/preview?node=${lead}`)).json.stale).toEqual({ agents: 2, cards: 3, unreached: 0 })
    }, { timeout: 20_000, interval: 250 })
    const [mine, theirs] = [staleNotes(LEAD_SID).length, staleNotes(BELOW_SID).length]
    // A stop for a leader switch began (what a deploy's restart is): no request leaves this server.
    stopLeaderClocks()
    let failed: { status: number; json: Json }
    try {
      failed = await run('stale', { run: 'run-garden-stopping' })
    } finally {
      resumeLeaderClocks()
    }
    expect(failed.status).toBe(200)
    // Nothing sent, each agent named as not delivered, with why (the page names them beside its Retry).
    expect(failed.json.result).toMatchObject({ agents: 2, cards: 3, sent: [], unreached: [] })
    expect((failed.json.result.failed as Json[]).map((f) => [f.task, f.title, f.error])).toEqual([[lead, 'Allotment VP', 'the server is stopping'], [below, 'Water system', 'the server is stopping']])
    expect(failed.json.result.already).toBeUndefined()
    expect([staleNotes(LEAD_SID).length, staleNotes(BELOW_SID).length]).toEqual([mine, theirs])
    // Nothing was kept as asked: the preview still counts every card.
    expect((await api('GET', `/api/v1/org/organize/preview?node=${lead}`)).json.stale).toEqual({ agents: 2, cards: 3, unreached: 0 })
    // The same run id again (what the page's Retry sends). A press that handed nothing over kept no record, so
    // this is its first send: each agent gets its one request. (A retry of only the rows that failed, after some
    // went out, is tests/core/org/organize-stale-once.test.ts (d).)
    const retried = await run('stale', { run: 'run-garden-stopping' })
    expect(retried.json.result).toMatchObject({ agents: 2, cards: 3, failed: [], unreached: [] })
    expect((retried.json.result.sent as Json[]).map((x) => [x.task, x.cards])).toEqual([[lead, 2], [below, 1]])
    expect([staleNotes(LEAD_SID).length, staleNotes(BELOW_SID).length]).toEqual([mine + 1, theirs + 1])
    // And once more: answered from its record, nothing sent twice.
    const again = await run('stale', { run: 'run-garden-stopping' })
    expect(again.json.result).toMatchObject({ already: true, failed: [] })
    expect([staleNotes(LEAD_SID).length, staleNotes(BELOW_SID).length]).toEqual([mine + 1, theirs + 1])
  })

  it('a session caller runs an action like a person, and the write records it', async () => {
    await agentsIdle()
    await store.writeThreadsFor(lead, (cur) => ({ file: { ...cur, threads: [...cur.threads, thread(id('0d00'), 'Mulch for the beds', [q(140, 'Is the mulch down?', 'The mulch is down.', true)])] }, out: undefined }))
    const r = await run('close', {}, { 'x-walnut-caller-sid': LEAD_SID })
    expect(r.status).toBe(200)
    const closed = r.json.result.closed as Array<{ thread: string }>
    expect(closed.length).toBeGreaterThan(0)
    expect((await stored(closed[0]!.thread)).closed).toMatchObject({ by: 'agent', settled: 'organize', pressedBy: `task:${lead}` })
    // No model here: the rule alone closed them, and the answer says so.
    expect(r.json.result).toMatchObject({ model: false, left: 0 })
  })

  it('reopen: a close is taken back only while it is still that Organize close, checked by the server', async () => {
    await agentsIdle()
    const R = [id('0d01'), id('0d02'), id('0d03'), id('0d04'), id('0d05')]
    const TITLES = ['Bean poles', 'Bird nets', 'Raspberry canes', 'Onion sets', 'Leek bed']
    await store.writeThreadsFor(lead, (cur) => ({
      file: { ...cur, threads: [...cur.threads, ...R.map((tid, i) => thread(tid, TITLES[i]!, [q(120 + i, `Are the ${TITLES[i]!.toLowerCase()} in?`, `The ${TITLES[i]!.toLowerCase()} are in.`, true)]))] },
      out: undefined,
    }))
    const first = await run('close')
    expect(first.status).toBe(200)
    const rows = first.json.result.closed as Array<{ thread: string; at: string }>
    const atOf = (tid: string, from = rows): string => from.find((c) => c.thread === tid)!.at
    for (const tid of R) expect((await stored(tid)).closed).toMatchObject({ settled: 'organize', at: atOf(tid) })
    const reopen = (tid: string, at: unknown = atOf(tid), headers: Record<string, string> = {}) => api('POST', '/api/v1/org/organize/reopen', { node: lead, thread: tid, ...(at === undefined ? {} : { at }) }, headers)
    const patch = (tid: string, body: Json) => api('PATCH', `/api/v1/tasks/${lead}/threads/${tid}`, body)

    // Bad calls: no time, no time at all, a thread the node has not.
    expect((await api('POST', '/api/v1/org/organize/reopen', { node: lead, thread: R[0] })).status).toBe(400)
    expect((await reopen(R[0]!, 'yesterday')).status).toBe(400)
    expect((await reopen('garden', atOf(R[0]!))).status).toBe(400)
    const none = await reopen(id('0dff'), atOf(R[0]!))
    expect([none.status, none.json.error.code]).toEqual([404, 'no_thread'])

    // Another time than the close that stands: nothing is reopened.
    const wrong = await reopen(R[0]!, ago(30))
    expect(wrong.status).toBe(409)
    expect(wrong.json).toMatchObject({ error: { code: 'not_organize_close' }, thread: R[0], now: 'organize' })
    expect((await stored(R[0]!)).closed!.at).toBe(atOf(R[0]!))

    // Its own close: open again, by the server's one write; the answer is the thread.
    const was = await stored(R[0]!)
    const ok = await reopen(R[0]!)
    expect(ok.status).toBe(200)
    expect(ok.json.thread).toMatchObject({ id: R[0], state: 'answered' })
    expect(ok.json.thread.closed).toBeUndefined()
    const open = await stored(R[0]!)
    expect(open.closed).toBeUndefined()
    expect(marksOf(open)).toEqual(marksOf(was))
    // The same press again: open already, said in a sentence with no id in it.
    const twice = await reopen(R[0]!)
    expect(twice.status).toBe(409)
    expect(twice.json).toMatchObject({ error: { code: 'not_organize_close', message: 'Not reopened. It is open already: it was reopened since.' }, now: 'open' })

    // He reopened it on its card and closed it himself since, on another screen: his close stays.
    expect((await patch(R[1]!, { reopen: true })).status).toBe(200)
    await setThread(R[1]!, { closed: { how: 'acked', at: new Date().toISOString(), by: 'human' } } as unknown as Partial<OrgThread>)
    const his = await stored(R[1]!)
    const refused = await reopen(R[1]!)
    expect(refused.status).toBe(409)
    expect(refused.json).toMatchObject({ error: { code: 'not_organize_close', message: 'Not reopened. You closed it yourself since, so it stays closed.' }, thread: R[1], now: 'him' })
    expect(refused.json.error.message).not.toMatch(/th-[0-9a-f]{8}/)
    expect(await stored(R[1]!)).toEqual(his)

    // Reopened and closed again by a later run of Organize: the first run's Reopen is refused, the later run's opens it.
    expect((await patch(R[2]!, { reopen: true })).status).toBe(200)
    const later = (await run('close')).json.result.closed as Array<{ thread: string; at: string }>
    expect(later.map((c) => c.thread)).toContain(R[2])
    expect(atOf(R[2]!, later)).not.toBe(atOf(R[2]!))
    const stale = await reopen(R[2]!)
    expect([stale.status, stale.json.now]).toEqual([409, 'organize'])
    expect((await stored(R[2]!)).closed!.at).toBe(atOf(R[2]!, later))
    expect((await reopen(R[2]!, atOf(R[2]!, later))).status).toBe(200)

    // Reopened and merged into another thread since: not reopened, and not followed into that thread.
    expect((await patch(R[3]!, { reopen: true })).status).toBe(200)
    await store.mergeThread(lead, R[3]!, R[4]!, 'human')
    const merged = await reopen(R[3]!)
    expect([merged.status, merged.json.now]).toEqual([409, 'merged'])
    expect((await stored(R[3]!)).mergedInto?.id).toBe(R[4])

    // A session calls it like a person, and the reopened thread records it.
    const sessionRows = (await run('close', {}, { 'x-walnut-caller-sid': LEAD_SID })).json.result.closed as Array<{ thread: string; at: string }>
    expect(sessionRows.map((c) => c.thread)).toContain(R[2])
    const bySession = await reopen(R[2]!, atOf(R[2]!, sessionRows), { 'x-walnut-caller-sid': LEAD_SID })
    expect(bySession.status).toBe(200)
    expect(await stored(R[2]!)).toMatchObject({ by: `task:${lead}` })
    expect((await stored(R[2]!)).closed).toBeUndefined()
  })

  it('outdated together with a close in one thread_update: the whole call is refused before anything is written', async () => {
    const before = await stored(FLAG)
    const call = (args: Json) => executeOp('thread_update', { id: FLAG, ...args }, { apiBase: base, origin: '__local__', callerMode: 'session', callerSid: LEAD_SID })
      .then((v) => JSON.stringify(v), (e: unknown) => (e instanceof Error ? e.message : String(e)))
    const out = await call({ close: 'acked', close_why: 'The order arrived.', outdated: 'The seed order was cancelled.' })
    expect(out).toContain('outdated and close cannot go together')
    // Neither write landed: the thread is open, with no flag.
    expect(await stored(FLAG)).toEqual(before)
    // The check alone says the same, and still passes a flag with no close and a cleared flag with one.
    const check = (more: Json) => api('POST', '/api/v1/org/organize/outdated', { node: lead, thread: FLAG, check: true, ...more })
    expect((await check({ why: 'Cancelled.', closes: true })).status).toBe(400)
    expect((await check({ why: 'Cancelled.' })).json).toEqual({ ok: true })
    expect((await check({ why: '', closes: true })).json).toEqual({ ok: true })
    expect(await stored(FLAG)).toEqual(before)
  })

  it('outdated with another field while Organize is off: the whole call is refused and nothing is written', async () => {
    const before = await stored(FLAG)
    await switches(true, false)
    const out = await executeOp('thread_update', { id: FLAG, state: 'pending', outdated: 'The seed order was cancelled.' }, { apiBase: base, origin: '__local__', callerMode: 'session', callerSid: LEAD_SID })
      .then((v) => JSON.stringify(v), (e: unknown) => (e instanceof Error ? e.message : String(e)))
    expect(out).toContain('Organize is off')
    // Neither write landed: the state is as it was, and no flag is on the card.
    expect(await stored(FLAG)).toEqual(before)
    await switches(true)
  })

  it('outdated: the agent flags a card with thread_update, the thread payload shows it, and a new answer clears it', async () => {
    const before = await stored(FLAG)
    const out = await executeOp('thread_update', { id: FLAG, outdated: 'The seed order was cancelled and placed again elsewhere.' }, { apiBase: base, origin: '__local__', callerMode: 'session', callerSid: LEAD_SID }) as Json
    expect(JSON.stringify(out)).toContain(FLAG)
    const flagged = await stored(FLAG)
    expect(flagged.outdated).toMatchObject({ why: 'The seed order was cancelled and placed again elsewhere.', by: `task:${lead}` })
    // Only the flag: the card neither closed nor moved, and nothing was marked read.
    expect({ ...flagged, outdated: undefined }).toEqual({ ...before, outdated: undefined })
    expect((await served(FLAG)).outdated?.why).toBe('The seed order was cancelled and placed again elsewhere.')
    // A person may take it off, and set it again through the route.
    expect((await api('POST', '/api/v1/org/organize/outdated', { node: lead, thread: FLAG, why: null })).json.thread.outdated).toBeUndefined()
    expect(await stored(FLAG)).toEqual(before)
    expect((await api('POST', '/api/v1/org/organize/outdated', { node: lead, thread: FLAG, why: 'Cancelled.' })).status).toBe(200)
    expect((await stored(FLAG)).outdated?.why).toBe('Cancelled.')
    // The node's new answer on it: its words are current again.
    // (a reply already kept under a message stays: the answer is to a new message of his, as in a real chat.)
    const asked = { id: 'tm-0000f00001', at: new Date().toISOString(), text: 'Did the seeds arrive?', via: 'chat', readsNothing: true }
    await setThread(FLAG, { messages: [...before.messages, asked] } as unknown as Partial<OrgThread>)
    // His own new message leaves the flag: the node wrote nothing yet.
    expect((await stored(FLAG)).outdated?.why).toBe('Cancelled.')
    expect(await store.setThreadAnswers(lead, new Map([[asked.id, { text: 'The seeds arrived this morning: beans and peas.', at: new Date(Date.now() + 1000).toISOString(), part: true }]]))).toBe(1)
    expect((await stored(FLAG)).outdated).toBeUndefined()
    expect((await served(FLAG)).outdated).toBeUndefined()
  })
})
