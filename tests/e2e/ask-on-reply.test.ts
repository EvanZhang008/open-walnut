/**
 * A turn's reply and the question its report asks are one message on the card (src/core/org/ask-on-reply.ts;
 * 2026-12-24, the user: "it is one message plus decision ... normally you need not split it"). Through a real turn end
 * and a real status answer, with the switches of daily use:
 *   - the card asks it on that reply: one thing to decide, nothing beside it to read, and the report asks it no more;
 *   - what the report said beyond the reply is kept under it, handled;
 *   - a reply that answers two messages of his stays a message of its own.
 *
 * What's real: server, routes, stores, the send path, the turn end, the status question's store. Mocked: constants, the
 * daemon file reader, the CLI. Garden data.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-ask-on-reply-e2e', { IS_EPHEMERAL: true }))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { LIVE_THREADS_FLAGS } from '../helpers/live-threads-flags.js'
import { getTask } from '../../src/core/task-manager.js'
import { readThreads } from '../../src/core/org/threads-store.js'
import { requestsOf } from '../../src/core/org/thread-requests.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'
import { cliStarts, cliTakes, flow, of, opensHisChat, questionAfter, say, setTag, startFlow, stopFlow, turnEnds } from '../helpers/reply-card-flow.js'

const WORKING = 'FOR_USER_STATE: working\nFOR_USER_NOW: Orchard plan.'
const asks = (ask: string, more: string) => ['FOR_USER_STATE: needs-you', `FOR_USER_ASK: ${ask}`, 'FOR_USER_ASK_OWN: spending: the digger costs twice the budget he set', 'FOR_USER_ASK_KIND: single',
  'FOR_USER_ASK_OPTIONS: By hand (recommended) | Hire the digger', `FOR_USER_ASK_MORE: ${more}`, 'FOR_USER_NOW: The choice is laid out for him.', 'FOR_USER_NEXT: He picks, then I dig.'].join('\n')
const ASK = 'Break the clay up by hand, or hire the digger?', MORE = 'The clay holds the water. The digger can come on Friday.'
const REPLY = 'The pear bed holds water for an hour because of its clay. By hand it takes two evenings; the digger takes a day and costs 90 euros.'

const card = async (id: string) => of((await readThreads(flow.taskId)).threads, id)!
const replies = async (id: string) => requestsOf(await card(id)).flatMap((r) => r.replies)
type Shown = OrgThread & { status5: { thread: string; messages: Record<string, string>; boxes: Record<string, string> }; heldAsk?: { id: string } }
const shown = async (id: string): Promise<Shown> =>
  ((await (await fetch(`${flow.base}/api/v1/tasks/${flow.taskId}/threads`)).json()) as { threads: Shown[] }).threads.find((t) => t.id === id)!
/** The card once it shows the task's question. */
async function asking(id: string): Promise<Shown> {
  await vi.waitFor(async () => { expect((await shown(id)).heldAsk).toBeDefined() }, { timeout: 15_000, interval: 300 })
  return shown(id)
}
const line = (id: string) => `<walnut-card thread="${id}" state="done" latest="Clay under the bed"/>`

/** What his next message brings the session. */
async function toldNext(): Promise<string> {
  await say('And the beans?')
  const rows = await cliTakes()
  cliStarts(rows)
  await questionAfter(await turnEnds(rows, 'In May.'))
  return rows.map((r) => r.message).join('\n')
}
async function asked(question: string) {
  await say(question)
  const rows = await cliTakes()
  cliStarts(rows)
  return { rows, id: await opensHisChat(question.slice(0, 30)) }
}
/** The turn ends on `reply`, and its status answer asks. */
async function endsAsking(rows: Parameters<typeof turnEnds>[0], reply: string, ask: string, more: string) {
  flow.statusAnswer = asks(ask, more)
  await questionAfter(await turnEnds(rows, reply))
  flow.statusAnswer = WORKING
}

beforeAll(async () => {
  await startFlow({ sid: '5e55104a-0000-4000-8000-0000000a50f1', title: 'Orchard helper', project: 'Garden' })
  flow.statusAnswer = WORKING
  await setTag(true, { ...LIVE_THREADS_FLAGS })
  // A session's first turn has no turn before it to count from.
  await say('Good morning')
  const rows = await cliTakes()
  cliStarts(rows)
  await questionAfter(await turnEnds(rows, 'Good morning.'))
}, 60_000)
afterAll(stopFlow)

