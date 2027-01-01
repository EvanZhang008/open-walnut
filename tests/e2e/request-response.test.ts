/**
 * What a card line says of his message (experiment threads_request_response), on a real server with only
 * the CLI faked: written at the turn's end (src/core/org/request-words-write.ts through reply-card.ts),
 * served by the threads route.
 *   (a) three questions, the third answered with same naming the others: the pointers stored, every
 *       number, answer and status where it was;
 *   (a2) he takes the third out by the thread's split route (within), and puts it back;
 *   (b) same="#9" is no message of his there: told once, the rest of the line (its follows and asks) written;
 *   (c) he says they were two questions, the agent answers with same="": the pointers gone, the answers untouched;
 *   (c2) request= with title= and about= opens the Request of his message, a later line and thread_update `request` say it better, one or a
 *       list, and nothing else of the thread moves; a wrong number or no title writes nothing;
 *   (d) the switch off: the line may not say it, and nothing new is stored.
 * Invented garden data. Mocked: constants, the daemon file reader, the CLI, the side question's answer.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-request-response'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { readThreads } from '../../src/core/org/threads-store.js'
import { requestsOf } from '../../src/core/org/thread-requests.js'
import { requestResponseNow } from '../../src/core/org/request-response-switch.js'
import { headsOf } from '../../src/core/org/same-question.js'
import { pendingRiding } from '../../src/core/sessions/status-riding.js'
import { cardOf, cliTakes, flow, of, questionAfter, say, setTag, startFlow, stopFlow, turnEnds } from '../helpers/reply-card-flow.js'

const SID = '5e55104a-0000-4000-8000-0000000f0c41'
const FLAGS = { threads_kept_by_walnut: true, threads_one_matter: true, threads_reply_is_card: true, threads_requests: true, threads_conversation_status: true, threads_request_response: true }
type Served = { id: string; messages: Array<{ id: string; req?: number; sameAs?: string; answer?: { text: string } }>; status5?: { thread: string; boxes: Record<string, string> }; requests?: Array<{ ids: string[]; title: string; about?: string }> }

const stored = async (id: string) => of((await readThreads(flow.taskId)).threads, id)!
const requests = async (id: string) => requestsOf(await stored(id)).map((r) => r.no)
/** How many of his messages each question holds. */
const questions = async (id: string) => {
  const ms = (await stored(id)).messages as Array<{ id: string; req?: number }>
  const heads = headsOf(ms)
  const n = new Map<string, number>()
  for (const m of ms) { const k = heads.get(m.id) ?? m.id; n.set(k, (n.get(k) ?? 0) + 1) }
  return [...n.values()]
}
const served = async (id: string): Promise<Served> => {
  const res = await fetch(`${flow.base}/api/v1/tasks/${flow.taskId}/threads`)
  expect(res.status).toBe(200)
  return ((await res.json()) as { threads: Served[] }).threads.find((t) => t.id === id)!
}
/** He asks on the thread, and the reply ends on its line. */
async function answers(id: string, text: string, words: string, more = ''): Promise<void> {
  await say(text, id)
  const rows = await cliTakes()
  await questionAfter(await turnEnds(rows, `${words}\n\n<walnut-card thread="${id}" state="answered"${more}/>`))
  await vi.waitFor(async () => { expect((await stored(id)).messages.at(-1)!.answer?.text).toContain(words) }, { timeout: 10_000, interval: 200 })
}

beforeAll(async () => {
  await startFlow({ sid: SID, title: 'Bulb planting helper', project: 'Garden' })
  await setTag(true, FLAGS)
  await vi.waitFor(() => { expect(requestResponseNow()).toBe(true) }, { timeout: 5000 })
  flow.statusAnswer = 'FOR_USER_STATE: working\nFOR_USER_NOW: Planting bulbs.'
}, 180_000)
afterAll(stopFlow)

