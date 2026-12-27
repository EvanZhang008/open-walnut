/**
 * One reply that answers two of his questions on one card, each block with its own opening, words and line (2026-12-26:
 * only the first block was on the card, the other's words on none, while its Request went on waiting). On a real server with
 * only the CLI faked: the Stop check lets the reply end, each answer is a reply under its own Request, unread, and nothing
 * waits any more. The same with a decision or a line that only closes the card below the answers, and what the chat draws of
 * such a reply is what the card keeps. Invented garden data.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-reply-card-blocks'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { readThreads } from '../../src/core/org/threads-store.js'
import { replyIsCardNow } from '../../src/core/org/reply-is-card-switch.js'
import { threadsRequestsNow } from '../../src/core/org/thread-requests-switch.js'
import { CARD_TAG_NAME, cardOpenLine } from '../../src/lib/card-tag.js'
import { chatCards } from '../../src/lib/card-chat-pieces.js'
import { cardOf, cliTakes, flow, of, questionAfter, say, setTag, startFlow, stopFlow, stopHook, turnEnds } from '../helpers/reply-card-flow.js'

const FLAGS = { every_experiment: true, inbox_needs_threads: false, router_chat_sources: false, threads_kept_by_walnut: true, threads_one_matter: true, threads_reply_is_card: true, threads_requests: true, threads_card_stream: true, threads_request_response: true }
const PUMP = 'The pond pump has run since noon.', FILTER = 'The filter was cleaned this morning.', SEAL = 'It takes the 40 mm seal.'
type Kept = { id: string; req?: number; replies?: Array<{ text: string; acted?: unknown; kind: string }>; text: string }

describe('two answers for one card in one reply', () => {
  beforeAll(async () => {
    await startFlow({ sid: '5e55104a-0000-4000-8000-0000000f0d77', title: 'Pond helper', project: 'Garden' })
    await setTag(true, FLAGS)
    await vi.waitFor(() => { expect(threadsRequestsNow() && replyIsCardNow()).toBe(true) }, { timeout: 5000 })
  }, 60_000)
  afterAll(stopFlow)

  it('each is a reply under the Request its own line names, unread, and the Stop check lets the reply end', async () => {
    await say('Is the pond pump running?')
    const first = await cliTakes(), card = await cardOf(first[0]!)
    const line = (more: string) => `<${CARD_TAG_NAME} thread="${card}" state="done" latest="Pond: looked at"${more}/>`
    await questionAfter(await turnEnds(first, [cardOpenLine(card), PUMP, line('')].join('\n')))
    await say('And is the filter clean?', card)
    await questionAfter(await turnEnds(await cliTakes(), 'Let me look at the filter first.'))
    await say('Which seal does it take?', card)
    const rows = await cliTakes()
    const kept = async () => of((await readThreads(flow.taskId)).threads, card)!.messages as unknown as Kept[]
    const his = async (words: string) => (await kept()).find((m) => m.text.includes(words))!
    const [older, newer] = [(await his('filter clean')).req, (await his('Which seal')).req]
    expect(older).not.toBe(newer)
    const reply = ['Both are settled.', [cardOpenLine(card), FILTER, line(` continues="#${older}"`)].join('\n'), [cardOpenLine(card), SEAL, line(` continues="#${newer}"`)].join('\n')].join('\n\n')
    expect((await stopHook(reply)).reason ?? '').not.toContain(card)
    await questionAfter(await turnEnds(rows, reply))
    await vi.waitFor(async () => { expect((await his('Which seal')).replies?.map((r) => r.text)).toEqual([SEAL]) }, { timeout: 10_000, interval: 200 })
    expect((await his('filter clean')).replies?.map((r) => r.text).at(-1)).toBe(FILTER)
    expect((await kept()).flatMap((m) => m.replies ?? []).filter((r) => [FILTER, SEAL].includes(r.text) && r.acted)).toEqual([])
  }, 90_000)

  type Row = Awaited<ReturnType<typeof cliTakes>>
  const kept = async (card: string) => of((await readThreads(flow.taskId)).threads, card) as unknown as { state: string; reply?: string; closed?: unknown; messages: Kept[] }
  const reqOf = async (card: string, words: string) => (await kept(card)).messages.find((m) => m.text.includes(words))!.req!
  const answers = async (card: string, req: number) => (await kept(card)).messages.filter((m) => m.req === req).flatMap((m) => (m.replies ?? []).map((r) => `${r.kind}: ${r.text}`))
  const block = (card: string, words: string, attrs: string) => [cardOpenLine(card), words, `<${CARD_TAG_NAME} thread="${card}" ${attrs}/>`].join('\n')
  const drawn = (reply: string) => chatCards(reply)!.pieces.flatMap((p) => (p.kind === 'card' ? [p.text] : []))
  /** A new card with an answered question, then these two of his, the last not read by any turn yet. */
  async function asked(subject: string, one: string, two: string): Promise<{ card: string; rows: Row; nums: [number, number] }> {
    await say(`Is the ${subject} in order?`)
    const first = await cliTakes(), card = await cardOf(first[0]!)
    await questionAfter(await turnEnds(first, block(card, `The ${subject} is in order.`, `state="done" latest="${subject}: looked at"`)))
    await say(one, card)
    await questionAfter(await turnEnds(await cliTakes(), 'Let me look first.'))
    await say(two, card)
    const rows = await cliTakes()
    return { card, rows, nums: [await reqOf(card, one), await reqOf(card, two)] }
  }

  it('two answers, then a decision: each answer is under its Request, and the question he reads is the decision\'s own words', async () => {
    const { card, rows, nums } = await asked('greenhouse', 'Is its heater on?', 'And are its vents shut?')
    const HEATER = 'The heater runs at night only.', VENTS = 'The vents are shut since Monday.', ASK = 'One pane is cracked. Shall I order a new one?'
    const reply = [
      block(card, HEATER, `state="done" continues="#${nums[0]}" latest="Greenhouse: heater"`), block(card, VENTS, `state="done" continues="#${nums[1]}" latest="Greenhouse: vents"`),
      block(card, ASK, 'state="needs" ask="Order a new pane?" options="Order it; Wait" kind="user_own" why="He asked to choose the pane himself" latest="Greenhouse: a pane"'),
    ].join('\n\n')
    await questionAfter(await turnEnds(rows, reply))
    await vi.waitFor(async () => { expect(await kept(card)).toMatchObject({ state: 'needs', reply: ASK }) }, { timeout: 10_000, interval: 200 })
    expect((await answers(card, nums[0])).at(-1)).toBe(`answer: ${HEATER}`)
    expect(await answers(card, nums[1])).toEqual([`answer: ${VENTS}`, `ask: ${ASK}`])
    expect(drawn(reply)).toEqual([HEATER, VENTS, ASK])
  }, 90_000)

  it('an answer, then a line that only closes the card on his words: the answer is kept and the card is closed', async () => {
    const { card, rows, nums } = await asked('tool shed', 'Is its lock oiled?', 'Fine, close it please')
    const LOCK = 'The lock was oiled on Friday.'
    const reply = [block(card, LOCK, `state="done" continues="#${nums[0]}" latest="Shed: lock"`), `<${CARD_TAG_NAME} thread="${card}" state="done" words="close it please"/>`].join('\n\n')
    expect((await stopHook(reply)).reason ?? '').not.toContain(card)
    await questionAfter(await turnEnds(rows, reply))
    await vi.waitFor(async () => { expect((await kept(card)).closed).toBeTruthy() }, { timeout: 10_000, interval: 200 })
    expect((await answers(card, nums[0])).at(-1)).toBe(`answer: ${LOCK}`)
  }, 90_000)
})