describe('the question a turn\'s report asks', () => {
  it('stands on that turn\'s reply: one thing to decide, nothing beside it to read', async () => {
    const { rows, id } = await asked('How does the pear bed look?')
    await endsAsking(rows, `${REPLY}\n\n${line(id)}`, ASK, MORE)
    await vi.waitFor(async () => { expect((await card(id)).state).toBe('needs') }, { timeout: 15_000, interval: 300 })
    const t = await card(id), all = await replies(id)
    expect(t.reportAsk).toBeUndefined()
    expect(t.options?.map((o) => o.label)).toEqual(['By hand', 'Hire the digger'])
    // One message: the reply's words, the question and its choices. What the report said beyond them is under it, handled.
    expect(all.filter((r) => !r.acted)).toMatchObject([{ text: REPLY, kind: 'ask', ask: ASK, options: ['By hand', 'Hire the digger'] }])
    expect(all.filter((r) => r.acted)).toMatchObject([{ text: MORE, acted: { how: 'done' } }])
    const now = await shown(id)
    expect(now.heldAsk).toBeUndefined()
    expect(now.status5.thread).toBe('decide')
    expect(Object.values(now.status5.boxes)).not.toContain('read')
    // The task's report asks it no more: the card does, once.
    expect((await getTask(flow.taskId))!.status_report?.ask).toBeUndefined()
    // The session is told once where its question stands, and how to take it back.
    const told = await toldNext()
    expect(told).toContain(`${id}: your question "${ASK}"`)
    expect(told).toContain(`thread_update {"id":"${id}","state":"wip"}`)
    expect(await toldNext()).not.toContain('stands on your reply there now')
    expect((await card(id)).state, 'a report that asks nothing leaves it up').toBe('needs')
  }, 90_000)

  it('with an explanation the reply holds already: nothing is filed beside it', async () => {
    const { rows, id } = await asked('How deep is the well?')
    const reply = 'Nine metres.\n\nA pump for it costs 200 euros, a bucket nothing.'
    await endsAsking(rows, `${reply}\n\n${line(id)}`, 'Buy the pump for the well, or keep the bucket?', reply.replace(/\s+/g, ' '))
    await vi.waitFor(async () => { expect((await card(id)).state).toBe('needs') }, { timeout: 15_000, interval: 300 })
    expect((await replies(id)).map((r) => [r.text, r.kind, r.acted])).toEqual([[reply, 'ask', undefined]])
  }, 90_000)

  it('beside a reply that answers two messages of his: that stays a message of its own', async () => {
    const { rows, id } = await asked('How is the hen house?')
    await say('And is the gate mended?', id)
    const more = await cliTakes()
    cliStarts(more)
    const reply = 'The hen house leaks at the back. The gate is mended with a new hinge.'
    await endsAsking([...rows, ...more], `${reply}\n\n${line(id)}`, 'Felt or tiles for the hen house roof?', 'The roof leaks at the back.')
    expect((await card(id)).reportAsk).toMatchObject({ ask: 'Felt or tiles for the hen house roof?' })
    expect((await asking(id)).status5.messages[(await replies(id)).find((r) => r.text === reply)!.id!]).toBe('read')
  }, 90_000)

  /** The agent's words on card `id` and its line there; `words`: his chat words it says answer the question. */
  const answered = (id: string, state: string, words?: string) => `<walnut-card open="${id}"/>\nGood, by hand it is. I start on it tomorrow morning at eight, and it takes two evenings of work as I said before, no more.\n\n<walnut-card thread="${id}" state="${state}"${words ? ` words="${words}"` : ''} latest="By hand"/>`

  // Put up after its turn's end, it is no ask of the next turn: that turn's line ends it when it says that his words answer it
  // (asked-answer.ts), and else the question stays beside the line's words, whatever state the line gives.
  it.each([
    ['wip', true, 'How is the north bed?', 'Dig the north bed by hand, or hire the digger?'], ['done', true, 'What about the old greenhouse?', 'Pull the greenhouse down by hand, or with the digger?'],
    ['wip', false, 'How is the south bed?', 'Dig the south bed by hand, or hire the digger?'], ['done', false, 'What about the old kennel?', 'Pull the kennel down by hand, or with the digger?'],
  ] as const)('he answers in the chat and the next turn writes the card (%s, his words quoted: %s): the question is over only when they are', async (state, quoted, question, ask) => {
    const his = `By hand, please, ${question.toLowerCase().replace('?', '')}.`
    const { rows, id } = await asked(question)
    await endsAsking(rows, `${REPLY}\n\n${line(id)}`, ask, MORE)
    await vi.waitFor(async () => { expect((await card(id)).state).toBe('needs') }, { timeout: 15_000, interval: 300 })
    await say(his)
    const next = await cliTakes()
    cliStarts(next)
    await questionAfter(await turnEnds(next, answered(id, state, quoted ? his : undefined)))
    await vi.waitFor(async () => { expect((await replies(id)).map((r) => r.text)).toContainEqual(expect.stringContaining('Good, by hand it is.')) }, { timeout: 15_000, interval: 300 })
    const asking = (await replies(id)).find((r) => r.ask === ask)!, now = await shown(id)
    if (quoted) {
      expect((await card(id)).state).toBe(state === 'wip' ? 'working' : 'answered')
      expect(asking.acted).toMatchObject({ how: 'reply', ended: true })
      expect(now.status5.thread).not.toBe('decide')
      expect(await toldNext()).not.toContain('still waits')
    } else {
      expect(asking.acted, 'his words are kept, and end nothing').toBeUndefined()
      expect((await card(id)).messages.filter((m) => m.text === his)).toHaveLength(1)
      expect(now.status5.thread).toBe('decide')
    }
  }, 90_000)

  it('he answered on the card while the report was being made: it is not put up over his answer', async () => {
    const { rows, id } = await asked('How is the herb bed?')
    let sent: Promise<void> | undefined
    flow.statusAnswer = () => { sent = say('By hand for the herbs, please.', id); return asks('Dig the herb bed by hand, or hire the digger?', MORE) }
    await questionAfter(await turnEnds(rows, `${REPLY} Which one?\n\n${line(id)}`))
    flow.statusAnswer = WORKING
    await sent
    const t = await card(id)
    expect(t.messages.map((m) => m.text)).toContain('By hand for the herbs, please.')
    expect(t.state).not.toBe('needs')
    expect((await shown(id)).status5.thread).not.toBe('decide')
    expect((await replies(id)).filter((r) => r.text.startsWith(REPLY))).toHaveLength(1)
    const next = await cliTakes()
    cliStarts(next)
    await questionAfter(await turnEnds(next, answered(id, 'wip')))
    expect((await card(id)).state).not.toBe('needs')
    expect((await card(id)).reportAsk).toBeUndefined()
  }, 90_000)
})