describe('one question asked three times', () => {
  let id = ''
  const DEPTH = 'Plant them 15 cm deep, pointed end up.'

  it('(a) the third answer says so: one request, three messages, each answer where it was', async () => {
    await say('How deep do the tulip bulbs go?')
    const first = await cliTakes()
    id = await cardOf(first[0]!)
    // No Request here has a title, so none is going on for his next words to be in.
    await questionAfter(await turnEnds(first, `About 15 cm.\n\n<walnut-card thread="${id}" state="answered"/>`))
    await vi.waitFor(async () => { expect((await stored(id)).messages[0]!.answer?.text).toContain('About 15 cm') }, { timeout: 10_000, interval: 200 })
    await answers(id, 'What depth for the tulips?', 'Fifteen centimetres, as for the first bed.')
    expect(await questions(id)).toEqual([1, 1])
    await answers(id, 'So how deep, for tulips?', DEPTH, ' same="#1 #2"')
    await vi.waitFor(async () => { expect(await questions(id)).toEqual([3]) }, { timeout: 10_000, interval: 200 })
    expect(await requests(id)).toEqual([1, 2, 3])
    const t = await served(id)
    // His numbers and every answer are stored where they were; only the pointers are new.
    expect(t.messages.map((m) => m.req)).toEqual([1, 2, 3])
    expect(t.messages.map((m) => m.answer?.text.split(/[ ,]/)[0])).toEqual(['About', 'Fifteen', 'Plant'])
    expect(t.messages.map((m) => !!m.sameAs)).toEqual([false, true, true])
    expect(t.status5!.thread).toBe('read')
  }, 120_000)

  it('(a2) he takes the third one out: a request of its own there, one joined through it stays, and back puts it back', async () => {
    const within = async (message: string, how: string) => fetch(`${flow.base}/api/v1/tasks/${flow.taskId}/threads/${id}/split`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ message, within: how }) })
    const [first, , third] = (await stored(id)).messages
    const answersBefore = (await stored(id)).messages.map((m) => m.answer?.text)
    expect((await within(third!.id, 'apart')).status).toBe(200)
    expect(await questions(id)).toEqual([2, 1])
    expect((await stored(id)).messages.map((m) => m.answer?.text)).toEqual(answersBefore)
    expect((await within(third!.id, 'back')).status).toBe(200)
    expect(await questions(id)).toEqual([3])
    expect((await within(first!.id, 'apart')).status, 'the one that asked it first').toBe(409)
    expect((await within(third!.id, 'sideways')).status).toBe(400)
  }, 60_000)

  it('(b) a number that is no message of his there is told, and groups nothing', async () => {
    await answers(id, 'And the daffodils, how deep?', 'Daffodils go 12 cm deep.', ' same="#9" follows="#1" asks="How deep do daffodils go?"')
    await vi.waitFor(() => { expect(pendingRiding(SID)?.text).toContain(`same="#9" was not applied (#9 is no request of ${id}; its requests: #1, #2, #3, #4)`) }, { timeout: 10_000, interval: 200 })
    expect(await questions(id)).toEqual([3, 1])
    expect((await stored(id)).state).toBe('answered')
    // The rest of the line stands: a new request that goes on from #1, headed by its one line.
    const ms = (await served(id)).messages as Array<{ id: string; asks?: string; followsTo?: string }>
    expect(ms.map((m) => m.asks)).toEqual([undefined, undefined, undefined, 'How deep do daffodils go?'])
    expect(ms[3]!.followsTo).toBe(ms[0]!.id)
  }, 90_000)

  it('(c) same="" takes it off: each request its own again, its answers untouched; what he wrote now is in the one going on', async () => {
    const before = (await stored(id)).messages.map((m) => [m.id, m.answer?.text])
    await answers(id, 'No, the second one was about the pots.', 'Right: in pots, 10 cm.', ' same=""')
    await vi.waitFor(async () => { expect(await questions(id)).toEqual([1, 1, 1, 2]) }, { timeout: 10_000, interval: 200 })
    const t = await stored(id)
    expect(t.messages.map((m) => (m as { sameAs?: string }).sameAs)).toEqual([undefined, undefined, undefined, undefined, t.messages[3]!.id])
    expect(t.messages.slice(0, 4).map((m) => [m.id, m.answer?.text])).toEqual(before)
  }, 90_000)

  it('(c2) the agent titles his Requests, on its line or by a call, and a title moves nothing else', async () => {
    type Titled = { asks?: string; asksAbout?: string }
    const titles = async () => (await stored(id)).messages.map((m) => (m as Titled).asks ?? null)
    /** Every field of the node's file but the titles. */
    const bare = async () => { const f = await readThreads(flow.taskId); return { ...f, threads: f.threads.map((t) => ({ ...t, messages: t.messages.map((m) => { const { asks: _a, asksAbout: _b, ...rest } = m as typeof m & Titled; return rest }) })) } }
    const patch = async (request: unknown, more: object = {}) => { const res = await fetch(`${flow.base}/api/v1/tasks/${flow.taskId}/threads/${id}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ request, ...more }) }); return { status: res.status, body: JSON.stringify(await res.json()) } }
    const name = (await stored(id)).title
    await answers(id, 'And in the clay bed, uh, how deep then?', 'In clay, 10 cm.', ' request="new" title="Depth in the clay bed" about="How deep the tulips go in clay, for the lower bed"')
    await vi.waitFor(async () => { expect((await titles()).at(-1)).toBe('Depth in the clay bed') }, { timeout: 10_000, interval: 200 })
    expect((await stored(id)).messages.at(-1)).toMatchObject({ asksAbout: 'How deep the tulips go in clay, for the lower bed' })
    expect((await stored(id)).title, 'a named thread keeps its name').toBe(name)
    const before = await bare()
    const one = await patch({ in: '#6', title: 'Bulb depth in clay' })
    expect([one.status, one.body]).toEqual([200, expect.stringContaining('The Request of #6 is titled \\"Bulb depth in clay\\".')])
    expect((await patch([{ in: '#2', title: 'Depth in pots', about: 'For the terrace' }, { in: '#3', title: 'Depth in the first bed' }])).status).toBe(200)
    expect(await titles()).toEqual([null, 'Depth in pots', 'Depth in the first bed', 'How deep do daffodils go?', null, 'Bulb depth in clay'])
    expect(await bare()).toEqual(before)
    // The phone draws what is served: the list, one thread and a write's answer name the same Requests; an agent's read has its titles on the messages alone.
    const ids = (await stored(id)).messages.map((m) => m.id)
    const named = [{ ids: [ids[1]], title: 'Depth in pots', about: 'For the terrace' }, { ids: [ids[2]], title: 'Depth in the first bed' },
      { ids: [ids[3], ids[4]], title: 'How deep do daffodils go?' }, { ids: [ids[5]], title: 'Bulb depth in clay', about: 'How deep the tulips go in clay, for the lower bed' }]
    // Each also says where it stands (requests-served.ts servedFacts, with threads_layers on too), which request-facts tests judge; here the names.
    const names = (rs: Served['requests']) => (rs ?? []).map((r: Record<string, any>) => ({ ids: r.ids, title: r.title, ...(r.about ? { about: r.about } : {}) }))
    const listed = (await served(id)).requests
    expect(names(listed)).toEqual(named)
    expect((listed ?? []).every((r: Record<string, any>) => typeof r.says === 'string')).toBe(true)
    const readOne = async (headers: Record<string, string> = {}) => ((await (await fetch(`${flow.base}/api/v1/tasks/${flow.taskId}/threads/${id}`, { headers })).json()) as { thread: Served }).thread
    expect(names((await readOne()).requests)).toEqual(named)
    expect(await readOne({ 'x-walnut-caller-sid': SID })).not.toHaveProperty('requests')
    const again = JSON.parse((await patch({ in: '#6', title: 'Depth in the lower bed' })).body) as { thread: Served }
    expect(again.thread.requests!.at(-1)!.title).toBe('Depth in the lower bed')
    expect((await served(id)).requests!.at(-1)!.title).toBe('Depth in the lower bed')
    expect((await patch({ in: '#6', title: 'Bulb depth in clay' })).status).toBe(200)
    // Messages put in a Request by a call are counted first, with nothing written.
    const stands = await stored(id), dry = await fetch(`${flow.base}/api/v1/tasks/${flow.taskId}/threads/${id}/request-count`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ request: { in: '#2', messages: ['#6'] } }) })
    expect([dry.status, await dry.json()]).toEqual([200, expect.objectContaining({ before: expect.objectContaining({ requests: 4 }), after: expect.objectContaining({ requests: 3 }) })])
    expect(await stored(id)).toEqual(stands)
    // Several are counted as a whole, with what would be refused by its number.
    const all = await fetch(`${flow.base}/api/v1/tasks/${flow.taskId}/threads/${id}/request-count`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ requests: [{ in: '#2', messages: ['#6'] }, { in: '#2', messages: ['#99'] }, { in: '#3', messages: [ids[0]] }] }) })
    expect([all.status, await all.json()]).toEqual([200, expect.objectContaining({ after: expect.objectContaining({ requests: 3, loose: 0 }), refused: [{ group: 2, message: '#99', why: expect.stringContaining('#99 is no message of his') }] })])
    expect(await stored(id)).toEqual(stands)
    for (const [bad, why] of [[{ in: '#6' }, '#6 is given no title'], [[{ in: '#98', title: 'Pots' }, { in: '#99', title: 'x' }], '#98 is no message of his']] as const) {
      const no = await patch(bad, { latest: 'Never written' })
      expect([no.status, no.body]).toEqual([400, expect.stringContaining(`request: ${why}`)])
    }
    expect((await titles())[4]).toBeNull()
    expect(await bare()).toEqual(before)
  }, 90_000)

  it('(d) off, the line may not say it and nothing is stored', async () => {
    await setTag(true, { ...FLAGS, threads_request_response: false })
    await vi.waitFor(() => { expect(requestResponseNow()).toBe(false) }, { timeout: 5000 })
    await say('The pots again: how deep?', id)
    await questionAfter(await turnEnds(await cliTakes(), `In pots, 10 cm.\n\n<walnut-card thread="${id}" state="answered" same="#5" asks="How deep in pots?"/>`))
    await vi.waitFor(async () => { expect((await stored(id)).messages).toHaveLength(7) }, { timeout: 10_000, interval: 200 })
    expect((await stored(id)).messages.at(-1)).not.toMatchObject({ asks: expect.anything() })
    expect(await questions(id)).toEqual([1, 1, 1, 2, 1, 1])
    expect(await served(id)).not.toHaveProperty('requests')
  }, 90_000)
})
