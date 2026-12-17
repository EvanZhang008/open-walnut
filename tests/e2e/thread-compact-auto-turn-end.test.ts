/**
 * Compact by itself, end to end (experiment threads_compact, core/org/thread-compact-auto.ts): the
 * listener the server starts hears a real turn end file its reply, and once three replies of one
 * thread are unread the thread gets its combined record, with no call of runCompactSoon by the test.
 *
 * Real server, the real runner and the stand-in CLI (tests/providers/mock-claude.mjs, its
 * `stream-partial-say:` turn) behind a mock daemon; only the CLI is stood in. Three turns, each
 * answering one question of the same thread. Each event kind the listener runs on is covered: with
 * threads_card_stream on a turn end tells `cards-read` as well as `answered`; with it off only the
 * turn end's own write tells it. The test fails when any link of that chain breaks: the listener not
 * started, the kind a turn end tells skipped, a condition of the run saying no, or the run judging
 * the thread not to combine. Invented garden data.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { untilSessionSettled } from '../helpers/session-settled.js'
import fs from 'node:fs/promises'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import type { Server } from 'node:http'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-thread-compact-auto-turn-end'))

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { sessionRunner } from '../../src/providers/claude-code-session.js'
import { createMockDaemon, type MockDaemon } from '../helpers/mock-daemon.js'
import { addTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { readThreads, setThreadAnswers, writeThreadsFor } from '../../src/core/org/threads-store.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'
import { noteTurnCardsRead } from '../../src/core/org/turn-cards-read.js'
import { bus, EventNames } from '../../src/core/event-bus.js'
import { log } from '../../src/logging/index.js'
import { compactParts } from '../../src/core/org/thread-compact.js'
import { sharedAnswers } from '../../src/core/org/thread-view.js'
import { setJoinJudgeOverride } from '../../src/core/org/thread-join-check.js'
import { compactOn } from '../../src/core/org/thread-compact-run.js'
import { compactAutoRuns, compactSoonWaiting, resetCompactAutoForTests, setCompactAutoWaitsForTests } from '../../src/core/org/thread-compact-auto.js'

let server: Server
let daemon: MockDaemon
let port: number
const MOCK_CLI = path.resolve(import.meta.dirname, '../providers/mock-claude.mjs')
/** The kinds of org-threads:changed heard per node, in order: what the turn ends told. */
const heard = new Map<string, string[]>()
/** What the run by itself logged per node: why it did not run, or what it skipped. */
const said = new Map<string, string[]>()

async function api<T = Record<string, unknown>>(method: string, p: string, body?: unknown): Promise<{ status: number; json: T }> {
  const res = await fetch(`http://127.0.0.1:${port}${p}`, {
    method, headers: { 'content-type': 'application/json' }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  })
  return { status: res.status, json: await res.json().catch(() => ({})) as T }
}

/** A reply as the session writes it: its words on the thread Walnut filed his message in, answered. */
const reply = (words: string, latest: string) => ['Here is the answer.', '', '<walnut-card open="{thread}"/>', words, `<walnut-card thread="{thread}" state="answered" latest="${latest}"/>`].join('\n')
/** The same subject as an open card: its words, then the merge line that joins his message's thread into that card. */
const joining = (words: string, into: string) => ['Here is the answer.', '', '<walnut-card open="{thread}"/>', words, `<walnut-card thread="{thread}" merge="${into}"/>`].join('\n')
const asking = (said: string) => `stream-partial-say:${Buffer.from(said).toString('base64url')}`

/**
 * The switches of a user with Compact on: "Every experiment on", and each Threads one named as
 * Settings sets it; threads_card_stream is set per case. Every experiment on is load-bearing: without
 * it his later messages are filed on the card already and the session's merge line has nothing to
 * join, so the turns never reach three replies.
 */
const SWITCHES: Record<string, boolean> = {
  every_experiment: true,
  threads_ack_every_card: true, threads_ack_stays: true, threads_apart_own_card: true, threads_ask_is_needs: true,
  threads_audit: true, threads_benchmark: true, threads_box_input: true, threads_branch_keeps_parent: true,
  threads_card_boxes: true, threads_card_check: true, threads_card_full: true, threads_card_reasons: true,
  threads_card_whole: true, threads_close_motion: true, threads_close_settled: true, threads_compact: true,
  threads_decision_one_card: true, threads_done_group: true, threads_done_has_result: true,
  threads_feed_stable: true, threads_fold_by_state: true, threads_followup_joins: true, threads_hand_quoted: true,
  threads_holding_ack: true, threads_join_later: true, threads_layers: true, threads_layers_auto: true,
  threads_line_words_current: true, threads_matter_home: true, threads_merge_lossless: true, threads_modes: true,
  threads_one_card: true, threads_one_matter: true, threads_pop_up: true, threads_reply_is_card: true,
  threads_reply_said: true, threads_reply_tag: true, threads_settle_seen_own: true, threads_auto_merge: false,
  threads_request_view: false
}

