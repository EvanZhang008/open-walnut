/**
 * Several questions of his on one thread, typed while a turn runs, each answered in its own turn:
 * each answer goes under the question its turn took, on a real server with only the CLI faked
 * (experiment threads_reply_is_card; src/core/org/reply-queued.ts).
 *
 * 2026-12-05, the defect: the line still queued for his second question fenced the whole thread, so
 * the first turn's answer was filed under nothing and the turn's read mark did not move; the next
 * turn's answer went under the first question and the last two shared the last answer (q1 got a2,
 * q2 and q3 got a3). The CLI here holds each line as the runner writes it into a running turn
 * (tests/helpers/reply-card-flow.ts cliTakes), and each turn ends on its own answer. Invented bakery data.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-reply-card-queued-questions'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import type { OrgThread } from '../../src/core/org/threads-model.js'
import { cardOf, cliAnswers, cliStarts, cliTakes, flow, noticeTurnEnds, resultEnds, say, setTag, startFlow, stopFlow, streamMessage, turnEnds, turnEndsBeforeRowsLeave } from '../helpers/reply-card-flow.js'
import { readThreads } from '../../src/core/org/threads-store.js'
import { cardView, hasThreadNews, shownToHim } from '../../src/core/org/thread-view.js'
import type { QueuedMessage } from '../../src/core/session-message-queue.js'
import { resolveThreadAnswers } from '../../src/core/org/thread-answers.js'
import { queueCardWrite } from '../../src/core/sessions/status-thread-carded.js'

const SID = '5e55104a-0000-4000-8000-0000000f0205'

async function thread(id: string): Promise<OrgThread> {
  const res = await fetch(`${flow.base}/api/v1/tasks/${flow.taskId}/threads`)
  expect(res.status).toBe(200)
  return ((await res.json()) as { threads: OrgThread[] }).threads.find((t) => t.id === id)!
}

const said = (id: string, a: string) => `${a}\n\n<walnut-card thread="${id}" state="answered" summary="${a.split('. ')[0]}"/>`

/**
 * He asks `asks[0]` in the chat; while that turn runs he types the rest on its card, one by one,
 * and the runner writes each into the running CLI. Then each turn ends on its own answer, in order.
 * `on`: a thread he asks the first one on (its card's Follow up). Answers the thread, and his messages
 * of this run, oldest first, with the answer each one holds.
 */
async function replay(asks: string[], answers: string[], on?: string, between?: () => Promise<unknown>): Promise<{ id: string; got: Array<{ text: string; answer?: string }> }> {
  await say(asks[0]!, on)
  const first = await cliTakes()
  const id = await cardOf(first[0]!)
  const held: QueuedMessage[][] = [first]
  for (const q of asks.slice(1)) {
    await say(q, id)
    held.push(await cliTakes())
  }
  const mine = async () => (await thread(id)).messages.filter((m) => asks.includes(m.text))
  // Each row is its message by id: the send filed his words under the id its row took (hint-send.ts rowId).
  expect((await mine()).map((m) => m.key)).toEqual(held.map((rows) => rows[0]!.id))
  for (let i = 0; i < asks.length; i++) {
    await turnEnds(held[i]!, said(id, answers[i]!))
    // Each turn's words are filed at its end, before the next turn ends (as a real model's turn takes its time).
    await vi.waitFor(async () => { expect((await mine()).filter((m) => m.answer).length).toBeGreaterThanOrEqual(i + 1) }, { timeout: 15_000, interval: 200 })
    await between?.()
  }
  return { id, got: (await mine()).map((m) => ({ text: m.text, ...(m.answer ? { answer: m.answer.text } : {}) })) }
}

beforeAll(async () => {
  await startFlow({ sid: SID, title: 'Bakery helper', project: 'Bakery' })
  await setTag(true, { threads_kept_by_walnut: true, threads_one_matter: true, threads_reply_is_card: true })
  await vi.waitFor(() => { }, { timeout: 5000 })
}, 40_000)

afterAll(stopFlow)

