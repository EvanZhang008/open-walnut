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

vi.mock('../../src/constants.js', () => createMockConstants('walnut-hold-box-e2e'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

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
import { askAgainIfCardLeft } from '../../src/core/org/ask-taken.js'
import { inputSpeaksTo } from '../../src/core/sessions/person-input-stamp.js'
import { runCardAnswers } from '../../src/core/sessions/card-answered.js'
import { syncUserStatuses } from '../../src/core/user-status-sync.js'
import { setBoardHtml } from '../../src/core/boards/board-store.js'
import { answerLetterAndDeliver } from '../../src/core/human-inbox/letter-ops.js'
import { sendLetter, setRead, settleLetter } from '../../src/core/human-inbox/store.js'
import { getSessionByClaudeId } from '../../src/core/session-tracker.js'
import { bus, EventNames } from '../../src/core/event-bus.js'
import { openOwed } from '../../src/core/peers/structured-reply.js'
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
  const t = (await cardsOf(w)).find((x) => x.state === 'needs')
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
async function says(w: Node, id: string, words: string): Promise<void> {
  const shown = asAsked(await cardOf(w, id) as never)
  expect(shown.state, 'the card asks him').toBe('needs')
  await send(w, words, { threadId: id, ...boxWire(keptQuestionOf(shown)?.box) })
  await vi.waitFor(async () => expect((await stored(w, id)).messages.at(-1)?.text).toBe(words), SOON)
}
const statusOf = async (w: Node) => (await getTask(w.id)).user_status
beforeAll(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  vi.spyOn(sessionRunner as unknown as { processNext(sessionId: string, mode?: string): Promise<void> }, 'processNext').mockResolvedValue(undefined)
  const server = await startServer({ port: 0, dev: true })
  port = (server.address() as AddressInfo).port
  went(await call('PUT', '/api/config', { experimental: SWITCHES }))
  await vi.waitFor(async () => expect(askThreadsNow() && eachMessageRead() && await asksOnceOn()).toBe(true), { timeout: 10_000 })
}, 120_000)

afterAll(async () => {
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
    const row = await inBox(mint, NETTING, 'Ordered.')
    expect(await owes(mint)).toHaveLength(1)
    went(await call('DELETE', `/api/v1/sessions/${mint.sid}/queue/${row}`))
    await vi.waitFor(async () => expect(await owes(mint)).toHaveLength(2), SOON)
    await vi.waitFor(async () => expect(await onHim(mint)).toEqual([expect.stringContaining(NETTING), expect.stringContaining('oil the hinge')]), SOON)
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
  it('the task was closed, and is given more work: the same line of its note is a new step of his', async () => {
    const { w } = await ordered('Damson')
    expect((await close(w)).status).toBe(200)
    await updateTask(w.id, { phase: 'IN_PROGRESS' }, { source: 'api' })
    expect((await getTask(w.id)).phase).toBe('IN_PROGRESS')
    expect((await close(w)).status).toBe(409)
    expect(await owes(w)).toEqual([`[WAIT] You: ${NETTING}`])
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
  it.each([['', false], [', on a hold an older Walnut wrote', true]])('he answers the letter: it is off the hold, and the netting stays%s', async (_how, older) => {
    const cress = await node('Cress')
    await notes(cress, NETTING)
    const letter = await letterOf(cress, `Approve the pots${older ? ' again' : ''}`)
    await refusedClose(cress)
    if (older) await updateTaskRaw(cress.id, (cur) => { const { places: _p, item_ids: _i, ...owed } = cur.result_report!.owed!; return { result_report: { ...cur.result_report!, owed } } }, { source: 'test' })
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
