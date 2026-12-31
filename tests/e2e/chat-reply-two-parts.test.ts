/**
 * One turn that says two things on one thread, each drawn as a card of its own in the chat: the store keeps them as one answer
 * (src/core/org/turn-words.ts joined), and his Reply from the last card reads that answer, as he has read down to its end
 * (2026-12-26: a card whose words are a part of it named nothing, and the answer asked him for ever, though he replied on both).
 * From the first card it reads nothing, as there is more of the answer below, and his words stand under that card. The real turn end over the real store, the CLI
 * faked; the cards and the send are the chat's own (chat-thread-card-model.ts, chat-card-reply-model.ts). Invented garden data.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-chat-reply-two-parts'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { LIVE_THREADS_FLAGS } from '../helpers/live-threads-flags.js'
import { readThreads } from '../../src/core/org/threads-store.js'
import { prepareThreadCapture } from '../../src/core/org/thread-capture.js'
import { boxOfWire, boxWire } from '../../src/core/org/box-ref.js'
import { status5Of } from '../../src/core/org/thread-status5.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'
import { replyTargetOf, sentRepliesOf } from '../../web/src/components/sessions/chat-card-reply-model'
import { saidKeysOf, type PartRow } from '../../web/src/components/sessions/chat-card-stored-reply'
import { partStandingOf } from '../../web/src/components/sessions/chat-thread-card-model'
import { cardOf, cliTakes, flow, of, questionAfter, resultEnds, say, setTag, startFlow, stopFlow, stopHook, streamMessage } from '../helpers/reply-card-flow.js'

const SID = '5e55104a-0000-4000-8000-0000000f0c26'
const NONE: ReadonlySet<string> = new Set()
type Served = Parameters<typeof replyTargetOf>[0]
const served = (t: OrgThread): Served => ({ ...t, status5: status5Of(t as never, Date.now()) }) as never
const repliesIn = (t: OrgThread) => t.messages.flatMap((m) => (m as { replies?: Array<{ id: string; text: string; at: string }> }).replies ?? [])
const unread = (t: OrgThread): string[] => { const m = status5Of(t as never, Date.now()).messages; return repliesIn(t).filter((r) => m[r.id] === 'read').map((r) => r.text) }

beforeAll(async () => {
  await startFlow({ sid: SID, title: 'Gate helper', project: 'Garden' })
  await setTag(true, { ...LIVE_THREADS_FLAGS })
}, 40_000)
afterAll(stopFlow)

/** A turn that says `first`, is sent on by its Stop check, and says `then`, both on the thread of his question; each part's row time. */
async function twoParts(ask: string, first: string, then: string) {
  await say(ask)
  const rows = await cliTakes(), id = await cardOf(rows[0])
  const written = (words: string) => `${words}\n\n<walnut-card thread="${id}" state="answered"/>`
  const at: string[] = []
  await streamMessage(written(first), rows); at.push(new Date().toISOString())
  await stopHook(written(first).slice(-400))
  await streamMessage(written(then), rows); at.push(new Date().toISOString())
  flow.statusAnswer = 'FOR_USER_STATE: working\nFOR_USER_NOW: Gate.'
  await questionAfter(await resultEnds(rows, written(then)))
  const read = async () => of((await readThreads(flow.taskId)).threads, id)!
  await vi.waitFor(async () => { expect(repliesIn(await read()).map((r) => r.text)).toEqual([`${first}\n\n${then}`]) }, { timeout: 10_000, interval: 200 })
  /** The row of part `k` as the chat has it: with what the turn's end wrote down (reply-thread-index.ts), or from before that reached it (`told` false). */
  const rowOf = (t: Served, k: number, told = true): PartRow => {
    const { at: turnAt, replies } = (t as unknown as OrgThread).turnWrites!.at(-1)!, filed = told ? { turnAt, replies } : {}
    return { at: at[k]!, streaming: false, ...filed, below: at.slice(k + 1).flatMap((x) => saidKeysOf(t, { at: x, streaming: false, ...filed })) }
  }
  /** His Reply from the card of part `k`, sent as the card names it. */
  const reply = async (k: number, his: string) => {
    const t = served(await read())
    const s = partStandingOf(t, NONE, Date.now(), rowOf(t, k), { closed: true }, true)
    const target = replyTargetOf(t, NONE, Date.now(), s.answer?.box ?? null, s.answer?.replies ?? s.replies, at[k])
    const cap = await prepareThreadCapture({ task: { id: flow.taskId, threads_on: true } as never, message: his, inChat: true, threadId: id, box: boxOfWire(boxWire(target.box!) as never)! } as never)
    await cap!.commit({ told: false })
    return (await read()).messages.find((m) => m.text === his)!
  }
  /** Which of the two cards his words stand under once the page is opened anew: only the last names the answer. */
  const under = async (his: string) => {
    const t = served(await read()), r = repliesIn(t as never)[0]!
    return at.flatMap((x, k) => (sentRepliesOf(t, { at: x, box: null, nextAt: at[k + 1], replies: k ? [{ id: r.id, at: r.at }] : [] }, `card-${k}`, new Map()).some((y) => y.m.text === his) ? [k] : []))
  }
  /** What the foot of each of the two cards says once the page is opened anew. */
  const feet = async (told = true) => {
    const t = served(await read())
    return at.map((_x, k) => partStandingOf(t, NONE, Date.now(), rowOf(t, k, told), { closed: true }, true).foot)
  }
  return { read, reply, under, feet }
}

describe('a turn that says two things on one thread', () => {
  it('his Reply on the last card reads the whole answer', async () => {
    const PARTS = ['The parts for the gate came this morning.', 'Two of them are the wrong size, so I ordered new ones.'] as const
    const t = await twoParts('How far is the gate?', ...PARTS)
    expect(unread(await t.read())).toHaveLength(1)
    expect(await t.feet()).toEqual(['kept', 'ack'])
    // Till the row has heard what its turn filed, neither card is read, whatever he did.
    expect(await t.feet(false)).toEqual(['kept', 'kept'])
    const his = await t.reply(1, 'Which hinge do they fit?')
    expect((his as { replyTo?: { id: string } }).replyTo?.id).toBe(repliesIn(await t.read())[0]!.id)
    expect(unread(await t.read())).toEqual([])
    // The first card's words are all in the answer he read: it asks for no Acknowledge of its own (2026-12-26).
    expect(await t.feet()).toEqual(['read', 'read'])
    expect(await t.feet(false)).toEqual(['kept', 'kept'])
  }, 90_000)

  it('his Reply on the first card reads nothing and names nothing; on the last one after it, all of it', async () => {
    const PARTS = ['The hinges are oiled and turn freely.', 'The latch still sticks when it rains.'] as const
    const t = await twoParts('And the hinges?', ...PARTS)
    const first = await t.reply(0, 'Which oil is it?')
    expect((first as { replyTo?: unknown }).replyTo).toBeUndefined()
    expect(await t.under('Which oil is it?'), 'on the card he replied on, and on no other').toEqual([0])
    expect(unread(await t.read())).toHaveLength(1)
    await t.reply(1, 'Put a cover over it.')
    expect(await t.under('Put a cover over it.')).toEqual([1])
    expect(await t.under('Which oil is it?'), 'still there').toEqual([0])
    expect(unread(await t.read())).toEqual([])
  }, 90_000)
})
