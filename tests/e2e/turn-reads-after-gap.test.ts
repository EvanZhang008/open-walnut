/**
 * An answer stands only under the messages its own turn read (docs/reference/threads.md, "A turn answers what it read").
 *
 * The leader's link to the host is down while he writes several messages and the session answers each in a turn of its
 * own. When the link comes back the leader hears every end at once, and the newest may be written first. The span from
 * what the last end read up to that one holds all of his messages, so read by time that one turn answered them all: they
 * joined its line's thread, its words went under each, and the turns that did answer them found nothing to file under.
 * Which messages a turn read is taken from the session's transcript instead (org/turn-read-his.ts). A real server with
 * only the CLI and the host faked (tests/helpers/reply-card-flow.ts). Invented garden data.
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-turn-reads-after-gap'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())
vi.mock('../../src/providers/session-folder-prep.js', async (orig) => ({ ...(await orig<typeof import('../../src/providers/session-folder-prep.js')>()), prepareHostSessionFolder: async () => ({ ok: true }) }))
/** `hold`: the next transcript read (the first late end's) waits until released. `none`: no transcript can be read (the host answers no read). */
const host = vi.hoisted(() => {
  const h = { holding: false, waiting: false, until: Promise.resolve(), open: () => {}, none: false }
  return { h, hold() { h.until = new Promise<void>((r) => { h.open = r }); h.holding = true; h.waiting = false } }
})
vi.mock('../../src/core/session-history.js', async (orig) => {
  const m = await orig<typeof import('../../src/core/session-history.js')>()
  return { ...m, readSessionHistoryTail: async (...args: Parameters<typeof m.readSessionHistoryTail>) => {
    if (host.h.holding && /turn-lines-durable/.test(new Error().stack ?? '')) { host.h.holding = false; host.h.waiting = true; await host.h.until }
    if (host.h.none) throw new Error('the host does not answer reads now')
    return m.readSessionHistoryTail(...args)
  } }
})

import { cardOf, cliTakes, errorTurnEnds, flow, followupTurnEnds, hostLineStarts, hostSaysLate, hostTurnEnds, hostTurnWrites, say, setTag, SHORT_SETTLE_MS, startFlow, stopFlow } from '../helpers/reply-card-flow.js'
import { removeProcessed, type QueuedMessage } from '../../src/core/session-message-queue.js'
import { takeLine } from '../../src/providers/line-consumption.js'
import { noteHeldOnHost, noteHostReportsLines, startHostHeldLines } from '../../src/core/org/host-held-lines.js'
import { cardsWritten } from '../../src/core/sessions/status-thread-carded.js'
import { SAME_END_MS } from '../../src/core/sessions/turn-ends.js'
import { log } from '../../src/logging/index.js'
import { patchThread, readThreads, splitThread } from '../../src/core/org/threads-store.js'
import { unansweredOf } from '../../src/core/org/thread-status5.js'
import { requestsOf } from '../../src/core/org/thread-requests.js'
import { forgetHostJudged, noteHostJudged } from '../../src/core/sessions/judge-of.js'

const SID = '5e55104a-0000-4000-8000-0000000a7e44'
const HOST = 'shed-box'
let rows = (_msg: string) => 0
let stop: () => void = () => {}

async function ask(text: string, on?: string): Promise<QueuedMessage[]> {
  forgetHostJudged(SID)
  await say(text, on)
  const q = await cliTakes()
  // The host's own program wrote the line: the leader's runner holds none of it (cliTakes registers one of its own).
  takeLine(SID, `line-${q[0]!.id}`)
  await noteHeldOnHost(SID, q)
  await removeProcessed(SID, q.map((r) => r.id))
  noteHostJudged(SID, HOST)
  return q
}
const apart = () => new Promise((r) => setTimeout(r, SAME_END_MS + 200))
async function written(was: number, n = 1): Promise<void> {
  await vi.waitFor(() => { expect(rows('reply card lines applied')).toBeGreaterThanOrEqual(was + n) }, { timeout: 25_000, interval: 100 })
  expect(await cardsWritten(SID, 30_000)).toBe(true)
}
/** Where a message of his stands: its thread (none: chat), whether that is still only a held one, and what answers it. */
async function at(text: string): Promise<{ thread?: string; held?: true; answer?: string }> {
  for (const t of (await readThreads(flow.taskId)).threads) {
    const m = t.messages.find((x) => x.text === text)
    if (m && !t.closed) return { thread: t.id, ...(t.chatOnly ? { held: true as const } : {}), ...(m.answer ? { answer: m.answer.text } : {}) }
  }
  return {}
}
/** A card on `text`, answered in a turn the leader heard. */
async function card(text: string, answer: string): Promise<string> {
  await apart()
  const q = await ask(text)
  hostLineStarts(q)
  const id = await cardOf(q[0]!)
  const was = rows('reply card lines applied')
  await hostTurnEnds(q, `${answer}\n\n<walnut-card thread="${id}" state="done" latest="${answer}"/>`)
  await written(was)
  return id
}

