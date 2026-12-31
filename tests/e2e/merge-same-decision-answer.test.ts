/**
 * A card that waits on him is merged with the card of a task's question, and the agent says the two are one decision (decision
 * "same"): he is asked once, and his one answer there answers the task's question too, as his own words where that question
 * offered other choices.
 *  - The node's own question: held on the kept card once, as that question (thread-merge-way.ts carriedDecision); his answer
 *    there is an answer to it.
 *  - Another task's question: the kept card keeps its own question, and that task's report is left to the kept card by its pointer (decision-twins.ts leftToMerged,
 *    decision_owner), told his answer there by sessions/card-answered.ts. The pointer follows the card or ends: never lost.
 *
 *   Garden  ->  Shed (Threads on, a session)  ->  Bed (its subtask, Threads on, a session)
 *
 * What's real: server, task store, threads store (files and the database), routes, the socket, the switches, the message queue.
 * Mocked: constants and the Claude CLI (no turn runs). Invented garden data.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { WebSocket } from 'ws'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-merge-same-decision-answer-e2e'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { getTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { sessionRunner } from '../../src/providers/claude-code-session.js'
import { createSessionRecord, updateSessionRecord } from '../../src/core/session-tracker.js'
import { recordTold } from '../helpers/session-told.js'
import { askThreadsNow } from '../../src/core/org/keeps-threads.js'
import { eachMessageRead } from '../../src/core/org/reads-nothing.js'
import { readThreads } from '../../src/core/org/threads-store.js'
import { _resetThreadsBackendForTesting, threadsDbOnNow } from '../../src/core/org/threads-backend.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'
import { asksOnceOn } from '../../src/core/ask-repeat.js'
import { syncUserStatuses } from '../../src/core/user-status-sync.js'
import { boxWire } from '../../src/core/org/box-ref.js'
import { asAsked, keptQuestionOf } from '../../web/src/components/org/kept-question.js'

interface Node { id: string; sid: string; title: string }
interface Answer { status: number; text: string }
interface Decision { ask: string; picks: string[] }

const KIND = { user_kind: 'user_own', user_kind_why: 'He works in the garden himself' }
const REPLY = 'The rain comes on Friday. I take the first one unless you say otherwise.'
const SWITCHES = {
  ask_threads: true, task_threads: true, threads_pop_up: true, threads_one_card: true, threads_card_boxes: true,
  threads_choice_reads_box: true, threads_answer_before_ask: true, threads_request_response: true, threads_ack_every_card: true,
  asks_once_across_org: true,
}
const BROWSER = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15'
const SOON = { timeout: 15_000, interval: 100 }
const CAGE: Decision = { ask: 'Where does the fruit cage go?', picks: ['The north corner', 'By the shed', 'Not this year'] }
const NETS: Decision = { ask: 'Which net goes over the fruit cage?', picks: ['The fine net', 'No net'] }
/** His own words in the question's box, no choice of either question. */
const WORDS = 'By the shed wall, with the fine net, once the frost is over'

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
  const sid = `${String(n).padStart(8, '0')}-aaaa-4bbb-8ccc-eeeeeeeeeeee`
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
const stored = async (w: Node, id: string): Promise<OrgThread | undefined> => (await readThreads(w.id)).threads.find((x) => x.id === id)
/** The cards of `w` that ask him something now, as his page reads them. */
const asking = async (w: Node): Promise<string[]> => (await cardsOf(w)).filter((t) => !t.closed && !t.movedTo && asAsked(t as never).state === 'needs').map((t) => t.id)
/** A card of `w` that asks `d` and waits on him. */
async function cardAsks(w: Node, title: string, d: Decision): Promise<string> {
  const r = await call('POST', `/api/v1/tasks/${w.id}/threads/open`, { title, text: `${title} came up this morning.`, reply: 'Looking at it.', from: 'task', state: 'answered' }, w.sid)
  expect(r.status, r.text).toBe(201)
  const id = (JSON.parse(r.text) as { thread: { id: string } }).thread.id
  went(await call('PATCH', `/api/v1/tasks/${w.id}/threads/${id}`, { state: 'needs', ask: d.ask, reply: REPLY, options: d.picks.map((label) => ({ label })), ...KIND }, w.sid))
  expect(await asking(w), `${title} asks him`).toContain(id)
  return id
}
const reportAsks = (w: Node, d: Decision): Promise<Answer> =>
  call('PUT', `/api/v1/tasks/${w.id}/report`, { state: 'needs', ask: d.ask, ask_more: REPLY, ask_kind: 'single', ask_options: d.picks, ...KIND }, w.sid)
