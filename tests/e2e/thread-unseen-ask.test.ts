/**
 * The agent decides first how its unread replies are shown, end to end (experiment
 * threads_compact_ask; src/core/org/thread-unseen-ask.ts, the `unseen` line of thread-recheck.ts and
 * the `keep` of the Compact route).
 *
 * Real server, the real runner and the stand-in CLI (tests/providers/mock-claude.mjs, its
 * `stream-partial-say:` turn) behind a mock daemon; only the CLI is stood in. Three real turns write
 * three replies on one thread, all unread. Then a pass of the thread reminder puts ONE note into the
 * session that wrote them (delivered through the real queue), marked on the thread; a second pass
 * sends nothing, and Walnut's own Compact leaves the batch alone (`asked`). The session's answer,
 * sent as a session calls the route (the api op), each case on a thread of its own:
 *   latest    the record carries the newest reply's own words, all three in its fold;
 *   combined  the record carries the session's own words (checked: they keep every fact of the newest);
 *   apart     the replies stay a box each and no run combines them;
 *   none      nothing combines them by itself, however long it waits (no timed fallback since
 *             2026-12-18); a late answer still decides, and his own Compact combines them.
 * Nothing is marked read in any case. A task below's card: the note goes to that task's own session,
 * never to its lead's. With the switch off no note goes and Compact by itself is as before.
 * Invented garden data.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { untilSessionSettled } from '../helpers/session-settled.js'
import fs from 'node:fs/promises'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import type { Server } from 'node:http'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-thread-unseen-ask'))
/** Every send into a session, as the queue got it: the note is read from here, and still delivered. */
const sends = vi.hoisted(() => [] as Array<{ sid: string; message: string; source?: string }>)
vi.mock('../../src/core/session-message-queue.js', async (orig) => {
  const m = await orig<typeof import('../../src/core/session-message-queue.js')>()
  return {
    ...m,
    sendMessageToSession: async (...args: Parameters<typeof m.sendMessageToSession>) => {
      sends.push({ sid: args[0], message: args[1], source: (args[2] as { source?: string } | undefined)?.source })
      return m.sendMessageToSession(...args)
    },
  }
})

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { sessionRunner } from '../../src/providers/claude-code-session.js'
import { createMockDaemon, type MockDaemon } from '../helpers/mock-daemon.js'
import { addTask, listTasks, updateTaskRaw } from '../../src/core/task-manager.js'
import { createSessionRecord, getSessionByClaudeId, updateSessionRecord } from '../../src/core/session-tracker.js'
import { fileThreadMessage, readThreads } from '../../src/core/org/threads-store.js'
import { executeOp } from '../../src/ops/index.js'
import { compactParts } from '../../src/core/org/thread-compact.js'
import { sharedAnswers } from '../../src/core/org/thread-view.js'
import { compactNode, compactOn } from '../../src/core/org/thread-compact-run.js'
import { compactSoonWaiting, resetCompactAutoForTests } from '../../src/core/org/thread-compact-auto.js'
import { completeTask } from '../../src/core/task-manager.js'
import { nodeWillBeAsked, noteReasonsOn, runThreadRecheck, THREAD_RECHECK_SOURCE } from '../../src/core/org/thread-recheck.js'
import { UNSEEN_ANSWER_MS, UNSEEN_HEAD, unseenBatchOf } from '../../src/core/org/thread-unseen-ask.js'
import { nodeThreadsView } from '../../src/core/org/node-view.js'
import { _resetOrgEnabledForTesting } from '../../src/core/org/org-enabled.js'

let server: Server
let daemon: MockDaemon
let port: number
let root = ''
const MOCK_CLI = path.resolve(import.meta.dirname, '../providers/mock-claude.mjs')

async function api<T = Record<string, unknown>>(method: string, p: string, body?: unknown): Promise<{ status: number; json: T }> {
  const res = await fetch(`http://127.0.0.1:${port}${p}`, {
    method, headers: { 'content-type': 'application/json' }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  })
  return { status: res.status, json: await res.json().catch(() => ({})) as T }
}

