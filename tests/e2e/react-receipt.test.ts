/**
 * An emoji with no state says his message was received, and nothing else: the words above it stay in the chat, no answer is owed
 * and the card stands as it did before he wrote. One with owed="yes" keeps his message waiting until the next answer of its
 * Request, which answers all he wrote there.
 *
 * What's real: server, routes, stores, the send path, the turn end. Mocked: constants, the daemon file reader, the CLI.
 * Sample data.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-react-receipt-e2e', { IS_EPHEMERAL: true }))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())
const told = vi.hoisted(() => [] as string[])
vi.mock('../../src/core/org/reply-card-told.js', async (orig) => {
  const real = await orig<typeof import('../../src/core/org/reply-card-told.js')>()
  return { ...real, tellRefusals: (x: Parameters<typeof real.tellRefusals>[0]) => { told.push(...x.refusals.map((r) => r.reason)); return real.tellRefusals(x) } }
})

import { LIVE_THREADS_FLAGS } from '../helpers/live-threads-flags.js'
import { readThreads } from '../../src/core/org/threads-store.js'
import { status5Of } from '../../src/core/org/thread-status5.js'
import { getTask } from '../../src/core/task-manager.js'
import type { ThreadMessage } from '../../src/core/org/threads-model.js'
import type { QueuedMessage } from '../../src/core/session-message-queue.js'
import { cliStarts, cliTakes, flow, mergesThread, of, opensHisChat, questionAfter, resultEnds, say, setTag, settleAfter, SHORT_SETTLE_MS, startFlow, stopFlow, stopHook, streamMessage, turnEnds } from '../helpers/reply-card-flow.js'

const SID = '5e55104a-0000-4000-8000-0000000a7c11'
const UP = '\u{1F44D}'
const NOTED = 'Noted, I keep to it.'
const card = async (id: string) => of((await readThreads(flow.taskId)).threads, id)!
const waits = async (id: string) => status5Of(await card(id) as never, Date.now()).unanswered ?? []
const said = (m: ThreadMessage) => [m.answer?.text, ...((m as { replies?: Array<{ text: string }> }).replies ?? []).map((r) => r.text)].filter(Boolean)
const starts = async (text: string, box?: string): Promise<QueuedMessage[]> => { await say(text, box); const rows = await cliTakes(); cliStarts(rows); return rows }
const ends = async (rows: QueuedMessage[], reply: string) => { told.splice(0); await questionAfter(await turnEnds(rows, reply)) }
const emojiOn = async (id: string) => vi.waitFor(async () => { const m = (await card(id)).messages.at(-1)!; expect(m.reactions?.[0]?.emoji).toBe(UP); return m }, { timeout: 10_000, interval: 100 })

let n = 0
/** A card with one answered question of his, its line saying `state`. */
async function standing(state = 'done'): Promise<string> {
  const rows = await starts(`Does sample file ${++n} load?`)
  const id = await opensHisChat(`Sample file ${n}`)
  await ends(rows, `<walnut-card open="${id}"/>\n\nSample file ${n} loads in two seconds.\n\n<walnut-card thread="${id}" state="${state}" latest="Sample ${n}"/>`)
  return id
}

beforeAll(async () => {
  await startFlow({ sid: SID, title: 'Sample helper', project: 'Samples' })
  flow.statusAnswer = 'FOR_USER_STATE: working\nFOR_USER_NOW: Samples.'
  settleAfter(SHORT_SETTLE_MS)
  await setTag(true, { ...LIVE_THREADS_FLAGS })
}, 60_000)
afterAll(stopFlow)

