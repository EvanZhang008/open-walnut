/**
 * What a close left for him beside a question (result_report.owed): his words end the thing he typed them for and nothing else.
 * While the task's own question waits the rest is read beside it, with no box; after that each has a box that names it
 * (src/core/sessions/hold-box.ts). A letter or a Board choice of the task is asked once, where he answers it (hold-places.ts).
 * A lead reads every one of them.
 *
 * What's real: server, task store, threads store, routes, the socket, the switches, the message queue. Mocked: constants
 * and the Claude CLI (no turn runs; its end is the event it sends). Invented garden data.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { WebSocket } from 'ws'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'
import { recordTold } from '../helpers/session-told.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-hold-box-e2e'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())
// This file takes the queued rows itself, so the server's runner takes none (tests/core/hand-played-cli-guard.test.ts).
vi.mock('../../src/core/session-message-queue.js', async (original) => ({
  ...await original<typeof import('../../src/core/session-message-queue.js')>(),
  markProcessing: async () => [],
}))

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { getTask, listTasks, updateTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { sessionRunner } from '../../src/providers/claude-code-session.js'
import { DaemonConnection } from '../../src/providers/daemon-connection.js'
import { createSessionRecord, updateSessionRecord } from '../../src/core/session-tracker.js'
import { askThreadsNow } from '../../src/core/org/keeps-threads.js'
import { eachMessageRead } from '../../src/core/org/reads-nothing.js'
import { readThreads } from '../../src/core/org/threads-store.js'
import { briefNeedsAsks } from '../../src/core/sessions/brief.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'
import { withdrawMobileMessage } from '../../src/core/sessions/mobile-relay-ledger.js'
import { noteResultReport } from '../../src/core/sessions/session-send-core.js'
import { asksOnceOn } from '../../src/core/ask-repeat.js'
import { holderOf } from '../../src/core/org/thread-holds.js'
import { keptDecisions } from '../../src/core/org/undecided.js'
import { askAgainIfCardLeft } from '../../src/core/org/ask-taken.js'
import { inputSpeaksTo } from '../../src/core/sessions/person-input-stamp.js'
import { placeOldItems } from '../../src/core/sessions/hold-places.js'
import { runCardAnswers } from '../../src/core/sessions/card-answered.js'
import { applyStatusAnswer } from '../../src/core/sessions/status-question.js'
import { sameAskQuestionFor } from '../../src/core/same-ask-tree.js'
import { askedDecisionIn } from '../../src/core/ask-decision.js'
import { syncUserStatuses } from '../../src/core/user-status-sync.js'
import { setBoardHtml } from '../../src/core/boards/board-store.js'
import { answerLetterAndDeliver } from '../../src/core/human-inbox/letter-ops.js'
import { awaitsUserDecision } from '../../src/core/human-inbox/open-decision.js'
import { getLetter, sendLetter, setRead, settleLetter } from '../../src/core/human-inbox/store.js'
import { getSessionByClaudeId } from '../../src/core/session-tracker.js'
import { bus, EventNames } from '../../src/core/event-bus.js'
import { openOwed } from '../../src/core/peers/structured-reply.js'
import { getQueue, markNextProcessing, removeProcessed } from '../../src/core/session-message-queue.js'
import { answeredElsewhereSince, type AnswerTo } from '../../src/core/sessions/given-back.js'
import { boxWire } from '../../src/core/org/box-ref.js'
import { asAsked, keptQuestionOf } from '../../web/src/components/org/kept-question.js'

const KIND = { user_kind: 'user_own', user_kind_why: 'He works in the garden himself' }
const REPLY = 'The rain comes on Friday. I take the first one unless you say otherwise.'
const SWITCHES = {
  ask_threads: true, task_threads: true, threads_pop_up: true, threads_one_card: true, threads_card_boxes: true,
  threads_choice_reads_box: true, threads_answer_before_ask: true, threads_request_response: true, threads_ack_every_card: true,
  asks_once_across_org: true,
}
const BROWSER = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15'
const SOON = { timeout: 15_000, interval: 100 }

interface Node { id: string; sid: string; title: string }
interface Answer { status: number; text: string }
interface Decision { ask: string; picks: string[] }

let port = 0
let n = 0

async function call(method: string, p: string, body?: unknown, sid?: string): Promise<Answer> {
  const res = await fetch(`http://127.0.0.1:${port}${p}`, { method, headers: { 'content-type': 'application/json', ...(sid ? { 'x-walnut-caller-sid': sid } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
  return { status: res.status, text: await res.text() }
}
const went = (r: Answer): void => expect(r.status, r.text.slice(0, 300)).toBe(200)

async function node(name: string, parent?: string): Promise<Node> {
  n += 1
  const title = `${name} ${n}`
  const made = await call('POST', '/api/tasks', { title, source: 'local', ...(parent ? { parent_task_id: parent } : {}) })
  expect(made.status, made.text).toBeLessThan(300)
  const { id } = (JSON.parse(made.text) as { task: { id: string } }).task
  const sid = `${String(n).padStart(8, '0')}-aaaa-4bbb-8ccc-ffffffffffff`
  await createSessionRecord(sid, id, '', WALNUT_HOME)
  await updateSessionRecord(sid, { process_status: 'stopped' } as never)
  await updateTaskRaw(id, { phase: 'IN_PROGRESS', session_id: sid, threads_on: true } as never, { source: 'test' })
  return { id, sid, title }
}
const cardsOf = async (w: Node): Promise<OrgThread[]> => {
  const r = await call('GET', `/api/v1/tasks/${w.id}/threads?rows=whole&limit=100`)
  went(r)
  return (JSON.parse(r.text) as { threads: OrgThread[] }).threads
}
const cardOf = async (w: Node, id: string): Promise<OrgThread> => (await cardsOf(w)).find((x) => x.id === id)!
const stored = async (w: Node, id: string): Promise<OrgThread> => (await readThreads(w.id)).threads.find((x) => x.id === id)!
const asksHim = (t: OrgThread): boolean => asAsked(t as never).state === 'needs'
const reportAsks = (w: Node, d: Decision, more: object = {}): Promise<Answer> =>
  call('PUT', `/api/v1/tasks/${w.id}/report`, { state: 'needs', ask: d.ask, ask_more: REPLY, ask_kind: 'single', ask_options: d.picks, ...KIND, ...more }, w.sid)
const reportCard = (w: Node, d: Decision): Promise<OrgThread> => vi.waitFor(async () => {
  const t = (await cardsOf(w)).find((x) => x.state === 'needs' && x.ask === d.ask)
  expect(t, 'the card of the report\'s question').toBeDefined()
  expect(t!.options?.map((o) => o.label)).toEqual(d.picks)
  return t!
}, SOON)

async function send(w: Node, message: string, extra: object = {}): Promise<string> {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers: { 'user-agent': BROWSER } })
  try {
    const answer = await new Promise<{ ok?: boolean; error?: string; payload?: { messageId: string } }>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('session:send timed out')), 20_000)
      ws.once('error', reject)
      ws.once('open', () => ws.send(JSON.stringify({ type: 'req', id: 'r-1', method: 'session:send', payload: { sessionId: w.sid, message, ...extra } })))
      ws.on('message', (raw) => {
        const f = JSON.parse(raw.toString()) as { type: string; id?: string; ok?: boolean; error?: string; payload?: { messageId: string } }
        if (f.type === 'res' && f.id === 'r-1') { clearTimeout(timer); resolve(f) }
      })
    })
    expect(answer.ok, answer.error).toBe(true)
    return answer.payload!.messageId
  } finally { ws.close() }
}
/** His words on the decision of that card: a click on an option, or what he typed there. */
async function says(w: Node, id: string, words: string): Promise<string> {
  const shown = asAsked(await cardOf(w, id) as never)
  expect(shown.state, 'the card asks him').toBe('needs')
  const row = await send(w, words, { threadId: id, ...boxWire(keptQuestionOf(shown)?.box) })
  await vi.waitFor(async () => expect((await stored(w, id)).messages.at(-1)?.text).toBe(words), SOON)
  return row
}
const statusOf = async (w: Node) => (await getTask(w.id)).user_status
let told: ReturnType<typeof recordTold>
beforeAll(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  vi.spyOn(sessionRunner as unknown as { processNext(sessionId: string, mode?: string): Promise<void> }, 'processNext').mockResolvedValue(undefined)
  const server = await startServer({ port: 0, dev: true })
  told = recordTold()
  port = (server.address() as AddressInfo).port
  went(await call('PUT', '/api/config', { experimental: SWITCHES }))
  await vi.waitFor(async () => expect(askThreadsNow() && eachMessageRead() && await asksOnceOn()).toBe(true), { timeout: 10_000 })
}, 120_000)