beforeAll(async () => {
  await startFlow({ sid: SID, title: 'Orchard helper', project: 'Garden', settleMs: SHORT_SETTLE_MS })
  await setTag(true, { threads_kept_by_walnut: true, threads_one_matter: true, threads_reply_is_card: true, threads_request_response: true })
  stop = startHostHeldLines()
  noteHostReportsLines(HOST, true)
  const info = vi.spyOn(log.task, 'info')
  rows = (msg) => info.mock.calls.filter((c) => c[0] === msg).length
}, 60_000)
beforeEach(() => { host.h.none = false })
afterAll(async () => { stop(); forgetHostJudged(SID); await stopFlow() })

describe('several turns end while the leader is away, and the newest is written first', () => {
  it('each message goes to its own turn\'s thread with its own answer, and a later answer there reaches none of the others', async () => {
    const pond = await card('Is the pond deep enough?', 'The pond is deep enough.')
    const path = await card('What is the path made of?', 'The path is gravel.')
    await apart()
    // The link is down: three questions, each answered in a turn of its own.
    const [a, b, c] = ['Can the path take a barrow?', 'And would brick last longer?', 'How do we keep the pond clear?']
    const ends: Array<{ q: QueuedMessage[]; reply: string; end: { gen: number; at: number } }> = []
    for (const [text, reply] of [
      [a, `The path takes a barrow.\n\n<walnut-card thread="${path}" state="wip" latest="It takes a barrow"/>`],
      [b, `Brick lasts longer than gravel.\n\n<walnut-card thread="${path}" state="wip" latest="Brick lasts longer"/>`],
    ] as const) {
      const q = await ask(text)
      ends.push({ q, reply, end: await hostTurnWrites(q, reply) })
      await apart()
    }
    const last = await ask(c)
    // The link is back: the two late ends' transcripts are slow, the newest end is no late one and is written first.
    const was = rows('reply card lines applied')
    host.hold()
    // The channel says what it missed in order: each line's start, then its turn's end.
    for (const e of ends) { hostLineStarts(e.q); hostSaysLate(e.reply, e.end) }
    hostLineStarts(last)
    await vi.waitFor(() => { expect(host.h.waiting).toBe(true) }, { timeout: 10_000, interval: 20 })
    await followupTurnEnds(last[0]!.message, `Barley straw keeps the pond clear, I am checking how much.\n\n<walnut-card thread="${pond}" state="wip" latest="Checking how much straw"/>`, { as: 'followup', withheld: true, streamed: false, host: true })
    await written(was)
    expect(await at(c)).toMatchObject({ thread: pond, answer: expect.stringContaining('Barley straw') })
    // Not this turn's: still held, with no answer, until their own ends are written.
    for (const text of [a, b]) { const now = await at(text); expect(now.thread, text).not.toBe(pond); expect(now.answer, text).toBeUndefined() }
    host.h.open()
    await written(was, 3)
    expect(await at(a)).toMatchObject({ thread: path, answer: expect.stringContaining('takes a barrow') })
    expect(await at(b)).toMatchObject({ thread: path, answer: expect.stringContaining('Brick lasts longer') })
    // The next answer on the pond takes the place of its "I am checking", and stands under nothing else.
    await apart()
    const more = await ask('One bale or two?')
    hostLineStarts(more)
    const then = rows('reply card lines applied')
    await hostTurnEnds(more, `One bale a year is enough for the pond.\n\n<walnut-card thread="${pond}" state="done" latest="One bale a year"/>`)
    await written(then)
    expect(await at('One bale or two?')).toMatchObject({ thread: pond, answer: expect.stringContaining('One bale') })
    for (const text of [a, b]) expect((await at(text)).answer, text).not.toContain('One bale')
  }, 180_000)

  it('no transcript can be read: a message an earlier end came after is left as it is, never called answered', async () => {
    const shed = await card('Is the shed dry?', 'The shed is dry.')
    await apart()
    const [a, b] = ['Where do the seeds go?', 'Does the shed roof need felt?']
    const q = await ask(a)
    const reply = 'The seeds go in the tin box.'
    const end = await hostTurnWrites(q, reply)
    await apart()
    const last = await ask(b)
    const was = rows('reply card lines applied')
    host.h.none = true
    host.hold()
    hostLineStarts(q); hostSaysLate(reply, end); hostLineStarts(last)
    await vi.waitFor(() => { expect(host.h.waiting).toBe(true) }, { timeout: 10_000, interval: 20 })
    await followupTurnEnds(last[0]!.message, `The roof needs new felt.\n\n<walnut-card thread="${shed}" state="done" latest="New felt"/>`, { as: 'followup', withheld: true, streamed: false, host: true })
    await written(was)
    expect(await at(b)).toMatchObject({ thread: shed, answer: expect.stringContaining('new felt') })
    const left = await at(a)
    expect(left.thread).not.toBe(shed)
    expect(left.answer ?? '').not.toContain('felt')
    // Its own end cannot be read either: the message is on no card and has no answer, and nothing holds it any longer.
    host.h.open()
    await vi.waitFor(async () => { expect((await at(a)).held).toBeUndefined() }, { timeout: 20_000, interval: 200 })
    expect((await at(a)).thread).not.toBe(shed)
  }, 120_000)

  it('his messages one turn read together still share its answer', async () => {
    const gate = await card('Does the gate lock?', 'The gate locks.')
    await apart()
    const q1 = await ask('Who has the gate key?')
    const q2 = await ask('And is there a spare?')
    hostLineStarts(q1); hostLineStarts(q2)
    const was = rows('reply card lines applied')
    await hostTurnEnds([...q1, ...q2], `The key and its spare hang by the door.\n\n<walnut-card thread="${gate}" state="done" latest="Both hang by the door"/>`)
    await written(was)
    for (const text of ['Who has the gate key?', 'And is there a spare?']) expect(await at(text), text).toMatchObject({ thread: gate, answer: expect.stringContaining('hang by the door') })
  }, 90_000)

  // The card keeps one reply for both, under the newest of them: whichever leaves, the words stay, and the one that left waits.
  it.each([['the one its card keeps the words under', 1, false], ['the other', 0, false], ['the one its card keeps the words under, into another thread', 1, true]])('taken elsewhere by an agent, %s has no answer there', async (_which, leaves, into) => {
    const n = `${leaves}${into}`, shelf = await card(`Is the shelf ${n} level?`, `The shelf ${n} is level.`)
    const other = into ? await card(`Is the stool ${n} dry?`, `The stool ${n} is dry.`) : undefined
    await apart()
    const texts = [`Who built the shelf ${n}?`, `And what holds it ${n}?`]
    const qs = [...await ask(texts[0]!), ...await ask(texts[1]!)]
    hostLineStarts(qs)
    const was = rows('reply card lines applied')
    await hostTurnEnds(qs, `Four oak pegs hold the shelf ${n}.\n\n<walnut-card thread="${shelf}" state="done" latest="Oak pegs"/>`)
    await written(was)
    const read = async (text: string) => { for (const t of (await readThreads(flow.taskId)).threads) for (const m of t.messages) if (m.text === text) return { t, m }; throw new Error(`no message ${text}`) }
    const goes = await read(texts[leaves]!)
    const r = await splitThread(flow.taskId, shelf, goes.m.id, 'agent', into ? { mergeInto: other! } : {})
    const said = (m: { replies?: Array<{ text: string }>; answer?: { text: string } }) => [...(m.replies ?? []), ...(m.answer ? [m.answer] : [])].filter((x) => x.text.includes('oak pegs')).length
    const [left, stays] = [await read(texts[leaves]!), await read(texts[1 - leaves]!)]
    expect(left.t.id).toBe(into ? other : r.thread.id)
    expect(said(left.m as never)).toBe(0)
    expect(stays.t.id).toBe(shelf)
    expect((stays.m.replies ?? []).filter((x) => x.text.includes('oak pegs'))).toHaveLength(1)
    // What he reads: the one that left waits, the one that stayed does not.
    expect(unansweredOf(left.t as never)).toEqual([left.m.id])
    expect(unansweredOf(stays.t as never)).toEqual([])
  }, 120_000)

  it('an answer taken off his message leaves no reply of it as his answer', async () => {
    const shed = await card('Is the shed roof sound?', 'The roof took a new sheet of tin.')
    const now = async () => (await readThreads(flow.taskId)).threads.find((t) => t.id === shed)!
    const his = (await now()).messages[0]!, words = requestsOf(await now() as never)[0]!.replies[0]!
    expect(unansweredOf(await now() as never)).toEqual([])
    await patchThread(flow.taskId, shed, { answer_off: his.id }, 'agent')
    // Its words stay on the card, as words that answer none of his, and his question waits.
    expect(requestsOf(await now() as never)[0]!.replies).toMatchObject([{ id: words.id, text: words.text, noAnswer: true }])
    expect(unansweredOf(await now() as never)).toEqual([his.id])
  }, 90_000)

  it('two ends of the gap write one card, the newer first: each message has its own answer, and the card says what the newer reply says', async () => {
    const bench = await card('Does the bench need oil?', 'The bench needs oil once a year.')
    await apart()
    const [a, b] = ['Which oil for the bench?', 'And how long does it dry?']
    const q = await ask(a)
    const line = (state: string, latest: string) => `\n\n<walnut-card thread="${bench}" state="${state}" latest="${latest}"/>`
    const reply = `Linseed oil suits the bench.${line('wip', 'Linseed oil')}`
    const end = await hostTurnWrites(q, reply)
    await apart()
    const last = await ask(b)
    const was = rows('reply card lines applied')
    host.hold()
    hostLineStarts(q); hostSaysLate(reply, end); hostLineStarts(last)
    await vi.waitFor(() => { expect(host.h.waiting).toBe(true) }, { timeout: 10_000, interval: 20 })
    await followupTurnEnds(last[0]!.message, `It dries in two days.${line('done', 'Two days to dry')}`, { as: 'followup', withheld: true, streamed: false, host: true })
    await written(was)
    host.h.open()
    await written(was, 2)
    await vi.waitFor(async () => { expect(await at(a)).toMatchObject({ thread: bench, answer: expect.stringContaining('Linseed') }) }, { timeout: 10_000, interval: 100 })
    expect(await at(b)).toMatchObject({ thread: bench, answer: expect.stringContaining('two days') })
    expect((await readThreads(flow.taskId)).threads.find((t) => t.id === bench)?.state).toBe('answered')
  }, 120_000)

  it('a turn that failed answered nothing: his message before it goes on the card the next turn opens', async () => {
    await apart()
    const q = await ask('Can ivy grow on the wall?')
    hostLineStarts(q)
    await errorTurnEnds(q, 'API Error: 529 Overloaded', { isError: false })
    await apart()
    const more = await ask('Please go on')
    hostLineStarts(more)
    const res = await fetch(`${flow.base}/api/v1/tasks/${flow.taskId}/threads/open`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-walnut-caller-sid': flow.sid },
      body: JSON.stringify({ from: 'chat', title: 'Ivy on the wall', tldr: 'Not answered yet.', description: 'Whether ivy can grow on the wall.' }),
    })
    const body = await res.text()
    expect(res.status, body).toBe(201)
    const ivy = (JSON.parse(body) as { thread: { id: string } }).thread.id
    for (const text of ['Can ivy grow on the wall?', 'Please go on']) expect((await at(text)).thread, text).toBe(ivy)
    const was = rows('reply card lines applied')
    await hostTurnEnds(more, `Ivy grows well on that wall.\n\n<walnut-card thread="${ivy}" state="done" latest="Ivy grows well there"/>`)
    await written(was)
    expect((await at('Can ivy grow on the wall?')).answer).toContain('Ivy grows well')
  }, 90_000)
})