describe('an emoji with no state', () => {
  it.each([
    ['on its thread', (id: string) => `${NOTED}\n\n<walnut-card thread="${id}" react="${UP}"/>`],
    ['with no thread', () => `${NOTED}\n\n<walnut-card react="${UP}"/>`],
    ['closing a pair', (id: string) => `<walnut-card open="${id}"/>\n\n${NOTED}\n\n<walnut-card thread="${id}" react="${UP}"/>`],
    ['on an opening line', (id: string) => `${NOTED}\n\n<walnut-card open="${id}" react="${UP}"/>`],
    ['with a latest line', (id: string) => `${NOTED}\n\n<walnut-card thread="${id}" react="${UP}" latest="Kept small"/>`],
  ])('%s: the words above it are in the chat only, nothing waits, the card is done as it was, and the agent is told once', async (_name, reply) => {
    const id = await standing()
    const rows = await starts(`Sample file ${n} stays small from now on.`, id)
    await ends(rows, reply(id))
    const m = await emojiOn(id)
    expect(said(m)).toEqual([])
    expect(await waits(id)).toEqual([])
    expect((await card(id)).state).toBe('answered')
    expect(told.filter((x) => x.includes('in the chat only'))).toHaveLength(1)
    expect((await getTask(flow.taskId))!.status_report!.answered_person).toBeUndefined()
    // A later turn files them nowhere either.
    await ends(await starts(`How many lines has sample file ${n}?`), `Ten.\n\n<walnut-card thread="${id}" state="done"/>`)
    await new Promise((r) => setTimeout(r, 1000))
    const all = (await card(id)).messages.flatMap(said)
    expect(all).toContain('Ten.')
    expect(all).not.toContain(NOTED)
  }, 60_000)

  it('alone: the card goes back to done, or stays at work, and nobody is told anything', async () => {
    for (const [state, is] of [['done', 'answered'], ['wip', 'working']] as const) {
      const id = await standing(state)
      const rows = await starts(`Sample file ${n} stays small from now on.`, id)
      expect((await card(id)).state).toBe('working')
      await ends(rows, `<walnut-card thread="${id}" react="${UP}"/>`)
      await emojiOn(id)
      expect([state, (await card(id)).state, await waits(id), told]).toEqual([state, is, [], []])
    }
  }, 60_000)

  it('alone on a card put aside until a time: it waits for that time again', async () => {
    const id = await standing()
    await ends(await starts(`Load sample file ${n} again tomorrow.`, id), `<walnut-card open="${id}"/>\n\nIt loads again tomorrow.\n\n<walnut-card thread="${id}" state="snoozed" until="1d" latest="Again tomorrow"/>`)
    const aside = (await card(id)).snoozed
    expect(aside).toBeDefined()
    const rows = await starts('Any time of the day is fine.', id)
    expect((await card(id)).snoozed).toBeUndefined()
    await ends(rows, `<walnut-card thread="${id}" react="${UP}"/>`)
    await emojiOn(id)
    expect((await card(id)).snoozed).toMatchObject({ until: aside!.until })
  }, 60_000)

  it('after a state the turn itself gave the card, that state stands', async () => {
    const id = await standing()
    const rows = await starts(`Sample file ${n} stays small from now on.`, id)
    await ends(rows, `<walnut-card thread="${id}" state="wip" latest="Checking its size"/>\n<walnut-card react="${UP}"/>`)
    await emojiOn(id)
    expect((await card(id)).state).toBe('working')
  }, 60_000)

  it.each([['his card into the one at work', true], ['the one at work into his card', false]])('after a merge, %s: the card stays at work', async (_name, his) => {
    const busy = await standing('wip'), done = await standing(), [from, into] = his ? [done, busy] : [busy, done]
    const rows = await starts(`Sample file ${n} stays small from now on.`, done)
    await mergesThread(from, into)
    await ends(rows, `<walnut-card thread="${into}" react="${UP}"/>`)
    await emojiOn(into)
    expect([(await card(into)).state, await waits(into)]).toEqual(['working', []])
  }, 60_000)

  it('beside the answer of another card: that one is filed, and his message here asks for nothing', async () => {
    const other = await standing(), id = await standing()
    const rows = await starts(`Sample file ${n} stays small from now on.`, id)
    await ends(rows, `<walnut-card open="${other}"/>\n\nBoth files load.\n\n<walnut-card thread="${other}" state="done" latest="Both load"/>\n\n${NOTED}\n\n<walnut-card thread="${id}" react="${UP}"/>`)
    const m = await emojiOn(id)
    expect([said(m), await waits(id), (await card(id)).state]).toEqual([[], [], 'answered'])
  }, 60_000)

  it.each([['below it', (line: string) => `${line}\n\nGoing on with the tests.`], ['in a message of its own', (line: string) => `${line}|Going on with the tests.`]])('with a plain sentence %s: his message is settled as with the emoji alone, the sentence is on no card, and the agent is told so once', async (_name, reply) => {
    const open = await standing(), id = await standing()
    await ends(await starts(`How big is sample file ${n - 1}?`, open), `<walnut-card thread="${open}" react="${UP}" owed="yes"/>`)
    const rows = await starts(`Sample file ${n} stays small from now on.`, id), messages = reply(`<walnut-card thread="${id}" react="${UP}"/>`).split('|')
    told.splice(0)
    for (const [i, m] of messages.entries()) await streamMessage(m, i ? [] : rows)
    await questionAfter(await resultEnds(rows, messages.at(-1)!))
    const m = await emojiOn(id)
    expect([said(m), await waits(id), (await card(id)).state]).toEqual([[], [], 'answered'])
    expect(told.filter((x) => x.includes(`${id}: a line with an emoji`) && x.includes('words below it'))).toHaveLength(1)
    await new Promise((r) => setTimeout(r, 1000))
    expect((await waits(open)).length).toBe(1)
    expect(JSON.stringify((await readThreads(flow.taskId)).threads)).not.toContain('Going on with the tests')
  }, 60_000)

  it('with words its agent marked as an answer below it: his question goes on waiting, and the agent is told at once', async () => {
    const id = await standing()
    await ends(await starts(`How wide is sample file ${n}?`, id), `<walnut-card thread="${id}" react="${UP}"/>\n\n<walnut-answer>\n\nIt is two metres wide.`)
    const m = await emojiOn(id)
    expect([said(m), (await waits(id)).length]).toEqual([[], 1])
    expect(told.filter((x) => x.includes(id) && x.includes('he still waits there'))).toHaveLength(1)
  }, 60_000)

  it('the turn may end on it with words above: no card line is asked for', async () => {
    const id = await standing()
    await starts(`Sample file ${n} stays small from now on.`, id)
    expect((await stopHook(`<walnut-card thread="${id}" react="${UP}"/>`)).decision).toBeUndefined()
  }, 60_000)
})