afterAll(async () => {
  told?.stop()
  await stopServer()
  vi.restoreAllMocks()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

/** The task's word on its work, which asks nothing. */
const WORKS = { state: 'working', next: 'Sweep the path meanwhile' }
const NETTING = 'order the netting by Friday'
const works = async (w: Node): Promise<void> => went(await call('PUT', `/api/v1/tasks/${w.id}/report`, WORKS, w.sid))
/** What the task still owes him: the items of its open hold. */
const owes = async (w: Node): Promise<string[]> => openOwed((await getTask(w.id)).result_report)?.items ?? []
/** Every question and step he reads under the task's Needs you now, once each. */
async function onHim(w: Node): Promise<string[]> {
  await syncUserStatuses(new Set([w.id]))
  const s = await statusOf(w)
  const items = (s?.actions ?? []).filter((a) => a.kind === 'ask' && !a.snoozedUntil).map((a) => a.summary)
  return s?.state === 'needs' ? items : []
}
const allPasses = async (...ws: Node[]): Promise<void> => {
  for (let i = 0; i < 2; i++) {
    await syncUserStatuses(new Set(ws.map((w) => w.id)))
    await runCardAnswers()
  }
  await syncUserStatuses(new Set(ws.map((w) => w.id)))
}
/** The steps of his in the task's own note. */
const notes = (w: Node, ...steps: string[]): Promise<unknown> => updateTaskRaw(w.id, { note: `## Progress\n${steps.map((s) => `- [WAIT] You: ${s}\n`).join('')}` } as never, { source: 'test' })
/** `w` asks `d` in its report, and its close is refused over it; `netting`: over a step of his in its note too. */
async function refused(w: Node, d: Decision, netting = false): Promise<void> {
  went(await reportAsks(w, d))
  await vi.waitFor(async () => expect(await statusOf(w)).toMatchObject({ state: 'needs', ask: d.ask }), SOON)
  if (netting) await notes(w, NETTING)
  const closed = await call('POST', `/api/v1/tasks/${w.id}/complete`, {}, w.sid)
  expect(closed.status, closed.text).toBe(409)
  expect(closed.text).toContain('owed_to_user')
  expect(new Set(await owes(w))).toEqual(new Set([d.ask, ...(netting ? [`[WAIT] You: ${NETTING}`] : [])]))
}

/** The session of `w` read what waits in its queue, his `words` among it: each row left it and its delivered event came. */
async function reads(w: Node, words: string): Promise<void> {
  await vi.waitFor(async () => expect(await told.told(w.sid, (m) => m.includes(words))).toHaveLength(1), SOON)
  const ids = (await getQueue(w.sid)).map((m) => m.id)
  await markNextProcessing(w.sid)
  await removeProcessed(w.sid)
  bus.emit(EventNames.SESSION_MESSAGES_DELIVERED, { sessionId: w.sid, messageIds: ids }, ['web-ui'], { source: 'test' })
  // A reply filed for it from elsewhere says so itself; one he wrote in its own chat has no delivery of its own.
  await vi.waitFor(async () => expect((await readThreads(w.id)).threads.flatMap((t) => t.messages).filter((m) => m.text === words && (!m.delivery || m.delivery.state === 'delivered'))).toHaveLength(1), SOON)
}

const LEFT = 'Left for you when this task was closed: '
const items = async (w: Node) => ((await statusOf(w))?.actions ?? []).filter((a) => !a.snoozedUntil)
const refusedClose = async (w: Node): Promise<void> => { expect((await call('POST', `/api/v1/tasks/${w.id}/complete`, {}, w.sid)).status).toBe(409) }
/** What the page sends from the box of that thing: his words in the ask's own message, and the id the box names. */
const inBox = async (w: Node, about: string, words: string): Promise<string> => {
  const item = (await items(w)).find((a) => a.kind === 'ask' && a.summary.includes(about))!
  expect(item, `a box for "${about}"`).toBeDefined()
  return send(w, `Answer to "${item.summary}": ${words}`, item.hold ? { threadAsk: item.hold } : {})
}
/** His words to `w` as the companion's relay hands them to the leader. */
async function relay(w: Node, messageId: string, frame: object): Promise<void> {
  const conn = new DaemonConnection('__local__', null), sent: unknown[] = []
  Object.assign(conn, { send: async (_cmd: string, params: unknown) => { sent.push(params); return { ok: true } } })
  await (conn as unknown as { handleMessageRequest(e: object): Promise<void> }).handleMessageRequest({ ev: 'message-request', relayId: 1, sessionId: w.sid, message: 'Ordered, it comes on Thursday.', messageId, ...frame })
  expect(sent).toEqual([expect.objectContaining({ result: { messageId } })])
}
/** `w`, whose close left him two steps of its note and no question. */
async function twoSteps(name: string): Promise<Node> {
  const w = await node(name)
  await notes(w, NETTING, 'oil the hinge')
  await refusedClose(w)
  expect(await onHim(w)).toHaveLength(2)
  return w
}

describe('the box of one held thing', () => {
  it('while the question of its report waits, the netting has no box: he reads it beside the question, and words of his in the chat name nothing else', async () => {
    const D: Decision = { ask: 'Which bed for the radish?', picks: ['The north bed', 'The south bed'] }
    const radish = await node('Radish')
    await refused(radish, D, true)
    await reportCard(radish, D)
    expect(await onHim(radish), 'the asks with a box').toEqual([D.ask])
    const [question] = await items(radish)
    expect(question!.also).toEqual([NETTING])
    // What an older page and the phone draw under the question.
    expect(question!.detail).toContain(`Also left for you when this task was closed: ${NETTING}`)
    // A page that drew the netting's box before the question came: its words name the netting.
    const box = (await getTask(radish.id)).result_report!.owed!.item_ids![`[WAIT] You: ${NETTING}`]!
    await send(radish, `Answer to "${LEFT}${NETTING}": Ordered, it comes on Thursday.`, { threadAsk: box })
    await works(radish)
    await allPasses(radish)
    expect(await onHim(radish)).toEqual([D.ask])
    expect(await owes(radish), 'the netting alone is over').toEqual([D.ask])
  })
  it('the question put aside waits still: the netting is not asked in its place', async () => {
    const D: Decision = { ask: 'Which bed for the sorrel?', picks: ['The north bed', 'The south bed'] }
    const sorrel = await node('Sorrel')
    await refused(sorrel, D, true)
    await syncUserStatuses(new Set([sorrel.id]))
    const item = (await statusOf(sorrel))!.actions!.find((a) => a.summary === D.ask)!
    went(await call('PUT', `/api/v1/tasks/${sorrel.id}/actions/${item.id}/snooze`, { until: new Date(Date.now() + 3_600_000).toISOString() }))
    expect(await onHim(sorrel)).toEqual([])
    expect((await statusOf(sorrel))!.actions).toMatchObject([{ kind: 'ask', summary: D.ask, also: [NETTING], snoozedUntil: expect.any(String) }])
  })
  it('once the question is past, his words in the box of the netting end it alone, and the other thing stays', async () => {
    const D: Decision = { ask: 'Which bed for the endive?', picks: ['The north bed', 'The south bed'] }
    const endive = await node('Endive')
    went(await reportAsks(endive, D))
    await vi.waitFor(async () => expect(await statusOf(endive)).toMatchObject({ state: 'needs', ask: D.ask }), SOON)
    await notes(endive, NETTING, 'oil the hinge')
    await refusedClose(endive)
    await says(endive, (await reportCard(endive, D)).id, D.picks[0]!)
    await works(endive)
    await allPasses(endive)
    expect(await onHim(endive), 'each has a box now').toEqual([expect.stringContaining(NETTING), expect.stringContaining('oil the hinge')])
    const row = await inBox(endive, NETTING, 'Ordered, it comes on Thursday.')
    await allPasses(endive)
    expect(await owes(endive)).toEqual(['[WAIT] You: oil the hinge'])
    expect(await onHim(endive)).toEqual([expect.stringContaining('oil the hinge')])
    await vi.waitFor(async () => expect((await getSessionByClaudeId(endive.sid))?.personInputs?.filter((i) => i.row === row)).toEqual([expect.objectContaining({ to: expect.stringMatching(/^hold-/), chat: true })]), SOON)
    await inBox(endive, 'hinge', 'Oiled.')
    expect(await owes(endive)).toEqual([])
    expect((await getTask(endive.id)).result_report?.owed?.settled).toMatchObject({ by: 'human', how: 'taken' })
  })
  it.each([['answers the question in its own box, which no card holds', true], ['writes about something else', false]])('he %s, and the turn that starts ends with no report', async (_where, named) => {
    const D: Decision = { ask: `Which bed for the ${named ? 'parsnip' : 'skirret'}?`, picks: ['The north bed', 'The south bed'] }
    const parsnip = await node('Parsnip')
    await refused(parsnip, D, true)
    // Asked a while ago: a report seconds older than the turn counts as that turn's.
    const asked = new Date(Date.now() - 3_600_000).toISOString()
    await updateTaskRaw(parsnip.id, (cur) => ({ status_report: { ...cur.status_report!, at: asked, turn_ended_at: asked, own_write_at: asked }, phase_changed_at: asked }) as never, { source: 'test' })
    await allPasses(parsnip)
    if (named) await inBox(parsnip, D.ask, 'The north bed')
    else await send(parsnip, 'The gate squeaks again, by the way.')
    await updateTaskRaw(parsnip.id, { phase: 'IN_PROGRESS' } as never, { source: 'test' })
    await updateSessionRecord(parsnip.sid, { process_status: 'running', provider: 'sdk' } as never)
    await syncUserStatuses(new Set([parsnip.id]))
    expect((await statusOf(parsnip))?.state).toBe('working')
    await updateSessionRecord(parsnip.sid, { process_status: 'stopped' } as never)
    bus.emit(EventNames.SESSION_RESULT, { sessionId: parsnip.sid, taskId: parsnip.id, result: 'Read it.', isError: false }, ['*'], { source: 'session-runner' })
    await vi.waitFor(async () => expect((await getTask(parsnip.id)).phase).toBe('NEED_ACTION'), SOON)
    await allPasses(parsnip)
    expect(await statusOf(parsnip)).toMatchObject({ state: 'needs' })
    // Answered, the other thing is his to answer then; a line that names nothing leaves him the question itself.
    expect(await onHim(parsnip)).toEqual([named ? `${LEFT}${NETTING}` : D.ask])
    await works(parsnip)
    await allPasses(parsnip)
    // Nor does the answered question come back once the task reports again.
    expect(new Set(await onHim(parsnip))).toEqual(new Set([`${LEFT}${NETTING}`, ...(named ? [] : [D.ask])]))
    expect(new Set(await owes(parsnip))).toEqual(new Set([`[WAIT] You: ${NETTING}`, ...(named ? [] : [D.ask])]))
  })
  it('words from the phone through the cloud companion end the thing they name, and only where the frame says they are his', async () => {
    const fennel = await twoSteps('Fennel')
    const box = (await items(fennel)).find((a) => a.summary.includes(NETTING))!.hold!
    await relay(fennel, 'qm-mobile-hold0001', { threadAsk: box })
    await relay(fennel, 'qm-mobile-hold0002', { person: true })
    expect(await owes(fennel)).toHaveLength(2)
    await relay(fennel, 'qm-mobile-hold0003', { person: true, threadAsk: box })
    expect(await owes(fennel)).toEqual(['[WAIT] You: oil the hinge'])
    await allPasses(fennel)
    expect(await onHim(fennel)).toEqual([expect.stringContaining('oil the hinge')])
    await vi.waitFor(async () => expect((await getSessionByClaudeId(fennel.sid))?.personInputs?.filter((i) => i.row === 'qm-mobile-hold0003')).toEqual([expect.objectContaining({ to: box, chat: true })]), SOON)
  })
  it('the companion takes such a message back, its answer lost: the thing is his again, and over once a later try of it is taken', async () => {
    const salsify = await twoSteps('Salsify')
    const box = (await items(salsify)).find((a) => a.summary.includes(NETTING))!.hold!, his = { person: true, threadAsk: box }
    await relay(salsify, 'qm-mobile-hold0011', his)
    expect(await owes(salsify)).toEqual(['[WAIT] You: oil the hinge'])
    expect(await withdrawMobileMessage(salsify.sid, 'qm-mobile-hold0011')).toEqual({ state: 'withdrawn' })
    expect(await owes(salsify)).toHaveLength(2)
    // The leader ended right after it queued the words: the companion asks again with the same id, and the leader has the row.
    const { result_report: owing } = await getTask(salsify.id)
    await relay(salsify, 'qm-mobile-hold0012', his)
    await updateTaskRaw(salsify.id, { result_report: owing } as never, { source: 'test' })
    expect(await owes(salsify)).toHaveLength(2)
    await relay(salsify, 'qm-mobile-hold0012', his)
    expect(await owes(salsify)).toEqual(['[WAIT] You: oil the hinge'])
  })
  it('words with no id, as an older page and an older phone send them, end nothing of the hold', async () => {
    const chives = await twoSteps('Chives')
    await send(chives, `Answer to "${LEFT}${NETTING}": Ordered.`)
    await works(chives)
    await allPasses(chives)
    expect(await owes(chives)).toHaveLength(2)
  })
  it('words in its box answer no question of the task asked before them', async () => {
    const leek = await twoSteps('Leek')
    await syncUserStatuses(new Set([leek.id]))
    const box = (await items(leek)).find((a) => a.summary.includes(NETTING))!.hold!
    const D: Decision = { ask: 'Which bed for the leek?', picks: ['The north bed', 'The south bed'] }
    went(await reportAsks(leek, D))
    await send(leek, `Answer to "${LEFT}${NETTING}": Ordered.`, { threadAsk: box })
    await works(leek)
    await allPasses(leek)
    expect(await onHim(leek)).toEqual([D.ask])
    // The same box, open on another page after its item is over.
    await send(leek, `Answer to "${LEFT}${NETTING}": It came today.`, { threadAsk: box })
    await works(leek)
    await allPasses(leek)
    expect(await onHim(leek)).toEqual([D.ask])
    expect(await owes(leek)).toEqual(['[WAIT] You: oil the hinge'])
  })
  it('he takes those words back before the task read them: the thing is his again', async () => {
    const mint = await twoSteps('Mint')
    const row = await inBox(mint, NETTING, 'Ordered.'), said: Array<{ row: string; to: AnswerTo[]; at: string }> = []
    expect(await owes(mint)).toHaveLength(1)
    bus.subscribe('test-held-given-back', (e) => { if (e.name === EventNames.SESSION_ANSWER_GIVEN_BACK) said.push(e.data as never) }, { global: true })
    went(await call('DELETE', `/api/v1/sessions/${mint.sid}/queue/${row}`))
    await vi.waitFor(async () => expect(await owes(mint)).toHaveLength(2), SOON)
    await vi.waitFor(async () => expect(await onHim(mint)).toEqual([expect.stringContaining(NETTING), expect.stringContaining('oil the hinge')]), SOON)
    // His chat box, where those words stand again, is told what they were to, and hears once he answers it anew.
    await vi.waitFor(() => expect(said).not.toHaveLength(0), SOON)
    bus.unsubscribe('test-held-given-back')
    const to = said[0]!.to.find((x) => x.kind === 'held')!
    expect([said[0]!.row, to]).toEqual([row, { kind: 'held', task: mint.id, id: expect.any(String) }])
    expect(await answeredElsewhereSince(to, Date.parse(said[0]!.at))).toBe(false)
    await inBox(mint, NETTING, 'Borrowed instead.')
    await vi.waitFor(async () => expect(await answeredElsewhereSince(to, Date.parse(said[0]!.at))).toBe(true), SOON)
  })
})

describe('a line in the chat about something else ends nothing a close left him', () => {
  const LINE = 'The gate squeaks again, by the way.'
  const close = (w: Node): Promise<Answer> => call('POST', `/api/v1/tasks/${w.id}/complete`, {}, w.sid)
  /** A task whose close was refused over its question and two steps of its note. */
  async function asksAndTwo(name: string): Promise<{ w: Node; D: Decision }> {
    const D: Decision = { ask: `Which bed for the ${name.toLowerCase()}?`, picks: ['The north bed', 'The south bed'] }
    const w = await node(name)
    went(await reportAsks(w, D))
    await vi.waitFor(async () => expect(await statusOf(w)).toMatchObject({ state: 'needs', ask: D.ask }), SOON)
    await notes(w, NETTING, 'oil the hinge')
    await refusedClose(w)
    await reportCard(w, D)
    return { w, D }
  }
  /** He does the two steps, each in its own box, and the task says once more that it works. */
  async function bothStepsDone(w: Node): Promise<void> {
    await works(w)
    await allPasses(w)
    for (const about of [NETTING, 'hinge']) {
      await inBox(w, about, 'It is done.')
      await allPasses(w)
    }
    await works(w)
    await allPasses(w)
  }
  it('the question he did not answer is before him once, in a box of its own, and holds the close until he answers it there', async () => {
    const { w, D } = await asksAndTwo('Radishes')
    await send(w, LINE)
    await allPasses(w)
    expect(await onHim(w)).toEqual([D.ask])
    await bothStepsDone(w)
    expect(await onHim(w)).toEqual([D.ask])
    const r = await close(w)
    expect(r.status, r.text.slice(0, 300)).toBe(409)
    expect(await owes(w)).toEqual([D.ask])
    expect(await onHim(w)).toEqual([D.ask])
    // A second line ends it no more than the first did.
    await send(w, LINE)
    await works(w)
    await allPasses(w)
    expect((await close(w)).status).toBe(409)
    await inBox(w, D.ask, 'The north bed')
    await allPasses(w)
    expect(await onHim(w)).toEqual([])
    expect((await close(w)).status).toBe(200)
  })
  it.each([['words he typed in its own box', 'The north bed, beside the fence'], ['a choice he pressed there', 'The north bed']])('%s end the question and what the close kept of it', async (_what, words) => {
    const { w, D } = await asksAndTwo(words === 'The north bed' ? 'Beets' : 'Carrots')
    await says(w, (await reportCard(w, D)).id, words)
    await send(w, LINE)
    await bothStepsDone(w)
    expect(await onHim(w)).toEqual([])
    const r = await close(w)
    expect(r.status, r.text.slice(0, 300)).toBe(200)
  })
  it('the task asks it again after that line: one question, and his answer in its box ends it', async () => {
    const { w, D } = await asksAndTwo('Fennel')
    await send(w, LINE)
    await works(w)
    await allPasses(w)
    went(await reportAsks(w, D))
    await allPasses(w)
    expect(await onHim(w)).toEqual([D.ask])
    await says(w, (await reportCard(w, D)).id, D.picks[1]!)
    await bothStepsDone(w)
    expect((await close(w)).status).toBe(200)
  })
  it('it was all the close left him: its row names it where no card holds it, and that line does not end it', async () => {
    const D: Decision = { ask: 'Which bed for the celery?', picks: ['The north bed', 'The south bed'] }
    const w = await node('Celery')
    await refused(w, D)
    await allPasses(w)
    const [item] = await items(w)
    expect(item).toMatchObject({ summary: D.ask, hold: item!.id })
    await send(w, LINE)
    await works(w)
    await allPasses(w)
    expect(await onHim(w)).toEqual([D.ask])
    expect((await close(w)).status).toBe(409)
  })
  it.each([['a line about something else', false], ['his words in its box', true]])('a card had taken the question off the report and asks it no more; since then came %s', async (_what, named) => {
    const { w, D } = await asksAndTwo('Chard')
    const { ask_id: askId, at } = (await getTask(w.id)).status_report!
    const row = await send(w, named ? 'The north bed' : LINE)
    if (named) await inputSpeaksTo(w.sid, row, askId!, new Date().toISOString())
    await vi.waitFor(async () => expect((await getSessionByClaudeId(w.sid))?.personInputs?.some((x) => x.row === row)).toBe(true), SOON)
    await updateTaskRaw(w.id, { status_report: { state: 'working', next: 'Sweep the path', at: new Date().toISOString(), ask_taken: { thread: 'th-0a0a0a0a0a0a', at, asked_at: at, ask: { ask: D.ask, ask_id: askId } } } } as never, { source: 'test' })
    await askAgainIfCardLeft(await getTask(w.id), [])
    const report = (await getTask(w.id)).status_report
    expect([report?.ask, report?.ask_taken], 'it is off the report').toEqual([undefined, undefined])
    await syncUserStatuses(new Set([w.id]))
    expect((await owes(w)).includes(D.ask), 'kept by the close').toBe(!named)
    expect((await onHim(w)).filter((x) => x === D.ask)).toHaveLength(named ? 0 : 1)
    expect((await close(w)).status).toBe(409)
  })
  it('a task that left its question to another keeps it when he writes about something else there', async () => {
    const D: Decision = { ask: 'Which post holds the vine?', picks: ['The oak post', 'The ash post'] }
    const shed = await node('Shed'), post = await node('Post', shed.id), vine = await node('Vine', shed.id)
    await refused(vine, D, true)
    went(await reportAsks(post, D))
    await reportCard(post, D)
    went(await reportAsks(vine, D, { same_as: post.id }))
    await allPasses(post, vine)
    expect((await statusOf(vine))?.heldFold).toMatchObject({ id: post.id })
    await send(post, LINE)
    await works(post)
    await allPasses(post, vine)
    // Told that nothing more comes from there, and before its next report too: the question is his here.
    expect(await onHim(vine)).toContain(D.ask)
    await works(vine)
    await allPasses(post, vine)
    expect(await owes(vine)).toContain(D.ask)
    expect(await onHim(vine)).toContain(D.ask)
  })
})

describe('what he answered in its box is not put to him again at the next close', () => {
  const close = (w: Node, body: object = {}): Promise<Answer> => call('POST', `/api/v1/tasks/${w.id}/complete`, body, w.sid)
  /** A task whose close left him these steps, and he ordered the netting. */
  async function ordered(name: string, ...more: string[]): Promise<{ w: Node; said: string; row: string }> {
    const w = await node(name)
    await notes(w, NETTING, ...more)
    await refusedClose(w)
    await onHim(w)
    const said = `Answer to "${LEFT}${NETTING}": Ordered, it comes on Thursday.`
    const row = await inBox(w, NETTING, 'Ordered, it comes on Thursday.')
    await allPasses(w)
    return { w, said, row }
  }
  it.each([['with no more said', false], ['as the refusal told it: forced, with a reason and his words', true]])('it was all he had left: the task closes, %s', async (_how, forced) => {
    const { w, said } = await ordered('Quince')
    const r = await close(w, forced ? { force: true, reason: 'He ordered the netting himself.', user_words: said } : {})
    expect(r.status, r.text.slice(0, 300)).toBe(200)
    expect(await onHim(w)).toEqual([])
  })
  it('of two things, the one he did not answer alone is before him after that close', async () => {
    const { w } = await ordered('Sloe', 'oil the hinge')
    const r = await close(w)
    expect(r.status).toBe(409)
    expect(r.text).not.toContain(NETTING)
    await allPasses(w)
    expect(await onHim(w)).toEqual([`${LEFT}oil the hinge`])
  })
  it('a new hold, over a step written since, keeps what he ended, and his take-back of it makes it his again, with a box', async () => {
    const { w, row } = await ordered('Medlar')
    await notes(w, NETTING, 'oil the hinge')
    expect((await close(w)).status).toBe(409)
    expect(await owes(w)).toEqual(['[WAIT] You: oil the hinge'])
    went(await call('DELETE', `/api/v1/sessions/${w.sid}/queue/${row}`))
    await vi.waitFor(async () => expect(await owes(w)).toEqual([`[WAIT] You: ${NETTING}`, '[WAIT] You: oil the hinge']), SOON)
    await onHim(w)
    await inBox(w, NETTING, 'Ordered now.')
    expect(await owes(w)).toEqual(['[WAIT] You: oil the hinge'])
  })
  it('the task closes on his answer before it read it, and he takes it back: the task is open again and asks him', async () => {
    const w = await node('Quince')
    await notes(w, NETTING)
    await refusedClose(w)
    await onHim(w)
    const row = await inBox(w, NETTING, 'Done yesterday.')
    went(await call('POST', `/api/v1/tasks/${w.id}/complete`, {}, w.sid))
    expect((await getTask(w.id)).phase).toBe('COMPLETE')
    went(await call('DELETE', `/api/v1/sessions/${w.sid}/queue/${row}`))
    await vi.waitFor(async () => expect((await getTask(w.id)).phase).toBe('NEED_ACTION'), SOON)
    expect([await owes(w), await onHim(w)]).toEqual([[`[WAIT] You: ${NETTING}`], [`${LEFT}${NETTING}`]])
  })
  it('a lead settles the other thing as done, then he takes that answer back: that one alone is his again', async () => {
    const D: Decision = { ask: 'Which bed for the bilberry?', picks: ['The north bed', 'The south bed'] }
    const shed = await node('Shed'), w = await node('Bilberry', shed.id)
    await refused(w, D, true)
    await send(w, 'The gate squeaks again, by the way.')
    await works(w)
    await allPasses(shed, w)
    const row = await inBox(w, D.ask, 'The north bed, it is dry there.')
    went(await call('POST', `/api/v1/tasks/${w.id}/not-done`, { how: 'taken', note: 'The netting is ordered.' }, shed.sid))
    expect(await owes(w)).toEqual([])
    went(await call('DELETE', `/api/v1/sessions/${w.sid}/queue/${row}`))
    await vi.waitFor(async () => expect(await owes(w)).toEqual([D.ask]), SOON)
    await allPasses(shed, w)
    expect(await onHim(w)).toEqual([D.ask])
  })
  it('a forced close over the other thing since, then he takes that answer back: the task is before him again with that one alone, in a box of its own', async () => {
    const { w, row } = await ordered('Damson', 'oil the hinge')
    expect((await close(w)).status).toBe(409)
    const words = 'No need to oil the hinge any more, the gate goes next week.'
    await send(w, words)
    went(await close(w, { force: true, reason: 'The gate is replaced next week, so its hinge needs no oil.', user_words: words }))
    expect((await getTask(w.id)).phase).toBe('COMPLETE')
    went(await call('DELETE', `/api/v1/sessions/${w.sid}/queue/${row}`))
    await vi.waitFor(async () => expect((await getTask(w.id)).phase).toBe('NEED_ACTION'), SOON)
    await allPasses(w)
    expect([await owes(w), await onHim(w)]).toEqual([[`[WAIT] You: ${NETTING}`], [`${LEFT}${NETTING}`]])
    await inBox(w, NETTING, 'It came today.')
    expect(await owes(w)).toEqual([])
  })
  it.each([['before he answers', false], ['and he takes back his answer', true]])('a line of his in the chat over the question of its card, %s: the hold asks it on, the card holds it, and only the other thing is counted beside it', async (_when, back) => {
    const D: Decision = { ask: `Which bed for the ${back ? 'bilberries' : 'whinberry'}?`, picks: ['The north bed', 'The south bed'] }
    const w = await node('Whinberry')
    await refused(w, D, true)
    await allPasses(w)
    await send(w, 'The gate squeaks again, by the way.')
    await works(w)
    await allPasses(w)
    const asking = async () => (await cardsOf(w)).filter((t) => t.state === 'needs' && !t.closed)
    if (back) {
      const row = await says(w, (await asking())[0]!.id, D.picks[0]!)
      await allPasses(w)
      expect(await asking()).toEqual([])
      expect(await owes(w), 'his answer is off the hold at once').not.toContain(D.ask)
      expect((await items(w)).map((a) => a.summary)).toEqual([`${LEFT}${NETTING}`])
      went(await call('DELETE', `/api/v1/sessions/${w.sid}/queue/${row}`))
      await vi.waitFor(async () => expect(await owes(w)).toContain(D.ask), SOON)
      await allPasses(w)
    }
    const cards = await asking(), all = await items(w)
    const seen = JSON.stringify({ all, cards })
    expect(cards.map((t) => t.ask), seen).toEqual([D.ask])
    expect(all.filter((a) => !holderOf(a, cards)).map((a) => a.summary), seen).toEqual([`${LEFT}${NETTING}`])
  })
  it('two things he answered one after the other: the first, taken back, is his again and holds the close', async () => {
    const { w, row } = await ordered('Mulberry', 'oil the hinge')
    await inBox(w, 'hinge', 'Oiled.')
    expect(await owes(w)).toEqual([])
    went(await call('DELETE', `/api/v1/sessions/${w.sid}/queue/${row}`))
    await vi.waitFor(async () => expect(await owes(w)).toEqual([`[WAIT] You: ${NETTING}`]), SOON)
    expect((await close(w)).status).toBe(409)
  })
  it('a result the task sends as a reply meanwhile does not bring it back', async () => {
    const { w } = await ordered('Loganberry')
    await noteResultReport(w.id, { via: 'reply', by: `task:${w.id}` }, { result: 'The bed is dug.' })
    expect((await close(w)).status).toBe(200)
  })
  /** He writes one more line in the chat of the closed task, which opens it again, and it works on. */
  async function thanked(w: Node): Promise<void> {
    await send(w, 'Thanks, that looks good.')
    await vi.waitFor(async () => expect((await getTask(w.id)).phase).toBe('IN_PROGRESS'), SOON)
    await works(w)
  }
  it.each([['with nothing more said', {}], ['with its result', { result: 'The bed is dug.', evidence: ['The bed measures two metres.'] }]])('the task was closed, %s, and his thanks open it again: the unchanged line of its note stays answered at every close after', async (_how, body) => {
    const { w } = await ordered('Damson')
    for (let round = 0; round < 3; round++) {
      const r = await close(w, body)
      expect(r.status, `close ${round}: ${r.text.slice(0, 300)}`).toBe(200)
      await thanked(w)
      expect(await onHim(w)).toEqual([])
    }
  })
  it('a step he did not answer is owed at every close, also after he closed the task himself; the one he answered is not', async () => {
    const { w } = await ordered('Greengages', 'oil the hinge')
    went(await call('POST', `/api/v1/tasks/${w.id}/complete`, {}))
    for (let round = 0; round < 2; round++) {
      await thanked(w)
      const r = await close(w)
      expect(r.status).toBe(409)
      expect(r.text).not.toContain(NETTING)
      expect(await owes(w)).toEqual(['[WAIT] You: oil the hinge'])
      went(await call('POST', `/api/v1/tasks/${w.id}/complete`, {}))
    }
  })
  it('he takes those words back after the task was opened again: the step is owed again', async () => {
    const { w, row } = await ordered('Persimmon')
    expect((await close(w)).status).toBe(200)
    await thanked(w)
    went(await call('DELETE', `/api/v1/sessions/${w.sid}/queue/${row}`))
    await vi.waitFor(async () => expect(await owes(w)).toEqual([`[WAIT] You: ${NETTING}`]), SOON)
    expect((await close(w)).status).toBe(409)
  })
  it('after it was opened again and did new work, what the close is refused for is what he reads, with no page read anew', async () => {
    const { w } = await ordered('Pawpaw')
    expect((await close(w)).status).toBe(200)
    await thanked(w)
    await notes(w, NETTING, 'oil the hinge', 'pick the paint')
    const r = await close(w)
    expect(r.status).toBe(409)
    expect(r.text).toContain('2 thing(s)')
    // The status as the server wrote it by itself: nothing here asks for a pass over it.
    await vi.waitFor(async () => expect((await items(w)).map((a) => a.summary)).toEqual([`${LEFT}oil the hinge`, `${LEFT}pick the paint`]), SOON)
    expect((await statusOf(w))?.state).toBe('needs')
    await inBox(w, 'hinge', 'Oiled.')
    await vi.waitFor(async () => expect((await items(w)).map((a) => a.summary)).toEqual([`${LEFT}pick the paint`]), SOON)
    expect(await owes(w)).toEqual(['[WAIT] You: pick the paint'])
  })
  it('a step in the words of a letter that ended with no answer of his is owed still; of one he answered, not', async () => {
    for (const answered of [false, true]) {
      const w = await node('Rowan')
      const subject = `Pick the ${answered ? 'red' : 'green'} pots`
      const letter = await sendLetter({ subject, type: 'action_required', markdown: 'A or B?', actions: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }], sender: { sessionId: w.sid, taskId: w.id } } as never)
      // The status shows the letter first, so the hold has it in the letter's own words.
      await allPasses(w)
      await refusedClose(w)
      expect(await owes(w)).toEqual([subject])
      if (answered) await answerLetterAndDeliver(letter.id, { actionId: 'a' })
      else await settleLetter(letter.id, { reason: 'No longer needed' })
      await notes(w, subject)
      const r = await close(w)
      expect(r.status, `${answered}: ${r.text.slice(0, 200)}`).toBe(answered ? 200 : 409)
    }
  })
})