/** The card Walnut opened for the question of `w`'s report. */
const reportCard = (w: Node, d: Decision): Promise<OrgThread> => vi.waitFor(async () => {
  await syncUserStatuses(new Set([w.id]))
  const t = (await readThreads(w.id)).threads.find((x) => x.askThread && !x.closed && !x.movedTo)
  expect(t, 'the card of the report\'s question').toBeDefined()
  expect(t!.reportAsk?.options).toEqual(d.picks)
  return t!
}, SOON)

async function send(w: Node, message: string, extra: object = {}): Promise<void> {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers: { 'user-agent': BROWSER } })
  try {
    const answer = await new Promise<{ ok?: boolean; error?: string }>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('session:send timed out')), 20_000)
      ws.once('error', reject)
      ws.once('open', () => ws.send(JSON.stringify({ type: 'req', id: 'r-1', method: 'session:send', payload: { sessionId: w.sid, message, ...extra } })))
      ws.on('message', (raw) => {
        const f = JSON.parse(raw.toString()) as { type: string; id?: string; ok?: boolean; error?: string }
        if (f.type === 'res' && f.id === 'r-1') { clearTimeout(timer); resolve(f) }
      })
    })
    expect(answer.ok, answer.error).toBe(true)
  } finally { ws.close() }
}
/** His click on an option of the question that card asks him, in the box the card offers it from. */
async function picks(w: Node, id: string, words: string): Promise<void> {
  const shown = asAsked(await cardOf(w, id) as never)
  expect(shown.state, 'the card asks him').toBe('needs')
  await send(w, words, { threadId: id, ...boxWire(keptQuestionOf(shown)?.box) })
  await vi.waitFor(async () => expect((await stored(w, id))?.messages.at(-1)?.text).toBe(words), SOON)
}
let told: ReturnType<typeof recordTold>
const noteOf = (m: string): string => m.slice(0, m.indexOf('</walnut-message>') + '</walnut-message>'.length)
/** The notes Walnut sent the session of `w` that name the card `id`. */
const notesOn = async (w: Node, id: string): Promise<string[]> => (await told.told(w.sid, (m) => m.includes('<walnut-message') && noteOf(m).includes(id))).map(noteOf)
const needsHimNoMore = (w: Node): Promise<void> => vi.waitFor(async () => {
  await syncUserStatuses(new Set([w.id]))
  expect((await getTask(w.id)).user_status?.state === 'needs', `${w.title} still reads Needs you`).toBe(false)
}, SOON)
/** The task's next report asks nothing: its question, answered, is not kept as still asking. */
async function nextReportAsksNothing(w: Node): Promise<void> {
  went(await call('PUT', `/api/v1/tasks/${w.id}/report`, { state: 'working', text: 'Setting the posts for the cage.' }, w.sid))
  expect((await getTask(w.id)).status_report?.ask, 'the next report keeps no question').toBeFalsy()
  await needsHimNoMore(w)
  expect(await asking(w)).toEqual([])
}
/** The task's own question, merged "the same" into its card `keep`: that card asks it, once, in the question's own words and choices. */
async function heldOnce(w: Node, keep: string, d: Decision): Promise<void> {
  await vi.waitFor(async () => {
    await syncUserStatuses(new Set([w.id]))
    expect(await asking(w)).toEqual([keep])
    const shown = asAsked(await cardOf(w, keep) as never)
    expect({ state: shown.state, options: shown.options?.map((o: { label: string }) => o.label) }).toEqual({ state: 'needs', options: d.picks })
  }, SOON)
}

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
  _resetThreadsBackendForTesting(undefined)
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