describe('an emoji with an answer still owed', () => {
  const OWED = [
    ['alone', ''],
    ['with a title', 'state="wip" latest="Measuring" request="new" title="Size of the file" about="How big it is"'],
    ['with a title and no state', 'latest="Measuring" request="new" title="Size of the file" about="How big it is"'],
  ] as const
  const owes = async (more: string, words = ''): Promise<string> => {
    const id = await standing()
    await ends(await starts(`How big is sample file ${n}?`, id), `${words}<walnut-card thread="${id}" react="${UP}" owed="yes" ${more}/>`)
    await emojiOn(id)
    expect([(await waits(id)).length, (await card(id)).state]).toEqual([1, 'working'])
    return id
  }
  const answers = (id: string, more = '') => `<walnut-card open="${id}"/>\n\nIt is two megabytes.\n\n<walnut-card thread="${id}" state="done" latest="Two megabytes"${more}/>`

  it.each(OWED)('%s: one more sentence of his in the same Request, and the next done answer answers both', async (_name, more) => {
    const id = await owes(more)
    await ends(await starts('Go on with that, please.', id), answers(id))
    expect([await waits(id), (await card(id)).state, told]).toEqual([[], 'answered', []])
  }, 60_000)

  it('the same when that sentence is typed in the chat', async () => {
    const id = await owes(OWED[1][1])
    await ends(await starts('Go on with that, please.'), answers(id))
    expect([await waits(id), (await card(id)).state, told]).toEqual([[], 'answered', []])
  }, 60_000)

  it('an answer in another Request ends nothing of it, and the agent is told which one waits', async () => {
    const id = await owes(OWED[1][1]), asked = (await card(id)).messages.at(-1)!
    await ends(await starts(`Who made sample file ${n}?`, id), `<walnut-card open="${id}"/>\n\nThe build made it.\n\n<walnut-card thread="${id}" state="done" latest="The build" request="new" title="Who made it" about="The maker"/>`)
    expect(await waits(id)).toEqual([asked.id])
    expect(told.filter((x) => x.includes(asked.id))).toHaveLength(1)
  }, 60_000)

  it('an answer that names the newer message by its number leaves the owed one waiting; one that names both answers both', async () => {
    for (const both of [false, true]) {
      const id = await owes(OWED[1][1]), asked = (await card(id)).messages.at(-1)!
      const rows = await starts(`And how many lines has sample file ${n}?`, id)
      const newer = (await card(id)).messages.at(-1)!
      await ends(rows, `<walnut-card open="${id}"/>\n\nTen lines.\n\n<walnut-card thread="${id}" state="done" latest="Ten lines" request="#${newer.req}${both ? ` #${asked.req}` : ''}"/>`)
      expect([newer.req === asked.req, await waits(id)]).toEqual([false, both ? [] : [asked.id]])
      expect(told.filter((x) => x.includes(asked.id))).toHaveLength(both ? 0 : 1)
    }
  }, 60_000)

  it('words above it are in the chat only', async () => {
    const id = await owes('', `${NOTED}\n\n`)
    await new Promise((r) => setTimeout(r, 1000))
    expect((await card(id)).messages.flatMap(said)).not.toContain(NOTED)
    expect(told.filter((x) => x.includes('in the chat only'))).toHaveLength(1)
  }, 60_000)
})