describe('a thing he answers at its own place is asked there alone', () => {
  const letterOf = (w: Node, subject: string) => sendLetter({ subject, type: 'action_required', markdown: 'A or B?', actions: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }], sender: { sessionId: w.sid, taskId: w.id } } as never)
  const reads = async (w: Node, words: string) => ((await statusOf(w))?.actions ?? []).filter((a) => a.summary.includes(words) || a.also?.some((x) => x.includes(words)))
  it('a letter it still waits on is before him once, beside a question of its report', async () => {
    const D: Decision = { ask: 'Which bed for the turnip?', picks: ['The north bed', 'The south bed'] }
    const turnip = await node('Turnip')
    went(await reportAsks(turnip, D))
    await vi.waitFor(async () => expect(await statusOf(turnip)).toMatchObject({ state: 'needs', ask: D.ask }), SOON)
    await letterOf(turnip, 'Approve the seed order')
    await refusedClose(turnip)
    await allPasses(turnip)
    expect(await reads(turnip, 'Approve the seed order')).toMatchObject([{ kind: 'letter' }])
  })
  it('he answers the letter: it is off the hold, and the netting stays', async () => {
    const cress = await node('Cress')
    await notes(cress, NETTING)
    const letter = await letterOf(cress, 'Approve the pots')
    await refusedClose(cress)
    await allPasses(cress)
    expect(await reads(cress, 'Approve the pots')).toMatchObject([{ kind: 'letter' }])
    expect(await onHim(cress)).toEqual([`${LEFT}${NETTING}`])
    await answerLetterAndDeliver(letter.id, { actionId: 'a' })
    await allPasses(cress)
    await vi.waitFor(async () => expect(await owes(cress)).toEqual([`[WAIT] You: ${NETTING}`]), SOON)
    await allPasses(cress)
    expect(await reads(cress, 'Approve the pots')).toEqual([])
    expect(await onHim(cress)).toEqual([`${LEFT}${NETTING}`])
  })
  it('a hold an older Walnut wrote names no letter: its item asks him itself, until a start finds the one letter Walnut wrote that line for', async () => {
    const sorrel = await node('Sorrel')
    const letter = await letterOf(sorrel, 'Approve the sorrel pots')
    await refusedClose(sorrel)
    await updateTaskRaw(sorrel.id, (cur) => { const { places: _p, item_ids: _i, ...owed } = cur.result_report!.owed!; return { result_report: { ...cur.result_report!, owed } } }, { source: 'test' })
    await allPasses(sorrel)
    expect((await onHim(sorrel)).join(' ')).toContain('Approve the sorrel pots')
    await answerLetterAndDeliver(letter.id, { actionId: 'a' })
    await allPasses(sorrel)
    expect((await onHim(sorrel)).join(' ')).toContain('Approve the sorrel pots')
    // Two letters of a task with one line: which of them its item was nobody knows, so it asks him still.
    const savory = await node('Savory')
    const twins = [await letterOf(savory, 'Approve the savory pots'), await letterOf(savory, 'Approve the savory pots')]
    await refusedClose(savory)
    await updateTaskRaw(savory.id, (cur) => { const { places: _p, item_ids: _i, ...owed } = cur.result_report!.owed!; return { result_report: { ...cur.result_report!, owed } } }, { source: 'test' })
    for (const l of twins) await answerLetterAndDeliver(l.id, { actionId: 'a' })
    expect(await placeOldItems()).toBe(1)
    expect(await owes(sorrel)).toEqual([])
    expect((await owes(savory)).join(' ')).toContain('Approve the savory pots')
    expect(await placeOldItems()).toBe(0)
  })
  /** He opened that letter ten minutes ago and answered nothing: his Needs you lists it no more. */
  async function readAWhileAgo(id: string): Promise<void> {
    const real = Date.now
    const spy = vi.spyOn(Date, 'now').mockImplementation(() => real() - 10 * 60_000)
    await setRead(id, true).finally(() => spy.mockRestore())
  }
  const board = (w: Node, title: string): Promise<unknown> => setBoardHtml(w.id, `<html><body><walnut-choice id="c1" title="${title}" options="a:Straw,b:Bark"></walnut-choice></body></html>`, { by: `task:${w.id}` })
  it.each([['alone', false], ['beside a step of its note', true]])('a letter he read a while ago and did not answer is asked by the hold, %s; answered, it is gone from both', async (_how, beside) => {
    const w = await node('Bullace')
    if (beside) await notes(w, NETTING)
    const letter = await letterOf(w, `Approve the bullace order ${beside ? 'too' : 'now'}`)
    await readAWhileAgo(letter.id)
    await refusedClose(w)
    await allPasses(w)
    const rest = beside ? [`${LEFT}${NETTING}`] : []
    // In its own words where the status still listed it at the close, else in the hold's.
    expect((await onHim(w)).map((x) => (x.includes(letter.subject) ? 'the letter' : x)).sort()).toEqual([...rest, 'the letter'].sort())
    await answerLetterAndDeliver(letter.id, { actionId: 'a' })
    expect(await onHim(w), 'not asked again on the way').toEqual(rest)
    await allPasses(w)
    await vi.waitFor(async () => expect(await owes(w)).toEqual(beside ? [`[WAIT] You: ${NETTING}`] : []), SOON)
  })
  it('he answers such a letter in words, in the box the hold gives it: the next close does not put it to him again', async () => {
    const w = await node('Greengage')
    const letter = await letterOf(w, 'Approve the greengage order')
    await readAWhileAgo(letter.id)
    await refusedClose(w)
    await onHim(w)
    await inBox(w, 'greengage', 'Yes, order them.')
    expect((await call('POST', `/api/v1/tasks/${w.id}/complete`, {}, w.sid)).status).toBe(200)
  })
  it('those words are his reply to the letter: it waits on him no more; taken back before the task read them, the letter and the hold ask again', async () => {
    const w = await node('Mirabelle'), subject = 'Approve the mirabelle order'
    const letter = await letterOf(w, subject)
    await readAWhileAgo(letter.id)
    await refusedClose(w)
    await onHim(w)
    const row = await inBox(w, 'mirabelle', 'Yes, two boxes.')
    const now = async () => (await getLetter(letter.id))!
    expect((await now()).thread.filter((t) => t.from === 'human').map((t) => [t.text, t.delivery?.status])).toEqual([['Yes, two boxes.', 'queued']])
    expect([awaitsUserDecision(await now()), await owes(w), await onHim(w)]).toEqual([false, [], []])
    expect(await told.told(w.sid, (m) => m.includes('two boxes')), 'the task hears them once').toHaveLength(1)
    went(await call('DELETE', `/api/v1/sessions/${w.sid}/queue/${row}`))
    await vi.waitFor(async () => expect([awaitsUserDecision(await now()), (await owes(w)).length]).toEqual([true, 1]), SOON)
    await allPasses(w)
    expect((await items(w)).filter((a) => a.summary.includes(subject)), 'once, in the words of the letter or of the hold').toHaveLength(1)
    await answerLetterAndDeliver(letter.id, { actionId: 'a' })
    await allPasses(w)
    await vi.waitFor(async () => expect([awaitsUserDecision(await now()), await owes(w)]).toEqual([false, []]), SOON)
  })
  it('a letter words cannot settle stays before him whatever he types in its box', async () => {
    const w = await node('Medlar'), subject = 'Pick the medlar crates'
    const letter = await sendLetter({ subject, type: 'action_required', markdown: 'Pick them.', actions: [{ id: 'a', label: 'A' }], items: [{ id: 'crate-1', subject: 'Crate one', summary: 'Twenty medlars.', source: { kind: 'mail', account: 'a@example.com', message: 'm-1' }, actions: [{ id: 'mark', kind: 'op', intent: 'mark_read' }] }], sender: { sessionId: w.sid, taskId: w.id } } as never)
    await readAWhileAgo(letter.id)
    await refusedClose(w)
    await onHim(w)
    await inBox(w, 'medlar', 'Later today.')
    expect([awaitsUserDecision((await getLetter(letter.id))!), (await owes(w)).length]).toEqual([true, 1])
  })
  it('a letter its card holds is asked on that card alone, however long ago he read it', async () => {
    went(await call('PUT', '/api/config', { experimental: { ...SWITCHES, letters_as_threads: true } }))
    try {
      const w = await node('Sorb')
      await notes(w, NETTING)
      const letter = await letterOf(w, 'Approve the sorb order')
      await vi.waitFor(async () => expect((await cardsOf(w)).filter((t) => t.letter?.id === letter.id && t.state === 'needs')).toHaveLength(1), SOON)
      await readAWhileAgo(letter.id)
      await refusedClose(w)
      await allPasses(w)
      expect(await owes(w)).toHaveLength(2)
      expect(await reads(w, 'sorb order')).toEqual([])
      expect(await onHim(w)).toEqual([`${LEFT}${NETTING}`])
    } finally {
      went(await call('PUT', '/api/config', { experimental: { ...SWITCHES, letters_as_threads: false } }))
    }
  })
  it('a Board choice alone stays before him, as the choice it is, when the task reports later and asks nothing', async () => {
    const w = await node('Loquat')
    await board(w, 'Which mulch for the loquat?')
    await refusedClose(w)
    await allPasses(w)
    await works(w)
    await allPasses(w)
    expect(await statusOf(w)).toMatchObject({ state: 'needs', source: 'choice', ask: 'Which mulch for the loquat?', choice: { id: 'c1', board: w.id } })
  })
  it.each(['a letter', 'a Board choice'])('%s left alone is before him while the task leaves its question to a card above', async (kind) => {
    const D: Decision = { ask: `Which bed for ${kind === 'a letter' ? 'the borage' : 'the lovage'}?`, picks: ['The north bed', 'The south bed'] }
    const shed = await node('Shed'), w = await node('Herb', shed.id)
    went(await reportAsks(shed, D))
    await reportCard(shed, D)
    if (kind === 'a letter') await letterOf(w, 'Approve the herb order')
    else await board(w, 'Which mulch for the herbs?')
    await refusedClose(w)
    went(await reportAsks(w, D, { same_as: shed.id }))
    await allPasses(shed, w)
    expect(await statusOf(w)).toMatchObject({ state: 'needs', ...(kind === 'a letter' ? { source: 'letter', ask: 'Approve the herb order' } : { source: 'choice', ask: 'Which mulch for the herbs?' }), heldFold: { id: shed.id } })
  })
  it('a letter and a Board choice left together are both before him', async () => {
    const w = await node('Hyssop')
    await letterOf(w, 'Approve the hyssop order')
    await board(w, 'Which mulch for the hyssop?')
    await refusedClose(w)
    await allPasses(w)
    expect((await statusOf(w))?.state).toBe('needs')
    expect(await reads(w, 'hyssop')).toMatchObject([{ kind: 'letter' }, { kind: 'choice' }])
  })
  it('a Board choice the status showed first is one item of the hold, also at a second close with a question beside it', async () => {
    const D: Decision = { ask: 'Which bed for the salsify?', picks: ['The north bed', 'The south bed'] }
    const w = await node('Salsify')
    await board(w, 'Which mulch for it?')
    await allPasses(w)
    await refusedClose(w)
    expect(await owes(w)).toEqual(['Which mulch for it?'])
    went(await reportAsks(w, D))
    await allPasses(w)
    await refusedClose(w)
    await allPasses(w)
    expect(await owes(w)).toEqual([D.ask, 'Which mulch for it?'])
    expect(await items(w)).toMatchObject([{ summary: D.ask, also: ['Which mulch for it?'] }])
    await refusedClose(w)
    expect(await owes(w), 'nor does a third close word it anew').toEqual([D.ask, 'Which mulch for it?'])
  })
  it('a Board choice is one item, as the choice it is; answered on its Board, it is off the hold', async () => {
    const kohl = await node('Kohlrabi')
    await notes(kohl, NETTING)
    await setBoardHtml(kohl.id, '<html><body><walnut-choice id="c1" title="Which mulch?" options="a:Straw,b:Bark"></walnut-choice></body></html>', { by: `task:${kohl.id}` })
    await refusedClose(kohl)
    await allPasses(kohl)
    expect(await reads(kohl, 'Which mulch?')).toMatchObject([{ kind: 'choice', id: 'c1', board: kohl.id }])
    went(await call('PUT', `/api/v1/tasks/${kohl.id}/board/choices/c1`, { option: 'a' }))
    await allPasses(kohl)
    expect(await reads(kohl, 'Which mulch?')).toEqual([])
    await vi.waitFor(async () => expect(await owes(kohl)).toEqual([`[WAIT] You: ${NETTING}`]), SOON)
  })
})

