/**
 * His messages answered in a later turn get that answer, on a real server with only the CLI faked
 * (threads_reply_is_card with threads_reply_said; src/core/org/thread-answer-earlier.ts lastFullAt,
 * src/core/org/reply-part-answers.ts continuedOf).
 *
 * 2026-12-20, the defect: he sent three messages within one minute while a turn ran, each in a card of
 * its own. The node merged them into his matter and held the work with a working line, in a turn a
 * subtask's report started; a later turn, started by another report, answered all three item by item
 * with continues="#first". None of them got an answer: the working line's words, the reply itself as
 * the card's description, were read as the thread's last full reply, so nothing before them was owed
 * an answer, and the turn's window held none of them (an earlier turn had read them). Where the first
 * held holding words, continues naming it did not fill them while the newer two waited. Both ways his
 * newest message still waited, and the status answer's reminder "no part of your reply answered it"
 * came back after every turn. Invented garden data.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-reply-answer-later-turn'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { readThreads } from '../../src/core/org/threads-store.js'
import { replyIsCardNow } from '../../src/core/org/reply-is-card-switch.js'
import { replySaidNow } from '../../src/core/org/reply-said-switch.js'
import { waitsForAnswer } from '../../src/core/org/thread-answer-facts.js'
import { answerInReply } from '../../src/core/sessions/status-thread-line.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'
import { cardOf, cardsOf, cliTakes, flow, mergesThread, noticeTurnEnds, questionAfter, say, setTag, startFlow, stopFlow, turnEnds } from '../helpers/reply-card-flow.js'

const SID = '5e55104a-0000-4000-8000-0000000fa7e1'
const FLAGS = { threads_kept_by_walnut: true, threads_one_matter: true, threads_reply_is_card: true, threads_requests: true, threads_reply_said: true, threads_layers: true, threads_card_stream: true }
const NOTICE = '[walnut] A teammate task says: the soil test came back; carry on with your own plan.'
/** Holding words that carry news: they read on their own, as a working line's often do. */
const NEWS = 'The frame rebuild is stopped: the change stays on a local branch, in no review. The soil readings came back at pH 6.5, which suits the bed; the crop timing is next.'

const card = (attrs: string) => `<walnut-card ${attrs}/>`
const home = async (id: string): Promise<OrgThread> => (await readThreads(flow.taskId)).threads.find((t) => t.id === id)!

/** He opens a matter and the node answers it in full: the thread his next messages are merged into. */
async function matter(ask: string, answer: string): Promise<string> {
  await say(ask)
  const rows = await cliTakes()
  const id = await cardOf(rows[0])
  await questionAfter(await turnEnds(rows, `${answer}\n\n${card(`thread="${id}" state="answered"`)}`))
  return id
}

/** He types three messages in one minute: the first starts a turn, the other two reach the CLI while it runs. */
async function threeInAMinute(asks: readonly string[]): Promise<Awaited<ReturnType<typeof cliTakes>>[]> {
  const rows: Awaited<ReturnType<typeof cliTakes>>[] = []
  for (const q of asks) { await say(q); rows.push(await cliTakes()) }
  return rows
}

/** The session opens a card for each of `rows` it read and joins it into `into`, by its calls (a card line's merge= merges nothing). */
async function joinsInto(rows: Awaited<ReturnType<typeof cliTakes>>, into: string): Promise<void> {
  for (const x of await cardsOf(rows)) await mergesThread(x, into)
}

/** A later turn a subtask's report started answers the three item by item, its line naming the first. */
async function answeredByReport(id: string, asks: readonly string[], items: readonly string[]): Promise<void> {
  const first = (await home(id)).messages.find((m) => m.text === asks[0])?.req
  expect(first, 'his first message has its request number').toBeTypeOf('number')
  const table = `Your three messages, answered:\n\n| # | Where it stands |\n|---|---|\n${items.map((w, i) => `| #${first! + i} | ${w} |`).join('\n')}`
  await questionAfter(await noticeTurnEnds(NOTICE, `${table}\n\n${card(`thread="${id}" state="answered" continues="#${first}"`)}`))
}

/** Each of his messages holds the answer, none waits, and the status answer's reminder has nothing to say. */
async function allAnswered(id: string, asks: readonly string[], words: string): Promise<void> {
  await vi.waitFor(async () => {
    const t = await home(id)
    for (const q of asks) {
      const m = t.messages.find((x) => x.text === q)!
      expect(m.answer?.interim, `${q}: holds no holding words, got ${JSON.stringify(m.answer)}`).toBeFalsy()
      expect(m.answer?.text ?? '', `${q}: holds the answer`).toContain(words)
      expect(waitsForAnswer(t, m), `${q}: waits no more`).toBe(false)
    }
    expect(answerInReply(t, { state: 'answered' }), 'the status answer is not sent back to answer it again').toBe(false)
  }, { timeout: 10_000, interval: 250 })
}