describe('questions queued while a turn runs: each gets its own turn\'s answer', () => {
  let oven = ''

  it('three questions: q1 gets a1, q2 a2, q3 a3', async () => {
    const asks = ['How many loaves for Saturday?', 'And how many rolls?', 'And is the seeded mix in?']
    const answers = ['Forty loaves for Saturday.', 'Sixty rolls, in four trays.', 'The seeded mix came on Monday.']
    const run = await replay(asks, answers)
    expect(run.got).toEqual(asks.map((text, i) => ({ text, answer: answers[i] })))
    oven = run.id
  }, 120_000)

  it('five more, the first typed on that thread\'s card: each answer under its own question', async () => {
    const asks = ['Which tray for the rye?', 'And for the spelt?', 'How hot is the oven?', 'When does it warm up?', 'Who closes the shop?']
    const answers = ['The rye goes on the top tray.', 'The spelt goes on the middle tray.', 'The oven runs at 230 degrees.', 'It warms up from five.', 'The late shift closes the shop.']
    // On the first run's card (in the chat when that run never named a thread, so this one stands alone).
    const run = await replay(asks, answers, oven || undefined)
    if (oven) expect(run.id).toBe(oven)
    expect(run.got).toEqual(asks.map((text, i) => ({ text, answer: answers[i] })))
  }, 180_000)

  // Review M2 round 1, part 2: the Threads read after each turn pairs answers from the chat; no later turn's part replaces one.
  it('the Threads read between every two turns: each answer still under its own question', async () => {
    const asks = ['How many baps for the cafe?', 'And how many scones?', 'And is the jam in?']
    const answers = ['Thirty baps for the cafe.', 'Forty scones, on two trays.', 'The jam came on Wednesday.']
    const run = await replay(asks, answers, undefined, () => resolveThreadAnswers(flow.taskId, { endedAt: new Date().toISOString() }))
    expect(run.got).toEqual(asks.map((text, i) => ({ text, answer: answers[i] })))
  }, 180_000)

  // Review M2 round 2: a later turn's part not filed under his answered question is the card's
  // description: the card's top line, whole, and the card is news for him again (in his sight).
  it('a later turn\'s words that go under no message of his: the card\'s top line, whole, and the card is news again', async () => {
    await say('How many rolls for the market?')
    const rows = await cliTakes()
    const id = await cardOf(rows[0]!)
    await turnEnds(rows, said(id, 'Ninety rolls for the market.'))
    await vi.waitFor(async () => { expect((await thread(id)).messages[0]?.answer?.text).toBe('Ninety rolls for the market.') }, { timeout: 15_000, interval: 200 })
    // A turn no message of his started (a teammate's notice) answers on the same thread.
    await noticeTurnEnds('<walnut-message kind="notification" from="Walnut">The baker confirmed the order.</walnut-message>', said(id, 'The baker confirmed: ninety rolls, ready at six.'))
    await vi.waitFor(async () => { expect((await readThreads(flow.taskId)).threads.find((t) => t.id === id)?.reply ?? '').toContain('ready at six') }, { timeout: 15_000, interval: 200 })
    const t = (await readThreads(flow.taskId)).threads.find((x) => x.id === id)!
    // His question keeps its own answer; the later words are the description, the card's top line whole.
    expect(t.messages[0]!.answer?.text).toBe('Ninety rolls for the market.')
    const view = cardView(t, new Set(), { reply: true })
    expect(view.summary).toMatchObject({ text: 'The baker confirmed: ninety rolls, ready at six.', by: 'node', whole: true })
    expect(view.summary.exchange).toBeUndefined()
    expect(hasThreadNews(t)).toBe(true)
    expect(shownToHim(t)).toBe(true)
  }, 120_000)

  // Review M2 round 2, R2-1 (W2): the Threads read keeps a turn's LAST message, and runs at every result
  // without waiting for the card write; the part from the turn's first message is that turn's own
  // words, told by the chat message the read filed (its id is one of the turn's), so it takes its place.
  it('a turn of two messages, the Threads read first: the part from its first message is the answer, not its last message', async () => {
    await say('How many pies for the fair?')
    const rows = await cliTakes()
    const id = await cardOf(rows[0]!)
    const part = 'Twelve pies for the fair, four of them apple.'
    await streamMessage(said(id, part), rows)
    await streamMessage('That is all for the fair.')
    // The read at the turn's result, before the card write (the helper's rows are stamped a moment ahead).
    const mine = async () => (await readThreads(flow.taskId)).threads.find((t) => t.id === id)!.messages[0]!
    // A read already running answers for itself and reads again after: asked until it filed.
    await vi.waitFor(async () => {
      await resolveThreadAnswers(flow.taskId, { endedAt: new Date(Date.now() + 60_000).toISOString() })
      expect((await mine()).answer?.text).toBe('That is all for the fair.')
    }, { timeout: 15_000, interval: 200 })
    expect((await mine()).answer?.msgId).toMatch(/^msg-/)
    await resultEnds(rows, 'That is all for the fair.')
    await vi.waitFor(async () => { expect((await mine()).answer).toMatchObject({ text: part, part: true }) }, { timeout: 15_000, interval: 200 })
  }, 120_000)
})