describe('the words of one thing', () => {
  it('a step of its note reads as a plain sentence: no number, no mark, and where it comes from said once', async () => {
    const fig = await node('Fig')
    await notes(fig, NETTING)
    await refusedClose(fig)
    expect(await onHim(fig)).toEqual([`${LEFT}${NETTING}`])
    expect((await statusOf(fig))?.ask).toBe(`${LEFT}${NETTING}`)
  })
})

describe('who leads the task reads every one of them', () => {
  it('three things of a worker are three on its lead, while its question waits and after', async () => {
    const D: Decision = { ask: 'Which bed for the okra?', picks: ['The north bed', 'The south bed'] }
    const shed = await node('Shed'), okra = await node('Okra', shed.id)
    went(await reportAsks(okra, D))
    await vi.waitFor(async () => expect(await statusOf(okra)).toMatchObject({ state: 'needs', ask: D.ask }), SOON)
    await notes(okra, NETTING, 'oil the hinge')
    await refusedClose(okra)
    const rolled = async () => { await allPasses(okra, shed); return (await statusOf(shed))?.asks?.filter((a) => a.id === okra.id) }
    expect(await rolled()).toMatchObject([{ ask: D.ask, also: [NETTING, 'oil the hinge'] }])
    expect(briefNeedsAsks(await getTask(shed.id), await listTasks())[okra.id]).toBe(`${D.ask}; ${NETTING}; oil the hinge`)
    await says(okra, (await reportCard(okra, D)).id, D.picks[0]!)
    await works(okra)
    expect(await rolled()).toMatchObject([{ ask: `${LEFT}${NETTING}`, also: ['oil the hinge'] }])
  })
})

