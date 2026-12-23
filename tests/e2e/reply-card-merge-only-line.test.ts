/**
 * One turn, two messages: the first answers his new question above a state line on the thread opened
 * for it, the second (after the Stop check asked to place that thread) holds only a merge line for
 * it. On a real server with only the CLI faked (src/core/org/reply-card.ts applyReplyCards).
 *
 * Before the fix the merge-only line of the last message shadowed the first message's line for the
 * same thread (the newest line per thread won, whatever it carried), so the merge moved his question
 * with no reply and no answer: the answer was stored nowhere. A merge line says no state and no
 * words; it never shadows a state line. A card line's merge= with no words of his merges nothing now
 * (explicit open, always on: thread-agent-files-switch.ts mergeLineRefused; merges are calls), so the
 * kept line is written on its own thread: its state, latest and answer land under his request there,
 * and the target is untouched. Guards: the same with threads_reply_said off; a last message whose own
 * state line names the target (that one still wins there); a wordless line of the target's own beside
 * the merge; a close line of the thread beside the merge never closes the target; a last message whose
 * own state line names the thread (it still wins). Invented garden data.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-reply-card-merge-only-line'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { readThreads } from '../../src/core/org/threads-store.js'
import { requestsOf } from '../../src/core/org/thread-requests.js'
import { replySaidNow } from '../../src/core/org/reply-said-switch.js'
import { replyIsCardNow } from '../../src/core/org/reply-is-card-switch.js'
import { threadsRequestsNow } from '../../src/core/org/thread-requests-switch.js'
import { cardOf, cliTakes, flow, of, questionAfter, resultEnds, say, setTag, startFlow, stopFlow, stopHook, streamMessage, turnEnds } from '../helpers/reply-card-flow.js'

const SID = '5e55104a-0000-4000-8000-0000000f0d17'
const FLAGS = { threads_kept_by_walnut: true, threads_one_matter: true, threads_reply_is_card: true, threads_requests: true }
const SUMMER = 'Turn the compost heap every 2 weeks in summer, when it runs warm.'

const thread = async (id: string) => of((await readThreads(flow.taskId)).threads, id)!
const shape = async (id: string) => requestsOf(await thread(id)).map((r) => ({ no: r.no, replies: r.replies.map((x) => x.kind) }))
const heldBy = async (id: string, words: string) => (await thread(id)).messages.find((m) => m.answer?.text === words)

/** His question on a thread of its own, and the thread Walnut opened for it. */
async function asksApart(text: string, home: string) {
  await say(text)
  const rows = await cliTakes()
  const id = await cardOf(rows[0])
  expect(id).not.toBe(home)
  return { rows, id }
}

/** The turn: `first` streams, the Stop check reads it, the turn ends on `last`. */
async function twoMessages(rows: Awaited<ReturnType<typeof cliTakes>>, first: string, last: string) {
  await streamMessage(first, rows)
  await stopHook(first.slice(-400))
  await streamMessage(last)
  await questionAfter(await resultEnds(rows, last))
}

/** The thread every later question merges into: his first question there, answered. */
async function heap(): Promise<string> {
  await say('How often should the compost heap be turned?')
  const rows = await cliTakes()
  const id = await cardOf(rows[0])
  flow.statusAnswer = 'FOR_USER_STATE: working\nFOR_USER_NOW: Compost.'
  await questionAfter(await turnEnds(rows, `${SUMMER}\n\n<walnut-card thread="${id}" state="answered"/>`))
  await vi.waitFor(async () => { expect((await shape(id))[0]?.replies).toEqual(['answer']) }, { timeout: 10_000, interval: 200 })
  return id
}

/** A merge-only last message: it merges nothing, and the first message's answer lands under his request on its own thread. */
async function mergeOnly(home: string, n: number): Promise<void> {
  const words = `Every ${n + 2} to ${n + 3} weeks in winter: the heap cools, so turning it less keeps what heat it has.`
  const latest = `Every ${n + 2} to ${n + 3} weeks in winter`
  const { rows, id } = await asksApart(`How often in winter, round ${n}?`, home)
  const before = await thread(home)
  await twoMessages(rows, `${words}\n\n<walnut-card thread="${id}" state="answered" title="Winter compost turning" latest="${latest}"/>`, `<walnut-card thread="${id}" merge="${home}"/>`)
  await vi.waitFor(async () => { expect((await heldBy(id, words))?.answer?.part).toBe(true) }, { timeout: 10_000, interval: 200 })
  const t = await thread(id)
  expect(t.mergedInto).toBeUndefined()
  expect(t.state).toBe('answered')
  expect(t.latest).toBe(latest)
  // His request there holds the answer as its reply: one reply, the answer kind.
  const his = (await heldBy(id, words))!
  const no = (his as { req?: number }).req
  expect((await shape(id)).find((r) => r.no === no)?.replies).toEqual(['answer'])
  // The target is untouched: no message of the other thread, its title, state and latest as they were.
  const after = await thread(home)
  expect(after.messages.some((m) => m.mergedFrom === id)).toBe(false)
  expect(after).toMatchObject({ title: before.title, state: before.state, latest: before.latest })
}