beforeAll(async () => {
  await fs.mkdir(WALNUT_HOME, { recursive: true })
  daemon = await createMockDaemon()
  sessionRunner.setTestDaemonUrl(`ws://127.0.0.1:${daemon.port}`)
  daemon.setCliCommand(MOCK_CLI)
  // The run comes soon after the turn end (the real wait is two minutes). He typed in the chat, so
  // the run waits for him first: asked again every half second, for two seconds at most (the real
  // hold is every five minutes, for thirty).
  setCompactAutoWaitsForTests({ soon: 500, floor: 0, quiet: 500, quietMax: 2_000 })
  // His later messages join the card for coming right after the first; the quick model's subject
  // judge then reads them as the same subject (as it does in real use), so they show on the card.
  setJoinJudgeOverride(async () => 'SAME')
  server = await startServer({ port: 0, dev: true })
  port = (server.address() as { port: number }).port
  const info = log.task.info.bind(log.task)
  vi.spyOn(log.task, 'info').mockImplementation((msg: string, data?: Record<string, unknown>) => {
    const id = typeof data?.taskId === 'string' ? data.taskId : ''
    if (id && msg.startsWith('thread compact:')) said.set(id, [...(said.get(id) ?? []), `${msg} ${JSON.stringify(data)}`])
    return info(msg, data)
  })
  bus.subscribe('test-compact-auto-heard', (event) => {
    const d = event.data as { taskId?: string; kind?: string } | undefined
    if (d?.taskId && d.kind) heard.set(d.taskId, [...(heard.get(d.taskId) ?? []), d.kind])
  }, { global: true, interest: [EventNames.ORG_THREADS_CHANGED] })
}, 120_000)

afterAll(async () => {
  bus.unsubscribe('test-compact-auto-heard')
  vi.restoreAllMocks()
  setJoinJudgeOverride(null)
  setCompactAutoWaitsForTests(null)
  resetCompactAutoForTests()
  sessionRunner.setTestDaemonUrl(undefined)
  await stopServer()
  await daemon?.stop()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
}, 60_000)

async function idleSession(title: string): Promise<{ taskId: string; sid: string }> {
  const taskId = (await addTask({ title, project: 'Garden' })).task.id
  await updateTaskRaw(taskId, { threads_on: true, phase: 'IN_PROGRESS' } as never, { emitEvent: true })
  const sid = (await sessionRunner.startSession({ taskId, cwd: WALNUT_HOME, message: 'Ready', project: 'Garden', preassignedSessionId: randomUUID() })).claudeSessionId
  await untilSessionSettled(sid, { timeout: 30_000 })
  return { taskId, sid }
}

const QUESTIONS = [
  { words: 'The raised bed wants forty centimetres of soil: two parts topsoil to one of compost.', latest: 'forty centimetres' },
  { words: 'Water it once a day in hot weather, every other day when it is cool.', latest: 'once a day' },
  { words: 'Lay cardboard first, then the topsoil, then the compost on top.', latest: 'cardboard first' },
]

describe('compact by itself after real turn ends', () => {
  it.each([
    { stream: true, kind: 'cards-read' },
    { stream: false, kind: 'answered' },
  ])('threads_card_stream $stream: three turns on one thread, then the record is there by itself', async ({ stream, kind }) => {
    expect((await api('PUT', '/api/config', { experimental: { ...SWITCHES, threads_card_stream: stream } })).status).toBe(200)
    await vi.waitFor(async () => { expect(await compactOn()).toBe(true) }, { timeout: 30_000, interval: 100 })
    const runsBefore = compactAutoRuns()
    const { taskId, sid } = await idleSession(`Build the raised bed (stream ${stream})`)
    let threadId = ''
    for (let k = 0; k < QUESTIONS.length; k++) {
      const q = QUESTIONS[k]!
      // Each in the chat box, as he types it: Walnut files each in a thread of its own, and the session's
      // merge line joins the later ones into the first one's card (as a real session does).
      const sent = await api('POST', `/api/v1/sessions/${sid}/messages`, { text: asking(threadId ? joining(q.words, threadId) : reply(q.words, q.latest)) })
      expect(sent.status, JSON.stringify(sent.json)).toBe(202)
      await vi.waitFor(async () => {
        const all = (await readThreads(taskId)).threads
        const t = all.find((x) => (threadId ? x.id === threadId : x.messages.some((m) => m.text.startsWith('stream-partial-say:'))))
        expect(t, 'his message filed in a thread').toBeTruthy()
        threadId = t!.id
        expect(t!.messages.filter((m) => m.answer).map((m) => m.answer!.text), `turn ${k + 1}: the card's replies (${JSON.stringify(all.map((x) => [x.id, x.messages.length]))})`).toContain(q.words)
      }, { timeout: 40_000, interval: 250 })
      await untilSessionSettled(sid, { timeout: 30_000, interval: 100, queueEmpty: true })
    }
    // No call of the run by the test: the listener the server started does it.
    await vi.waitFor(async () => {
      const t = (await readThreads(taskId)).threads.find((x) => x.id === threadId)!
      // On a failure: what the run could combine, and what each reply's read mark says.
      const unread = compactParts(t as never, sharedAnswers((await readThreads(taskId)).threads), Date.now()).length
      expect(t.compact, `the record by itself (unread replies it could combine: ${unread}; read and join marks: ${t.messages.map((m) => `${(m as { readAt?: string }).readAt ?? '-'}/${(m as { joined?: string }).joined ?? '-'}/${(m as { home?: string }).home ?? '-'}`).join(', ')}; kinds heard: ${(heard.get(taskId) ?? []).join(', ')}; the run said: ${(said.get(taskId) ?? []).slice(-3).join(' | ')})`).toMatchObject({ auto: true, by: 'agent' })
      expect(t.compact!.parts).toHaveLength(3)
    }, { timeout: 30_000, interval: 250 })
    expect(heard.get(taskId)).toContain(kind)
    // He typed his questions in this chat: the run waited for him first, and still ran.
    expect((said.get(taskId) ?? []).some((l) => l.includes('"why":"in_chat"'))).toBe(true)
    expect(compactAutoRuns()).toBeGreaterThan(runsBefore)
  }, 240_000)
})