/** The question of `w`'s report waits behind the card `card` of `holder`: none of its own asks him, that card does. */
async function behind(w: Node, holder: Node, card: string): Promise<void> {
  await vi.waitFor(async () => expect((await getTask(w.id)).status_report?.decision_owner).toMatchObject({ taskId: holder.id, thread: card }), SOON)
  await vi.waitFor(async () => { await syncUserStatuses(new Set([w.id])); expect((await getTask(w.id)).user_status?.state).not.toBe('needs') }, SOON)
  expect(await asking(w)).toEqual([])
  expect(await asking(holder)).toContain(card)
}
/** The question of `w`'s report is before him exactly once: behind a card that asks him, or on a card of its own. */
async function askedOnce(w: Node): Promise<void> {
  await vi.waitFor(async () => {
    await syncUserStatuses(new Set([w.id]))
    const r = (await getTask(w.id)).status_report, ref = r?.decision_owner
    expect(r?.ask, 'it still asks').toBeTruthy()
    // Behind a card only while that card asks him where the pointer names it; a pointer to a card gone from there is over.
    const there = !!ref?.thread && (await asking({ id: ref.taskId } as Node)).includes(ref.thread)
    const own = await asking(w)
    expect({ there, own: own.length }, JSON.stringify({ ref, own })).toEqual(there ? { there: true, own: 0 } : { there: false, own: 1 })
  }, SOON)
}
/** The question of `w`'s report asks him on its own card again, at once, as asked: no pointer is left, and the task reads Needs you. */
async function asksOnItsOwn(w: Node, d: Decision): Promise<void> {
  await vi.waitFor(async () => {
    await syncUserStatuses(new Set([w.id]))
    const t = await getTask(w.id)
    expect({ ask: !!t.status_report?.ask, owner: t.status_report?.decision_owner, state: t.user_status?.state }).toEqual({ ask: true, owner: undefined, state: 'needs' })
    const own = await asking(w)
    expect(own).toHaveLength(1)
    expect(asAsked(await cardOf(w, own[0]!) as never).options?.map((o: { label: string }) => o.label)).toEqual(d.picks)
  }, SOON)
}
/** Shed's card asks first (so it is the older one and stays); Bed's report asks `d` on a card Walnut opens, merged into Shed's as one decision. */
async function mergedAcross(d: Decision): Promise<{ garden: Node; shed: Node; bed: Node; above: string }> {
  const garden = await node('Garden'), shed = await node('Shed', garden.id), bed = await node('Bed', shed.id)
  const above = await cardAsks(shed, 'The fruit cage', CAGE)
  went(await reportAsks(bed, d))
  const below = (await reportCard(bed, d)).id
  went(await call('PATCH', `/api/v1/tasks/${shed.id}/threads/${below}`, { merge_into: above, decision: 'same', left_open: 'none' }, shed.sid))
  const k = (await stored(shed, above))!
  expect({ state: k.state, ask: k.ask, options: k.options?.map((o) => o.label) }).toEqual({ state: 'needs', ask: CAGE.ask, options: CAGE.picks })
  await behind(bed, shed, above)
  return { garden, shed, bed, above }
}