// 2026-12-05, the live card's recording (D1): one rule says whether the turn saw his message, the
// CLI took its queue row (org/reply-queued.ts), and both the words and the line ask it.
describe('a turn that ends before his message\'s row leaves the queue', () => {
  it('the CLI took the row: the line applies (the thread reads answered), the words go under his message', async () => {
    await say('How many buns for the picnic?')
    const rows = await cliTakes()
    const id = await cardOf(rows[0]!)
    await turnEndsBeforeRowsLeave(rows, said(id, 'Twenty buns for the picnic.'))
    await vi.waitFor(async () => {
      const t = await thread(id)
      expect(t.messages[0]!.answer).toMatchObject({ text: 'Twenty buns for the picnic.', part: true })
      expect(t.state).toBe('answered')
    }, { timeout: 15_000, interval: 200 })
    await cliAnswers(rows)
  }, 60_000)

  it('his next message still in line: the line is refused and that message stays unanswered, the taken one gets the words', async () => {
    await say('How many tarts for the picnic?')
    const first = await cliTakes()
    const id = await cardOf(first[0]!)
    await say('And are the plums ripe?', id)
    const before = (await thread(id)).state
    await turnEndsBeforeRowsLeave(first, said(id, 'Eight tarts for the picnic.'))
    await vi.waitFor(async () => {
      const t = await thread(id)
      expect(t.messages.find((m) => m.text === 'How many tarts for the picnic?')?.answer).toMatchObject({ text: 'Eight tarts for the picnic.', part: true })
    }, { timeout: 15_000, interval: 200 })
    const t = await thread(id)
    expect(t.messages.find((m) => m.text === 'And are the plums ripe?')?.answer).toBeUndefined()
    expect(t.state).toBe(before)
    await cliAnswers(first)
    // The row still in line is the next turn's.
    const second = await cliTakes()
    await turnEnds(second, said(id, 'The plums ripen next week.'))
    await vi.waitFor(async () => { expect((await thread(id)).messages.find((m) => m.text === 'And are the plums ripe?')?.answer?.text).toBe('The plums ripen next week.') }, { timeout: 15_000, interval: 200 })
  }, 90_000)
})

// 2026-12-28, main CI: a turn's words are filed a moment after its end is heard, and the CLI takes his next
// question in that moment. Read then, that question was no longer waiting, and it got the finished turn's
// answer (providers/lines-taken-since.ts). The write is held here, so the CLI is always first.
describe('the CLI takes his next question before the finished turn\'s words are filed', () => {
  /** Every card write of the session waits behind this one, until the answer is called. */
  const holdWrites = (): (() => void) => {
    let go!: () => void
    const held = new Promise<void>((r) => { go = r })
    void queueCardWrite(SID, () => held)
    return go
  }
  /** Each question with every reply stored under it: its answer, and the replies its card draws. */
  const answersOn = async (id: string) => Object.fromEntries((await readThreads(flow.taskId)).threads.find((t) => t.id === id)!.messages
    .map((m) => [m.text, [...new Set([...(m.answer ? [m.answer.text] : []), ...(m.replies ?? []).map((r) => r.text)])]]))
  /** The write of a turn's end filed its words (`part`), and every write before now is over. */
  const filed = async (id: string, question: string, answer: string) => {
    await vi.waitFor(async () => {
      expect((await readThreads(flow.taskId)).threads.find((t) => t.id === id)!.messages.find((m) => m.text === question)?.answer).toMatchObject({ text: answer, part: true })
    }, { timeout: 15_000, interval: 100 })
    await queueCardWrite(SID, async () => {})
  }

  it('one end: its answer stays under the question it read, the next question waits for its own', async () => {
    const [q1, q2] = ['How many eclairs for the club?', 'And how many macarons?']
    const [a1, a2] = ['Fifty eclairs for the club.', 'Ninety macarons, in three colours.']
    await say(q1)
    const first = await cliTakes()
    const id = await cardOf(first[0]!)
    await say(q2, id)
    const second = await cliTakes()
    const go = holdWrites()
    await turnEnds(first, said(id, a1))
    cliStarts(second)
    go()
    await filed(id, q1, a1)
    expect(await answersOn(id)).toEqual({ [q1]: [a1], [q2]: [] })
    await turnEnds(second, said(id, a2))
    await filed(id, q2, a2)
    expect(await answersOn(id)).toEqual({ [q1]: [a1], [q2]: [a2] })
  }, 90_000)

  it('three ends before the first is filed: each answer under its own question', async () => {
    const asks = ['How many waffles for the stand?', 'And how many crepes?', 'And is the syrup in?']
    const answers = ['Sixty waffles for the stand.', 'Forty crepes, half of them plain.', 'The syrup came on Friday.']
    await say(asks[0]!)
    const held = [await cliTakes()]
    const id = await cardOf(held[0]![0]!)
    for (const q of asks.slice(1)) { await say(q, id); held.push(await cliTakes()) }
    const go = holdWrites()
    for (let i = 0; i < asks.length; i++) await turnEnds(held[i]!, said(id, answers[i]!))
    go()
    await filed(id, asks[2]!, answers[2]!)
    expect(await answersOn(id)).toEqual(Object.fromEntries(asks.map((q, i) => [q, [answers[i]]])))
  }, 90_000)
})
