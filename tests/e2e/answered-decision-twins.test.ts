/**
 * He answers a decision at one place: every other place of that task, and of the tasks above and below it, that waits on
 * him for the same decision stops waiting, and says why (src/core/sessions/decision-twins.ts, and
 * src/core/org/undecided-write.ts endDecided, the one place that ends a card's question). The same only by one decision id both
 * hold for certain, or by the pointer an agent named: equal words are two decisions. What a NEW ask of such a decision
 * meets is answered-decision-asked-again.test.ts, whose recipe this follows.
 *
 *   Shed (parent, Threads on, a session)  ->  Gate (its subtask, Threads on, a session)
 *
 * What's real: server, task store, threads store, routes, the socket, the switches, the message queue. Mocked: constants
 * and the Claude CLI (no turn runs). Invented garden data.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { WebSocket } from 'ws'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-answered-twins-e2e'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { getTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { sessionRunner } from '../../src/providers/claude-code-session.js'
import { createSessionRecord, updateSessionRecord } from '../../src/core/session-tracker.js'
import { bus, EventNames } from '../../src/core/event-bus.js'
import { recordTold } from '../helpers/session-told.js'
import { decisionOf as decisionAt, shareDecision } from '../helpers/share-decision.js'
import { applyStatusAnswer } from '../../src/core/sessions/status-question.js'
import { askThreadsNow } from '../../src/core/org/keeps-threads.js'
import { eachMessageRead } from '../../src/core/org/reads-nothing.js'
import { mergeThread, readThreads, writeThreadsFor } from '../../src/core/org/threads-store.js'
import { answeredAsksOn, hisChoice } from '../../src/core/org/his-answers.js'
import { choicesOf } from '../../src/core/org/thread-ask-choices.js'
import { validReplies, type ThreadReply } from '../../src/core/org/thread-requests.js'
import { status5Of, unansweredOf, type Status5Thread } from '../../src/core/org/thread-status5.js'
import { repickOn, type RepickThread } from '../../src/core/org/thread-repick.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'
import { asksOnceOn } from '../../src/core/ask-repeat.js'
import { runCardAnswers } from '../../src/core/sessions/card-answered.js'
import { runStandingEnded } from '../../src/core/sessions/standing-asks.js'
import { syncUserStatuses } from '../../src/core/user-status-sync.js'
import { ridingLine } from '../../src/core/sessions/status-riding.js'
import { boxWire, pressWire } from '../../src/core/org/box-ref.js'
import { markThreadDecision } from '../../src/core/org/thread-report-ask.js'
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
const waits = async (w: Node, id: string): Promise<boolean> => asksHim(await cardOf(w, id))
/** The message of the stored card that asked `d`. */
const question = async (w: Node, id: string, d: Decision): Promise<ThreadReply> => {
  const t = await stored(w, id)
  const r = [t.opener, ...t.messages].flatMap((h) => validReplies((h as { replies?: unknown } | undefined)?.replies)).find((x) => x.kind === 'ask' && x.ask === d.ask)
  expect(r, 'the question stands on the card').toBeDefined()
  return r!
}
async function plainCard(w: Node, title: string): Promise<string> {
  const r = await call('POST', `/api/v1/tasks/${w.id}/threads/open`, { title, text: `${title} came up this morning.`, reply: 'Looking at it.', from: 'task', state: 'answered' }, w.sid)
  expect(r.status, r.text).toBe(201)
  return (JSON.parse(r.text) as { thread: { id: string } }).thread.id
}
const cardAsks = (w: Node, id: string, d: Decision): Promise<Answer> =>
  call('PATCH', `/api/v1/tasks/${w.id}/threads/${id}`, { state: 'needs', ask: d.ask, reply: REPLY, options: d.picks.map((label) => ({ label })), ...KIND }, w.sid)
/** A card of `w` that asks `d` and waits on him. */
async function asking(w: Node, title: string, d: Decision): Promise<string> {
  const id = await plainCard(w, title)
  went(await cardAsks(w, id, d))
  expect(await waits(w, id), `${title} asks him`).toBe(true)
  return id
}
const decisionOf = (w: Node, id: string): Promise<string> => decisionAt([w.id, id])
/** Those places ask him ONE decision: each card after the first holds the first one's decision id, and still waits on him. */
async function oneDecision(first: readonly [Node, string], ...others: ReadonlyArray<readonly [Node, string]>): Promise<void> {
  await shareDecision([first[0].id, first[1]], ...others.map(([w, id]) => [w.id, id] as const))
  for (const [w, id] of others) expect(await waits(w, id), `${id} still asks him`).toBe(true)
}
const reportAsks = (w: Node, d: Decision, more: object = {}): Promise<Answer> =>
  call('PUT', `/api/v1/tasks/${w.id}/report`, { state: 'needs', ask: d.ask, ask_more: REPLY, ask_kind: 'single', ask_options: d.picks, ...KIND, ...more }, w.sid)
