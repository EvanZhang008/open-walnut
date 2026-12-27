/**
 * He answers a decision at one place: every other place of that task, and of the tasks above and below it, that waits on
 * him for the same decision for certain stops waiting, and says why (src/core/sessions/decision-twins.ts, and
 * src/core/org/undecided-write.ts endDecided, the one place that ends a card's question). What a NEW ask of such a decision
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
import { recordTold } from '../helpers/session-told.js'
import { applyStatusAnswer } from '../../src/core/sessions/status-question.js'
import { askThreadsNow } from '../../src/core/org/keeps-threads.js'
import { eachMessageRead } from '../../src/core/org/reads-nothing.js'
import { readThreads } from '../../src/core/org/threads-store.js'
import { choicesOf } from '../../src/core/org/thread-ask-choices.js'
import { validReplies, type ThreadReply } from '../../src/core/org/thread-requests.js'
import { status5Of, unansweredOf, type Status5Thread } from '../../src/core/org/thread-status5.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'
import { asksOnceOn } from '../../src/core/ask-repeat.js'
import { boxWire } from '../../src/core/org/box-ref.js'
import { asAsked, keptQuestionOf } from '../../web/src/components/org/kept-question.js'

const KIND = { user_kind: 'user_own', user_kind_why: 'He works in the garden himself' }
const REPLY = 'The rain comes on Friday. I take the first one unless you say otherwise.'
const SWITCHES = {
  ask_threads: true, task_threads: true, threads_pop_up: true, threads_one_card: true, threads_card_boxes: true, threads_ask_is_needs: true,
  threads_choice_reads_box: true, threads_answer_before_ask: true, threads_request_response: true, threads_ack_every_card: true,
  asks_once_across_org: true, asks_standing_tell: true,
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
/** His words on the decision of that card: a click on an option, or what he typed there. */
async function says(w: Node, id: string, words: string): Promise<void> {
  const shown = asAsked(await cardOf(w, id) as never)
  expect(shown.state, 'the card asks him').toBe('needs')
  await send(w, words, { threadId: id, ...boxWire(keptQuestionOf(shown)?.box) })
  await vi.waitFor(async () => expect((await stored(w, id)).messages.at(-1)?.text).toBe(words), SOON)
}
/** He takes his last words on that card back before the task read them. */
async function takesBack(w: Node, id: string): Promise<void> {
  const key = (await stored(w, id)).messages.at(-1)!.key!
  const gone = await call('DELETE', `/api/v1/sessions/${w.sid}/queue/${key}`)
  went(gone)
}
let told: ReturnType<typeof recordTold>
/** The notes Walnut sent the session of `w` that name the card `id`. */
const notesOn = async (w: Node, id: string): Promise<string[]> => told.told(w.sid, (m) => m.includes('<walnut-message') && m.includes(id))
/** The note alone, without the reminders Walnut queues behind any message. */
const noteOf = (m: string): string => m.slice(0, m.indexOf('</walnut-message>') + '</walnut-message>'.length)
const ended = (w: Node, id: string): Promise<void> => vi.waitFor(async () => expect(await waits(w, id), 'the twin waits on him').toBe(false), SOON)
const statusOf = async (w: Node) => (await getTask(w.id)).user_status
/** Time for a pass that must change nothing: a later answer of his went all the way to its own twin. */
async function passed(): Promise<void> {
  const d: Decision = { ask: `Which pot holds the marker ${n += 1}?`, picks: ['The left pot', 'The right pot'] }
  const above = await node('Marker'), below = await node('Marker below', above.id)
  const twin = await asking(above, 'Marker above', d)
  await says(below, await asking(below, 'Marker below', d), d.picks[0]!)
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
  const r = await question(w, id, d)
  expect(choicesOf(r).map((c) => c.label)).toEqual(d.picks)
  expect(r.acted?.pick?.label).toBe(pick)
  expect(choicesOf(r).find((c) => c.id === r.acted?.pick?.id)?.label ?? pick).toBe(pick)
  expect(r.voidWhy).toMatch(by)
  expect(r.voidWhy).toContain(pick)
  const t = await stored(w, id)
  const now = status5Of(t as unknown as Status5Thread, Date.now())
  // The decision is settled and not new to him; an older line of the agent's own stays as unread as it was.
  expect(r.id && now.messages[r.id]).toBe('acknowledged')
  expect(now.thread).not.toBe('decide')
  await vi.waitFor(async () => expect((await statusOf(w))?.state).not.toBe('needs'), SOON)
}

