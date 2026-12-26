/**
 * One reply that answers two of his questions on one card, each block with its own opening, words and line (2026-12-26:
 * only the first block was on the card, the other's words on none, while its Request went on waiting). On a real server with
 * only the CLI faked: the Stop check lets the reply end, each answer is a reply under its own Request, unread, and nothing
 * waits any more. Invented garden data.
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
})
