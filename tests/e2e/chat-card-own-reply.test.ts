/**
 * A card in the chat says of its reply what the server says of it, and finds that reply by its id (src/core/org/reply-thread.ts
 * ReplyThread.replies), through a real turn end, the history route a page loads, and the threads it reads:
 *  - news said while the work goes on (a wip line that does not say needs="nothing") is his to read there too;
 *  - a question asked again in new words says that it was, never that he acknowledged it.
 * Only the CLI is faked. The cards are the chat's own models. Invented garden data.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-chat-card-own-reply'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { LIVE_THREADS_FLAGS } from '../helpers/live-threads-flags.js'
import { chatCards } from '../../src/lib/card-chat-pieces.js'
import type { ReplyThread } from '../../src/core/org/reply-thread.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'
import { cardGreyOf } from '../../web/src/components/sessions/chat-thread-card-grey'
import { cardThreadsOf, filedOn, lightPartOf, partStandingOf } from '../../web/src/components/sessions/chat-thread-card-model'
import { ACK_WORD } from '../../web/src/components/org/stay-words'
import { cardOf, cliTakes, flow, questionAfter, say, setTag, startFlow, stopFlow, turnEnds } from '../helpers/reply-card-flow.js'

const SID = '5e55104a-0000-4000-8000-0000000f0d31'
const NONE: ReadonlySet<string> = new Set()
type Served = OrgThread & { status5: { thread: string; messages: Record<string, string>; ended?: Record<string, string> } }
type Row = { role: string; text: string; timestamp: string; msgId?: string; thread?: ReplyThread; wrote?: ReplyThread[]; within?: ReplyThread[] }
type Kept = { id: string; text: string; ask?: string }

beforeAll(async () => {
  await startFlow({ sid: SID, title: 'Shed helper', project: 'Garden' })
  await setTag(true, { ...LIVE_THREADS_FLAGS })
}, 60_000)
afterAll(stopFlow)

/** The thread as a page reads it. */
const thread = async (id: string): Promise<Served> => {
  const res = await fetch(`${flow.base}/api/v1/tasks/${flow.taskId}/threads`)
  return ((await res.json()) as { threads: Served[] }).threads.find((t) => t.id === id)!
}
const repliesIn = (t: OrgThread): Kept[] => t.messages.flatMap((m) => (m as { replies?: Kept[] }).replies ?? [])
/** The chat's rows as a page loads them. */
const rows = async (): Promise<Row[]> => ((await (await fetch(`${flow.base}/api/sessions/${flow.sid}/history`)).json()) as { messages: Row[] }).messages

/** The card of `thread` in the reply `written`, as a page opened now draws it. */
async function card(id: string, written: string) {
  const piece = chatCards(written)!.pieces.find((p) => p.kind === 'card' && p.thread === id) as Extract<NonNullable<ReturnType<typeof chatCards>>['pieces'][number], { kind: 'card' }>
  const all = await rows(), row = all.find((r) => r.role === 'assistant' && r.text.trim() === piece.text.trim())!, t = await thread(id)
  expect(row, `the row of: ${piece.text}`).toBeTruthy()
  const entry = filedOn(cardThreadsOf(row as never), id)
  const standing = partStandingOf(t as never, NONE, Date.now(), { at: row.timestamp, streaming: false, ...entry, of: piece.tag } as never, { words: piece.text, closed: true } as never, true)
  const light = lightPartOf(piece, piece.text, standing)
  const grey = cardGreyOf(light ? 'light' : standing.foot, { replied: standing.how === 'replied', pressed: false, read: standing.foot === 'read', acknowledged: standing.how === 'acknowledged', word: standing.word, mark: null, earlier: false, boxFiledAt: null, noBox: !!standing.noBox } as never)
  return { standing, grey, entry, light, t }
}
/** The answer of the store to his question that says `words`. */
const kept = async (id: string, words: string): Promise<Kept> => vi.waitFor(async () => {
  const r = repliesIn(await thread(id)).find((x) => x.text.includes(words))
  expect(r, words).toBeTruthy()
  return r!
}, { timeout: 15_000, interval: 200 })
const turn = async (rowsTaken: Awaited<ReturnType<typeof cliTakes>>, written: string) => {
  flow.statusAnswer = 'FOR_USER_STATE: working\nFOR_USER_NOW: The shed.'
  await questionAfter(await turnEnds(rowsTaken, written))
}

