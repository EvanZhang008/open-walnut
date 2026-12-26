/**
 * A reply on a thread below reaches the session of the thread's owner as the words of whoever wrote
 * it (send-frame.ts): a task's reply inside a Walnut envelope, never a person's row; his own reply
 * from the console as he typed it, a person's row.
 *
 *   Herb VP - "Plan the herb garden" (lead, Threads on) - "Sow the basil" (owner, Threads on)
 *
 * The lead's session replies on the owner's card (an agent caller, `x-walnut-caller-sid`); then he
 * replies on another card from the console. What each owner's line and stored history row say is
 * read back through the real server. A task's reply names the task that wrote it (send-frame.ts
 * frameAsTaskWriter), its note says it is answered in that thread, and the frame keeps a byte
 * budget; replies of two tasks gathered in one wake go as one message per writer; a writer Walnut cannot name keeps Walnut's frame. Last, the owner's
 * session is run by another host: the lines handed to that host keep the same frames, and the
 * host's own queueing (handed-holds.ts queueLinesOnHost) keeps them.
 *
 * What's real: server, bus, task store, threads store, the queue, the session runner, the hand to a
 * host (host-judged-send.ts) and the host's queueing. Mocked: constants, the daemon (MockDaemon), the
 * CLI, and the link to the host (a leader side that records what it was handed).
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { untilSessionSettled } from '../helpers/session-settled.js'
import fs from 'node:fs/promises'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import type { Server } from 'node:http'
import { createMockConstants } from '../helpers/mock-constants.js'
import { choiceOptions } from '../helpers/choice-card.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-thread-reply-sender-frame'))

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { sessionRunner } from '../../src/providers/claude-code-session.js'
import { createMockDaemon, type MockDaemon } from '../helpers/mock-daemon.js'
import { addTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { ensureMainTask, ensureProjectLead } from '../../src/core/org/org-store.js'
import { openNodeThread, readThreads } from '../../src/core/org/threads-store.js'
import { threadsPopUpNow } from '../../src/core/org/thread-popup.js'
import { oneCardNow } from '../../src/core/org/one-card.js'
import { personTextOf, transcriptSentBy } from '../../src/core/sessions/transcript-sent-by.js'
import { holdReplyWakesForTest } from '../../src/core/org/thread-reply.js'
import { frameAsTaskWriter, frameAsWalnut } from '../../src/core/sessions/send-frame.js'
import { parseSessionEnvelopes } from '../../src/lib/history-session-envelope.js'
import { forgetHostJudged, noteHostJudged } from '../../src/core/sessions/judge-of.js'
import { _setActiveLeaderSideForTesting, activeLeaderSide } from '../../src/core/session-channel/leader-boot.js'
import { queueLinesOnHost } from '../../src/core/sessions/handed-holds.js'
import { getQueue } from '../../src/core/session-message-queue.js'
import type { QueuedLine, SendBody } from '../../src/core/session-channel/host-api.js'
import { recordTold } from '../helpers/session-told.js'

const MOCK_CLI = path.resolve(import.meta.dirname, '../providers/mock-claude.mjs')
let server: Server
let daemon: MockDaemon
let port: number
type Node = { taskId: string; sid: string }
let plan: Node
let basil: Node
/** A second writer: a task beside the lead that also answers on the owner's cards. */
let weed: Node

async function startSessionFor(taskId: string, project: string): Promise<string> {
  const sid = (await sessionRunner.startSession({ taskId, cwd: WALNUT_HOME, message: 'Ready', project, preassignedSessionId: randomUUID() })).claudeSessionId
  await untilSessionSettled(sid)
  return sid
}