const reply = (words: string, latest: string) => ['Here is the answer.', '', '<walnut-card open="{thread}"/>', words, `<walnut-card thread="{thread}" state="answered" latest="${latest}"/>`].join('\n')
const asking = (said: string) => `stream-partial-say:${Buffer.from(said).toString('base64url')}`

/** The Threads switches of a user with Compact on (as tests/e2e/thread-compact-auto-turn-end.test.ts sets them). */
const SWITCHES: Record<string, boolean> = {
  threads_ack_every_card: true, threads_ack_stays: true, threads_apart_own_card: true, threads_ask_is_needs: true,
  threads_benchmark: true, threads_box_input: true, threads_branch_keeps_parent: true,
  threads_card_boxes: true, threads_card_check: true, threads_card_full: true,   threads_card_whole: true, threads_close_motion: true, threads_close_settled: true, threads_compact: true,
  threads_done_group: true, threads_done_has_result: true,
  threads_feed_stable: true, threads_fold_by_state: true, threads_hand_quoted: true,
  threads_holding_ack: true, threads_layers: true, threads_layers_auto: true,
  threads_line_words_current: true, threads_modes: true,
  // Compact needs it (thread-compact-run.ts COMPACT_NEEDS); his chat message is then chat until a thread
  // takes it, so his questions go on a card his opening words opened (threeReplies).
  threads_one_card: true, threads_one_matter: true, threads_pop_up: true, threads_reply_is_card: true,
  threads_reply_said: true, threads_reply_tag: true, threads_card_stream: true,
  // Each question of his files apart, so the three replies are three boxes (see STEPS).
  threads_followup_joins: false, 
}
const flag = async (on: boolean) => {
  expect((await api('PUT', '/api/config', { experimental: { ...SWITCHES, threads_compact_ask: on } })).status).toBe(200)
  await vi.waitFor(async () => { expect(await compactOn()).toBe(true) }, { timeout: 30_000, interval: 100 })
}

beforeAll(async () => {
  _resetOrgEnabledForTesting(true)
  await fs.mkdir(WALNUT_HOME, { recursive: true })
  daemon = await createMockDaemon()
  sessionRunner.setTestDaemonUrl(`ws://127.0.0.1:${daemon.port}`)
  daemon.setCliCommand(MOCK_CLI)
  server = await startServer({ port: 0, dev: true })
  port = (server.address() as { port: number }).port
  root = `http://127.0.0.1:${port}`
}, 120_000)

afterAll(async () => {
  _resetOrgEnabledForTesting()
  sessionRunner.setTestDaemonUrl(undefined)
  await stopServer()
  await daemon?.stop()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
}, 60_000)

interface Node { taskId: string; sid: string; thread: string; boxes: number }

/**
 * Three replies, each to a question of his of its own: a box each on the card, as the page draws
 * them (counted below). His opening words opened the card; his three questions are his Follow ups on it
 * (a chat message of his is chat until a thread takes it, and its note names no thread for the
 * stand-in CLI's line), each answered by its own line there.
 */
const STEPS = [
  { words: 'The heater is ordered: a 2 kW fan heater, here on Monday.', latest: 'ordered' },
  { words: 'The heater came early and is wired in; it runs on its own circuit.', latest: 'wired in' },
  { words: 'The heater runs: the greenhouse held 12 degrees all night, log in /garden/logs/heater.txt.', latest: 'held 12 degrees' },
]
const NEWEST = STEPS[STEPS.length - 1]!.words