describe('one task, two cards', () => {
  it('the other card is decided too, with his choice and why; its choices may stand in another order', async () => {
    const D: Decision = { ask: 'Which hook holds the watering can?', picks: ['The steel hook', 'The old nail', 'No hook'] }
    const turned: Decision = { ask: D.ask, picks: [D.picks[2]!, D.picks[0]!, D.picks[1]!] }
    const shed = await node('Shed')
    const first = await asking(shed, 'The can', D), other = await asking(shed, 'The wall', turned)
    await says(shed, first, D.picks[0]!)
    await ended(shed, other)
    await decidedThere(shed, other, turned, D.picks[0]!, /answered this on .*The can/)
    // Its own task reads his pick as his message: no note beside it.
    expect(await notesOn(shed, other)).toEqual([])
  })

  it('a card with other choices, or other words, keeps waiting', async () => {
    const D: Decision = { ask: 'Which tray takes the tomato seeds?', picks: ['The black tray', 'The clay tray'] }
    const shed = await node('Shed')
    const first = await asking(shed, 'Tomatoes', D)
    const more = await asking(shed, 'Trays', { ask: D.ask, picks: [...D.picks, 'A paper tray'] })
    const words = await asking(shed, 'Seeds', { ask: 'Which tray takes the tomato seeds this week?', picks: D.picks })
    await says(shed, first, D.picks[0]!)
    await passed()
    expect([await waits(shed, more), await waits(shed, words)]).toEqual([true, true])
  })
})