describe('an answer given for him is taken back where a task that owes him more had left its question', () => {
  it('that task is told too', async () => {
    const D: Decision = { ask: 'Which post holds the arch?', picks: ['The oak post', 'The ash post'] }
    const shed = await node('Shed'), post = await node('Post', shed.id), arch = await node('Arch', shed.id)
    await refused(arch, D, true)
    went(await reportAsks(post, D))
    await reportCard(post, D)
    went(await reportAsks(arch, D, { same_as: post.id }))
    await vi.waitFor(async () => { await syncUserStatuses(new Set([post.id, arch.id])); expect((await statusOf(arch))?.heldFold).toMatchObject({ id: post.id }) }, SOON)
    const answered = await call('POST', '/api/v1/messages', { to: post.id, text: 'The oak post.', answers_ask: true, user_words: 'The oak post, it is stronger', expect_reply: false, force: true, reason: 'The arch waits on this.' }, shed.sid)
    expect(answered.status, answered.text).toBeLessThan(300)
    await vi.waitFor(async () => { await syncUserStatuses(new Set([post.id, arch.id])); expect((await statusOf(arch))?.heldFold).toMatchObject({ id: post.id, answered: true }) }, SOON)
    const back = await call('POST', `/api/v1/tasks/${post.id}/ask-answer/withdraw`, { reason: 'He wants to decide this himself.' }, shed.sid)
    went(back)
    expect((JSON.parse(back.text) as { teammates?: Array<{ id: string }> }).teammates?.map((t) => t.id)).toEqual([arch.id])
  })
})