describe('a merge-only last message never drops the first message\'s answered line', () => {
  let home = ''
  let n = 0

  beforeAll(async () => {
    await startFlow({ sid: SID, title: 'Compost heap helper', project: 'Garden' })
    await setTag(true, { ...FLAGS, threads_reply_said: true })
    await vi.waitFor(() => { expect(threadsRequestsNow() && replySaidNow() && replyIsCardNow()).toBe(true) }, { timeout: 5000 })
    home = await heap()
  }, 60_000)
  afterAll(stopFlow)

  it('threads_reply_said on: the answer, its state and latest land on its own thread under his request', async () => {
    await mergeOnly(home, ++n)
  }, 90_000)

  it('threads_reply_said off: the same', async () => {
    await setTag(true, { ...FLAGS, threads_reply_said: false })
    await vi.waitFor(() => { expect(replySaidNow()).toBe(false) }, { timeout: 5000 })
    await mergeOnly(home, ++n)
    await setTag(true, { ...FLAGS, threads_reply_said: true })
    await vi.waitFor(() => { expect(replySaidNow()).toBe(true) }, { timeout: 5000 })
  }, 90_000)

  it('a last message with its own state line on the target: that line still wins', async () => {
    const { rows, id } = await asksApart('What goes in with the autumn leaves?', home)
    const first = 'Shred the leaves first and mix one part leaves to one part kitchen scraps.'
    const last = 'Add a spade of finished compost too: it starts the new layer off quickly.'
    await twoMessages(rows, `${first}\n\n<walnut-card thread="${id}" state="working" latest="Mixing leaves"/>`,
      `${last}\n\n<walnut-card thread="${home}" state="answered" latest="Leaves, scraps and a spade of compost"/>\n\n<walnut-card thread="${id}" merge="${home}"/>`)
    await vi.waitFor(async () => { expect((await thread(home)).latest).toBe('Leaves, scraps and a spade of compost') }, { timeout: 10_000, interval: 200 })
    expect((await thread(home)).state).toBe('answered')
    // Nothing merged: the thread keeps its own line.
    expect((await thread(id)).mergedInto).toBeUndefined()
    expect((await thread(id)).latest).toBe('Mixing leaves')
  }, 90_000)

  it('a wordless line of the target\'s own beside the merge: his request still gets the words, on its own thread', async () => {
    const { rows, id } = await asksApart('Does the heap need turning after heavy rain?', home)
    const words = 'Yes, turn it a day after heavy rain: it lets the wet middle breathe again.'
    await twoMessages(rows, `${words}\n\n<walnut-card thread="${id}" state="answered" latest="Turn it after rain"/>`,
      `<walnut-card thread="${id}" merge="${home}"/>\n<walnut-card thread="${home}" state="working"/>`)
    await vi.waitFor(async () => { expect((await heldBy(id, words))?.answer?.part).toBe(true) }, { timeout: 10_000, interval: 200 })
    expect((await thread(id)).mergedInto).toBeUndefined()
    expect(await heldBy(home, words)).toBeUndefined()
  }, 90_000)

  it('words with no line, then a merge-only message: his request still gets the words, on its own thread', async () => {
    const { rows, id } = await asksApart('Should the heap sit in sun or in shade?', home)
    const words = 'Half shade is best: full sun dries the heap out before it breaks down.'
    await twoMessages(rows, words, `<walnut-card thread="${id}" merge="${home}"/>`)
    await vi.waitFor(async () => { expect((await heldBy(id, words))?.answer?.part).toBe(true) }, { timeout: 10_000, interval: 200 })
    expect((await thread(id)).mergedInto).toBeUndefined()
    expect(await heldBy(home, words)).toBeUndefined()
  }, 90_000)

  it('a close line of the thread beside its merge line, no Stop check: the target is never closed', async () => {
    const { rows, id } = await asksApart('Can the heap rest under snow? If so, close this one.', home)
    await streamMessage(`Yes, let it rest under the snow.\n\n<walnut-card thread="${id}" state="done" words="If so, close this one."/>`, rows)
    const last = `<walnut-card thread="${id}" merge="${home}"/>`
    await streamMessage(last)
    await questionAfter(await resultEnds(rows, last))
    await vi.waitFor(async () => { expect((await thread(id)).messages.some((m) => m.answer?.text.includes('rest under the snow'))).toBe(true) }, { timeout: 10_000, interval: 200 })
    expect((await thread(home)).messages.some((m) => m.mergedFrom === id)).toBe(false)
    expect((await thread(home)).closed).toBeFalsy()
  }, 90_000)

  it('a last message with its own state line on the thread, no merge: that line still wins', async () => {
    const { rows, id } = await asksApart('Separately: should the heap be covered in the rain?', home)
    await twoMessages(rows, `Yes, cover it.\n\n<walnut-card thread="${id}" state="answered" latest="Heap in the rain: cover it"/>`,
      `Checking whether the tarp lets it breathe first.\n\n<walnut-card thread="${id}" state="working" latest="Heap in the rain: checking the tarp"/>`)
    // Each TL;DR names its subject (a TL;DR that only says the step is refused, labels checked always).
    await vi.waitFor(async () => { expect((await thread(id)).latest).toBe('Heap in the rain: checking the tarp') }, { timeout: 10_000, interval: 200 })
    expect((await thread(id)).state).toBe('working')
  }, 90_000)
})