/** A task with Threads on and a live session, which writes three replies on one thread in three real turns. */
async function threeReplies(title: string, opts: { parent?: string } = {}): Promise<Node> {
  const taskId = (await addTask({ title, project: 'Garden', ...(opts.parent ? { parent_task_id: opts.parent } : {}) } as never)).task.id
  await updateTaskRaw(taskId, { threads_on: true, phase: 'IN_PROGRESS' } as never, { emitEvent: true })
  const sid = (await sessionRunner.startSession({ taskId, cwd: WALNUT_HOME, message: 'Ready', project: 'Garden', preassignedSessionId: randomUUID() })).claudeSessionId
  await untilSessionSettled(sid, { timeout: 30_000 })
  // His opening words on a card of their own, as Walnut filed a chat message of his before chat-first (no session's turn holds it).
  const opened = await fileThreadMessage(taskId, { text: 'The greenhouse needs a heater before the frost.', via: 'chat', at: new Date().toISOString() })
  const thread = opened.thread.id
  // Each question typed in the box of those opening words (threads_box_input): it reads that box alone,
  // which holds no answer, so no question of his is a receipt for an answer before it (reads-nothing.ts).
  const box = { threadRe: opened.message.id, threadReAt: opened.message.at }
  for (let k = 0; k < STEPS.length; k++) {
    const q = STEPS[k]!
    const sent = await api('POST', `/api/v1/sessions/${sid}/messages`, { text: asking(reply(q.words, q.latest)), threadId: thread, ...box })
    expect(sent.status, JSON.stringify(sent.json)).toBe(202)
    await vi.waitFor(async () => {
      const t = (await readThreads(taskId)).threads.find((x) => x.id === thread)
      expect(t, 'his message filed in a thread').toBeTruthy()
      const all = (await readThreads(taskId)).threads
      expect(t!.messages.filter((m) => m.answer).map((m) => m.answer!.text), `turn ${k + 1}: ${JSON.stringify(all.map((x) => ({ id: x.id, state: x.state, reply: (x as { reply?: string }).reply?.slice(0, 40), closed: !!x.closed, movedTo: x.movedTo, msgs: x.messages.map((m) => [m.text.slice(0, 30), m.answer?.text.slice(0, 30)]) })))}`).toContain(q.words)
    }, { timeout: 40_000, interval: 250 })
    await untilSessionSettled(sid, { timeout: 30_000, interval: 100, queueEmpty: true })
  }
  const t0 = (await readThreads(taskId)).threads.find((x) => x.id === thread)!
  const all0 = (await readThreads(taskId)).threads
  const boxes = compactParts(t0 as never, sharedAnswers(all0), Date.now())
  expect(boxes.length, `the boxes he has not read: ${JSON.stringify(boxes.map((p) => [p.id, p.kind, p.text.slice(0, 24)]))}`).toBeGreaterThanOrEqual(3)
  return { taskId, sid, thread, boxes: boxes.length }
}

const stored = async (n: Node) => (await readThreads(n.taskId)).threads.find((t) => t.id === n.thread)!
const unread = async (n: Node) => {
  const all = (await readThreads(n.taskId)).threads
  return compactParts(all.find((t) => t.id === n.thread)! as never, sharedAnswers(all), Date.now()).length
}
const notesTo = (sid: string) => sends.filter((s) => s.sid === sid && s.source === THREAD_RECHECK_SOURCE)
/** The notes that ask about unread replies (a reply-clock line of the same reminder may come too, later). */
const asksTo = (sid: string) => notesTo(sid).filter((s) => s.message.includes('replies he has not read'))
/** The session answers the note with the op the note names (thread_compact), as its session calls it. */
const answer = async (n: Node, body: Record<string, unknown>) => {
  const out = await executeOp('thread_compact', { thread: n.thread, ...body }, { apiBase: root, origin: '__local__', callerMode: 'session', callerSid: n.sid })
  expect(out.ok, out.ok ? '' : out.message).toBe(true)
  return out.result as Record<string, any>
}

/**
 * What a pass that told this node nothing had before it, for the failure's own words (red once on 2026-12-25 with no
 * trace of why: a pass skips a node silently). `again`: what a second pass does, so a passing state shows as one.
 */