describe('a thing a close left him that is a decision a card asks: his words in its box are his answer to that decision', () => {
  const PICKS = ['The north bed', 'The south bed']
  const WORDS = 'The north bed, it is dry there.'
  const waits = async (w: Node, id: string): Promise<boolean> => asksHim(await cardOf(w, id))
  /** A card of `w` that asks `d`, and names those tasks. */
  async function asking(w: Node, title: string, d: Decision, tasks: string[] = []): Promise<string> {
    const r = await call('POST', `/api/v1/tasks/${w.id}/threads/open`, { title, text: `${title} came up this morning.`, reply: 'Looking at it.', from: 'task', state: 'answered' }, w.sid)
    expect(r.status, r.text).toBe(201)
    const { id } = (JSON.parse(r.text) as { thread: { id: string } }).thread
    went(await call('PATCH', `/api/v1/tasks/${w.id}/threads/${id}`, { state: 'needs', ask: d.ask, reply: REPLY, options: d.picks.map((label) => ({ label })), ...KIND, ...(tasks.length ? { add_tasks: tasks } : {}) }, w.sid))
    expect(await waits(w, id), `${title} asks him`).toBe(true)
    return id
  }
  const heard = (w: Node, words: string): Promise<string[]> => told.told(w.sid, (m) => m.includes(words))
  /** A task whose close was refused over `d` and the netting, and that left `d` to a card of its lead; a line of his in its chat about something else took it off its report, so the hold asks it. */
  async function leftAbove(name: string): Promise<{ shed: Node; w: Node; other: Node; card: string; D: Decision }> {
    const D: Decision = { ask: `Which bed for the ${name.toLowerCase()}?`, picks: PICKS }
    const shed = await node('Shed'), w = await node(name, shed.id), other = await node('Path', shed.id)
    await refused(w, D, true)
    const card = await asking(shed, `The ${name.toLowerCase()}`, D)
    went(await reportAsks(w, D, { same_as: card }))
    went(await reportAsks(other, { ask: `Where does the path to the ${name.toLowerCase()} go?`, picks: PICKS }, { same_as: card }))
    await send(w, 'The gate squeaks again, by the way.')
    await works(w)
    await allPasses(shed, w, other)
    expect(await onHim(w)).toContain(D.ask)
    expect(await waits(shed, card)).toBe(true)
    return { shed, w, other, card, D }
  }
  /** The card holds his words as his answer to the decision it asked. */
  async function answeredOn(shed: Node, card: string, askId: string): Promise<void> {
    expect(await waits(shed, card), 'the card asks him no more').toBe(false)
    expect((await stored(shed, card)).messages.at(-1)).toMatchObject({ text: WORDS, answers: { ask_id: askId } })
  }
  it('it left that question to a card of its lead: the card reads answered, its lead and the task that waits on it are told once, and the thing is over', async () => {
    const { shed, w, other, card, D } = await leftAbove('Quinoa')
    const askId = (await stored(shed, card)).askId!
    await inBox(w, D.ask, WORDS)
    await allPasses(shed, w, other)
    await answeredOn(shed, card, askId)
    expect(await owes(w)).toEqual([`[WAIT] You: ${NETTING}`])
    expect(await onHim(w)).toEqual([`${LEFT}${NETTING}`])
    await vi.waitFor(async () => expect(await heard(shed, WORDS)).toHaveLength(1), SOON)
    await vi.waitFor(async () => { await runCardAnswers(); expect(await heard(other, WORDS)).toHaveLength(1) }, SOON)
    await works(w)
    await allPasses(shed, w, other)
    expect(await heard(w, WORDS), 'the task itself has them from its box').toHaveLength(1)
    expect(await heard(shed, WORDS)).toHaveLength(1)
    expect(await heard(other, WORDS)).toHaveLength(1)
    expect(await onHim(w)).toEqual([`${LEFT}${NETTING}`])
    // Only ids are kept on the task of the card it may not be told.
    expect(JSON.stringify((await getTask(w.id)).result_report)).not.toContain(shed.title)
  })
  it('he takes those words back: the card asks him again, and so does the thing the close left', async () => {
    const { shed, w, card, D } = await leftAbove('Millet')
    const row = await inBox(w, D.ask, WORDS)
    await allPasses(shed, w)
    expect(await waits(shed, card)).toBe(false)
    went(await call('DELETE', `/api/v1/sessions/${w.sid}/queue/${row}`))
    await vi.waitFor(async () => expect([await waits(shed, card), (await owes(w)).includes(D.ask)]).toEqual([true, true]), SOON)
    await allPasses(shed, w)
    expect(await onHim(w)).toContain(D.ask)
    // Said again, it is one answer again.
    await inBox(w, D.ask, WORDS)
    await allPasses(shed, w)
    expect(await waits(shed, card)).toBe(false)
    expect(await owes(w)).toEqual([`[WAIT] You: ${NETTING}`])
  })
  it.each([['words he typed', 'Barley', WORDS], ['a choice he pressed', 'Rye', PICKS[0]!]])('%s, taken back once its lead read them: the lead is told once that they no longer stand, and so is the task that waits on that card', async (_how, name, words) => {
    const { shed, w, other, card, D } = await leftAbove(name)
    const row = await inBox(w, D.ask, words)
    await allPasses(shed, w, other)
    await reads(shed, words)
    await vi.waitFor(async () => { await runCardAnswers(); expect(await heard(other, words)).toHaveLength(1) }, SOON)
    went(await call('DELETE', `/api/v1/sessions/${w.sid}/queue/${row}`))
    await vi.waitFor(async () => expect([await waits(shed, card), (await owes(w)).includes(D.ask)]).toEqual([true, true]), SOON)
    await allPasses(shed, w, other)
    const back = (who: Node): Promise<string[]> => told.told(who.sid, (m) => m.includes('He took back'))
    await vi.waitFor(async () => expect(await back(shed)).toHaveLength(1), SOON)
    expect((await back(shed))[0]).toContain('That card asks him again.')
    await vi.waitFor(async () => { await runCardAnswers(); expect(await back(other)).toHaveLength(1) }, SOON)
    expect(await back(w), 'the task whose box he wrote in never read them').toEqual([])
  })
  it.each([['words he typed', WORDS], ['a choice he pressed', PICKS[0]!]])('%s on the card of the task itself: the card of its lead reads answered too, its lead is told once; taken back, both ask him again', async (_how, words) => {
    const { shed, w, card, D } = await leftAbove(words === WORDS ? 'Sorghum' : 'Amaranth')
    const own = (await reportCard(w, D)).id
    const row = await says(w, own, words)
    await vi.waitFor(async () => expect([await waits(shed, card), await owes(w)]).toEqual([false, [`[WAIT] You: ${NETTING}`]]), SOON)
    await allPasses(shed, w)
    expect(await onHim(w)).toEqual([`${LEFT}${NETTING}`])
    expect((await stored(shed, card)).messages.at(-1)).toMatchObject({ text: words })
    await vi.waitFor(async () => expect(await heard(shed, words)).toHaveLength(1), SOON)
    went(await call('DELETE', `/api/v1/sessions/${w.sid}/queue/${row}`))
    await vi.waitFor(async () => expect([await waits(shed, card), (await owes(w)).includes(D.ask)]).toEqual([true, true]), SOON)
    await allPasses(shed, w)
    expect(await onHim(w)).toContain(D.ask)
    await vi.waitFor(async () => expect(await waits(w, own), 'its own card asks him again').toBe(true), SOON)
    // Answered there again, otherwise this time, it is one answer again.
    const other = words === WORDS ? 'The south bed, the north one is wet.' : PICKS[1]!
    for (const [n, next] of [other, words].entries()) {
      const left = n ? (await stored(w, own)).opener?.replies?.find((r) => r.undecided && r.ask === D.ask) : undefined
      if (n) expect(left, 'the card keeps the question open by itself').toBeDefined()
      const at = left ? await send(w, next, { threadId: own, ...boxWire({ re: 'opener', replies: [left.name] }) }) : await says(w, own, next)
      await vi.waitFor(async () => expect([await waits(shed, card), await owes(w)], `answer ${n + 2}`).toEqual([false, [`[WAIT] You: ${NETTING}`]]), SOON)
      expect((await stored(shed, card)).messages.at(-1)).toMatchObject({ text: next })
      if (n) break
      // Taken back once more, and answered before any pass: the card keeps the question open by itself, in a box of its own.
      went(await call('DELETE', `/api/v1/sessions/${w.sid}/queue/${at}`))
      await vi.waitFor(async () => expect([await waits(shed, card), await waits(w, own), (await owes(w)).includes(D.ask)]).toEqual([true, true, true]), SOON)
    }
  })
  it.each([['by a choice', PICKS[0]!], ['in words of his own', 'The north bed, by the fence']])('he answers on the card instead, %s: the thing the close left is over too, though the task pointed there under an id of its own', async (_how, words) => {
    const { shed, w, card, D } = await leftAbove('Teff')
    await says(shed, card, words)
    await allPasses(shed, w)
    await vi.waitFor(async () => expect(await owes(w)).toEqual([`[WAIT] You: ${NETTING}`]), SOON)
    expect(await onHim(w)).toEqual([`${LEFT}${NETTING}`])
    expect(D.ask).toBeTruthy()
  })
  it('he takes his answer on the card of its lead back: that card asks him again, and so does the thing the close left', async () => {
    const { shed, w, card, D } = await leftAbove('Fonio')
    const row = await says(shed, card, WORDS)
    await allPasses(shed, w)
    await vi.waitFor(async () => expect([await waits(shed, card), await owes(w)]).toEqual([false, [`[WAIT] You: ${NETTING}`]]), SOON)
    went(await call('DELETE', `/api/v1/sessions/${shed.sid}/queue/${row}`))
    await vi.waitFor(async () => expect([await waits(shed, card), (await owes(w)).includes(D.ask)]).toEqual([true, true]), SOON)
    await allPasses(shed, w)
    expect(await onHim(w)).toContain(D.ask)
  })
  it('a card above that names the task held its close: his words in the box answer that card', async () => {
    const D: Decision = { ask: 'May I order the bean poles?', picks: ['Yes, order them', 'Not yet'] }
    const shed = await node('Shed'), w = await node('Poles', shed.id)
    await notes(w, NETTING)
    const card = await asking(shed, 'The bean poles', D, [w.id])
    await refusedClose(w)
    expect(await onHim(w)).toHaveLength(2)
    const askId = (await stored(shed, card)).askId!
    await inBox(w, D.ask, WORDS)
    await allPasses(shed, w)
    await answeredOn(shed, card, askId)
    expect(await owes(w)).toEqual([`[WAIT] You: ${NETTING}`])
  })
  it('that card is closed: his words are to the task alone, as before', async () => {
    const { shed, w, card, D } = await leftAbove('Sorghum')
    went(await call('PATCH', `/api/v1/tasks/${shed.id}/threads/${card}`, { close: 'dropped', close_why: 'The bed is flooded.' }, shed.sid))
    const before = (await stored(shed, card)).messages.length, asks = await waits(shed, card)
    await inBox(w, D.ask, WORDS)
    await allPasses(shed, w)
    expect(await owes(w)).toEqual([`[WAIT] You: ${NETTING}`])
    expect((await stored(shed, card)).messages).toHaveLength(before)
    expect(await waits(shed, card)).toBe(asks)
  })
  it('that card asks something else beside it by now: his words answer the first question, which still waited, and the other waits on', async () => {
    const { shed, w, card, D } = await leftAbove('Amaranth'), askId = (await stored(shed, card)).askId!
    went(await call('PATCH', `/api/v1/tasks/${shed.id}/threads/${card}`, { state: 'needs', ask: 'Which day suits you for the hoeing?', reply: REPLY, options: [{ label: 'Saturday' }, { label: 'Sunday' }], decision: 'new', ...KIND }, shed.sid))
    await inBox(w, D.ask, WORDS)
    await allPasses(shed, w)
    expect(await owes(w)).toEqual([`[WAIT] You: ${NETTING}`])
    const now = await stored(shed, card)
    expect(now.messages.at(-1)).toMatchObject({ text: WORDS, answers: { ask_id: askId } })
    expect([now.ask, await waits(shed, card)]).toEqual(['Which day suits you for the hoeing?', true])
  })
  it('that card asks something else too by now: his words answer the one that waits there beside it, and the other goes on waiting', async () => {
    const { shed, w, card, D } = await leftAbove('Amaranth'), askId = (await stored(shed, card)).askId!
    went(await call('PATCH', `/api/v1/tasks/${shed.id}/threads/${card}`, { state: 'needs', ask: 'Which day suits you for the hoeing?', reply: REPLY, options: [{ label: 'Saturday' }, { label: 'Sunday' }], decision: 'new', ...KIND }, shed.sid))
    await inBox(w, D.ask, WORDS)
    await allPasses(shed, w)
    expect(await owes(w)).toEqual([`[WAIT] You: ${NETTING}`])
    const now = await stored(shed, card)
    expect(now.messages.at(-1)).toMatchObject({ text: WORDS, answers: { ask_id: askId } })
    expect([now.state, now.ask, keptDecisions(now)]).toEqual(['needs', 'Which day suits you for the hoeing?', []])
  })
})