describe('a chat card and the server say one thing of one message', () => {
  it.each(['wip', 'snoozed'])('a %s line that does not say needs="nothing": bright, with an Acknowledge that reads that very reply', async (state) => {
    await say(`How far is the shed roof, ${state}?`)
    const taken = await cliTakes(), id = await cardOf(taken[0])
    const words = `Half of the roof boards are on (${state}).`, written = `${words}\n\n<walnut-card thread="${id}" state="${state}"${state === 'snoozed' ? ' until="3d"' : ''} latest="Half of the boards are on"/>`
    await turn(taken, written)
    const r = await kept(id, words), c = await card(id, written)
    expect(c.t.status5.messages[r.id], 'the server').toBe('read')
    expect(c.grey, 'the card is bright').toBeNull()
    expect(c.entry.replies).toEqual([r.id])
    expect(c.standing).toMatchObject({ foot: 'ack', said: { status: 'read' } })
    expect(c.standing.answer?.replies?.map((x) => x.id)).toEqual([r.id])
  }, 90_000)

  it('one that says needs="nothing" asks nothing of him, here and there', async () => {
    await say('And the shed floor?')
    const taken = await cliTakes(), id = await cardOf(taken[0]), words = 'I look at the floor next.'
    const written = `${words}\n\n<walnut-card thread="${id}" state="wip" needs="nothing" latest="The floor is next"/>`
    await turn(taken, written)
    const r = await kept(id, words), c = await card(id, written)
    expect(c.t.status5.messages[r.id]).toBe('acknowledged')
    expect(c.grey).toMatchObject({ labelled: false })
  }, 90_000)

  it.each([['said to be the same one', ' decision="same"', 'shed door'], ['with no word of which one it is', '', 'garden gate']])('a question asked again in new words, %s: the older card says so, or waits on, and never that he acknowledged it', async (_how, same, what) => {
    await say(`Which paint for the ${what}?`)
    const taken = await cliTakes(), id = await cardOf(taken[0])
    const ask = (q: string, words: string, options: string, of = '') => `${words}\n\n<walnut-card thread="${id}"${of} state="needs" ask="${q}" options="${options}" kind="user_own" why="The garden is the user's own" latest="${q}"/>`
    const FIRST = ask(`Which paint should the ${what} get?`, `Which paint should the ${what} get?`, 'Moss green; Slate blue')
    await turn(taken, FIRST)
    const first = await kept(id, `Which paint should the ${what} get`)
    const before = await card(id, FIRST)
    // Asked anew of the same Request, with other choices, by a turn he started with words about something else: nothing of his ends the older question, so it is over only where the line says it is that one.
    await say(`Water the beans by the ${what} at noon.`)
    const SECOND = ask(`Slate blue is washable: does the ${what} get it?`, `The slate blue paint can be washed, the moss green one cannot. Does the ${what} get it?`, 'Slate blue; Wait for a sample', ` request="#${(before.t.messages[0] as unknown as { req: number }).req}"${same}`)
    await turn(await cliTakes(), SECOND)
    await kept(id, 'can be washed')
    const c = await card(id, FIRST)
    expect(before.standing.said?.status).toBe('decide')
    expect(c.standing.how, 'he acknowledged nothing').not.toBe('acknowledged')
    expect(c.entry.replies).toEqual([first.id])
    if (same) {
      expect(c.t.status5.messages[first.id], 'over, as the server has it').toBe('acknowledged')
      expect(c.grey?.word ?? ACK_WORD, 'its word').toMatch(/^(?:Asked again|Asked again in new words|Replaced by a newer question)$/)
    } else {
      expect(c.t.status5.messages[first.id], 'nobody answered it: it waits beside the new one').toBe('decide')
      expect(c.grey, 'the card is bright').toBeNull()
    }
    expect((await card(id, SECOND)).standing.said?.status).toBe('decide')
  }, 120_000)
})