async function passSaw(n: Node): Promise<string> {
  const t = await stored(n)
  const task = (await listTasks()).find((x) => x.id === n.taskId)
  const s = await getSessionByClaudeId(n.sid)
  const all = (await readThreads(n.taskId)).threads
  const view = (await nodeThreadsView(n.taskId, { reader: 'recheck' })).threads.find((x) => x.id === n.thread)
  const batch = (x: unknown) => { const b = x && unseenBatchOf(x as never, n.taskId, sharedAnswers(all), Date.now()); return b ? b.count : null }
  const saw = {
    reasons: await noteReasonsOn(), willBeAsked: await nodeWillBeAsked(n.taskId),
    phase: task?.phase, threadsOn: task?.threads_on, session: { status: s?.process_status, reason: s?.status_reason, by: s?.status_changed_by, changed: s?.last_status_change },
    stored: { state: t?.state, closed: !!t?.closed, told: t?.unseenTold, compact: !!t?.compact, batch: batch(t) },
    view: { state: view?.state, batch: batch(view) }, at: new Date().toISOString(),
  }
  return `the pass told nothing: ${JSON.stringify({ ...saw, again: await runThreadRecheck() })}`
}

/** One pass now; the session is told once, the thread marked, and Walnut's own Compact leaves the batch to it. */
async function toldOnce(n: Node): Promise<string> {
  const woken = await runThreadRecheck()
  expect(woken, woken.includes(n.taskId) ? '' : await passSaw(n)).toContain(n.taskId)
  const sent = notesTo(n.sid)
  expect(sent).toHaveLength(1)
  const note = sent[0]!.message.split('<system-reminder>')[0]!
  expect(note).toContain('note="threads with several replies he has not read"')
  expect(note).toContain(UNSEEN_HEAD)
  expect(note).toContain(`- ${n.thread} `)
  expect(note).toContain(`: ${n.boxes} replies he has not read, the newest `)
  expect(note).toContain(`thread_compact {"thread":"${n.thread}","keep":"..."}`)
  // How each reply opens, oldest first: the node judges by them whether they are one piece of work.
  for (let k = 1; k <= n.boxes; k++) expect(note).toContain(`(${k}) "`)
  expect((await stored(n)).unseenTold).toMatchObject({ at: expect.any(String) })
  expect((await stored(n)).unseenTold?.pending).toBeUndefined()
  // A second pass: the same batch is told once.
  await untilSessionSettled(n.sid, { timeout: 30_000, interval: 100, queueEmpty: true })
  await runThreadRecheck()
  expect(asksTo(n.sid)).toHaveLength(1)
  // Walnut's own run (the one Compact's listener makes) leaves the batch to its node.
  const own = await compactNode(n.taskId, { min: 3, by: 'agent', auto: true })
  expect(own.skipped).toContainEqual({ thread: n.thread, why: 'asked' })
  expect((await stored(n)).compact).toBeUndefined()
  return note
}