describe.each([['files', false], ['the database', true]] as const)('on %s', (_store, onDb) => {
  beforeAll(async () => { _resetThreadsBackendForTesting(onDb); await readThreads('none'); expect(threadsDbOnNow()).toBe(onDb) })

  it.each([['the same choices', CAGE], ['other choices', NETS]] as const)('the task below asked with %s: it waits behind the lead\'s card, and his pick there answers it once, as his words', async (_how, asked) => {
    const { shed, bed, above } = await mergedAcross(asked)
    await picks(shed, above, CAGE.picks[0]!)
    const notes = await vi.waitFor(async () => { const all = await notesOn(bed, above); expect(all).toHaveLength(1); return all }, SOON)
    expect(notes[0]).toContain(CAGE.picks[0]!)
    await nextReportAsksNothing(bed)
    await needsHimNoMore(bed)
    expect(await notesOn(bed, above)).toHaveLength(1)
  })

  it('he answers the lead\'s card in his own words: the task below is told them as they are, and asks no more', async () => {
    const { shed, bed, above } = await mergedAcross(NETS)
    await picks(shed, above, WORDS)
    const notes = await vi.waitFor(async () => { const all = await notesOn(bed, above); expect(all).toHaveLength(1); return all }, SOON)
    expect(notes[0]).toContain(WORDS)
    await nextReportAsksNothing(bed)
  })

  it('the merge is taken back: the task below asks its own question again at once, and his pick on the lead\'s card leaves it alone', async () => {
    const { shed, bed, above } = await mergedAcross(NETS)
    const change = (await cardsOf(shed)).flatMap((t) => ((t as OrgThread & { undoable?: Array<{ kind: string; at: string; thread?: string }> }).undoable ?? []).filter((u) => u.kind === 'merge').map((u) => ({ t, u })))[0]
    expect(change, 'the merge can be taken back').toBeDefined()
    went(await call('POST', `/api/v1/tasks/${shed.id}/threads/${change!.t.id}/undo`, change!.u))
    await asksOnItsOwn(bed, NETS)
    // The merge is undone, so the two questions are apart: a pick on the lead's card answers only that card.
    await picks(shed, above, CAGE.picks[0]!)
    await vi.waitFor(async () => expect(await asking(shed)).not.toContain(above), SOON)
    await asksOnItsOwn(bed, NETS)
    expect(await notesOn(bed, above)).toEqual([])
  })

  it('the lead\'s card moves to the task above: the task below\'s question is before him once', async () => {
    const { garden, shed, bed, above } = await mergedAcross(NETS)
    went(await call('POST', `/api/v1/tasks/${shed.id}/threads/${above}/move`, { to: garden.id, why: 'The garden decides where the cage goes.' }, shed.sid))
    await askedOnce(bed)
  })

  it('the task\'s own question: it shows once, as that question, and his pick there answers it', async () => {
    const bed = await node('Bed')
    const card = await cardAsks(bed, 'The fruit cage', CAGE)
    went(await reportAsks(bed, NETS))
    const placed = (await reportCard(bed, NETS)).id
    went(await call('PATCH', `/api/v1/tasks/${bed.id}/threads/${placed}`, { merge_into: card, decision: 'same', left_open: 'none' }, bed.sid))
    await heldOnce(bed, card, NETS)
    // As on the report's own card, his answer there is the task's to read: its next report asks nothing of it, and it is over.
    await picks(bed, card, NETS.picks[0]!)
    await nextReportAsksNothing(bed)
  })

  it('the task\'s own question, answered on the kept card in his own words: it asks no more', async () => {
    const bed = await node('Bed')
    const card = await cardAsks(bed, 'The fruit cage', CAGE)
    went(await reportAsks(bed, NETS))
    const placed = (await reportCard(bed, NETS)).id
    went(await call('PATCH', `/api/v1/tasks/${bed.id}/threads/${placed}`, { merge_into: card, decision: 'same', left_open: 'none' }, bed.sid))
    await heldOnce(bed, card, NETS)
    // His words, no pick: as on the report's own card, the question gives way once the task reads them (its next report asks
    // nothing of it), and is not kept as asking (open-ask-kept.ts, his reply on the card that holds it).
    await picks(bed, card, WORDS)
    await nextReportAsksNothing(bed)
  })
})