async function api<T = Record<string, unknown>>(method: string, p: string, body?: unknown, callerSid?: string): Promise<{ status: number; json: T }> {
  const res = await fetch(`http://127.0.0.1:${port}${p.startsWith('/api/') ? '' : '/api/v1'}${p}`, {
    method, headers: { 'content-type': 'application/json', ...(callerSid ? { 'x-walnut-caller-sid': callerSid } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  })
  return { status: res.status, json: await res.json().catch(() => ({})) as T }
}

const ask = (taskId: string, title: string, ...picks: string[]) => openNodeThread(taskId, {
  title, text: `${title} Either fits the garden plan.`, from: 'task', state: 'needs', user_kind: 'spending', user_kind_why: 'It buys garden supplies with real money',
  ...(picks.length ? { options: choiceOptions(...picks) } : {}),
  // Each card here is its own chore: several stay open at once.
  separate_reason: 'Each card asks about a different garden chore',
} as never, `task:${taskId}`)

/** The one Walnut envelope a line holds around `words`: its `from` and `from-task`. */
function frameOf(line: string, words: string): { from?: string; fromTask?: string } {
  const { from, fromTask } = attrsOf(line, words)
  return { from, fromTask }
}

/**
 * At most this many bytes of frame around a task's thread reply whose task title is 40 characters:
 * text Walnut adds to a message costs every session that reads it (the earlier frame, a task_send's
 * peer note with its session, host and task_send note, was 463).
 */
const THREAD_REPLY_FRAME_BUDGET = 280

/** The raw text of the one Walnut envelope in `line` that holds `words`. */
function envelopeOf(line: string, words: string): string {
  const env = (parseSessionEnvelopes(line) ?? []).flatMap((x) => (x.kind === 'envelope' && x.envelope.raw.includes(words) ? [x.envelope.raw] : []))
  expect(env).toHaveLength(1)
  return env[0]!
}

function attrsOf(line: string, words: string): { from?: string; fromTask?: string; fromSession?: string; host?: string; note?: string } {
  const env = (parseSessionEnvelopes(line) ?? []).flatMap((x) => (x.kind === 'envelope' && x.envelope.raw.includes(words) ? [x.envelope] : []))
  expect(env).toHaveLength(1)
  const attr = (name: string) => env[0]!.raw.match(new RegExp(`\\s${name}="([^"]*)"`))?.[1]
  return { from: attr('from'), fromTask: attr('from-task'), fromSession: attr('from-session'), host: attr('host'), note: attr('note') }
}

/** Every line the CLI of `sid` was given, written into its live process. */
const linesTo = (sid: string): string[] => daemon.getFifoWrites().filter((w) => w.sid === sid).map((w) => w.message)

/** Every row the owner's queue stored, as stored, whether or when its CLI took it (tests/helpers/session-told.ts). */
const toldLog = recordTold()

const deliveryOf = async (taskId: string, id: string) => (await readThreads(taskId)).threads.flatMap((t) => t.messages).find((m) => m.id === id)?.delivery

/**
 * The line a reply reached the owner's CLI as, once it was taken, and the fields its stored history
 * row reads from it: the CLI files the line as its user row, and every reader of a transcript (the
 * web's history, the phone's, task_history) projects sentBy and personText from that text alone
 * (session-projection.ts, transcript-from-jsonl.ts).
 */
async function arrived(words: string, message: string): Promise<{ line: string; sentBy: string; personText?: string }> {
  await vi.waitFor(() => expect(linesTo(basil.sid).some((l) => l.includes(words))).toBe(true), { timeout: 20_000, interval: 50 })
  await vi.waitFor(async () => expect((await deliveryOf(basil.taskId, message))?.state).toBe('delivered'), { timeout: 20_000, interval: 100 })
  const lines = linesTo(basil.sid).filter((l) => l.includes(words))
  expect(lines).toHaveLength(1)
  const sentBy = transcriptSentBy({ role: 'user', text: lines[0] })
  return { line: lines[0], sentBy, personText: sentBy === 'person' ? personTextOf(lines[0]) : undefined }
}

beforeAll(async () => {
  process.env.WALNUT_THREAD_FOLLOW = '0'
  process.env.WALNUT_THREAD_REPLY_GATHER_MS = '0'
  await fs.mkdir(WALNUT_HOME, { recursive: true })
  daemon = await createMockDaemon()
  sessionRunner.setTestDaemonUrl(`ws://127.0.0.1:${daemon.port}`)
  daemon.setCliCommand(MOCK_CLI)
  server = await startServer({ port: 0, dev: true })
  port = (server.address() as { port: number }).port
  expect((await api('PUT', '/api/config', { experimental: { threads_pop_up: true, threads_one_card: true } })).status).toBe(200)
  await vi.waitFor(() => expect(threadsPopUpNow() && oneCardNow()).toBe(true), { timeout: 5000 })
  await ensureMainTask()
  const vpTask = await ensureProjectLead('Herbs')
  const planId = (await addTask({ title: 'Plan the herb garden', project: 'Herbs', parent_task_id: vpTask.id })).task.id
  const basilId = (await addTask({ title: 'Sow the basil', project: 'Herbs', parent_task_id: planId })).task.id
  for (const id of [planId, basilId]) await updateTaskRaw(id, { threads_on: true, phase: 'IN_PROGRESS' } as never, { emitEvent: true })
  const weedId = (await addTask({ title: 'Weed the herb bed', project: 'Herbs', parent_task_id: vpTask.id })).task.id
  await updateTaskRaw(weedId, { phase: 'IN_PROGRESS' } as never, { emitEvent: true })
  plan = { taskId: planId, sid: await startSessionFor(planId, 'Herbs') }
  basil = { taskId: basilId, sid: await startSessionFor(basilId, 'Herbs') }
  weed = { taskId: weedId, sid: await startSessionFor(weedId, 'Herbs') }
}, 150_000)

afterAll(async () => {
  toldLog.stop()
  sessionRunner.setTestDaemonUrl(undefined)
  await stopServer()
  await daemon?.stop()
  delete process.env.WALNUT_THREAD_FOLLOW
  delete process.env.WALNUT_THREAD_REPLY_GATHER_MS
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
}, 60_000)

describe('a reply on a thread below, as its owner\'s session gets it', () => {
  it('a task\'s reply is framed: an agent\'s row, never a person\'s', async () => {
    const card = await ask(basil.taskId, 'Sow the basil in trays or in the bed?', 'Sow it in trays', 'Sow it in the bed')
    const words = 'Sow it in the bed by the fence'
    const r = await api<{ message: { id: string } }>('POST', `/tasks/${plan.taskId}/threads`, { text: words, thread: card.id }, plan.sid)
    expect(r.status).toBe(200)
    const got = await arrived(words, r.json.message.id)
    expect(got.line).toContain('<walnut-message')
    expect(got.sentBy).toBe('agent')
    expect(got.personText).toBeUndefined()
    // Named as the task that wrote it (its title, its task id), with the thread reply's note: answered
    // in that thread, never with task_send, whose answer would go somewhere else.
    const frame = attrsOf(got.line, words)
    expect(frame.from, got.line).toBe('Plan the herb garden')
    expect(frame.fromTask).toBe(plan.taskId)
    expect(frame.note).toContain('reply in your thread')
    expect(frame.note).toContain('not typed by your user')
    expect(frame.note).not.toContain('task_send')
    expect([frame.fromSession, frame.host]).toEqual([undefined, undefined])
    expect(got.line).not.toContain('Walnut (agent)')
  }, 90_000)

  it('replies of two tasks gathered in one wake go as one message each, each named by its writer', async () => {
    const first = await ask(basil.taskId, 'Pinch the basil flowers now or at harvest?', 'Pinch them now', 'Pinch them at harvest')
    const second = await ask(basil.taskId, 'Mulch the basil with straw or with bark?', 'Mulch with straw', 'Mulch with bark')
    const fromPlan = 'Pinch them now so the leaves keep coming'
    const fromWeed = 'Straw keeps the bed cooler'
    const release = holdReplyWakesForTest()
    let a: { status: number; json: { message: { id: string } } }
    let b: typeof a
    try {
      a = await api<{ message: { id: string } }>('POST', `/tasks/${plan.taskId}/threads`, { text: fromPlan, thread: first.id }, plan.sid)
      b = await api<{ message: { id: string } }>('POST', `/tasks/${plan.taskId}/threads`, { text: fromWeed, thread: second.id }, weed.sid)
    } finally {
      release()
    }
    expect([a.status, b.status]).toEqual([200, 200])
    const gotPlan = await arrived(fromPlan, a.json.message.id)
    const gotWeed = await arrived(fromWeed, b.json.message.id)
    // One message per writer: each reply is a queue row of its own, holding only its writer's words.
    // Rows that wait together go out in one CLI line (session-message-queue.ts markProcessing: "the
    // batch is one stdin line"), as when the owner's CLI had ended and both wait for its resume, so
    // the line may hold both; each envelope in it still names one writer (below).
    const rowOf = async (words: string) => (await toldLog.rowsTo(basil.sid)).filter((r) => r.message.includes(words))
    const [planRows, weedRows] = [await rowOf(fromPlan), await rowOf(fromWeed)]
    expect(planRows).toHaveLength(1)
    expect(weedRows).toHaveLength(1)
    expect(planRows[0]!.message).not.toContain(fromWeed)
    expect(weedRows[0]!.message).not.toContain(fromPlan)
    // And in the line the CLI got: the envelope holding one writer's words holds none of the other's.
    expect(envelopeOf(gotPlan.line, fromPlan)).not.toContain(fromWeed)
    expect(envelopeOf(gotWeed.line, fromWeed)).not.toContain(fromPlan)
    expect([gotPlan.sentBy, gotWeed.sentBy]).toEqual(['agent', 'agent'])
    expect(frameOf(gotPlan.line, fromPlan).fromTask).toBe(plan.taskId)
    expect(frameOf(gotWeed.line, fromWeed)).toEqual({ from: 'Weed the herb bed', fromTask: weed.taskId })
  }, 90_000)

  it('a writer Walnut cannot name keeps Walnut\'s frame, and a row stored with that frame still reads as an agent\'s', async () => {
    // An old reply with no task behind it, and a task that no longer exists.
    expect(await frameAsTaskWriter('Thin the seedlings', 'agent')).toBeNull()
    expect(await frameAsTaskWriter('Thin the seedlings', 'task:00000000-0000-4000-8000-000000000000')).toBeNull()
    const old = frameAsWalnut('Thin the seedlings', 'agent')
    expect(old).toContain('from="Walnut (agent)"')
    expect(transcriptSentBy({ role: 'user', text: old })).toBe('agent')
  })

  it('a task\'s thread reply frame stays inside its byte budget', async () => {
    const title = 'Turn the compost heap over the bed rows.'
    expect(title).toHaveLength(40)
    const writer = (await addTask({ title, project: 'Herbs' })).task.id
    const words = 'Spread it thin before the rain'
    const framed = await frameAsTaskWriter(words, `task:${writer}`)
    expect(framed).toContain(`from="${title}"`)
    expect(framed).toContain(`from-task="${writer}"`)
    expect(framed).not.toContain('task_send')
    const around = Buffer.byteLength(framed!) - Buffer.byteLength(words)
    expect(around, framed!).toBeLessThanOrEqual(THREAD_REPLY_FRAME_BUDGET)
    expect(transcriptSentBy({ role: 'user', text: framed! })).toBe('agent')
  })

  it('his own reply from the console stays his: a person\'s row, as he typed it', async () => {
    const card = await ask(basil.taskId, 'Water the basil daily or every other day?', 'Water it daily', 'Water it every other day')
    const words = 'Every other day is plenty'
    const r = await api<{ message: { id: string } }>('POST', `/tasks/${plan.taskId}/threads`, { text: words, thread: card.id })
    expect(r.status).toBe(200)
    const got = await arrived(words, r.json.message.id)
    expect(got.line).not.toContain('<walnut-message')
    expect(got.sentBy).toBe('person')
    // A row that is his alone carries no personText (transcript-sent-by.ts personTextOf): only a row
    // that also holds an envelope names his part. Either way, nothing but his words reads as his.
    expect([undefined, words]).toContain(got.personText)
  }, 90_000)

  it('his reply longer than a card keeps reaches the session whole; the card keeps its head and says it is cut', async () => {
    const card = await ask(basil.taskId, 'What goes in the new herb bed?', 'Only basil', 'A mix')
    const words = `Here is all I want in the bed. ${'Basil in the front row, thyme behind it. '.repeat(500)}And the sage goes last.`
    const r = await api<{ message: { id: string } }>('POST', `/tasks/${plan.taskId}/threads`, { text: words, thread: card.id })
    expect(r.status).toBe(200)
    const got = await arrived('Here is all I want in the bed.', r.json.message.id)
    expect(got.line).toContain(words)
    const kept = (await readThreads(basil.taskId)).threads.flatMap((t) => t.messages).find((m) => m.id === r.json.message.id)!
    expect(kept).toMatchObject({ clipped: true, delivery: { state: 'delivered' } })
    expect(kept.delivery).not.toHaveProperty('whole')
    expect(words.startsWith(kept.text.slice(0, 15_000))).toBe(true)
  }, 90_000)

  it('the owner\'s session run by another host: the lines handed there keep their frames, and the host\'s queueing keeps them', async () => {
    const handed: SendBody[] = []
    const was = activeLeaderSide()
    _setActiveLeaderSideForTesting({
      sendToHost: async (host: string, body: unknown) => {
        if (host === 'devbox') handed.push(body as SendBody)
        return { ok: true }
      },
    } as never)
    noteHostJudged(basil.sid, 'devbox')
    try {
      const lineOf = async (words: string): Promise<{ line: QueuedLine; source: string }> => {
        let found: { line: QueuedLine; source: string } | undefined
        await vi.waitFor(() => {
          const body = handed.find((h) => h.sessionId === basil.sid && h.queued?.some((l) => l.message.includes(words)))
          expect(body).toBeTruthy()
          found = { line: body!.queued!.find((l) => l.message.includes(words))!, source: String(body!.busSource ?? '') }
        }, { timeout: 20_000, interval: 50 })
        return found!
      }
      const taskCard = await ask(basil.taskId, 'Harvest the basil in the morning or the evening?', 'Harvest in the morning', 'Harvest in the evening')
      const taskWords = 'Morning, before the sun is on it'
      expect((await api('POST', `/tasks/${plan.taskId}/threads`, { text: taskWords, thread: taskCard.id }, plan.sid)).status).toBe(200)
      const task = await lineOf(taskWords)
      expect(task.line.sentBy).toBe('agent')
      expect(transcriptSentBy({ role: 'user', text: task.line.message })).toBe('agent')
      expect(frameOf(task.line.message, taskWords)).toEqual({ from: 'Plan the herb garden', fromTask: plan.taskId })

      const hisCard = await ask(basil.taskId, 'Dry the basil or freeze it?', 'Dry the basil', 'Freeze the basil')
      const hisWords = 'Freeze it in oil'
      expect((await api('POST', `/tasks/${plan.taskId}/threads`, { text: hisWords, thread: hisCard.id })).status).toBe(200)
      const his = await lineOf(hisWords)
      expect(his.line.sentBy).toBe('person')
      expect(his.line.message).not.toContain('<walnut-message')
      expect(transcriptSentBy({ role: 'user', text: his.line.message })).toBe('person')

      // The host queues each line as its route does (session-channel/host-routes.ts `enqueue`): a scratch
      // session here, so nothing runs it.
      const scratch = '7e57e57e-0000-4000-8000-00000000ba51'
      await queueLinesOnHost(scratch, [{ ...task.line, id: `${task.line.id}-host` }], task.source)
      await queueLinesOnHost(scratch, [{ ...his.line, id: `${his.line.id}-host` }], his.source)
      const onHost = await getQueue(scratch)
      expect(onHost.find((m) => m.id === `${task.line.id}-host`)?.message).toBe(task.line.message)
      expect(onHost.find((m) => m.id === `${his.line.id}-host`)?.message).toBe(his.line.message)
    } finally {
      forgetHostJudged(basil.sid)
      _setActiveLeaderSideForTesting(was)
    }
  }, 90_000)
})