describe('a thread with three replies he has not read', () => {
  it('switch off: no note, and Compact by itself combines them as before', async () => {
    await flag(false)
    const n = await threeReplies('Heat the greenhouse (off)')
    await runThreadRecheck()
    expect(notesTo(n.sid)).toHaveLength(0)
    expect((await stored(n)).unseenTold).toBeUndefined()
    const own = await compactNode(n.taskId, { min: 3, by: 'agent', auto: true })
    expect(own.compacted.map((c) => c.thread)).toEqual([n.thread])
  }, 240_000)

  it('latest: the newest reply stands for the three, all three in the fold, none read', async () => {
    await flag(true)
    const n = await threeReplies('Heat the greenhouse (latest)')
    const note = await toldOnce(n)
    // The note's size, for the record (the brief asked for its bytes).
    console.log(`unseen note bytes: ${Buffer.byteLength(note, 'utf8')} (head ${Buffer.byteLength(UNSEEN_HEAD, 'utf8')})`)
    const out = await answer(n, { keep: 'latest' })
    expect(out.compacted).toMatchObject([{ thread: n.thread, parts: n.boxes, model: false }])
    const t = await stored(n)
    expect(t.compact).toMatchObject({ text: NEWEST, model: false })
    expect(t.compact!.parts).toHaveLength(n.boxes)
    expect(t.compact!.auto).toBeUndefined()
    expect(await unread(n)).toBe(n.boxes)
  }, 240_000)

  it('combined: the session\'s own words, checked, all three in the fold, none read', async () => {
    await flag(true)
    const n = await threeReplies('Heat the greenhouse (combined)')
    await toldOnce(n)
    const words = 'The heater runs: the greenhouse held 12 degrees all night, log in /garden/logs/heater.txt. On the way: the 2 kW fan heater came early and is on its own circuit.'
    const out = await answer(n, { keep: 'combined', text: words })
    expect(out.compacted).toMatchObject([{ thread: n.thread, parts: n.boxes, model: true }])
    expect((await stored(n)).compact).toMatchObject({ text: words, model: true })
    expect(await unread(n)).toBe(n.boxes)
    // Words that drop the newest reply's path are refused, with what they left out, and nothing is written;
    // sent again with it, they stand.
    const m = await threeReplies('Heat the greenhouse (combined, lost a fact)')
    await toldOnce(m)
    const lost = await answer(m, { keep: 'combined', text: 'The heater runs and the greenhouse stays warm.' })
    expect(lost.compacted).toEqual([])
    expect(lost.skipped).toMatchObject([{ thread: m.thread, why: 'words', miss: { why: 'lost' } }])
    expect(lost.outcome).toMatch(/leaves out .* of the newest reply; nothing was written/)
    expect((await stored(m)).compact).toBeUndefined()
    // Words that name what no reply gave (an id of its own, a source line) are refused the same way.
    const made = await answer(m, { keep: 'combined', text: `${words} Source: ${m.thread}, checked 4 times.` })
    expect(made.skipped).toMatchObject([{ thread: m.thread, why: 'words', miss: { why: 'made' } }])
    expect((await stored(m)).compact).toBeUndefined()
    const fixed = await answer(m, { keep: 'combined', text: words })
    expect(fixed.compacted).toMatchObject([{ thread: m.thread, model: true }])
    // A source line naming the thread's own replies (for Walnut's readback check) is taken off the words he reads.
    const o = await threeReplies('Heat the greenhouse (combined, source line)')
    await toldOnce(o)
    const lined = await answer(o, { keep: 'combined', text: `${words}\n\nSource: this thread's replies; not checked by me.` })
    expect(lined.compacted).toMatchObject([{ thread: o.thread, model: true }])
    expect((await stored(o)).compact).toMatchObject({ text: words, model: true })
    // A cause of the node's own is its words to give: written as sent (2026-12-21, no wording rule on a thread write).
    const p = await threeReplies('Heat the greenhouse (combined, a cause of its own)')
    await toldOnce(p)
    const caused = `${words} The cause of the cold: the door was left open.`
    const guessed = await answer(p, { keep: 'combined', text: caused })
    expect(guessed.compacted).toMatchObject([{ thread: p.thread, model: true }])
    expect((await stored(p)).compact).toMatchObject({ text: caused, model: true })
  }, 480_000)

  it('apart: each reply stays a box, and no run combines them', async () => {
    await flag(true)
    const n = await threeReplies('Heat the greenhouse (apart)')
    await toldOnce(n)
    const out = await answer(n, { keep: 'apart' })
    expect(out.apart).toBe(true)
    expect((await stored(n)).compact).toMatchObject({ undone: true, text: '' })
    expect(await unread(n)).toBe(n.boxes)
    const later = Date.now() + UNSEEN_ANSWER_MS + 60_000
    await runThreadRecheck(later)
    expect(asksTo(n.sid)).toHaveLength(1)
    const own = await compactNode(n.taskId, { min: 3, by: 'agent', auto: true, now: later })
    expect(own.skipped).toContainEqual({ thread: n.thread, why: 'undone' })
    expect((await stored(n)).compact).toMatchObject({ undone: true })
  }, 240_000)

  it('no answer: nothing combines them by itself, however long it waits; a late answer still decides', async () => {
    await flag(true)
    const n = await threeReplies('Heat the greenhouse (no answer)')
    await toldOnce(n)
    // The turn ends themselves asked for Compact's run (it skips the batch as `asked`): forget those.
    resetCompactAutoForTests()
    for (const later of [Date.now() + UNSEEN_ANSWER_MS + 60_000, Date.now() + 2 * 3_600_000, Date.now() + 3 * 24 * 3_600_000]) {
      await runThreadRecheck(later)
      // No pass asks for Compact's own run, and Walnut's own run still leaves the batch to its node.
      expect(compactSoonWaiting()).not.toContain(n.taskId)
      const own = await compactNode(n.taskId, { min: 3, by: 'agent', auto: true, now: later })
      expect(own.skipped).toContainEqual({ thread: n.thread, why: 'asked' })
      expect(own.compacted).toEqual([])
      expect((await stored(n)).compact).toBeUndefined()
    }
    expect(asksTo(n.sid)).toHaveLength(1)
    expect(await unread(n)).toBe(n.boxes)
    // The node answers late: its choice still stands.
    const late = await answer(n, { keep: 'latest' })
    expect(late.compacted).toMatchObject([{ thread: n.thread, model: false }])
    expect((await stored(n)).compact).toMatchObject({ text: NEWEST })
    expect((await stored(n)).compact!.auto).toBeUndefined()
  }, 240_000)

  it('no answer: his own Compact combines them', async () => {
    await flag(true)
    const n = await threeReplies('Heat the greenhouse (no answer, his Compact)')
    await toldOnce(n)
    const his = await api('POST', '/api/v1/org/threads-compact/run', { node: n.taskId, thread: n.thread })
    expect(his.status, JSON.stringify(his.json)).toBe(200)
    expect((await stored(n)).compact).toMatchObject({ by: 'human' })
    expect((await stored(n)).compact!.parts).toHaveLength(n.boxes)
    expect(await unread(n)).toBe(n.boxes)
  }, 240_000)

  it('a node no pass can tell (its task completed) gets Compact by itself as before, never held', async () => {
    await flag(true)
    const n = await threeReplies('Heat the greenhouse (completed)')
    await completeTask(n.taskId)
    const own = await compactNode(n.taskId, { min: 3, by: 'agent', auto: true })
    expect(own.compacted.map((c) => c.thread)).toEqual([n.thread])
  }, 240_000)

  it('apart never takes off a combined reply he asked for; the route refuses a bad keep', async () => {
    await flag(true)
    const n = await threeReplies('Heat the greenhouse (his own compact)')
    // He asks for it himself (no session): his record.
    const his = await api('POST', '/api/v1/org/threads-compact/run', { node: n.taskId, thread: n.thread })
    expect(his.status).toBe(200)
    expect((await stored(n)).compact).toMatchObject({ by: 'human' })
    const out = await answer(n, { keep: 'apart' })
    expect(out).toMatchObject({ apart: false, skipped: [{ thread: n.thread, why: 'his' }] })
    expect((await stored(n)).compact).toMatchObject({ by: 'human' })
    expect((await stored(n)).compact!.undone).toBeUndefined()
    expect((await api('POST', '/api/v1/org/threads-compact/run', { node: n.taskId, keep: 'latest' })).status).toBe(400)
    expect((await api('POST', '/api/v1/org/threads-compact/run', { node: n.taskId, thread: n.thread, keep: 'newest' })).status).toBe(400)
    expect((await api('POST', '/api/v1/org/threads-compact/run', { node: n.taskId, thread: n.thread, keep: 'combined', text: '' })).status).toBe(400)
  }, 240_000)

  it('a task below\'s card: its own session is told, never its lead\'s', async () => {
    await flag(true)
    const lead = (await addTask({ title: 'VP Garden', project: 'Garden', source: 'local', org_role: 'lead' } as never)).task
    const leadSid = `unseen-lead-${randomUUID()}`
    await createSessionRecord(leadSid, lead.id, 'Garden')
    await updateSessionRecord(leadSid, { process_status: 'idle' } as never)
    const n = await threeReplies('Heat the greenhouse (below)', { parent: lead.id })
    await toldOnce(n)
    expect(notesTo(leadSid)).toHaveLength(0)
    expect((await readThreads(lead.id)).threads.some((t) => t.id === n.thread)).toBe(false)
  }, 240_000)
})