describe('his messages answered in a later turn get that answer', () => {
  beforeAll(async () => {
    await startFlow({ sid: SID, title: 'Bed planning helper', project: 'Garden' })
    await setTag(true, FLAGS)
    await vi.waitFor(() => { expect(replyIsCardNow() && replySaidNow()).toBe(true) }, { timeout: 5000 })
  }, 60_000)
  afterAll(stopFlow)

  it('read by a turn that spoke elsewhere, merged in and held by a working line: the report turn\'s answer goes under all three', async () => {
    const id = await matter('Which kale suits the west bed?', 'Curly kale suits the west bed: it takes the wind.')
    const other = await matter('Separately, which mulch for the dahlias?', 'Straw mulch suits the dahlias.')
    const asks = ['Stop the frame rebuild for now, it is too big.', 'By frames I mean one per bed, added as needed.', 'Waiting is fine as long as the kale crops in the end.']
    const rows = await threeInAMinute(asks)
    const cards = await cardsOf(rows.flat())
    // The turn that took them speaks for the dahlias only.
    await questionAfter(await turnEnds(rows.flat(), `The dahlia straw goes 5 cm deep.\n\n${card(`thread="${other}" state="answered"`)}`))
    // A subtask's report starts the next turn: it merges the three into his matter and holds the work.
    for (const x of cards) await mergesThread(x, id)
    await questionAfter(await noticeTurnEnds(NOTICE, `${NEWS}\n\n${card(`thread="${id}" state="working"`)}`))
    const held = await home(id)
    expect(held.state).toBe('working')
    expect(held.replyIs, 'the working line\'s words are the card\'s description').toBe('reply')
    for (const q of asks) expect(held.messages.find((m) => m.text === q)?.answer, `${q}: no answer yet`).toBeUndefined()
    await answeredByReport(id, asks, ['Stopped; it stays on a local branch.', 'One frame per bed, added as the plants grow.', 'The kale crops within ten days of planting out.'])
    await allAnswered(id, asks, 'One frame per bed')
  }, 180_000)

  it('the first one held by holding words, named by continues: its holding words are filled with the others\' answer', async () => {
    const id = await matter('Which peas suit the east bed?', 'Sugar snaps suit the east bed.')
    const asks = ['Stop the net rebuild for now, it is too big.', 'By nets I mean one per row.', 'Fine as long as the peas climb in the end.']
    const rows = await threeInAMinute(asks)
    // The turn of the first merges it while the other two are still in line, and holds the work.
    await joinsInto(rows[0], id)
    await questionAfter(await turnEnds(rows[0], `${NEWS}\n\n${card(`thread="${id}" state="working"`)}`))
    expect((await home(id)).messages.find((m) => m.text === asks[0])?.answer?.interim).toBe(true)
    // The next turn takes the two others, merges them and holds again.
    await joinsInto([...rows[1], ...rows[2]], id)
    await questionAfter(await turnEnds([...rows[1], ...rows[2]], `Still measuring the rows before I answer the last two.\n\n${card(`thread="${id}" state="working"`)}`))
    await answeredByReport(id, asks, ['Stopped; it stays on a local branch.', 'One net per row, pegged at both ends.', 'The peas climb by June.'])
    await allAnswered(id, asks, 'One net per row')
  }, 180_000)

  // 2026-12-22, the defect: a queue row whose note names no thread was read as taken, so the turn's end put his two
  // waiting messages on the thread its line wrote, or, with no line, removed them, before the session had read them.
  for (const [how, line] of [['a line on one thread', true], ['no line', false]] as const) {
    it(`a turn that ends with ${how} while two of his messages wait in line: both stay his chat, and thread_create takes each later`, async () => {
      const crop = line ? 'beans' : 'squash'
      const asks = [`Which stakes suit the ${crop}?`, `How far apart do the ${crop} go?`, `When do the ${crop} come out?`]
      const rows = await threeInAMinute(asks)
      const first = line ? await cardOf(rows[0]![0]!) : undefined
      await questionAfter(await turnEnds(rows[0]!, `Hazel stakes suit the ${crop}.${first ? `\n\n${card(`thread="${first}" state="answered"`)}` : ''}`))
      const { threads } = await readThreads(flow.taskId)
      const on = (q: string) => threads.filter((t) => t.messages.some((m) => m.text === q)).map((t) => ({ chat: !!t.chatOnly, texts: t.messages.map((m) => m.text) }))
      // The end has placed what it read: the first is on its card, or left as chat with no thread.
      expect(on(asks[0]!)).toEqual(first ? [{ chat: false, texts: [asks[0]] }] : [])
      for (const q of asks.slice(1)) expect(on(q), `${q}: still held as his chat, alone`).toEqual([{ chat: true, texts: [q] }])
      for (const [i, id] of (await cardsOf([...rows[1]!, ...rows[2]!])).entries()) {
        const t = await home(id)
        expect(t.chatOnly, 'a card now').toBeUndefined()
        expect(t.messages.map((m) => m.text)).toEqual([asks[i + 1]])
      }
      // Their own turn answers them, so nothing of this case waits in the next.
      await questionAfter(await turnEnds([...rows[1]!, ...rows[2]!], `A hand apart for the ${crop}, and they come out in September.`))
    }, 180_000)
  }
})