const reportCard = (w: Node, d: Decision): Promise<OrgThread> => vi.waitFor(async () => {
  const t = (await cardsOf(w)).find((x) => x.state === 'needs')
  expect(t, 'the card of the report\'s question').toBeDefined()
  expect(t!.options?.map((o) => o.label)).toEqual(d.picks)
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
/** His words on the decision of that card: a click on an option (`pick` names it, his own line may stand under it), or what he typed there. */
async function says(w: Node, id: string, words: string, pick?: string): Promise<void> {
  const shown = asAsked(await cardOf(w, id) as never)
  expect(shown.state, 'the card asks him').toBe('needs')
  await send(w, words, { threadId: id, ...boxWire(keptQuestionOf(shown)?.box), ...(pick ? pressWire({ ask: shown.askId!, pick }) : {}) })
  await vi.waitFor(async () => expect((await stored(w, id)).messages.at(-1)?.text).toBe(words), SOON)
}
/** He picks another option of the decision he just answered on that card, in the box the card offers it from. */
async function picksAgain(w: Node, id: string, words: string): Promise<void> {
  const change = repickOn(await stored(w, id) as unknown as RepickThread)
  expect(change, 'the card offers another pick').toBeDefined()
  await send(w, words, { threadId: id, ...boxWire(change!) })
  await vi.waitFor(async () => expect((await stored(w, id)).messages.at(-1)).toMatchObject({ text: words, repick: { was: expect.any(String) } }), SOON)
}
/** He takes his last words on that card back before the task read them. */
async function takesBack(w: Node, id: string): Promise<void> {
  const key = (await stored(w, id)).messages.at(-1)!.key!
  const gone = await call('DELETE', `/api/v1/sessions/${w.sid}/queue/${key}`)
  went(gone)
}
let told: ReturnType<typeof recordTold>
/** The notes Walnut sent the session of `w` that name the card `id`. */
const notesOn = async (w: Node, id: string): Promise<string[]> => told.told(w.sid, (m) => m.includes('<walnut-message') && noteOf(m).includes(id))
/** The note alone, without the reminders Walnut queues behind any message. */
const noteOf = (m: string): string => m.slice(0, m.indexOf('</walnut-message>') + '</walnut-message>'.length)
const ended = (w: Node, id: string): Promise<void> => vi.waitFor(async () => expect(await waits(w, id), 'the twin waits on him').toBe(false), SOON)
const statusOf = async (w: Node) => (await getTask(w.id)).user_status
/** His page no longer lists the task under Needs you. What it reads instead depends on the task (working, stopped, done), so the wait is for that one fact. */
const needsHimNoMore = (w: Node): Promise<void> => vi.waitFor(async () => expect((await statusOf(w))?.state === 'needs', 'the task still reads Needs you').toBe(false), SOON)
/** Time for a pass that must change nothing: a later answer of his went all the way to its own twin. */
async function passed(): Promise<void> {
  const d: Decision = { ask: `Which pot holds the marker ${n += 1}?`, picks: ['The left pot', 'The right pot'] }
  const above = await node('Marker'), below = await node('Marker below', above.id)
  const twin = await asking(above, 'Marker above', d), at = await asking(below, 'Marker below', d)
  await oneDecision([below, at], [above, twin])
  await says(below, at, d.picks[0]!)
  await ended(above, twin)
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
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

/** The twin reads as decided: its question and choices stand, with his pick and one sentence of why, and nothing on it is news to him. */
async function decidedThere(w: Node, id: string, d: Decision, pick: string, by: RegExp): Promise<void> {
  // A report's card stops waiting with its report, and says his pick with the write after that.
  const r = await vi.waitFor(async () => {
    const q = await question(w, id, d)
    expect(q.acted?.pick?.label).toBe(pick)
    return q
  }, SOON)
  expect(choicesOf(r).map((c) => c.label)).toEqual(d.picks)
  expect(choicesOf(r).find((c) => c.id === r.acted?.pick?.id)?.label ?? pick).toBe(pick)
  expect(r.voidWhy).toMatch(by)
  expect(r.voidWhy).toContain(pick)
  const t = await stored(w, id)
  const now = status5Of(t as unknown as Status5Thread, Date.now())
  // The decision is settled and not new to him; an older line of the agent's own stays as unread as it was.
  expect(r.id && now.messages[r.id]).toBe('acknowledged')
  expect(now.thread).not.toBe('decide')
  await needsHimNoMore(w)
}

describe('one task, two cards', () => {
  it('the other card is decided too, with his choice and why; its choices may stand in another order', async () => {
    const D: Decision = { ask: 'Which hook holds the watering can?', picks: ['The steel hook', 'The old nail', 'No hook'] }
    const turned: Decision = { ask: D.ask, picks: [D.picks[2]!, D.picks[0]!, D.picks[1]!] }
    const shed = await node('Shed')
    const first = await asking(shed, 'The can', D), other = await asking(shed, 'The wall', turned)
    await oneDecision([shed, first], [shed, other])
    await says(shed, first, D.picks[0]!)
    await ended(shed, other)
    await decidedThere(shed, other, turned, D.picks[0]!, /answered this on .*The can/)
    // Its own task reads his pick as his message: no note beside it.
    expect(await notesOn(shed, other)).toEqual([])
  })

  it('other words under the same id are decided; the same words under an id of their own keep waiting, and so does a card of another task with a choice more', async () => {
    const D: Decision = { ask: 'Which tray takes the tomato seeds?', picks: ['The black tray', 'The clay tray'] }
    const shed = await node('Shed'), bench = await node('Bench', shed.id)
    const first = await asking(shed, 'Tomatoes', D)
    const more = await asking(bench, 'Trays', { ask: D.ask, picks: [...D.picks, 'A paper tray'] })
    const equal = await asking(shed, 'Seeds', D)
    const words = await asking(shed, 'Seedlings', { ask: 'Which tray takes the tomato seeds this week?', picks: D.picks })
    await oneDecision([shed, first], [bench, more], [shed, words])
    await says(shed, first, D.picks[0]!)
    await ended(shed, words)
    await passed()
    expect([await waits(bench, more), await waits(shed, equal)]).toEqual([true, true])
  })
})

/**
 * The class (2026-12-27): equal words are no sign of one decision. Two matters are often asked in the very same words, so his
 * answer to one must never count for the other: wherever the other stands, it keeps asking, and its task is told nothing.
 */
describe('equal question and choices, no shared id and no pointer', () => {
  const alone = async (name: string): Promise<{ his: Node; other: Node }> => {
    if (name.includes('above')) { const other = await node('Shed'); return { other, his: await node('Hedge', other.id) } }
    const his = await node('Hedge')
    return { his, other: name.includes('below') ? await node('Shed', his.id) : his }
  }
  it.each(['another card of the task', 'a card of the task above', 'a card of the task below', 'the question of the report above', 'the question of the report below'])('%s keeps asking him', async (place) => {
    // A question of its own for each place, for what he answered in one case is no matter of the next.
    const GO: Decision = { ask: `Go ahead with it now, as said for ${place}?`, picks: ['Yes', 'No'] }
    const { his, other } = await alone(place), report = place.includes('report')
    let twin: string
    // What a task above shows is folded by words under a task below that asks the same (same-ask.ts foldSameAsk): its question is read as stored there.
    const folded = place === 'the question of the report above'
    if (report) { went(await reportAsks(other, GO)); twin = (await reportCard(other, GO)).id } else twin = await asking(other, 'Mend the shed', GO)
    const at = await asking(his, 'Cut the hedge', GO)
    expect(await decisionOf(his, at)).not.toBe(await decisionOf(other, twin))
    await says(his, at, 'Yes')
    await passed()
    await runCardAnswers()
    expect((await question(other, twin, GO)).acted, 'he never answered this one').toBeUndefined()
    const t = await stored(other, twin), { status_report: r, pick_follows } = await getTask(other.id)
    expect(JSON.stringify([t, r ?? null])).not.toContain('You answered this on')
    if (report) expect(r).toMatchObject({ state: 'needs', ask: GO.ask })
    expect([await notesOn(other, twin), other === his ? [] : await notesOn(other, at), pick_follows ?? []]).toEqual([[], [], []])
    if (folded) return
    expect(asAsked(await cardOf(other, twin) as never)).toMatchObject({ state: 'needs', ask: GO.ask, options: GO.picks.map((label) => ({ label })) })
    // His own answer there is that one's, and leaves the first as he answered it.
    await says(other, twin, 'No')
    await passed()
    expect((await question(his, at, GO)).acted?.pick?.label).toBe('Yes')
    expect(JSON.stringify(await stored(his, at))).not.toContain('You answered this on')
  })
})

describe('the task above and the task below', () => {
  it('he answers below: the card above is decided, says why, and its task is told once', async () => {
    const D: Decision = { ask: 'Which lock goes on the side gate?', picks: ['The brass lock', 'The chain'] }
    const shed = await node('Shed'), gate = await node('Gate', shed.id)
    const above = await asking(shed, 'The side gate', D), below = await asking(gate, 'A lock', D)
    await oneDecision([gate, below], [shed, above])
    await says(gate, below, D.picks[1]!)
    await ended(shed, above)
    await decidedThere(shed, above, D, D.picks[1]!, new RegExp(`answered this on .*A lock.*${gate.title}`))
    const notes = await vi.waitFor(async () => { const all = await notesOn(shed, above); expect(all).toHaveLength(1); return all }, SOON)
    expect(notes[0]).toContain(D.picks[1]!)
    expect(notes[0]).toContain(below)
    console.info(`NOTE ${Buffer.byteLength(noteOf(notes[0]!))} bytes: ${noteOf(notes[0]!)}`)
    await passed()
    expect(await notesOn(shed, above)).toHaveLength(1)
  })

  it('he answers the card of the report below: the card above is decided', async () => {
    const D: Decision = { ask: 'When is the compost turned?', picks: ['On Saturday', 'After the frost'] }
    const shed = await node('Shed'), heap = await node('Heap', shed.id)
    went(await reportAsks(heap, D))
    const below = (await reportCard(heap, D)).id
    const above = await asking(shed, 'The compost', D)
    await oneDecision([heap, below], [shed, above])
    await says(heap, below, D.picks[0]!)
    await ended(shed, above)
    await decidedThere(shed, above, D, D.picks[0]!, /answered this on/)
  })

  // 2026-12-27, QA: his press on the card of a report, the card above offering the same choices in another order.
  it('he presses a choice on the card of the report below, the card above lists the choices in another order: it is decided, and its task is told', async () => {
    const D: Decision = { ask: 'When does the new gate get its lock?', picks: ['On Monday', 'After the paint'] }
    const shed = await node('Shed'), lock = await node('Lock', shed.id)
    went(await reportAsks(lock, D))
    const below = (await reportCard(lock, D)).id
    const turned: Decision = { ask: D.ask, picks: [D.picks[1]!, D.picks[0]!] }
    const above = await asking(shed, 'The gate', turned)
    await oneDecision([lock, below], [shed, above])
    // The page's press on a task's own question: the choice in the frame of a card's answer, into the task's session, on that card.
    await send(lock, `Answer to "${D.ask}": ${D.picks[0]!}`, { threadId: below })
    await ended(shed, above)
    await decidedThere(shed, above, turned, D.picks[0]!, /answered this on/)
    await vi.waitFor(async () => expect(await notesOn(shed, above)).toHaveLength(1), SOON)
  })

  it('he answers above: the card below is decided, and so is one asked in a report, with the report itself', async () => {
    const D: Decision = { ask: 'Which seat goes under the pear tree?', picks: ['The stone seat', 'The swing'] }
    const shed = await node('Shed'), seat = await node('Seat', shed.id), tree = await node('Tree', shed.id)
    went(await reportAsks(tree, D))
    const asked = (await reportCard(tree, D)).id
    const below = await asking(seat, 'Seats', D)
    expect((await statusOf(tree))?.state).toBe('needs')
    const above = await asking(shed, 'The pear tree', D)
    await oneDecision([tree, asked], [seat, below], [shed, above])
    await says(shed, above, D.picks[0]!)
    await ended(seat, below)
    await ended(tree, asked)
    await decidedThere(seat, below, D, D.picks[0]!, /answered this on .*The pear tree/)
    await needsHimNoMore(tree)
    await decidedThere(tree, asked, D, D.picks[0]!, /answered this on .*The pear tree/)
    await vi.waitFor(async () => expect((await getTask(tree.id)).status_report?.ask).toBeUndefined(), SOON)
    await vi.waitFor(async () => expect((await getTask(tree.id)).status_report?.last_ask?.over?.why).toMatch(/answered this on .*The pear tree/), SOON)
    for (const [w, id] of [[seat, below], [tree, asked]] as const) await vi.waitFor(async () => expect(await notesOn(w, id)).toHaveLength(1), SOON)
  })

  it('a report\'s yes or no and a card\'s Yes and No end each other, either way round', async () => {
    const D: Decision = { ask: 'Is the well covered for the winter?', picks: ['Yes', 'No'] }, E: Decision = { ask: 'Is the pump drained this week?', picks: ['Yes', 'No'] }
    const yesNo = { ask_kind: 'yes_no', ask_options: undefined }
    const placed = (w: Node, d: Decision): Promise<string> => vi.waitFor(async () => { const t = (await readThreads(w.id)).threads.find((x) => x.reportAsk?.ask === d.ask); expect(t && (asksHim(await cardOf(w, t.id)))).toBe(true); return t!.id }, SOON)
    const shed = await node('Shed'), well = await node('Well', shed.id), house = await node('House'), pump = await node('Pump', house.id)
    went(await reportAsks(well, D, yesNo))
    const asked = await placed(well, D), above = await asking(shed, 'The well', D)
    await oneDecision([well, asked], [shed, above])
    await says(shed, above, 'Yes')
    await ended(well, asked)
    await decidedThere(well, asked, D, 'Yes', /answered this on .*The well/)
    await vi.waitFor(async () => expect((await getTask(well.id)).status_report?.ask).toBeUndefined(), SOON)
    went(await reportAsks(pump, E, yesNo))
    const below = await placed(pump, E), over = await asking(house, 'The pump', E)
    await oneDecision([pump, below], [house, over])
    await says(pump, below, 'No')
    await ended(house, over)
    await decidedThere(house, over, E, 'No', /answered this on/)
  })

  // 2026-12-27, QA: "wait, let me think about it first" typed on one card took the question off the other and told its task
  // "He chose: ...". Only a choice of his ends another place; what else he writes is for the card he wrote it on.
  it.each([
    ['wait, let me think about it first', 'What is planted along the fence?'],
    ['Neither, leave the grass', 'What is planted along the wall?'],
  ])('words of his own that pick no choice end nothing elsewhere: %s', async (words, ask) => {
    const D: Decision = { ask, picks: ['Hazel', 'Currants'] }
    const shed = await node('Shed'), fence = await node('Fence', shed.id)
    const above = await asking(shed, 'The fence', D), below = await asking(fence, 'Planting', D)
    const beside = await asking(fence, 'The fence line', D)
    await oneDecision([fence, below], [shed, above])
    await says(fence, below, words)
    await passed()
    expect(await waits(shed, above)).toBe(true)
    expect(await waits(fence, beside)).toBe(true)
    expect((await question(shed, above, D)).acted).toBeUndefined()
    expect(await notesOn(shed, above)).toEqual([])
  })

  it.each([
    ['below', 'What is planted along the hedge?'],
    ['above', 'What is planted along the ditch?'],
  ] as const)('words of his own in the chat end the other places once the agent says they answer the decision, and their task is told what he wrote: written %s', async (place, ask) => {
    const D: Decision = { ask, picks: ['Hazel', 'Currants'] }
    const words = 'Neither one, leave the grass as it is'
    const shed = await node('Shed'), hedge = await node('Hedge', shed.id)
    const above = await asking(shed, 'The hedge', D), below = await asking(hedge, 'Planting', D)
    // He writes in the chat of `said`, whose agent says so on its card `on`; `twin` is the card of the other task, `tw`.
    const [said, on, tw, twin] = place === 'below' ? [hedge, below, shed, above] : [shed, above, hedge, below]
    const beside = await asking(said, 'The hedge line', D)
    await oneDecision([said, on], [tw, twin], [said, beside])
    await send(said, words)
    await vi.waitFor(async () => expect((await readThreads(said.id)).threads.some((t) => t.messages.some((m) => m.text === words)), 'his chat words are kept').toBe(true), SOON)
    await passed()
    // Nobody said yet that these words answer it: every place asks on.
    expect([await waits(said, on), await waits(tw, twin), await waits(said, beside)]).toEqual([true, true, true])
    went(await call('PATCH', `/api/v1/tasks/${said.id}/threads/${on}`, { user_words: words, reply: 'The grass stays as it is.' }, said.sid))
    expect(await waits(said, on)).toBe(false)
    await ended(tw, twin)
    await ended(said, beside)
    const r = await question(tw, twin, D)
    expect(r.acted).toMatchObject({ how: 'reply', there: { thread: on, task: said.id } })
    expect(r.acted?.pick).toBeUndefined()
    expect(r.voidWhy).toMatch(/^You answered this on "(Planting|The hedge)" of "(Hedge|Shed) \d+": Neither one, leave the grass as it is\.$/)
    const notes = await vi.waitFor(async () => { const got = await notesOn(tw, twin); expect(got).toHaveLength(1); return got }, SOON)
    expect(noteOf(notes[0]!)).toContain(`He wrote: "${words}"`)
    expect(noteOf(notes[0]!)).not.toContain('He chose')
    await needsHimNoMore(tw)
    // The same word of the agent again changes nothing: one note, and nothing asks him.
    went(await call('PATCH', `/api/v1/tasks/${said.id}/threads/${on}`, { user_words: words }, said.sid))
    await passed()
    expect(await notesOn(tw, twin)).toHaveLength(1)
    expect([await waits(said, on), await waits(tw, twin), await waits(said, beside)]).toEqual([false, false, false])
    // His words are his answer now: the task that said so is told it when it asks the decision again, as after a pick.
    const again = await reportAsks(said, D, { ask_id: await decisionOf(said, on) })
    expect(again.status, again.text.slice(0, 300)).toBe(409)
    expect(JSON.parse(again.text).error.message).toContain(`he wrote "${words}"`)
  })

  it('one sentence under two decisions of a card: the agent\'s word for one of them ends that one elsewhere, and the other keeps asking', async () => {
    const A: Decision = { ask: 'What is planted along the orchard wall?', picks: ['Hazel', 'Currants'] }
    const B: Decision = { ask: 'Which gravel goes on the orchard path?', picks: ['Grey', 'White'] }
    const words = 'No new plants and no gravel this year'
    const shed = await node('Shed'), orchard = await node('Orchard', shed.id)
    const aboveA = await asking(shed, 'The wall', A), aboveB = await asking(shed, 'The path', B)
    const card = await asking(orchard, 'Orchard', A), path = await asking(orchard, 'Orchard path', B)
    await oneDecision([orchard, card], [shed, aboveA])
    await oneDecision([orchard, path], [shed, aboveB])
    await mergeThread(orchard.id, path, card, 'human', { sameDecision: true } as never)
    const b = await question(orchard, card, B)
    // He writes it on the card: that puts a decision behind him there, and nobody has said what it answers.
    await says(orchard, card, words)
    await passed()
    expect([await waits(shed, aboveA), await waits(shed, aboveB)]).toEqual([true, true])
    went(await call('PATCH', `/api/v1/tasks/${orchard.id}/threads/${card}`, { user_words: words, reply: 'No gravel then.', decision: b.askId }, orchard.sid))
    await ended(shed, aboveB)
    await passed()
    expect(await waits(shed, aboveA), 'nobody said his words answer the other decision').toBe(true)
    expect(await notesOn(shed, aboveA)).toEqual([])
  })

  // A follow was kept per card: the answer to a card's second decision took the place of the first one's, whose change was never told.
  it.each([
    ['words of his own', 'Neither grey nor white, bark chips'],
    ['a choice', 'White'],
  ])('two decisions of one card, each answered: a change of the first is told though the second was answered since, in %s', async (how, second) => {
    const A: Decision = { ask: `What is planted along the nursery wall (${how})?`, picks: ['Hazel', 'Currants'] }
    const B: Decision = { ask: `Which gravel goes on the nursery path (${how})?`, picks: ['Grey', 'White'] }
    const shed = await node('Shed'), nursery = await node('Nursery', shed.id)
    const aboveA = await asking(shed, 'The wall', A), aboveB = await asking(shed, 'The path', B)
    const card = await asking(nursery, 'Nursery', A), path = await asking(nursery, 'Nursery path', B)
    await oneDecision([nursery, card], [shed, aboveA])
    await oneDecision([nursery, path], [shed, aboveB])
    await mergeThread(nursery.id, path, card, 'human', { sameDecision: true } as never)
    const a = await question(nursery, card, A), b = await question(nursery, card, B)
    const marks = async (words: string, decision?: string): Promise<void> => {
      await send(nursery, words)
      await vi.waitFor(async () => expect((await readThreads(nursery.id)).threads.some((t) => t.messages.some((m) => m.text === words)), 'his chat words are kept').toBe(true), SOON)
      went(await call('PATCH', `/api/v1/tasks/${nursery.id}/threads/${card}`, { user_words: words, reply: 'I go by that.', decision }, nursery.sid))
    }
    await marks('Hazel', a.askId)
    await ended(shed, aboveA)
    await marks(second, b.askId)
    await ended(shed, aboveB)
    await vi.waitFor(async () => expect(await notesOn(shed, card)).toHaveLength(2), SOON)
    await vi.waitFor(async () => expect((await getTask(shed.id)).pick_follows?.filter((f) => f.threadId === card && !f.owed).map((f) => f.decision).sort()).toEqual([a.askId, b.askId].sort()), SOON)
    await marks('Currants', a.askId)
    await vi.waitFor(async () => expect((await notesOn(shed, card)).filter((m) => noteOf(m).includes('it is now "Currants"'))).toHaveLength(1), SOON)
    await passed()
    expect(await notesOn(shed, card)).toHaveLength(3)
  })

  it.each([
    ['words, then a choice', 'Neither one, leave the grass as it is', 'Hazel', 'it is now "Hazel"'],
    ['words, then other words', 'Neither one, leave the grass as it is', 'On second thought, plant yew there', 'now he wrote: "On second thought, plant yew there"'],
    ['a choice, then words', 'Hazel', 'Neither one, leave the grass as it is', 'now he wrote: "Neither one, leave the grass as it is"'],
  ])('he changes his answer in the chat and the agent says so (%s): the task that was told is told the one that stands now', async (how, first, second, told) => {
    const D: Decision = { ask: `What is planted along the lane (${how})?`, picks: ['Hazel', 'Currants'] }
    const shed = await node('Shed'), lane = await node('Lane', shed.id)
    const above = await asking(shed, 'The lane', D), below = await asking(lane, 'Planting', D)
    await oneDecision([lane, below], [shed, above])
    const says = async (words: string): Promise<void> => {
      await send(lane, words)
      await vi.waitFor(async () => expect((await readThreads(lane.id)).threads.some((t) => t.messages.some((m) => m.text === words)), 'his chat words are kept').toBe(true), SOON)
      went(await call('PATCH', `/api/v1/tasks/${lane.id}/threads/${below}`, { user_words: words, reply: 'I go by that.' }, lane.sid))
    }
    await says(first)
    await ended(shed, above)
    await vi.waitFor(async () => expect(await notesOn(shed, above)).toHaveLength(1), SOON)
    await says(second)
    // Told of the change once, by the one rule for an answer a task was told of.
    await vi.waitFor(async () => expect((await notesOn(shed, below)).filter((m) => noteOf(m).includes(told))).toHaveLength(1), SOON)
    expect(await notesOn(shed, above)).toHaveLength(1)
    // The note is kept before the card is written (decision-twins.ts endTwins), so it may go out a moment earlier.
    await vi.waitFor(async () => expect((await question(shed, above, D)).voidWhy).toContain(second), SOON)
    expect(await waits(shed, above)).toBe(false)
  })

  it('a card with words of his that nobody answered keeps waiting', async () => {
    const D: Decision = { ask: 'Which side of the pond gets the reeds?', picks: ['The north side', 'The south side'] }
    const shed = await node('Shed'), pond = await node('Pond', shed.id)
    const above = await plainCard(shed, 'The pond')
    const say = async (words: string, box: object = {}): Promise<string> => {
      await send(shed, words, { threadId: above, ...box })
      return vi.waitFor(async () => { const m = (await stored(shed, above)).messages.at(-1)!; expect(m.text).toBe(words); return m.id }, SOON)
    }
    const first = await say('Is the old liner out?')
    went(await call('PATCH', `/api/v1/tasks/${shed.id}/threads/${above}`, { state: 'answered', reply: 'Yes, since this morning.' }, shed.sid))
    went(await cardAsks(shed, above, D))
    // Typed under that older answer, it answers nothing of what the card asks now, and waits for an answer of its own.
    const liner = await say('Where did it leak?', { threadRe: first })
    expect(unansweredOf((await stored(shed, above)) as unknown as Status5Thread)).toContain(liner)
    expect(await waits(shed, above)).toBe(true)
    const below = await asking(pond, 'Reeds', D)
    await oneDecision([pond, below], [shed, above])
    await says(pond, below, D.picks[0]!)
    await passed()
    expect(await waits(shed, above)).toBe(true)
  })

  it('his question back ends nothing', async () => {
    const D: Decision = { ask: 'Which saw is lent to the neighbours?', picks: ['The bow saw', 'The hand saw'] }
    const shed = await node('Shed'), saw = await node('Saw', shed.id)
    const above = await asking(shed, 'The saws', D), below = await asking(saw, 'Lending', D)
    await oneDecision([saw, below], [shed, above])
    await says(saw, below, 'Which one is sharper?')
    await passed()
    expect(await waits(shed, above)).toBe(true)
  })

  it('a decision asked again after his answer is a new one: the old answer does not end it', async () => {
    const D: Decision = { ask: 'Which wall gets the thermometer?', picks: ['The east wall', 'The door'] }
    const shed = await node('Shed'), wall = await node('Wall', shed.id)
    const below = await asking(wall, 'Thermometer', D)
    await says(wall, below, D.picks[0]!)
    const above = await plainCard(shed, 'Walls')
    went(await cardAsks(shed, above, D))
    await oneDecision([wall, below], [shed, above])
    await passed()
    expect(await waits(shed, above)).toBe(true)
  })

  it('a task beside it keeps its own question', async () => {
    const D: Decision = { ask: 'Who sweeps the leaves off the path?', picks: ['Ann', 'Nobody'] }
    const shed = await node('Shed'), path = await node('Path', shed.id), beside = await node('Leaves', shed.id)
    const other = await asking(beside, 'Leaves', D)
    const at = await asking(path, 'Sweeping', D)
    await oneDecision([path, at], [beside, other])
    await says(path, at, D.picks[0]!)
    await passed()
    expect(await waits(beside, other)).toBe(true)
  })

  it('a card that lists a task of another area keeps its words: the card above is decided by ids alone, and so is the note', async () => {
    const D: Decision = { ask: 'What is hidden under the rose bed?', picks: ['The old key', 'Nothing'] }
    const shed = await node('Shed'), rose = await node('Rosebed', shed.id)
    const walled = await node('Kitchen')
    await updateTaskRaw(walled.id, { router_area_id: 'area-kitchen' } as never, { source: 'test' })
    const above = await asking(shed, 'The roses', D), below = await asking(rose, 'Secret bed', D)
    await oneDecision([rose, below], [shed, above])
    await writeThreadsFor(rose.id, (cur) => ({ file: { ...cur, threads: cur.threads.map((t) => (t.id === below ? { ...t, tasks: [walled.id] } : t)) }, out: null }))
    await says(rose, below, D.picks[0]!)
    await ended(shed, above)
    const r = await question(shed, above, D)
    const note = await vi.waitFor(async () => { const [m] = await notesOn(shed, above); expect(m).toBeDefined(); return m! }, SOON)
    for (const told of [r.voidWhy!, JSON.stringify(r.acted), noteOf(note)]) for (const word of [D.picks[0]!, 'Secret bed', rose.title]) expect(told).not.toContain(word)
    expect(r.voidWhy).toContain(below)
    expect(note).toContain(`thread_get {"id":"${below}","task":"${rose.id}"}`)
    console.info(`NOTE BY IDS ${Buffer.byteLength(noteOf(note))} bytes: ${noteOf(note)}`)
  })

  it('a task kept local tells the card above like any other', async () => {
    const D: Decision = { ask: 'What grows under the rose bed?', picks: ['The old bulbs', 'Moss'] }
    const shed = await node('Shed'), rose = await node('Rosebed', shed.id)
    await updateTaskRaw(rose.id, { sync_hold: { target: 'local', state: 'private', by: 'user', at: '2026-12-20T00:00:00.000Z' } } as never, { source: 'test' })
    const above = await asking(shed, 'The roses', D), below = await asking(rose, 'Bulb bed', D)
    await oneDecision([rose, below], [shed, above])
    await says(rose, below, D.picks[0]!)
    await ended(shed, above)
    const note = await vi.waitFor(async () => { const [m] = await notesOn(shed, above); expect(m).toBeDefined(); return m! }, SOON)
    for (const word of [D.picks[0]!, 'Bulb bed']) expect(note).toContain(word)
  })
})

describe('a pick with a condition under it', () => {
  it('is told whole: in the note, on the card, and in the refusal of a task that asks the same decision', async () => {
    const D: Decision = { ask: 'Is the old fence taken down now?', picks: ['Yes', 'No'] }
    const shed = await node('Shed'), hedge = await node('Hedge', shed.id), post = await node('Post', shed.id)
    const above = await asking(shed, 'The fence', D), below = await asking(hedge, 'The hedge', D)
    await oneDecision([hedge, below], [shed, above])
    await says(hedge, below, 'Yes\n\nbut only after the hedge is cut', 'Yes')
    await ended(shed, above)
    const r = await question(shed, above, D)
    expect(r.acted?.pick?.label).toBe('Yes')
    expect(r.voidWhy).toBe(`You answered this on "The hedge" of "${hedge.title}": Yes but only after the hedge is cut.`)
    const note = await vi.waitFor(async () => { const [m] = await notesOn(shed, above); expect(m).toBeDefined(); return m! }, SOON)
    expect(note).toContain('He chose: "Yes but only after the hedge is cut". Act on it and do not ask him again.')
    // Whichever of the two cards is named, the one he wrote on or the one that ended by it (his-answers.ts hisChoice, the one reader).
    for (const [w, id] of [[shed, above], [hedge, below]] as const) expect(answeredAsksOn(await stored(w, id)).map(hisChoice).map((x) => x.replace(/\s+/g, ' '))).toEqual(['Yes but only after the hedge is cut'])
    const again = await reportAsks(post, D, { ask_id: await decisionOf(hedge, below) })
    expect(again.status, again.text).toBe(409)
    expect(again.text).toContain('he chose \\"Yes but only after the hedge is cut\\"')
  })
})

describe('a task that could not be told when he answered', () => {
  const stopTeam = async (w: Node, on: boolean): Promise<void> => { await updateTaskRaw(w.id, { team_stop: on ? { at: new Date().toISOString(), by: 'human', members: [{ id: w.id }] } : null } as never, { source: 'test' }) }
  it('is told once it can be: not while its team is stopped, and once after', async () => {
    const D: Decision = { ask: 'Which bed gets the garlic?', picks: ['The long bed', 'The herb bed'] }
    const shed = await node('Shed'), bed = await node('Bed', shed.id)
    const above = await asking(shed, 'Garlic', D), below = await asking(bed, 'Beds', D)
    await oneDecision([bed, below], [shed, above])
    await stopTeam(shed, true)
    await says(bed, below, D.picks[0]!)
    await ended(shed, above)
    await passed()
    await runCardAnswers()
    expect(await notesOn(shed, above)).toEqual([])
    // Kept on the task itself, so a restart in between loses nothing.
    expect((await getTask(shed.id)).pick_follows).toMatchObject([{ threadId: below, owed: { cards: [above] } }])
    await stopTeam(shed, false)
    await runCardAnswers()
    const [note] = await notesOn(shed, above)
    expect(note).toContain(`"${D.picks[0]}"`)
    expect(note).toContain(below)
    expect((await getTask(shed.id)).pick_follows?.filter((f) => f.owed)).toEqual([])
    await runCardAnswers()
    expect(await notesOn(shed, above)).toHaveLength(1)
  })
  it('with no session: told when it has one again; two decisions of one card, and the one he took back is not told', async () => {
    const D: Decision = { ask: 'Which pot gets the basil?', picks: ['The clay pot', 'The tin'] }, E: Decision = { ask: 'Which pot gets the mint?', picks: ['The tub', 'The bucket'] }
    const shed = await node('Shed'), pot = await node('Pot', shed.id)
    const basil = await asking(shed, 'Basil', D), mint = await asking(shed, 'Mint', E), below = await asking(pot, 'Pots', D)
    await oneDecision([pot, below], [shed, basil])
    await updateSessionRecord(shed.sid, { archived: true } as never)
    await says(pot, below, D.picks[1]!)
    await ended(shed, basil)
    went(await call('PATCH', `/api/v1/tasks/${pot.id}/threads/${below}`, { state: 'answered', reply: 'The tin it is.' }, pot.sid))
    went(await cardAsks(pot, below, E))
    await oneDecision([pot, below], [shed, mint])
    await says(pot, below, E.picks[0]!)
    await ended(shed, mint)
    await takesBack(pot, below)
    await vi.waitFor(async () => expect(await waits(shed, mint)).toBe(true), SOON)
    await runCardAnswers()
    expect((await notesOn(shed, basil)).length + (await notesOn(shed, mint)).length).toBe(0)
    await updateSessionRecord(shed.sid, { archived: false } as never)
    await runCardAnswers()
    expect((await notesOn(shed, basil)).map((m) => m.includes(D.picks[1]!))).toEqual([true])
    expect(await notesOn(shed, mint)).toEqual([])
    await runCardAnswers()
    expect(await notesOn(shed, basil)).toHaveLength(1)
  })
  it('is told his pick of now when he picked again meanwhile, and nothing while it is complete', async () => {
    const D: Decision = { ask: 'Which path is swept first?', picks: ['The gravel path', 'The brick path'] }
    const shed = await node('Shed'), path = await node('Path', shed.id)
    const above = await asking(shed, 'Paths', D), below = await asking(path, 'Sweeping', D)
    await oneDecision([path, below], [shed, above])
    await stopTeam(shed, true)
    await says(path, below, D.picks[0]!)
    await ended(shed, above)
    await picksAgain(path, below, D.picks[1]!)
    await updateTaskRaw(shed.id, { team_stop: null, phase: 'COMPLETE' } as never, { source: 'test' })
    await runCardAnswers()
    expect(await notesOn(shed, above)).toEqual([])
    went(await call('PATCH', `/api/tasks/${shed.id}`, { phase: 'IN_PROGRESS' }))
    await runCardAnswers()
    const notes = await notesOn(shed, below)
    expect(notes).toHaveLength(1)
    expect(notes[0]).toContain(`He chose: "${D.picks[1]}"`)
    expect(notes[0]).not.toContain(D.picks[0]!)
  })
})

describe('he picks again', () => {
  const pickOn = async (w: Node, id: string, d: Decision): Promise<string | undefined> => (await question(w, id, d)).acted?.pick?.label
  it('every place that ended by his answer says the pick of now, and the one before it once he takes the change back', async () => {
    const D: Decision = { ask: 'Which paint goes on the bench?', picks: ['Red', 'Blue'] }
    const shed = await node('Shed'), bench = await node('Bench', shed.id), leg = await node('Leg', bench.id)
    went(await reportAsks(leg, D))
    const asked = (await reportCard(leg, D)).id
    const above = await asking(shed, 'The bench', D), beside = await asking(bench, 'Paint', D), at = await asking(bench, 'Colours', D)
    await oneDecision([leg, asked], [shed, above], [bench, beside], [bench, at])
    const twins = [[shed, above], [bench, beside], [leg, asked]] as const
    const all = async (pick: string): Promise<void> => {
      for (const [w, id] of twins) await vi.waitFor(async () => {
        expect(await pickOn(w, id, D), w.title).toBe(pick)
        expect((await question(w, id, D)).voidWhy).toMatch(new RegExp(`: ${pick}\\.$`))
        expect(await waits(w, id)).toBe(false)
      }, SOON)
      await vi.waitFor(async () => expect((await getTask(leg.id)).status_report?.last_ask?.over?.why).toMatch(new RegExp(`: ${pick}\\.$`)), SOON)
    }
    await says(bench, at, 'Red')
    await all('Red')
    await vi.waitFor(async () => expect(await notesOn(shed, above)).toHaveLength(1), SOON)
    await picksAgain(bench, at, 'Blue')
    await all('Blue')
    // Told of the change once, by the one rule for a pick a task was told of.
    await vi.waitFor(async () => expect((await notesOn(shed, at)).filter((m) => m.includes('it is now "Blue"'))).toHaveLength(1), SOON)
    expect(await notesOn(shed, above)).toHaveLength(1)
    await takesBack(bench, at)
    await all('Red')
  })
})

describe('a pick he takes back', () => {
  it('puts every place it ended back before him, as each asked it', async () => {
    const D: Decision = { ask: 'Which barrow goes to the far field?', picks: ['The green barrow', 'The wooden one'] }
    const shed = await node('Shed'), barrow = await node('Barrow', shed.id), field = await node('Field', barrow.id)
    went(await reportAsks(field, D))
    const asked = (await reportCard(field, D)).id
    const above = await asking(shed, 'The far field', D), beside = await asking(barrow, 'Wheels', D)
    const at = await asking(barrow, 'Barrows', D)
    await oneDecision([field, asked], [shed, above], [barrow, beside], [barrow, at])
    await says(barrow, at, D.picks[0]!)
    for (const [w, id] of [[shed, above], [barrow, beside], [field, asked]] as const) await ended(w, id)
    await takesBack(barrow, at)
    for (const [w, id] of [[shed, above], [barrow, beside], [field, asked], [barrow, at]] as const) {
      await vi.waitFor(async () => expect(await waits(w, id), `${w.title} waits again`).toBe(true), SOON)
      const shown = asAsked(await cardOf(w, id) as never)
      expect(shown.options?.map((o) => o.label)).toEqual(D.picks)
      const r = await question(w, id, D)
      expect(r.acted).toBeUndefined()
      expect(r.voidWhy).toBeUndefined()
    }
  })
})

describe('a pick he takes back, on a question a report asked and its card holds', () => {
  // 2026-12-27, QA: the card waited again, but the report still remembered the question as answered there.
  it('the report no longer says it was answered, and the task\'s next report leaves the card waiting', async () => {
    const D: Decision = { ask: 'Which hose reaches the far trough?', picks: ['The short hose', 'The long hose'] }
    const shed = await node('Shed'), trough = await node('Trough', shed.id)
    went(await reportAsks(trough, D))
    const asked = (await reportCard(trough, D)).id
    const above = await asking(shed, 'The trough', D)
    await oneDecision([trough, asked], [shed, above])
    await says(shed, above, D.picks[0]!)
    await ended(trough, asked)
    await takesBack(shed, above)
    await vi.waitFor(async () => expect(await waits(trough, asked), 'the card of the report waits again').toBe(true), SOON)
    // The task goes on with other work: its question stays before him.
    went(await call('PUT', `/api/v1/tasks/${trough.id}/report`, { state: 'working', next: 'Roll out the hoses meanwhile' }, trough.sid))
    await passed()
    expect(await waits(trough, asked)).toBe(true)
    expect(asAsked(await cardOf(trough, asked) as never).options?.map((o) => o.label)).toEqual(D.picks)
    await vi.waitFor(async () => expect((await getTask(trough.id)).status_report?.last_ask?.over?.why ?? '').not.toMatch(/answered this on/), SOON)
  })
})

/** The card above waits on him for the decision first, then the task below asks it in its report and says so: it names that card (same_as), or that decision's id. */
describe('a report that says it asks what a card of the task above asks', () => {
  /** The task's word on its work, which asks nothing. */
  const WORKS = { state: 'working', next: 'Sweep the path meanwhile' }
  async function behind(w: Node, holder: Node, card: string): Promise<void> {
    await vi.waitFor(async () => expect((await getTask(w.id)).status_report?.decision_owner).toMatchObject({ taskId: holder.id, thread: card }), SOON)
    await vi.waitFor(async () => { const s = await statusOf(w); expect(s?.state).not.toBe('needs'); expect(s?.sameAsk?.id).toBe(holder.id) }, SOON)
    expect((await cardsOf(w)).filter((t) => !t.closed && asksHim(t))).toEqual([])
    expect(await waits(holder, card)).toBe(true)
  }
  it.each(['the card', 'the id'])('set by the task, that names %s: it waits behind that card, with no card of its own, and is told his answer', async (said) => {
    const D: Decision = { ask: `Which rake is mended first (${said})?`, picks: ['The iron rake', 'The leaf rake'] }
    const shed = await node('Shed'), rake = await node('Rake', shed.id)
    const above = await asking(shed, 'The rakes', D)
    went(await reportAsks(rake, D, said === 'the card' ? { same_as: above } : { ask_id: await decisionOf(shed, above) }))
    await behind(rake, shed, above)
    await says(shed, above, D.picks[0]!)
    await vi.waitFor(async () => expect(await notesOn(rake, above)).toHaveLength(1), SOON)
  })
  // The change of an answer in words came twice: as his new words on the card it points at, and as another answer standing there.
  it.each([
    ['a choice, then words', 'The oak barrow', 'Neither, borrow the neighbour\'s'],
    ['words, then other words', 'Neither, borrow the neighbour\'s', 'Mend both on Saturday'],
    ['words, then a choice', 'Neither, borrow the neighbour\'s', 'The oak barrow'],
    ['a choice, then another', 'The oak barrow', 'The tin barrow'],
  ])('he changes his answer in the chat above and the agent says so (%s): the task waiting behind that card is told the change once', async (how, first, second) => {
    const D: Decision = { ask: `Which barrow is mended first (${how})?`, picks: ['The oak barrow', 'The tin barrow'] }
    const shed = await node('Shed'), rake = await node('Rake', shed.id)
    const above = await asking(shed, 'The barrows', D)
    went(await reportAsks(rake, D, { same_as: above }))
    await behind(rake, shed, above)
    const marks = async (words: string): Promise<void> => {
      await send(shed, words)
      await vi.waitFor(async () => expect((await readThreads(shed.id)).threads.some((t) => t.messages.some((m) => m.text === words)), 'his chat words are kept').toBe(true), SOON)
      went(await call('PATCH', `/api/v1/tasks/${shed.id}/threads/${above}`, { user_words: words, reply: 'I go by that.' }, shed.sid))
    }
    const settled = async (): Promise<void> => { await passed(); await runCardAnswers(); await runCardAnswers(); await passed() }
    await marks(first)
    await vi.waitFor(async () => expect(await notesOn(rake, above)).toHaveLength(1), SOON)
    await settled()
    expect(await notesOn(rake, above)).toHaveLength(1)
    await marks(second)
    await vi.waitFor(async () => expect(await notesOn(rake, above)).toHaveLength(2), SOON)
    await settled()
    expect(await notesOn(rake, above)).toHaveLength(2)
  })
  it('said at a turn\'s end: the same', async () => {
    const D: Decision = { ask: 'Which ladder goes to the orchard?', picks: ['The long ladder', 'The short ladder'] }
    const shed = await node('Shed'), orchard = await node('Orchard', shed.id)
    const above = await asking(shed, 'The orchard', D)
    const now = new Date().toISOString()
    await applyStatusAnswer(orchard.id, orchard.sid, { state: 'needs', same_as: above, ask: D.ask, ask_kind: 'single', ask_options: D.picks.map((label) => ({ label })), at: now, turn_ended_at: now } as never, Date.now())
    await behind(orchard, shed, above)
  })
  it('said at a turn\'s end by that decision\'s id, in other words: the same, and equal words with no id are asked beside it', async () => {
    const D: Decision = { ask: 'Which hose waters the lower beds?', picks: ['The green hose', 'The long hose'] }
    const shed = await node('Shed'), beds = await node('Beds', shed.id), pots = await node('Pots', shed.id)
    const above = await asking(shed, 'The hoses', D)
    const atTheEnd = async (w: Node, ask: string, more: object = {}): Promise<unknown> => {
      const now = new Date().toISOString()
      return applyStatusAnswer(w.id, w.sid, { state: 'needs', ask, ask_kind: 'single', ask_options: D.picks.map((label) => ({ label })), at: now, turn_ended_at: now, ...more } as never, Date.now())
    }
    await atTheEnd(beds, 'The green or the long hose for the beds below?', { ask_id: await decisionOf(shed, above) })
    await behind(beds, shed, above)
    await atTheEnd(pots, D.ask)
    await reportCard(pots, D)
    expect((await getTask(pots.id)).status_report?.decision_owner).toBeUndefined()
    await says(shed, above, D.picks[0]!)
    await vi.waitFor(async () => expect(await notesOn(beds, above)).toHaveLength(1), SOON)
  })
  it('a yes or no whose report names the decision of a card with the choices Yes and No waits behind that card', async () => {
    const D: Decision = { ask: 'Is the greenhouse aired today?', picks: ['Yes', 'No'] }
    const shed = await node('Shed'), glass = await node('Glass', shed.id)
    const above = await asking(shed, 'The greenhouse', D)
    went(await reportAsks(glass, D, { ask_id: await decisionOf(shed, above), ask_kind: 'yes_no', ask_options: undefined }))
    await behind(glass, shed, above)
  })
  it('one that offers a choice that card does not is asked beside it, though it names the decision', async () => {
    const D: Decision = { ask: 'Which seed goes in the cold frame?', picks: ['Leek', 'Chard'] }, more: Decision = { ask: 'What do I sow under the glass, now that spinach came too?', picks: [...D.picks, 'Spinach'] }
    const shed = await node('Shed'), frame = await node('Frame', shed.id)
    const above = await asking(shed, 'The cold frame', D)
    went(await reportAsks(frame, more, { ask_id: await decisionOf(shed, above) }))
    await reportCard(frame, more)
    expect((await getTask(frame.id)).status_report?.decision_owner).toBeUndefined()
    expect(await waits(shed, above)).toBe(true)
  })
  it('its own card went to the task above with its question, and it says that decision again at a turn\'s end by its id: it waits behind that card', async () => {
    const D: Decision = { ask: 'Which net covers the redcurrants?', picks: ['The green net', 'The fine net'] }
    const shed = await node('Shed'), bush = await node('Bush', shed.id)
    const saysAtTheEnd = async (ask: string, more: object = {}): Promise<unknown> => {
      const now = new Date().toISOString()
      return applyStatusAnswer(bush.id, bush.sid, { state: 'needs', ask, ask_kind: 'single', ask_options: D.picks.map((label) => ({ label })), at: now, turn_ended_at: now, ...more } as never, Date.now())
    }
    await saysAtTheEnd(D.ask)
    const decision = (await getTask(bush.id)).status_report!.ask_id!
    const card = await asking(bush, 'The redcurrants', D)
    await vi.waitFor(async () => expect((await stored(bush, card)).askId, 'the card took the question of the report').toBe(decision), SOON)
    went(await call('POST', `/api/v1/tasks/${bush.id}/threads/${card}/move`, { to: shed.id, why: 'The nets are bought for the whole garden.' }))
    expect(await decisionOf(shed, card)).toBe(decision)
    await saysAtTheEnd('The green or the fine net for the redcurrants?', { ask_id: decision })
    await behind(bush, shed, card)
  })
  it('a card of the task above he cannot see holds no question of the task below, though its report names that decision', async () => {
    const D: Decision = { ask: 'Which sack holds the lime?', picks: ['The paper sack', 'The plastic sack'] }
    const shed = await node('Shed'), lime = await node('Lime', shed.id)
    const decision = await decisionOf(shed, await asking(shed, 'The lime', D))
    await updateTaskRaw(shed.id, { threads_on: false } as never, { source: 'test' })
    went(await reportAsks(lime, D, { ask_id: decision }))
    await reportCard(lime, D)
    expect((await getTask(lime.id)).status_report?.decision_owner).toBeUndefined()
  })
  // 2026-12-27: the report door counted that hidden card as a place that asks him, and turned the task's question away
  // toward a card he never sees: the question was lost.
  it('nor does it turn the task\'s question away when the task sets it itself: the report is stored and its card asks him', async () => {
    const D: Decision = { ask: 'Which crate holds the seed potatoes?', picks: ['The low crate', 'The tall crate'] }
    const shed = await node('Shed'), crate = await node('Crate', shed.id)
    await asking(shed, 'The potatoes', D)
    await updateTaskRaw(shed.id, { threads_on: false } as never, { source: 'test' })
    went(await reportAsks(crate, D))
    expect(await waits(crate, (await reportCard(crate, D)).id)).toBe(true)
    expect((await getTask(crate.id)).status_report?.decision_owner).toBeUndefined()
  })
  // 2026-12-27, QA: the task waited behind the card above, then that card went out of his sight. The task read Needs you, and
  // its question had no card anywhere.
  /** As he does it, through the route: a raw write tells the status sync nothing, and only another change's pass would read it. */
  const outOfSight = async (w: Node, off = true): Promise<void> => went(await call('PATCH', `/api/v1/tasks/${w.id}`, { threads_on: !off }))
  /** A turn of `w` runs, and its status is read: the record's write tells the status sync nothing. `sdk`: the server's repair resets one with no process of its own. */
  const inTurn = async (w: Node): Promise<void> => { await updateSessionRecord(w.sid, { process_status: 'running', provider: 'sdk' } as never); await syncUserStatuses(new Set([w.id])) }
  /** How a task asks `d` in its report and says that the card `above` asks him the same. */
  type Asks = (w: Node, d: Decision, above: string) => Promise<void>
  const asksAs: Asks = async (w, d, above) => went(await reportAsks(w, d, { same_as: above }))
  /** `w` asks `d` in its report and waits behind the card of `holder` it names, which then goes out of his sight: the card of its own it gets. */
  async function ownCardBack(w: Node, holder: Node, above: string, d: Decision, asks = asksAs): Promise<string> {
    await asks(w, d, above)
    await behind(w, holder, above)
    await outOfSight(holder)
    await vi.waitFor(async () => expect((await statusOf(w))?.state).toBe('needs'), SOON)
    return (await reportCard(w, d)).id
  }
  it('the card it waits behind goes out of his sight: the task reads Needs you, and its question has a card of its own, also after the timed pass', async () => {
    const D: Decision = { ask: 'Which gate is oiled before the frost?', picks: ['The yard gate', 'The field gate'] }
    const shed = await node('Shed'), gate = await node('Gate', shed.id)
    const above = await asking(shed, 'The gates', D), card = await ownCardBack(gate, shed, above, D)
    await runStandingEnded()
    expect(await waits(gate, card)).toBe(true)
    expect((await cardsOf(gate)).filter(asksHim)).toHaveLength(1)
    // He answers it there, as on any card: the one above does not ask it again once he sees it.
    await says(gate, card, D.picks[1]!)
    await ended(gate, card)
    await outOfSight(shed, false)
    await ended(shed, above)
    await decidedThere(shed, above, D, D.picks[1]!, /^You answered this on/)
  })
  // Which question of the task above it means, Walnut found by the card that lists it then: his answer below may be to another one.
  it('a report that named only the task above, whose card that lists it then goes out of his sight: he answers on the card of its own, and the one above keeps asking', async () => {
    const D: Decision = { ask: 'Which hinge is replaced before the snow?', picks: ['The top hinge', 'The low hinge'] }
    const shed = await node('Shed'), hinge = await node('Hinge', shed.id)
    const above = await asking(shed, 'The hinges', D)
    went(await call('PATCH', `/api/v1/tasks/${shed.id}/threads/${above}`, { tasks: [hinge.id] }, shed.sid))
    const card = await ownCardBack(hinge, shed, above, D, async (w, d) => went(await reportAsks(w, d, { same_as: shed.id })))
    await says(hinge, card, D.picks[1]!)
    await ended(hinge, card)
    await outOfSight(shed, false)
    await passed()
    expect(await waits(shed, above)).toBe(true)
    expect(await notesOn(shed, card)).toEqual([])
  })
  // An answer counts even when the card it is on is hidden or closed: reading it only from a visible card would make the task ask the same decision again.
  it.each<[string, (shed: Node, above: string) => Promise<void>]>([
    ['goes out of his sight', (shed) => outOfSight(shed)],
    ['is closed', async (shed, above) => went(await call('PATCH', `/api/v1/tasks/${shed.id}/threads/${above}`, { close: 'dropped', close_why: 'He chose, and it is done.' }, shed.sid))],
  ])('he answers on the card above, then that card %s: the task is told once and never asks him that again', async (how, gone) => {
    const D: Decision = { ask: `Which spade is sharpened, one that ${how}?`, picks: ['The long spade', 'The border spade'] }
    const shed = await node('Shed'), spade = await node('Spade', shed.id)
    const above = await asking(shed, 'The spades', D)
    await asksAs(spade, D, above)
    await behind(spade, shed, above)
    await says(shed, above, D.picks[0]!)
    await vi.waitFor(async () => expect(await notesOn(spade, above)).toHaveLength(1), SOON)
    await gone(shed, above)
    const quiet = async (): Promise<void> => {
      await syncUserStatuses(new Set([spade.id]))
      await runStandingEnded()
      await passed()
      expect((await cardsOf(spade)).filter((t) => !t.closed && asksHim(t))).toEqual([])
      expect((await statusOf(spade))?.sameAsk).toMatchObject({ id: shed.id, answered: true })
    }
    await quiet()
    // Nor once its next report asks nothing.
    went(await call('PUT', `/api/v1/tasks/${spade.id}/report`, WORKS, spade.sid))
    await passed()
    expect((await cardsOf(spade)).filter((t) => !t.closed && asksHim(t))).toEqual([])
    expect((await statusOf(spade))?.state).not.toBe('needs')
    // One that waits on a card is told once more when that card closes (card-answered.ts), never his answer again.
    const [, ...later] = await notesOn(spade, above)
    expect(later.filter((x) => !x.includes('the card you pointed at has ended'))).toEqual([])
    expect(later.length).toBeLessThanOrEqual(how === 'is closed' ? 1 : 0)
  })
  /** The report of `w` was set three hours ago, and its phase moved with it: what a turn of now moves is later, and its end is no longer that of the turn that wrote it (own-ask-write.ts OWN_WRITE_STANDS_MS). */
  const setAWhileAgo = async (w: Node): Promise<void> => {
    const at = new Date(Date.now() - 3 * 3_600_000).toISOString()
    await updateTaskRaw(w.id, (cur) => ({ status_report: { ...cur.status_report!, at, turn_ended_at: at, ...(cur.status_report!.own_write_at ? { own_write_at: at } : {}) }, phase_changed_at: at }) as never, { source: 'test' })
    await syncUserStatuses(new Set([w.id]))
  }
  /** A turn of `w` runs and ends the way a real one does, and its session says nothing new of its status. */
  async function turnWithNoReport(w: Node): Promise<void> {
    const said = (await getTask(w.id)).status_report
    await updateTaskRaw(w.id, { phase: 'IN_PROGRESS' } as never, { source: 'test' })
    await updateSessionRecord(w.sid, { process_status: 'running', provider: 'sdk' } as never)
    await syncUserStatuses(new Set([w.id]))
    expect((await statusOf(w))?.state).toBe('working')
    await updateSessionRecord(w.sid, { process_status: 'stopped' } as never)
    bus.emit(EventNames.SESSION_RESULT, { sessionId: w.sid, taskId: w.id, result: 'Read it.', isError: false }, ['*'], { source: 'session-runner' })
    await vi.waitFor(async () => expect((await getTask(w.id)).phase).toBe('NEED_ACTION'), SOON)
    await syncUserStatuses(new Set([w.id]))
    const { status_report: r, phase_changed_at: moved } = await getTask(w.id)
    expect([r?.at, r?.ask_id, r?.ask], 'no new report').toEqual([said?.at, said?.ask_id, said?.ask])
    expect(Date.parse(moved!)).toBeGreaterThan(Date.parse(r!.at))
  }
  // 2026-12-27, a walk: told his answer, the task had a turn that wrote no report, and read Needs you with the question he had answered.
  it('he answers on the card above, and the turn that note starts writes no report: the task never reads Needs you for it', async () => {
    const D: Decision = { ask: 'Which hoe is sharpened for the beds?', picks: ['The draw hoe', 'The push hoe'] }
    const shed = await node('Shed'), hoe = await node('Hoe', shed.id)
    const above = await asking(shed, 'The hoes', D)
    went(await reportAsks(hoe, D, { same_as: above }))
    await behind(hoe, shed, above)
    await setAWhileAgo(hoe)
    await says(shed, above, D.picks[0]!)
    await vi.waitFor(async () => expect(await notesOn(hoe, above)).toHaveLength(1), SOON)
    await turnWithNoReport(hoe)
    const quiet = async (): Promise<void> => {
      const s = await statusOf(hoe)
      expect({ state: s?.state, ask: s?.ask, fold: s?.sameAsk?.answered }).toEqual({ state: 'waiting', ask: undefined, fold: true })
      expect((await cardsOf(hoe)).filter((t) => !t.closed && asksHim(t))).toEqual([])
      expect(await notesOn(hoe, above)).toHaveLength(1)
    }
    await quiet()
    await runStandingEnded()
    await runCardAnswers()
    await passed()
    await quiet()
    // Nor once the card above is out of his sight, and after one more such turn.
    await outOfSight(shed)
    await turnWithNoReport(hoe)
    await passed()
    await quiet()
  })
  // The question it left to the card above is one thing, what it leaves for him as it tries to close another: the pointer is the first one's alone.
  it.each([
    ['after', 'a turn with no report'], ['before', 'a turn with no report'], ['before', 'the turn that left the question'],
  ])('what it leaves for him when it tries to close reads Needs you, %s he answers the card above, closed in %s', async (when, closedIn) => {
    const answeredFirst = when === 'after'
    const D: Decision = { ask: `Which rake clears the lawn, ${when} the close in ${closedIn}?`, picks: ['The wide rake', 'The leaf rake'] }
    const shed = await node('Shed'), rake = await node('Rake', shed.id)
    const above = await asking(shed, 'The rakes', D)
    went(await reportAsks(rake, D, { same_as: above }))
    await behind(rake, shed, above)
    // A note line alone is for the lead above to settle (owed-note-lines.ts); beside a question about this task that is before him, it is his.
    const twine = await asking(shed, 'The twine', { ask: `Which twine ties the rakes, ${when} the close in ${closedIn}?`, picks: ['The green twine', 'The jute twine'] })
    went(await call('PATCH', `/api/v1/tasks/${shed.id}/threads/${twine}`, { add_tasks: [rake.id] }, shed.sid))
    const older = closedIn === 'a turn with no report'
    if (older) await setAWhileAgo(rake)
    const answers = async (): Promise<void> => {
      await says(shed, above, D.picks[0]!)
      // Under what it left for him its status says nothing of that card: the timed pass tells it.
      await vi.waitFor(async () => { await runCardAnswers(); expect(await notesOn(rake, above)).toHaveLength(1) }, SOON)
    }
    if (answeredFirst) await answers()
    if (older) await turnWithNoReport(rake)
    await updateTaskRaw(rake.id, { note: '## Progress\n- [DONE] Raked\n- [WAIT] You: order the twine by Friday\n' } as never, { source: 'test' })
    const closed = await call('POST', `/api/v1/tasks/${rake.id}/complete`, {}, rake.sid)
    expect(closed.status, closed.text).toBe(409)
    expect(closed.text).toContain('owed_to_user')
    expect((await getTask(rake.id)).result_report?.owed?.toCloser, 'what it left is his').toBeUndefined()
    const leftForHim = async (): Promise<void> => {
      await syncUserStatuses(new Set([rake.id]))
      const s = await statusOf(rake)
      expect(s).toMatchObject({ state: 'needs', heldAsk: true })
      expect(s?.ask).toContain('order the twine by Friday')
      expect(s?.sameAsk).toBeUndefined()
      expect(JSON.stringify(s), 'no word of the question that waits above').not.toContain(D.ask)
      expect((await cardsOf(rake)).filter((t) => !t.closed && asksHim(t) && t.ask === D.ask), 'nor a card of it here').toEqual([])
    }
    await leftForHim()
    if (!answeredFirst) await answers()
    await runStandingEnded()
    await runCardAnswers()
    await passed()
    await leftForHim()
    expect(await notesOn(rake, above), 'told his answer once').toHaveLength(1)
  })
  it('a turn with no report before he answers leaves the question on the card above, and one after it brings it back only when he takes his pick back', async () => {
    const D: Decision = { ask: 'Which shears trim the hedge?', picks: ['The long shears', 'The hand shears'] }
    const shed = await node('Shed'), hedge = await node('Hedge', shed.id)
    const above = await asking(shed, 'The shears', D)
    went(await reportAsks(hedge, D, { same_as: above }))
    await behind(hedge, shed, above)
    await setAWhileAgo(hedge)
    await turnWithNoReport(hedge)
    await behind(hedge, shed, above)
    await says(shed, above, D.picks[0]!)
    await vi.waitFor(async () => expect(await notesOn(hedge, above)).toHaveLength(1), SOON)
    await turnWithNoReport(hedge)
    expect((await statusOf(hedge))?.sameAsk).toMatchObject({ id: shed.id, answered: true })
    await takesBack(shed, above)
    await vi.waitFor(async () => { const s = await statusOf(hedge); expect(s?.sameAsk?.id).toBe(shed.id); expect(s?.sameAsk?.answered).toBeUndefined() }, SOON)
    await behind(hedge, shed, above)
  })
  it.each<[string, (w: Node, d: Decision) => Promise<void>]>([
    ['set by the task', async (w, d) => went(await reportAsks(w, d))],
    // The status question tells it so: a different decision is named "new" (ask-decision.ts askDecisionQuestion).
    ['said at a turn\'s end', (w, d) => turnEnds(w, { state: 'needs', ask: d.ask, ask_id: 'new', ask_kind: 'single', ask_options: d.picks.map((label) => ({ label })) })],
  ])('after such a turn the task asks another decision (%s): that one reaches him, on a card of its own', async (how, asks) => {
    const D: Decision = { ask: `Which twine binds the canes, ${how}?`, picks: ['The green twine', 'The jute twine'] }
    const NEXT: Decision = { ask: `When are the raspberries moved, ${how}?`, picks: ['Before the frost', 'In the spring'] }
    const shed = await node('Shed'), canes = await node('Canes', shed.id)
    const above = await asking(shed, 'The canes', D)
    went(await reportAsks(canes, D, { same_as: above }))
    await behind(canes, shed, above)
    await setAWhileAgo(canes)
    await says(shed, above, D.picks[0]!)
    await vi.waitFor(async () => expect(await notesOn(canes, above)).toHaveLength(1), SOON)
    await turnWithNoReport(canes)
    await asks(canes, NEXT)
    await vi.waitFor(async () => expect(await statusOf(canes)).toMatchObject({ state: 'needs', ask: NEXT.ask }), SOON)
    expect(await waits(canes, (await reportCard(canes, NEXT)).id)).toBe(true)
    // It stands through a turn that says nothing too.
    await setAWhileAgo(canes)
    await turnWithNoReport(canes)
    expect(await statusOf(canes)).toMatchObject({ state: 'needs', ask: NEXT.ask })
  })
  // What that task asked goes with its next report, and the fold here goes with the turn: only the pointer still says he answered.
  it('it left its question to a task, not to a card: told his answer there, a turn that writes no report does not ask him again', async () => {
    const D: Decision = { ask: 'Which seed tray goes on the sill?', picks: ['The deep tray', 'The flat tray'] }
    const shed = await node('Shed'), tray = await node('Tray', shed.id), sill = await node('Sill', shed.id)
    went(await reportAsks(tray, D))
    const card = (await reportCard(tray, D)).id
    went(await reportAsks(sill, D, { same_as: tray.id }))
    await vi.waitFor(async () => expect((await statusOf(sill))?.sameAsk?.id).toBe(tray.id), SOON)
    expect((await getTask(sill.id)).status_report?.decision_owner?.thread, 'the pointer names no card').toBeUndefined()
    await setAWhileAgo(sill)
    await says(tray, card, D.picks[0]!)
    await ended(tray, card)
    went(await call('PUT', `/api/v1/tasks/${tray.id}/report`, WORKS, tray.sid))
    const toldAt = async (): Promise<string | undefined> => (await getTask(sill.id)).status_report?.decision_owner?.told_at
    await vi.waitFor(async () => expect(await toldAt()).toBeDefined(), SOON)
    const once = await toldAt()
    await turnWithNoReport(sill)
    await passed()
    expect(await statusOf(sill)).toMatchObject({ state: 'waiting', sameAsk: { id: tray.id, answered: true } })
    expect((await cardsOf(sill)).filter((t) => !t.closed && asksHim(t))).toEqual([])
    expect(await toldAt(), 'told once').toBe(once)
    // Asked there again, it waits on that task as before.
    went(await reportAsks(tray, D, { same_ask_reason: 'The tray he chose has cracked, so he is asked once more.' }))
    await vi.waitFor(async () => { const s = await statusOf(sill); expect(s?.sameAsk?.id).toBe(tray.id); expect(s?.sameAsk?.answered).toBeUndefined() }, SOON)
  })
  // What that task leaves for him at its own close is not the question left to it.
  it.each([['no card of its own', false], ['a card that asks it', true]])('the task it left its question to leaves him something at its close, with %s: what he says of that answers nothing here', async (how, threadsOn) => {
    const D: Decision = { ask: `Which hose waters the beds, with ${how}?`, picks: ['The long hose', 'The soaker hose'] }
    const shed = await node('Shed'), tray = await node('Tray', shed.id), sill = await node('Sill', shed.id)
    await updateTaskRaw(tray.id, { threads_on: threadsOn } as never, { source: 'test' })
    went(await reportAsks(tray, D))
    await vi.waitFor(async () => expect(await statusOf(tray)).toMatchObject({ state: 'needs', ask: D.ask }), SOON)
    if (threadsOn) await reportCard(tray, D)
    went(await reportAsks(sill, D, { same_as: tray.id }))
    await vi.waitFor(async () => expect((await statusOf(sill))?.sameAsk?.id).toBe(tray.id), SOON)
    await setAWhileAgo(tray)
    await turnWithNoReport(tray)
    await updateTaskRaw(tray.id, { note: '## Progress\n- [WAIT] You: order the twine by Friday\n' } as never, { source: 'test' })
    const closed = await call('POST', `/api/v1/tasks/${tray.id}/complete`, {}, tray.sid)
    expect(closed.status, closed.text).toBe(409)
    // Its question still waits on it, older than its last turn: the step is read beside it, so nothing he says of the step can end it.
    const waitsThere = async (): Promise<void> => {
      await syncUserStatuses(new Set([tray.id, sill.id]))
      await runStandingEnded()
      await passed()
      const there = await statusOf(tray)
      expect(there).toMatchObject({ state: 'needs', ask: D.ask })
      expect(there?.actions?.map((a) => a.summary)).toEqual([D.ask])
      expect(await statusOf(sill)).toMatchObject({ state: 'waiting', sameAsk: { id: tray.id } })
      expect((await getTask(sill.id)).status_report?.decision_owner?.told_at).toBeUndefined()
    }
    await waitsThere()
    expect((await statusOf(tray))?.actions?.[0]?.also).toEqual(['order the twine by Friday'])
    const box = (await getTask(tray.id)).result_report!.owed!.item_ids!['[WAIT] You: order the twine by Friday']!
    await send(tray, 'The twine is ordered.', { threadAsk: box })
    await waitsThere()
    expect((await statusOf(tray))?.actions?.[0]?.also).toBeUndefined()
  })
  // What a refused close leaves for him can be the very question its report asks: that is one question, asked at one place.
  describe('its close is refused over its own open question', () => {
    const asksItself = async (w: Node, d: Decision): Promise<void> => {
      went(await reportAsks(w, d))
      await vi.waitFor(async () => expect(await statusOf(w)).toMatchObject({ state: 'needs', ask: d.ask }), SOON)
    }
    const refusedOver = async (w: Node, d: Decision): Promise<void> => {
      const closed = await call('POST', `/api/v1/tasks/${w.id}/complete`, {}, w.sid)
      expect(closed.status, closed.text).toBe(409)
      expect((await getTask(w.id)).result_report?.owed?.items, 'its question is all it left').toEqual([d.ask])
    }
    const allPasses = async (...ws: Node[]): Promise<void> => {
      await syncUserStatuses(new Set(ws.map((w) => w.id)))
      await runCardAnswers()
      await runStandingEnded()
      await passed()
      await syncUserStatuses(new Set(ws.map((w) => w.id)))
    }
    const asksNothing = async (w: Node): Promise<void> => {
      expect((await statusOf(w))?.state, 'it reads Needs you').not.toBe('needs')
      expect((await cardsOf(w)).filter((t) => !t.closed && asksHim(t)).map((t) => t.ask), 'an open card of it asks him').toEqual([])
    }
    it('then it leaves that question to a card above: the card alone asks him, and his answer there ends it', async () => {
      const D: Decision = { ask: 'Which rake clears the lawn on Sunday?', picks: ['The wide rake', 'The leaf rake'] }
      const shed = await node('Shed'), rake = await node('Rake', shed.id)
      await asksItself(rake, D)
      await refusedOver(rake, D)
      const above = await asking(shed, 'The rakes', D)
      went(await reportAsks(rake, D, { same_as: above }))
      await allPasses(rake, shed)
      await asksNothing(rake)
      expect((await statusOf(rake))?.sameAsk?.id).toBe(shed.id)
      expect(await waits(shed, above)).toBe(true)
      await says(shed, above, D.picks[0]!)
      await allPasses(rake, shed)
      await asksNothing(rake)
      expect((await statusOf(rake))?.sameAsk).toMatchObject({ id: shed.id, answered: true })
      expect(await notesOn(rake, above), 'told his answer once').toHaveLength(1)
    })
    it.each(['the task above it', 'a task beside it'])('%s left that question to it: it alone goes on asking him', async (who) => {
      const D: Decision = { ask: `Which gate gets the new hinge, asked by ${who}?`, picks: ['The north gate', 'The south gate'] }
      const shed = await node('Shed'), gate = await node('Gate', shed.id)
      const other = who === 'the task above it' ? shed : await node('Sill', shed.id)
      await asksItself(gate, D)
      went(await reportAsks(other, D, { same_as: gate.id }))
      await vi.waitFor(async () => expect((await statusOf(other))?.sameAsk?.id).toBe(gate.id), SOON)
      await setAWhileAgo(gate)
      await turnWithNoReport(gate)
      await refusedOver(gate, D)
      await allPasses(gate, other)
      expect(await statusOf(gate)).toMatchObject({ state: 'needs', ask: D.ask })
      await asksNothing(other)
      expect((await statusOf(other))?.sameAsk?.id).toBe(gate.id)
    })
  })
  // One rule for a card he sees and one he does not: his words there were told to the task, which reads them itself.
  it.each(['the wide fork please', 'Neither, buy a new one', 'Wait, let me look at both first'])('he types "%s" on the card above, then that card goes out of his sight: the task was told his words once and Walnut asks nothing in its place', async (words) => {
    const D: Decision = { ask: `Which fork turns the heap, after "${words}"?`, picks: ['The wide fork', 'The narrow fork'] }
    const shed = await node('Shed'), fork = await node('Fork', shed.id)
    const above = await asking(shed, 'The forks', D)
    await asksAs(fork, D, above)
    await behind(fork, shed, above)
    await says(shed, above, words)
    await vi.waitFor(async () => expect(await notesOn(fork, above)).toHaveLength(1), SOON)
    await outOfSight(shed)
    await syncUserStatuses(new Set([fork.id]))
    await runStandingEnded()
    await passed()
    expect((await cardsOf(fork)).filter((t) => !t.closed && asksHim(t))).toEqual([])
    expect((await statusOf(fork))?.sameAsk).toMatchObject({ id: shed.id, answered: true })
    expect(await notesOn(fork, above)).toHaveLength(1)
  })
  it('that card comes back in his sight: it alone asks him, and once it is out of it again the task has the same card back', async () => {
    const D: Decision = { ask: 'Which trellis is painted this month?', picks: ['The rose trellis', 'The pea trellis'] }
    const shed = await node('Shed'), pea = await node('Pea', shed.id)
    const above = await asking(shed, 'The trellis', D), card = await ownCardBack(pea, shed, above, D)
    await outOfSight(shed, false)
    await behind(pea, shed, above)
    await vi.waitFor(async () => expect((await stored(pea, card)).closed?.why).toContain('It is asked on "The trellis"'), SOON)
    await outOfSight(shed)
    expect((await reportCard(pea, D)).id).toBe(card)
  })
  it('a turn that runs meanwhile does not close the card it got, and one place asks after that turn', async () => {
    const D: Decision = { ask: 'Which cloche covers the lettuce?', picks: ['The glass cloche', 'The mesh cloche'] }
    const shed = await node('Shed'), bed = await node('Bed', shed.id)
    const above = await asking(shed, 'The lettuce', D), card = await ownCardBack(bed, shed, above, D)
    await inTurn(bed)
    await vi.waitFor(async () => expect((await statusOf(bed))?.state).toBe('working'), SOON)
    await passed()
    expect((await stored(bed, card)).reportAsk?.id).toBe((await getTask(bed.id)).status_report?.ask_id)
    expect((await stored(bed, card)).closed).toBeUndefined()
    await outOfSight(shed, false)
    await updateSessionRecord(bed.sid, { process_status: 'stopped' } as never)
    await behind(bed, shed, above)
    await vi.waitFor(async () => expect((await stored(bed, card)).closed).toBeDefined(), SOON)
  })
  it('the task above closes its card with no answer of his: the question has a card of its own', async () => {
    const D: Decision = { ask: 'Which sieve is used for the compost?', picks: ['The fine sieve', 'The coarse sieve'] }
    const shed = await node('Shed'), heap = await node('Heap', shed.id)
    const above = await asking(shed, 'The compost', D)
    await asksAs(heap, D, above)
    await behind(heap, shed, above)
    went(await call('PATCH', `/api/v1/tasks/${shed.id}/threads/${above}`, { close: 'dropped', close_why: 'The heap has its own task for this.' }, shed.sid))
    const own = (await reportCard(heap, D)).id
    expect(await waits(heap, own)).toBe(true)
    // Its next report asks nothing: the question stays there.
    went(await call('PUT', `/api/v1/tasks/${heap.id}/report`, WORKS, heap.sid))
    await passed()
    expect(await waits(heap, own)).toBe(true)
  })
  const turnEnds = async (w: Node, said: object): Promise<void> => { const at = new Date().toISOString(); expect(await applyStatusAnswer(w.id, w.sid, { ...said, at, turn_ended_at: at } as never, Date.now())).toBe(true) }
  /** How the task asks, and says next where its work stands, which asks nothing: set by the task itself, or said at its turns' ends. */
  const NO_ASK: Array<[string, Asks, (w: Node) => Promise<void>]> = [
    ['set by the task', asksAs, async (w) => went(await call('PUT', `/api/v1/tasks/${w.id}/report`, WORKS, w.sid))],
    ['said at a turn\'s end', (w, d, above) => turnEnds(w, { state: 'needs', same_as: above, ask: d.ask, ask_kind: 'single', ask_options: d.picks.map((label) => ({ label })) }), (w) => turnEnds(w, WORKS)],
  ]
  // 2026-12-27, a review: the report's question counted as the other place's still, so the next report dropped it and its card closed.
  it.each(NO_ASK)('its next report asks nothing (%s): the question stays on the card it got, and is left to the card above once he sees that one again', async (how, asks, works) => {
    const D: Decision = { ask: `Which path is swept, ${how}?`, picks: ['The long path', 'The short path'] }
    const shed = await node('Shed'), path = await node('Path', shed.id)
    const above = await asking(shed, 'The paths', D), card = await ownCardBack(path, shed, above, D, asks)
    const { ask_id: id, decision_owner: left } = (await getTask(path.id)).status_report!
    await works(path)
    await passed()
    expect(await waits(path, card)).toBe(true)
    expect((await stored(path, card)).closed).toBeUndefined()
    expect((await getTask(path.id)).status_report).toMatchObject({ ask: D.ask, ask_id: id, same_as: shed.id, decision_owner: left, turn_said: { state: 'working' } })
    // This report named no place: its session is told of none that does not hold.
    expect(ridingLine(path.sid, `same-as:${path.id}`)).toBeUndefined()
    await outOfSight(shed, false)
    await behind(path, shed, above)
    await vi.waitFor(async () => expect((await stored(path, card)).closed?.why).toContain('It is asked on "The paths"'), SOON)
  })
  it.each(NO_ASK)('he answers it on the card it got, and its next report asks nothing (%s): the card says he answered it there', async (how, asks, works) => {
    const D: Decision = { ask: `Which bucket is for the ash, ${how}?`, picks: ['The zinc bucket', 'The old pail'] }
    const shed = await node('Shed'), ash = await node('Ash', shed.id)
    const above = await asking(shed, 'The ash', D), card = await ownCardBack(ash, shed, above, D, asks)
    await says(ash, card, D.picks[0]!)
    await works(ash)
    await vi.waitFor(async () => expect((await getTask(ash.id)).status_report?.last_ask?.over?.why).toBe('You answered it on this card.'), SOON)
    expect((await getTask(ash.id)).status_report?.ask).toBeUndefined()
    await passed()
    expect((await stored(ash, card)).closed?.why ?? 'You answered it on this card.').toBe('You answered it on this card.')
    expect(await waits(ash, card)).toBe(false)
  })
  // 2026-12-27, a review: both cards asked him for up to a minute, until the sweep that reads every status again. Twice over
  // (a third time meets the brake on placing one question again and again, ask-place-brake.ts), each way well within that minute; with a turn running above, the status of that task does not move at all.
  it.each([['at rest', 'stopped'], ['in a turn', 'running']])('the card above goes out of his sight and comes back, its task %s: one place asks him within seconds', async (how, process) => {
    const D: Decision = { ask: `Which net covers the cherries, ${how}?`, picks: ['The fine net', 'The wide net'] }
    const shed = await node('Shed'), cherry = await node('Cherry', shed.id)
    const above = await asking(shed, 'The cherries', D)
    await asksAs(cherry, D, above)
    await behind(cherry, shed, above)
    if (process === 'running') await inTurn(shed)
    await vi.waitFor(async () => expect((await statusOf(shed))?.state).toBe(process === 'running' ? 'working' : 'needs'), SOON)
    const took: number[] = [], soon = { timeout: 8_000, interval: 50 }
    for (let i = 0; i < 2; i++) for (const off of [true, false]) {
      const from = Date.now()
      await outOfSight(shed, off)
      await vi.waitFor(async () => expect((await statusOf(cherry))?.sameAsk?.id).toBe(off ? undefined : shed.id), soon)
      await vi.waitFor(async () => expect((await cardsOf(cherry)).filter((t) => !t.closed && asksHim(t))).toHaveLength(off ? 1 : 0), soon)
      took.push(Date.now() - from)
    }
    console.info(`ONE PLACE, ${how}: ${took.join(', ')} ms`)
  }, 90_000)
  it('a card above in the same words asks beside the task it lists, until its lead says the task asks it: then the task does, and the two never leave it to each other', async () => {
    const D: Decision = { ask: 'Which hose waters the far bed?', picks: ['The red hose', 'The long hose'] }
    const shed = await node('Shed'), hose = await node('Hose', shed.id)
    const above = await asking(shed, 'The far bed', D)
    went(await call('PATCH', `/api/v1/tasks/${shed.id}/threads/${above}`, { add_tasks: [hose.id] }, shed.sid))
    const now = new Date().toISOString()
    await applyStatusAnswer(hose.id, hose.sid, { state: 'needs', ask: D.ask, ask_kind: 'single', ask_options: D.picks.map((label) => ({ label })), at: now, turn_ended_at: now } as never, Date.now())
    const own = await reportCard(hose, D)
    expect((await getTask(hose.id)).status_report?.decision_owner).toBeUndefined()
    await passed()
    expect((await cardOf(shed, above)).state).toBe('needs')
    went(await call('PATCH', `/api/v1/tasks/${shed.id}/threads/${above}`, { ask_owner: hose.id }, shed.sid))
    await vi.waitFor(async () => expect((await cardOf(shed, above)) as unknown as { state: string; askedIn?: { task: string } }).toMatchObject({ state: 'pending', askedIn: { task: hose.id } }), SOON)
    await passed()
    expect((await waits(hose, own.id)), 'the task goes on asking').toBe(true)
    await says(hose, own.id, D.picks[0]!)
    await passed()
    expect((await cardOf(shed, above)).state, 'he answered it at the task').toBe('pending')
    went(await call('PUT', `/api/v1/tasks/${hose.id}/report`, { state: 'working', next: 'Water the far bed with it' }, hose.sid))
    await vi.waitFor(async () => expect((await cardOf(shed, above)) as unknown as { state: string; askedIn?: { answered?: true } }).toMatchObject({ state: 'pending', askedIn: { task: hose.id, answered: true } }), SOON)
  })
  it('one that says it is another decision is asked beside it, though it names the id', async () => {
    const D: Decision = { ask: 'Which bulb goes in the porch lamp?', picks: ['The warm one', 'The bright one'] }
    const shed = await node('Shed'), porch = await node('Porch', shed.id)
    const decision = await decisionOf(shed, await asking(shed, 'The porch', D))
    went(await reportAsks(porch, D, { ask_id: decision, same_ask_reason: 'This is the lamp of the back porch, which has another socket.' }))
    await reportCard(porch, D)
  })
  it('the card it waits behind ends by his answer on a third one: it waits behind that one, and is told his answer', async () => {
    const D: Decision = { ask: 'Which basket carries the plums?', picks: ['The willow basket', 'The crate'] }
    const shed = await node('Shed'), plums = await node('Plums', shed.id), cellar = await node('Cellar', shed.id)
    const below = await asking(plums, 'Plums', D), above = await asking(shed, 'The harvest', D)
    await oneDecision([plums, below], [shed, above])
    went(await reportAsks(cellar, D, { same_as: above }))
    await behind(cellar, shed, above)
    await says(plums, below, D.picks[1]!)
    await ended(shed, above)
    await vi.waitFor(async () => expect((await getTask(cellar.id)).status_report?.decision_owner).toMatchObject({ taskId: plums.id, thread: below }), SOON)
    await vi.waitFor(async () => expect((await notesOn(cellar, below)).filter((x) => x.includes(D.picks[1]!))).toHaveLength(1), SOON)
  })
  it('a card of its own that closes for it names the card that asks it now', async () => {
    const D: Decision = { ask: 'Which gloves are ordered for the hedge?', picks: ['Leather gloves', 'Cloth gloves'] }
    const shed = await node('Shed'), hedge = await node('Hedge', shed.id)
    went(await reportAsks(hedge, D))
    const own = (await reportCard(hedge, D)).id
    const above = await asking(shed, 'The gloves', D)
    went(await reportAsks(hedge, D, { same_as: above }))
    await vi.waitFor(async () => expect((await stored(hedge, own)).closed?.why).toMatch(new RegExp(`The gloves.*${shed.title}`)), SOON)
  })
})

describe('a report whose question no card holds (ask_threads off)', () => {
  it('stops asking once he answers it on the card above, and asks it again when he takes that back', async () => {
    went(await call('PUT', '/api/config', { experimental: { ...SWITCHES, ask_threads: false } }))
    await vi.waitFor(() => expect(askThreadsNow()).toBe(false), { timeout: 10_000 })
    try {
      const D: Decision = { ask: 'Which twine ties the beans?', picks: ['Jute', 'The green wire'] }
      const shed = await node('Shed'), beans = await node('Beans', shed.id)
      went(await reportAsks(beans, D))
      expect(await cardsOf(beans)).toEqual([])
      const asked = (await getTask(beans.id)).status_report
      expect(asked).toMatchObject({ ask_more: REPLY, ask_own: { kind: 'user_own' }, ask_by_self: true })
      const above = await asking(shed, 'The beans', D)
      expect(await markThreadDecision(shed.id, above, asked!.ask_id!, 'certain')).toBe(true)
      await says(shed, above, D.picks[0]!)
      // The report itself stops asking: that is the end of his answer's way here.
      await vi.waitFor(async () => expect((await getTask(beans.id)).status_report?.ask).toBeUndefined(), SOON)
      await needsHimNoMore(beans)
      const { status_report: r } = await getTask(beans.id)
      expect(r?.ask).toBeUndefined()
      expect(r?.last_ask?.over?.why).toBe(`You answered this on "The beans" of "${shed.title}": Jute.`)
      // It wrote nothing, so nothing says it answered him.
      expect(r?.state).not.toBe('needs')
      for (const phase of ['NEED_ACTION', 'IN_PROGRESS']) {
        await updateTaskRaw(beans.id, { phase } as never, { source: 'test' })
        await vi.waitFor(async () => expect((await getTask(beans.id)).phase).toBe(phase), SOON)
        // The status is written after the phase: a read right behind it finds none yet.
        const reads = await vi.waitFor(async () => { const now = await statusOf(beans); expect(now, phase).toBeTruthy(); return now }, SOON)
        expect(JSON.stringify(reads), phase).not.toContain('It answered your question')
      }
      await takesBack(shed, above)
      // The question itself: a task whose phase needs him reads `needs` too, and that status may still stand here.
      await vi.waitFor(async () => expect((await getTask(beans.id)).status_report?.ask).toBe(D.ask), SOON)
      await vi.waitFor(async () => expect((await statusOf(beans))?.state).toBe('needs'), SOON)
      const again = (await getTask(beans.id)).status_report
      expect([again?.ask, again?.ask_options?.map((o) => o.label)]).toEqual([D.ask, D.picks])
      // All of it as it was: its detail, what kind of ask it is, that the task set it itself, and since when.
      expect(again).toEqual(asked)
    } finally {
      went(await call('PUT', '/api/config', { experimental: SWITCHES }))
      await vi.waitFor(() => expect(askThreadsNow()).toBe(true), { timeout: 10_000 })
    }
  })
})