describe('the report asks another thing while the close still holds the question it asked before', () => {
  /** Every question he is asked for the task: on an open card of it, and in its status on none of those. One shown twice is here twice. */
  const allOnHim = async (w: Node): Promise<string[]> => {
    const cards = (await cardsOf(w)).filter((t) => !t.closed && asksHim(t)), on = new Set(cards.map((t) => t.id))
    return [...cards.map((t) => t.ask!), ...(await items(w)).filter((i) => !(i.threadId && on.has(i.threadId)) && !i.summary.includes(NETTING)).map((i) => i.summary)].sort()
  }
  const B: Decision = { ask: 'Which day suits you for the hoeing?', picks: ['Saturday', 'Sunday'] }
  const labels = (a: { options?: Array<{ label: string }> }): string[] => (a.options ?? []).map((o) => o.label)
  /** The close of a task was refused over its question and the netting; its next report asks `B`, and names no decision. */
  async function asksAnother(name: string): Promise<{ w: Node; A: Decision; card: string }> {
    const A: Decision = { ask: `Which bed for the ${name.toLowerCase()}?`, picks: ['The north bed', 'The south bed'] }
    const w = await node(name)
    await refused(w, A, true)
    await reportCard(w, A)
    went(await reportAsks(w, B))
    await allPasses(w)
    const card = (await reportCard(w, B)).id
    await allPasses(w)
    return { w, A, card }
  }
  it('each is a thing of its own: its sentence, its choices, its box; the new one on a card of its title', async () => {
    const { w, A, card } = await asksAnother('Cosmos')
    const [first, second, ...rest] = await items(w)
    expect(rest).toEqual([])
    expect(first).toMatchObject({ kind: 'ask', summary: B.ask, also: [NETTING] })
    expect(labels(first!)).toEqual(B.picks)
    expect(second).toMatchObject({ kind: 'ask', summary: A.ask, hold: second!.id, detail: REPLY })
    // Each is asked on the card opened for it.
    expect([first!.threadId, (await cardOf(w, second!.threadId!)).ask]).toEqual([card, A.ask])
    expect(second!.also).toBeUndefined()
    expect(labels(second!)).toEqual(A.picks)
    expect(await cardOf(w, card)).toMatchObject({ title: B.ask, ask: B.ask })
    // What else was left is read beside the question while it waits: the card keeps none of it as words of its own.
    expect(JSON.stringify(await stored(w, card))).not.toContain('Also left for you')
    expect(new Set(await owes(w))).toEqual(new Set([`[WAIT] You: ${NETTING}`, A.ask]))
  })
  it.each([['from its box', true], ['from a page or a phone that names no box: the sentence they answer says which', false]])('his words to the old one, %s, end it alone', async (_how, named) => {
    const { w, A } = await asksAnother(named ? 'Zinnias' : 'Dahlias')
    if (named) await inBox(w, A.ask, A.picks[1]!)
    else await send(w, `Answer to "${A.ask}": ${A.picks[1]}`)
    await allPasses(w)
    expect(await owes(w)).toEqual([`[WAIT] You: ${NETTING}`])
    expect(await onHim(w)).toEqual([B.ask])
    await works(w)
    await allPasses(w)
    expect(await onHim(w), 'the new one waits still').toEqual([B.ask])
  })
  it('his answer to the new one leaves the old one, which holds the close until he answers it', async () => {
    const { w, A, card } = await asksAnother('Asters')
    await says(w, card, B.picks[0]!)
    await works(w)
    await allPasses(w)
    expect(new Set(await onHim(w))).toEqual(new Set([A.ask, `${LEFT}${NETTING}`]))
    expect(labels((await items(w)).find((a) => a.summary === A.ask)!)).toEqual(A.picks)
    await refusedClose(w)
    expect(new Set(await owes(w))).toEqual(new Set([A.ask, `[WAIT] You: ${NETTING}`]))
    await inBox(w, A.ask, A.picks[0]!)
    await inBox(w, NETTING, 'Ordered.')
    expect((await call('POST', `/api/v1/tasks/${w.id}/complete`, {}, w.sid)).status).toBe(200)
  })
  it('the task says it is the same decision, in other words: it is one question', async () => {
    const A: Decision = { ask: 'Which bed for the lupins?', picks: ['The north bed', 'The south bed'] }
    const w = await node('Lupins')
    await refused(w, A)
    const said = 'Which of the two beds do the lupins go in?'
    went(await reportAsks(w, { ask: said, picks: A.picks }, { ask_id: (await getTask(w.id)).status_report!.ask_id }))
    await allPasses(w)
    expect(await onHim(w)).toEqual([said])
  })
  const PICKS = ['The north bed', 'The south bed']
  const idOf = async (w: Node): Promise<string> => (await getTask(w.id)).status_report!.ask_id!
  const kept = (r: Answer): string | undefined => { went(r); return (JSON.parse(r.text) as { ask_kept?: string }).ask_kept }
  const report = (w: Node, body: object): Promise<Answer> => call('PUT', `/api/v1/tasks/${w.id}/report`, body, w.sid)
  /** `w` asks its held question in other words and names no decision: he has both before him. */
  async function reworded(name: string): Promise<{ w: Node; A: Decision; id: string; said: Decision; line?: string }> {
    const A: Decision = { ask: `Which bed for the ${name.toLowerCase()}?`, picks: PICKS }, said = { ask: `Which of the two beds do the ${name.toLowerCase()} go in?`, picks: PICKS }
    const w = await node(name)
    await refused(w, A)
    const id = await idOf(w), line = kept(await reportAsks(w, said))
    await allPasses(w)
    expect(new Set(await onHim(w))).toEqual(new Set([said.ask, A.ask]))
    return { w, A, id, said, line }
  }
  it('the task is told both wait on him; sent again as the same decision, he is asked once, and his one answer frees the close', async () => {
    const { w, A, id, said, line } = await reworded('Zinnias')
    expect(line).toContain(A.ask)
    expect(line).toContain(`ask_id ${id}`)
    expect(kept(await reportAsks(w, said, { ask_id: id }))).toBeUndefined()
    await allPasses(w)
    expect(await onHim(w)).toEqual([said.ask])
    await says(w, (await reportCard(w, said)).id, PICKS[0]!)
    await works(w)
    await allPasses(w)
    expect(await onHim(w)).toEqual([])
    went(await call('POST', `/api/v1/tasks/${w.id}/complete`, {}, w.sid))
  })
  it('how to end the question that waits is said whole once, then in a few words, and whole again after a compaction', async () => {
    const { w, A, id, said, line } = await reworded('Asters')
    expect(line).toContain('Send this report again with ask_id')
    await says(w, (await reportCard(w, said)).id, PICKS[0]!)
    const alone = kept(await report(w, { state: 'working', next: 'digging' }))
    expect(alone, 'another sentence, so whole').toContain('close_why')
    expect(alone).toContain(A.ask)
    const short = `Your question (${id}) still waits on the user.`
    expect(kept(await report(w, { state: 'working', next: 'raking' }))).toBe(short)
    await updateSessionRecord(w.sid, { lastCompactUuid: 'compact-1', lastCompactAt: new Date().toISOString() } as never)
    expect(kept(await report(w, { state: 'working', next: 'sowing' }))).toBe(alone)
    expect(kept(await report(w, { state: 'working', next: 'watering' }))).toBe(short)
  })
  it.each([['the report asks', 'Lupins', false, false], ['the close still holds beside another', 'Teasels', true, false], ['the report asks, and its status moved on before it reports', 'Larkspurs', false, true], ['the close still holds beside another, and its status moved on before it reports', 'Thistles', true, true]])('he answers on its card a question that %s: the card is done once the task read it and reports, with no turn end', async (_how, name, beside, passed) => {
    const D: Decision = { ask: `Which bed for the ${name.toLowerCase()}?`, picks: PICKS }
    const w = beside ? (await reworded(name)).w : await node(name)
    if (!beside) went(await reportAsks(w, D))
    await allPasses(w)
    const other = beside ? (await cardsOf(w)).find((t) => asksHim(t) && t.ask !== D.ask) : undefined
    if (other) { await says(w, other.id, PICKS[1]!); await reads(w, PICKS[1]!); await works(w); await allPasses(w) }
    const { id } = await reportCard(w, D)
    await says(w, id, PICKS[0]!)
    await reads(w, PICKS[0]!)
    if (passed) { await allPasses(w); expect(await onHim(w)).toEqual([]) }
    await works(w)
    // The clock's own passes go on: one may come before the last write of his answer's delivery.
    await vi.waitFor(async () => { await allPasses(w); const t = await stored(w, id); expect(t.closed, JSON.stringify([t, (await getTask(w.id)).status_report, (await getTask(w.id)).result_report])).toMatchObject({ how: 'dropped' }) }, SOON)
    expect(await onHim(w)).toEqual([])
  })
  it.each([['its report', false], ['its turn-end answer', true]])('he answered the other wording: the task is told the first still waits, and %s says it is over', async (_door, turnEnd) => {
    const { w, A, id, said } = await reworded(turnEnd ? 'Dahlias' : 'Violas')
    const other = await idOf(w)
    await says(w, (await reportCard(w, said)).id, PICKS[0]!)
    expect(kept(await report(w, WORKS))).toMatch(new RegExp(`${A.ask.replace('?', '\\?')}.*ask_id ${id} and close_why`))
    await allPasses(w)
    expect(await onHim(w)).toEqual([A.ask])
    // Its next turn end is asked about that question, by its id.
    expect(await sameAskQuestionFor(w.id)).toContain(`Your ask to the user is decision ${id}: "${A.ask}"`)
    const why = 'He picked the north bed already.', at = new Date().toISOString()
    // A word that names no question, or one that is over, ends none he has not answered.
    if (turnEnd) expect(await applyStatusAnswer(w.id, w.sid, { ...WORKS, close_why: why, at } as never, Date.now(), { asked: other })).toBe(true)
    else for (const about of [{}, { ask_id: other }]) expect(kept(await report(w, { ...WORKS, close_why: why, ...about }))).toContain(A.ask)
    await allPasses(w)
    expect(await onHim(w)).toEqual([A.ask])
    if (turnEnd) expect(await applyStatusAnswer(w.id, w.sid, { ...WORKS, close_why: why, at } as never, Date.now(), { asked: askedDecisionIn(await sameAskQuestionFor(w.id)) })).toBe(true)
    else expect(kept(await report(w, { ...WORKS, close_why: why, ask_id: id }))).toBeUndefined()
    await allPasses(w)
    expect(await onHim(w)).toEqual([])
    // Its card says why it is over.
    expect((await readThreads(w.id)).threads.find((t) => t.title === A.ask)!.closed).toMatchObject({ how: 'dropped', by: `task:${w.id}`, why })
    expect(await sameAskQuestionFor(w.id)).not.toContain(A.ask)
    went(await call('POST', `/api/v1/tasks/${w.id}/complete`, {}, w.sid))
  })
  it.each([['says it is a new decision', false], ['leaves it to a card of its lead', true]])('the task %s: the question he has not answered stays, and his answer to the other is no answer to it', async (_how, above) => {
    const A: Decision = { ask: `Which bed for the ${above ? 'phlox' : 'stocks'}?`, picks: PICKS }
    const shed = await node('Shed'), w = await node('Phlox', shed.id)
    await refused(w, A)
    const first = await idOf(w)
    let card = ''
    if (above) {
      const r = await call('POST', `/api/v1/tasks/${shed.id}/threads/open`, { title: 'The hoeing', text: 'The hoeing came up.', reply: 'Looking at it.', from: 'task', state: 'answered' }, shed.sid)
      card = (JSON.parse(r.text) as { thread: { id: string } }).thread.id
      went(await call('PATCH', `/api/v1/tasks/${shed.id}/threads/${card}`, { state: 'needs', ask: B.ask, reply: REPLY, options: B.picks.map((label) => ({ label })), ...KIND }, shed.sid))
    }
    went(await reportAsks(w, B, above ? { same_as: card } : { ask_id: 'new' }))
    expect(await idOf(w)).not.toBe(first)
    await allPasses(shed, w)
    expect(await onHim(w)).toContain(A.ask)
    await says(above ? shed : w, above ? card : (await reportCard(w, B)).id, B.picks[0]!)
    await allPasses(shed, w)
    await works(w)
    await allPasses(shed, w)
    expect(await onHim(w)).toEqual([A.ask])
    await refusedClose(w)
    await inBox(w, A.ask, PICKS[0]!)
    went(await call('POST', `/api/v1/tasks/${w.id}/complete`, {}, w.sid))
  })
  it('he answers in the box of the first as his page drew it before the other came: that one is over, and the other waits on', async () => {
    const { w, A, id, said } = await reworded('Tulips')
    // The row he reads goes by the same id before and after, so what he typed in it stays.
    expect((await items(w)).find((i) => i.summary === A.ask)!.id).toBe(id)
    await send(w, `Answer to "${A.ask}": ${PICKS[1]}`, { threadAsk: id })
    await allPasses(w)
    expect(await onHim(w)).toEqual([said.ask])
    await works(w)
    await allPasses(w)
    expect(await onHim(w)).toEqual([said.ask])
  })
  it('the task says the first is over while the other waits: that one alone ends', async () => {
    const { w, A, id, said } = await reworded('Crocuses')
    expect(kept(await report(w, { ...WORKS, close_why: 'The bed is dug already.', ask_id: id }))).toContain(said.ask)
    await allPasses(w)
    expect(await onHim(w)).toEqual([said.ask])
    expect(await owes(w)).toEqual([])
    expect(A.ask).toBeTruthy()
  })
  it('an id the task made up, on another question, takes no place of the one he has not answered', async () => {
    const A: Decision = { ask: 'Which bed for the peonies?', picks: PICKS }, w = await node('Peonies')
    await refused(w, A)
    went(await reportAsks(w, { ask: 'Which bed for the peonies is dug first?', picks: PICKS }, { ask_id: 'ask-zzzzzz' }))
    await allPasses(w)
    expect(new Set(await onHim(w))).toEqual(new Set([A.ask, 'Which bed for the peonies is dug first?']))
  })
  it('the card of the first keeps asking it when the other comes: his answer there ends it everywhere, and leaves the other', async () => {
    const A: Decision = { ask: 'Which bed for the asters?', picks: PICKS }, w = await node('Asters')
    await refused(w, A)
    const { id } = await reportCard(w, A)
    went(await reportAsks(w, B))
    await allPasses(w)
    const other = (await reportCard(w, B)).id
    expect(other).not.toBe(id)
    expect((await stored(w, id)).closed).toBeUndefined()
    expect(await cardOf(w, id)).toMatchObject({ state: 'needs', ask: A.ask, title: A.ask })
    // A pass after the card of the new one opened names it on its item.
    await vi.waitFor(async () => { await allPasses(w); expect(new Set((await items(w)).map((i) => i.threadId))).toEqual(new Set([id, other])) }, SOON)
    await says(w, id, 'The north bed, it is dry there.')
    await allPasses(w)
    expect(await onHim(w)).toEqual([B.ask])
    expect(await owes(w)).toEqual([])
    expect(asksHim(await cardOf(w, id))).toBe(false)
    expect(asksHim(await cardOf(w, other))).toBe(true)
  })
  it('the other is put aside: the first is asked still, on its card and in the row', async () => {
    const { w, A, card } = await asksAnother('Lilies')
    const second = (await items(w)).find((i) => i.summary === B.ask)!
    went(await call('PUT', `/api/v1/tasks/${w.id}/actions/${encodeURIComponent(second.id)}/snooze`, { until: new Date(Date.now() + 3_600_000).toISOString() }))
    await allPasses(w)
    expect(await onHim(w)).toEqual([A.ask])
    expect((await cardsOf(w)).filter((t) => t.state === 'needs').map((t) => t.ask)).toEqual([A.ask])
    expect(card).toBeTruthy()
  })
  /** The first held and alone, with no question of the report's own: he answered the other one, and the task works on. */
  const heldAlone = async (name: string): Promise<{ w: Node; A: Decision; id: string; card: string; other: string }> => {
    const { w, A, id, said } = await reworded(name)
    const card = (await reportCard(w, A)).id, other = (await reportCard(w, said)).id
    await says(w, other, PICKS[1]!)
    await works(w)
    await allPasses(w)
    expect(await onHim(w)).toEqual([A.ask])
    return { w, A, id, card, other }
  }
  const patched = (w: Node, card: string, body: object, sid?: string): Promise<Answer> => call('PATCH', `/api/v1/tasks/${w.id}/threads/${card}`, body, sid)
  it('his words on its card taken back before they were read: it is his again', async () => {
    const { w, A, card } = await heldAlone('Snowdrops')
    const row = await says(w, card, 'The north bed, it is dry there.')
    await vi.waitFor(async () => expect(await owes(w)).toEqual([]), SOON)
    went(await call('DELETE', `/api/v1/sessions/${w.sid}/queue/${row}`))
    await vi.waitFor(async () => expect(await owes(w)).toEqual([A.ask]), SOON)
    await allPasses(w)
    expect(await onHim(w)).toEqual([A.ask])
    // Asked on its card again too, with its choices, and the row names that card.
    await vi.waitFor(async () => expect(asAsked(await cardOf(w, card) as never)).toMatchObject({ state: 'needs', ask: A.ask, options: PICKS.map((label) => ({ label })) }), SOON)
    await allPasses(w)
    expect((await items(w)).find((i) => i.summary === A.ask)?.threadId).toBe(card)
    await works(w)
    await allPasses(w)
    expect(asksHim(await cardOf(w, card))).toBe(true)
  })
  it('a line of his in the chat about something else leaves it on its card', async () => {
    const A: Decision = { ask: 'Which bed for the hellebores?', picks: PICKS }, w = await node('Hellebores')
    await refused(w, A)
    const card = (await reportCard(w, A)).id
    await send(w, 'The gate squeaks again')
    await works(w)
    await allPasses(w)
    expect(await onHim(w)).toEqual([A.ask])
    expect((await stored(w, card)).closed).toBeUndefined()
    expect(asksHim(await cardOf(w, card))).toBe(true)
  })
  it.each([
    ['he closes its card', {}, false, /You closed its card/],
    ['its session closes its card and says why', { close_why: 'The bed is dug already.' }, true, /The bed is dug already/],
  ] as const)('%s: it is over in the row and for the close too', async (_how, extra, bySession, why) => {
    const { w, card } = await heldAlone(bySession ? 'Primulas' : 'Pansies')
    went(await patched(w, card, { close: 'dropped', ...extra }, bySession ? w.sid : undefined))
    await vi.waitFor(async () => expect(await owes(w)).toEqual([]), SOON)
    await allPasses(w)
    expect(await onHim(w)).toEqual([])
    expect((await getTask(w.id)).result_report?.owed?.ended?.at(-1)?.note).toMatch(why)
    went(await call('POST', `/api/v1/tasks/${w.id}/complete`, {}, w.sid))
  })
  it.each([
    ['its own report asks nothing', heldAlone],
    ['the other still waits', async (name: string) => { const r = await reworded(name); return { ...r, card: (await reportCard(r.w, r.A)).id } }],
  ] as const)('a person completes the task while %s: its card goes, and says the task was completed', async (how, made) => {
    const { w, card } = await made(how.startsWith('its') ? 'Daisies' : 'Dahlias')
    went(await call('POST', `/api/v1/tasks/${w.id}/complete`, {}))
    await vi.waitFor(async () => expect((await stored(w, card)).closed?.why).toMatch(/^(Its task was completed\.|The user closed the task)$/), SOON)
    await vi.waitFor(async () => expect((await stored(w, card)).reportAsk).toBeUndefined(), SOON)
  })
  it('a lead settles what the close left with a word on it: its card says that word', async () => {
    const { w, card } = await heldAlone('Zinnias')
    went(await call('POST', `/api/v1/tasks/${w.id}/not-done`, { how: 'dropped', note: 'The bed was flooded this year.' }))
    await allPasses(w)
    await vi.waitFor(async () => expect((await stored(w, card)).closed?.why).toBe('The bed was flooded this year.'), SOON)
  })
  it('the task asks the first again, word for word, after the other: each is asked once', async () => {
    const { w, A, id, said } = await reworded('Irises')
    went(await reportAsks(w, A))
    await allPasses(w)
    expect(await allOnHim(w)).toEqual([A.ask, said.ask].sort())
    expect(await idOf(w)).toBe(id)
  })
  it('the task asks two more: he sees all three once each, and each ends alone', async () => {
    const { w, A, card } = await asksAnother('Tansy')
    const C: Decision = { ask: 'Which stakes for the beans?', picks: ['The hazel ones', 'The steel ones'] }
    went(await reportAsks(w, C))
    await allPasses(w)
    await reportCard(w, C)
    await allPasses(w)
    expect(await allOnHim(w)).toEqual([A.ask, B.ask, C.ask].sort())
    await inBox(w, A.ask, A.picks[0]!)
    await allPasses(w)
    expect(await allOnHim(w)).toEqual([B.ask, C.ask].sort())
    // The one on a card of its own ends there, by the word of the task on it.
    went(await patched(w, card, { close: 'dropped', close_why: 'The hoeing is done.' }, w.sid))
    await allPasses(w)
    expect(await allOnHim(w)).toEqual([C.ask])
  })
  it.each([['in its box', false], ['on its card', true]])('he answered both, the first %s: closed and opened again, the task asks him neither, and closes again', async (_where, onCard) => {
    const { w, A, card } = await asksAnother(onCard ? 'Yarrow' : 'Borage')
    if (onCard) await says(w, (await items(w)).find((i) => i.summary === A.ask)!.threadId!, A.picks[0]!)
    else await inBox(w, A.ask, A.picks[0]!)
    await says(w, card, B.picks[0]!)
    await works(w)
    await allPasses(w)
    await inBox(w, NETTING, 'Ordered.')
    await allPasses(w)
    for (let round = 0; round < 2; round++) {
      const closed = await call('POST', `/api/v1/tasks/${w.id}/complete`, {}, w.sid)
      expect(closed.status, `close ${round}: ${closed.text.slice(0, 300)}`).toBe(200)
      await send(w, 'Thanks, that looks good.')
      await vi.waitFor(async () => expect((await getTask(w.id)).phase).toBe('IN_PROGRESS'), SOON)
      await works(w)
      await allPasses(w)
      expect([await allOnHim(w), await owes(w)], `opened again ${round}`).toEqual([[], []])
    }
  })
})