/** A thread of three of his questions, each answered but the last (answered with `third`), as a turn end leaves it. */
function seeded(tid: string, third: boolean): OrgThread {
  const at = (min: number) => new Date(Date.now() - (60 - min) * 60_000).toISOString()
  const q = (n: number, asked: string, said?: string) => ({
    id: `tm-${tid.slice(-4)}00000${n}`, at: at(n * 10), text: asked, via: 'chat', readsNothing: true,
    ...(said ? { answer: { text: said, at: at(n * 10 + 1), part: true } } : {}),
  })
  return {
    id: tid, title: 'Seed order', titled: true, state: 'answered', createdAt: at(0), updatedAt: at(35), by: 'task:lead',
    messages: [q(1, 'Are the bean seeds ordered?', 'Ordered: 3 packets of runner beans.'), q(2, 'And the peas?', 'Ordered too: 2 packets of peas.'), q(3, 'When do they come?', third ? 'They come on Friday.' : undefined)],
  } as unknown as OrgThread
}

describe('each kind a turn end tells starts the run by itself, alone', () => {
  // The producers a turn end calls, each on its own: the card lines read (noteTurnCardsRead, kind
  // cards-read) and the answers filed (setThreadAnswers, kind answered).
  it.each([
    { kind: 'cards-read', third: true, tell: async (taskId: string, _tid: string) => { noteTurnCardsRead(taskId, randomUUID()) } },
    { kind: 'answered', third: false, tell: async (taskId: string, tid: string) => { await setThreadAnswers(taskId, new Map([[`tm-${tid.slice(-4)}000003`, { text: 'They come on Friday.', at: new Date().toISOString() }]])) } },
  ])('$kind', async ({ kind, third, tell }) => {
    expect((await api('PUT', '/api/config', { experimental: { ...SWITCHES, threads_card_stream: true } })).status).toBe(200)
    await vi.waitFor(async () => { expect(await compactOn()).toBe(true) }, { timeout: 30_000, interval: 100 })
    const taskId = (await addTask({ title: `Order the seeds (${kind})`, project: 'Garden' })).task.id
    await updateTaskRaw(taskId, { threads_on: true, phase: 'IN_PROGRESS' } as never, { emitEvent: true })
    const tid = kind === 'cards-read' ? 'th-0000000d0a01' : 'th-0000000d0a02'
    // The seed is Walnut's own write (`updated`), a kind the run never starts on.
    await writeThreadsFor(taskId, (cur) => ({ file: { ...cur, threads: [seeded(tid, third)] }, out: null, changed: { kind: 'updated' as const, threadId: tid } }))
    // Once the seed's change was heard (the listener hears it in the same delivery), no run is asked for.
    await vi.waitFor(() => { expect(heard.get(taskId)).toContain('updated') }, { timeout: 5_000, interval: 50 })
    expect(compactSoonWaiting(), 'no run asked for on the seed\'s own write').not.toContain(taskId)
    expect((await readThreads(taskId)).threads[0]!.compact).toBeUndefined()
    const before = (heard.get(taskId) ?? []).length
    await tell(taskId, tid)
    await vi.waitFor(async () => {
      expect((await readThreads(taskId)).threads[0]!.compact, `the record (the run said: ${(said.get(taskId) ?? []).slice(-3).join(' | ')})`).toMatchObject({ auto: true, by: 'agent' })
    }, { timeout: 20_000, interval: 200 })
    expect((heard.get(taskId) ?? []).slice(before)).toContain(kind)
  }, 60_000)
})