describe('the task above and the task below', () => {
  it('he answers below: the card above is decided, says why, and its task is told once', async () => {
    const D: Decision = { ask: 'Which lock goes on the side gate?', picks: ['The brass lock', 'The chain'] }
    const shed = await node('Shed'), gate = await node('Gate', shed.id)
    const above = await asking(shed, 'The side gate', D), below = await asking(gate, 'A lock', D)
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
    await says(heap, below, D.picks[0]!)
    await ended(shed, above)
    await decidedThere(shed, above, D, D.picks[0]!, /answered this on/)
  })

  it('he answers above: the card below is decided, and so is one asked in a report, with the report itself', async () => {
    const D: Decision = { ask: 'Which seat goes under the pear tree?', picks: ['The stone seat', 'The swing'] }
    const shed = await node('Shed'), seat = await node('Seat', shed.id), tree = await node('Tree', shed.id)
    went(await reportAsks(tree, D))
    const asked = (await reportCard(tree, D)).id
    const below = await asking(seat, 'Seats', D)
    expect((await statusOf(tree))?.state).toBe('needs')
    const above = await asking(shed, 'The pear tree', D)
    await says(shed, above, D.picks[0]!)
    await ended(seat, below)
    await ended(tree, asked)
    await decidedThere(seat, below, D, D.picks[0]!, /answered this on .*The pear tree/)
    await vi.waitFor(async () => expect((await statusOf(tree))?.state).not.toBe('needs'), SOON)
    await decidedThere(tree, asked, D, D.picks[0]!, /answered this on .*The pear tree/)
    await vi.waitFor(async () => expect((await getTask(tree.id)).status_report?.ask).toBeUndefined(), SOON)
    expect((await getTask(tree.id)).status_report?.last_ask?.over?.why).toMatch(/answered this on .*The pear tree/)
    for (const [w, id] of [[seat, below], [tree, asked]] as const) await vi.waitFor(async () => expect(await notesOn(w, id)).toHaveLength(1), SOON)
  })

  it('words of his own are told in his words', async () => {
    const D: Decision = { ask: 'What is planted along the fence?', picks: ['Hazel', 'Currants'] }
    const shed = await node('Shed'), fence = await node('Fence', shed.id)
    const above = await asking(shed, 'The fence', D), below = await asking(fence, 'Planting', D)
    await says(fence, below, 'Neither, leave the grass')
    await ended(shed, above)
    const r = await question(shed, above, D)
    expect(r.acted).toMatchObject({ how: 'reply', ended: true })
    expect(r.voidWhy).toContain('Neither, leave the grass')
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
    await says(pond, await asking(pond, 'Reeds', D), D.picks[0]!)
    await passed()
    expect(await waits(shed, above)).toBe(true)
  })

  it('his question back ends nothing', async () => {
    const D: Decision = { ask: 'Which saw is lent to the neighbours?', picks: ['The bow saw', 'The hand saw'] }
    const shed = await node('Shed'), saw = await node('Saw', shed.id)
    const above = await asking(shed, 'The saws', D), below = await asking(saw, 'Lending', D)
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
    expect((await cardAsks(shed, above, D)).status).toBe(409)
    went(await cardAsks(shed, above, D))
    await passed()
    expect(await waits(shed, above)).toBe(true)
  })

  it('a task beside it keeps its own question', async () => {
    const D: Decision = { ask: 'Who sweeps the leaves off the path?', picks: ['Ann', 'Nobody'] }
    const shed = await node('Shed'), path = await node('Path', shed.id), beside = await node('Leaves', shed.id)
    const other = await asking(beside, 'Leaves', D)
    await says(path, await asking(path, 'Sweeping', D), D.picks[0]!)
    await passed()
    expect(await waits(beside, other)).toBe(true)
  })

  it('a private task\'s words stay with it: the card above is decided by ids alone, and so is the note', async () => {
    const D: Decision = { ask: 'What is hidden under the rose bed?', picks: ['The old key', 'Nothing'] }
    const shed = await node('Shed'), rose = await node('Rosebed', shed.id)
    await updateTaskRaw(rose.id, { sync_hold: { target: 'local', state: 'private', by: 'user', at: '2026-12-20T00:00:00.000Z' } } as never, { source: 'test' })
    const above = await asking(shed, 'The roses', D), below = await asking(rose, 'Secret bed', D)
    await says(rose, below, D.picks[0]!)
    await ended(shed, above)
    const r = await question(shed, above, D)
    const note = await vi.waitFor(async () => { const [m] = await notesOn(shed, above); expect(m).toBeDefined(); return m! }, SOON)
    for (const told of [r.voidWhy!, JSON.stringify(r.acted), note]) for (const word of [D.picks[0]!, 'Secret bed', rose.title]) expect(told).not.toContain(word)
    expect(r.voidWhy).toContain(below)
    expect(note).toContain(`thread_get {"id":"${below}","task":"${rose.id}"}`)
    console.info(`NOTE BY IDS ${Buffer.byteLength(noteOf(note))} bytes: ${noteOf(note)}`)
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

/** The card above waits on him for the decision first, then the task below asks it in its report. */
describe('a report that asks what a card of the task above asks', () => {
  async function behind(w: Node, holder: Node, card: string): Promise<void> {
    await vi.waitFor(async () => expect((await getTask(w.id)).status_report?.decision_owner).toMatchObject({ taskId: holder.id, thread: card }), SOON)
    await vi.waitFor(async () => { const s = await statusOf(w); expect(s?.state).not.toBe('needs'); expect(s?.sameAsk?.id).toBe(holder.id) }, SOON)
    expect((await cardsOf(w)).filter((t) => !t.closed && asksHim(t))).toEqual([])
    expect(await waits(holder, card)).toBe(true)
  }
  it('set by the task: it waits behind that card, with no card of its own, and is told his answer', async () => {
    const D: Decision = { ask: 'Which rake is mended first?', picks: ['The iron rake', 'The leaf rake'] }
    const shed = await node('Shed'), rake = await node('Rake', shed.id)
    const above = await asking(shed, 'The rakes', D)
    went(await reportAsks(rake, D))
    await behind(rake, shed, above)
    await says(shed, above, D.picks[0]!)
    await vi.waitFor(async () => expect(await notesOn(rake, above)).toHaveLength(1), SOON)
  })
  it('said at a turn\'s end: the same', async () => {
    const D: Decision = { ask: 'Which ladder goes to the orchard?', picks: ['The long ladder', 'The short ladder'] }
    const shed = await node('Shed'), orchard = await node('Orchard', shed.id)
    const above = await asking(shed, 'The orchard', D)
    const now = new Date().toISOString()
    await applyStatusAnswer(orchard.id, orchard.sid, { state: 'needs', ask: D.ask, ask_kind: 'single', ask_options: D.picks.map((label) => ({ label })), at: now, turn_ended_at: now } as never, Date.now())
    await behind(orchard, shed, above)
  })
  it('one that says it is another decision is asked beside it', async () => {
    const D: Decision = { ask: 'Which bulb goes in the porch lamp?', picks: ['The warm one', 'The bright one'] }
    const shed = await node('Shed'), porch = await node('Porch', shed.id)
    await asking(shed, 'The porch', D)
    went(await reportAsks(porch, D, { same_ask_reason: 'This is the lamp of the back porch, which has another socket.' }))
    await reportCard(porch, D)
  })
  it('the card it waits behind ends by his answer on a third one: it waits behind that one, and is told his answer', async () => {
    const D: Decision = { ask: 'Which basket carries the plums?', picks: ['The willow basket', 'The crate'] }
    const shed = await node('Shed'), plums = await node('Plums', shed.id), cellar = await node('Cellar', shed.id)
    const below = await asking(plums, 'Plums', D), above = await asking(shed, 'The harvest', D)
    went(await reportAsks(cellar, D))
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
      const above = await asking(shed, 'The beans', D)
      await says(shed, above, D.picks[0]!)
      await vi.waitFor(async () => expect((await statusOf(beans))?.state).not.toBe('needs'), SOON)
      const { status_report: r } = await getTask(beans.id)
      expect(r?.ask).toBeUndefined()
      expect(r?.last_ask?.over?.why).toBe(`You answered this on "The beans" of "${shed.title}": Jute.`)
      await takesBack(shed, above)
      await vi.waitFor(async () => expect((await statusOf(beans))?.state).toBe('needs'), SOON)
      const again = (await getTask(beans.id)).status_report
      expect([again?.ask, again?.ask_options?.map((o) => o.label)]).toEqual([D.ask, D.picks])
    } finally {
      went(await call('PUT', '/api/config', { experimental: SWITCHES }))
      await vi.waitFor(() => expect(askThreadsNow()).toBe(true), { timeout: 10_000 })
    }
  })
})
