/**
 * One turn, one decision, read once: an update and the decision it leads to belong in a single message by default
 * (2026-12-25: seven cards held an update and, seconds later, a decision that repeated it). A turn has two
 * doors to a thread, thread_update while it runs and the line its reply ends with; every pair of them, through a real
 * turn end with the switches of daily use (tests/helpers/live-threads-flags.ts):
 *   - a decision a turn puts up, by either door, stands at its end, with its choices;
 *   - a line that asks it again only draws the card: what its words add stands in that one message (2026-12-26);
 *   - what he has to read beside it is only what another call of the node said, and that call's receipt names it with the
 *     one short call that takes it off;
 *   - no words are gone from the thread.
 *
 * What's real: server, routes, stores, the ops, the send path, the turn end. Mocked: constants, the daemon file reader,
 * the CLI. Garden data.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-ask-said-twice-e2e', { IS_EPHEMERAL: true }))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { LIVE_THREADS_FLAGS } from '../helpers/live-threads-flags.js'
import { LOCAL_ORIGIN } from '../../src/lib/caller-origin.js'
import { executeOp } from '../../src/ops/executor.js'
import { readThreads } from '../../src/core/org/threads-store.js'
import { requestsOf } from '../../src/core/org/thread-requests.js'
import { status5Of } from '../../src/core/org/thread-status5.js'
import { cliStarts, cliTakes, flow, noticeTurnEnds, of, opensHisChat, questionAfter, say, setTag, startFlow, stopFlow, turnEnds } from '../helpers/reply-card-flow.js'

const SID = '5e55104a-0000-4000-8000-0000000a5c02'
const NOTICE = '<task-notification><task-id>b9e4</task-id><status>completed</status></task-notification>'
const UPDATE = 'The pear bed is dug and its first trench holds water for an hour, so the clay under it needs breaking up.'
const DECISION = 'Water stands in the pear bed for an hour because of the clay. Break it up by hand this week, or hire the small digger for one day?'
const ASK = 'How do I break up the clay?'
const LABELS = ['By hand', 'Hire the digger']

const card = async (id: string) => of((await readThreads(flow.taskId)).threads, id)!
/** Every message of the node there: its words, whether it is the decision, and how it was read. */
const said = async (id: string) => requestsOf(await card(id)).flatMap((r) => r.replies.map((x) => ({ text: x.text, ask: x.kind === 'ask', acted: x.acted?.how ?? null, at: x.at })))
const unread = async (id: string) => (await said(id)).filter((x) => !x.acted).map((x) => (x.ask ? `decides: ${x.text}` : x.text)).sort()
const update = async (args: Record<string, unknown>) => {
  const r = await executeOp('thread_update', args, { apiBase: `${flow.base}/api/v1`, callerSid: SID, origin: LOCAL_ORIGIN })
  expect(r.ok, JSON.stringify(r)).toBe(true)
  return JSON.stringify(r)
}
const tells = (id: string, state = 'answered') => update({ id, state, reply: UPDATE })
const asks = (id: string) => update({ id, state: 'needs', ask: ASK, reply: DECISION, options: [{ label: LABELS[0], recommended: true, detail: 'Two evenings, no cost.' }, { label: LABELS[1], detail: 'One day, all at once.' }], user_kind: 'user_own', user_kind_why: 'It is a choice about the garden' })
const askLine = (id: string, more = '') => `<walnut-card thread="${id}" state="needs" needs="you" ask="${ASK}" options="${LABELS.join('; ')}" kind="user_own" why="It is a choice about the garden" latest="Clay under the bed"${more}/>`
/** The line as agents are taught it: it names no question. */
const taught = (id: string) => `<walnut-card thread="${id}" needs="you" options="${LABELS.join('; ')}" kind="user_own" why="It is a choice about the garden" latest="Clay: how to break it up"/>`
const line = (id: string, state: string) => `<walnut-card thread="${id}" state="${state}" latest="Clay under the bed"/>`

async function asked(question: string) {
  await say(question)
  const rows = await cliTakes()
  cliStarts(rows)
  return { rows, id: await opensHisChat(question.slice(0, 30)) }
}
const settled = async () => { await fetch(`${flow.base}/api/v1/tasks/${flow.taskId}/threads`) }
/** What his next message brings the session. */
async function toldNext(): Promise<string> {
  await say('And the beans?')
  const rows = await cliTakes()
  cliStarts(rows)
  await questionAfter(await turnEnds(rows, 'In May.'))
  return rows.map((r) => r.message).join('\n')
}
async function decides(id: string) {
  const t = await card(id)
  expect({ state: t.state, ask: t.ask, options: t.options?.map((o) => o.label), closed: !!t.closed }).toEqual({ state: 'needs', ask: ASK, options: LABELS, closed: false })
  return t
}

beforeAll(async () => {
  await startFlow({ sid: SID, title: 'Orchard helper', project: 'Garden' })
  flow.statusAnswer = 'FOR_USER_STATE: working\nFOR_USER_NOW: Orchard plan.'
  await setTag(true, { ...LIVE_THREADS_FLAGS })
}, 60_000)
afterAll(stopFlow)

describe('a turn that asks by its reply\'s line', () => {
  it.each(['answered', 'working'])('after a thread_update that asked nothing (%s): the decision is up with its choices, its words said once', async (state) => {
    const { rows, id } = await asked(`How is the pear bed, ${state}?`)
    await tells(id, state)
    await questionAfter(await turnEnds(rows, `${DECISION}\n\n${askLine(id)}`))
    await settled()
    await decides(id)
    expect((await said(id)).filter((x) => x.text === DECISION)).toHaveLength(1)
    expect((await said(id)).map((x) => x.text)).toContain(UPDATE)
  }, 90_000)

  it('after a thread_update that asked it already, in other words: one message, the op\'s with its choices whole and the reply\'s words in it', async () => {
    const { rows, id } = await asked('What did the pear bed show?')
    await asks(id)
    await questionAfter(await turnEnds(rows, `${UPDATE}\n\n${askLine(id)}`))
    await settled()
    expect((await decides(id)).options?.map((o) => o.detail)).toEqual(['Two evenings, no cost.', 'One day, all at once.'])
    expect((await said(id)).map((x) => [x.text, x.acted])).toEqual([[`${DECISION}\n\n${UPDATE}`, null]])
  }, 90_000)

  it('the line as agents are taught it, with no question of its own: the whole decision stays the one he reads', async () => {
    const { rows, id } = await asked('How wide is the pear bed?')
    await asks(id)
    await questionAfter(await turnEnds(rows, `How do you want it broken up?\n\n${taught(id)}`))
    await settled()
    expect((await decides(id)).options?.map((o) => o.detail)).toEqual(['Two evenings, no cost.', 'One day, all at once.'])
    expect((await said(id)).filter((x) => x.ask)).toMatchObject([{ text: `${DECISION}\n\nHow do you want it broken up?`, acted: null }])
  }, 90_000)

  it('he asks about it, and the answer ends with a line of that question: it is asked again, under its own question, each choice with what it leads to', async () => {
    const { rows, id } = await asked('How deep is the pear bed?')
    await asks(id)
    await questionAfter(await turnEnds(rows, 'It is on the card.'))
    await say('Does the digger fit through the gate?', id)
    const next = await cliTakes()
    cliStarts(next)
    await questionAfter(await turnEnds(next, `Yes, with ten centimetres to spare.\n\n${askLine(id)}`))
    await settled()
    const t = await card(id)
    // The older words stay in the message that asked before.
    expect([t.state, t.ask, t.reply, ...(t.options ?? []).map((o) => o.detail)]).toEqual(['needs', ASK, 'Yes, with ten centimetres to spare.', 'Two evenings, no cost.', 'One day, all at once.'])
    expect(await unread(id)).toEqual([`decides: ${t.reply}`])
  }, 90_000)

  it('the same while another message of his there waited too: the reply is in the one message, both of his are answered, and nothing is told', async () => {
    const { rows, id } = await asked('How far is the pear bed?')
    await say('And is the hose mended?', id)
    const more = await cliTakes()
    cliStarts(more)
    await asks(id)
    const reply = 'The pear bed is dug and wet. The hose is mended with a new clamp.'
    await questionAfter(await turnEnds([...rows, ...more], `${reply}\n\n${askLine(id)}`))
    await settled()
    const t = await decides(id)
    expect(await unread(id)).toEqual([`decides: ${DECISION}\n\n${reply}`])
    expect(status5Of(t as never, Date.now()).unanswered ?? []).toEqual([])
    expect(await toldNext()).not.toContain('is his to read beside the decision')
  }, 120_000)

  it('in a turn with no message of his: the same', async () => {
    const { rows, id } = await asked('Tell me when the pear bed is dug')
    await questionAfter(await turnEnds(rows, `I dig now.\n\n${line(id, 'wip')}`))
    await tells(id)
    await questionAfter(await noticeTurnEnds(NOTICE, `${DECISION}\n\n${askLine(id)}`))
    await settled()
    await decides(id)
  }, 90_000)
})

describe('a line that asks beside what he has not read of the same question, said an hour before', () => {
  const upTo = (id: string, more: string) => askLine(id).replace('/>', `${more}/>`)
  /** An update he has not read, then a job's result ends in a turn whose reply is the decision. */
  async function putsIt(question: string, more: string): Promise<string> {
    const { rows, id } = await asked(question)
    await questionAfter(await turnEnds(rows, `${UPDATE}\n\n${line(id, 'wip')}`))
    await settled()
    expect(await unread(id)).toEqual([UPDATE])
    await questionAfter(await noticeTurnEnds(NOTICE, `${DECISION}\n\n${upTo(id, more)}`))
    await settled()
    await decides(id)
    return id
  }

  it('with covers="yes": the decision is all he has to read, and the update stays on the card, handled', async () => {
    const id = await putsIt('Will the pear bed drain?', ' covers="yes"')
    expect(await unread(id)).toEqual([`decides: ${DECISION}`])
    expect((await said(id)).find((x) => x.text === UPDATE)?.acted).toBe('done')
  }, 90_000)

  it('without it: both stay, and the session is told once, at once, with the call that makes them one', async () => {
    const id = await putsIt('Does the pear bed hold water?', '')
    expect(await unread(id)).toEqual([UPDATE, `decides: ${DECISION}`].sort())
    const told = (await cliTakes()).map((r) => r.message).join('\n')
    expect(told).toContain(`Beside this decision on ${id} he still has a message of the same Request to read`)
    const { covers } = JSON.parse(/thread_update (\{.*?\})/.exec(told.replaceAll('&quot;', '"'))![1]!) as { covers: string }
    await update({ id, covers, state: 'needs', decision: 'same', reply: `${DECISION} ${UPDATE}` })
    expect(await unread(id)).toEqual([`decides: ${DECISION} ${UPDATE}`])
    expect(await toldNext()).not.toContain('Beside this decision')
  }, 120_000)
})

describe('a turn that asks by thread_update', () => {
  it.each(['wip', 'done'])('and ends with a %s line on that card: the decision stays up, and the session is told once how to take it back', async (state) => {
    const { rows, id } = await asked(`Is the pear bed ready, ${state}?`)
    await asks(id)
    await questionAfter(await turnEnds(rows, `The bed is dug, the rest is on the card.\n\n${line(id, state)}`))
    await settled()
    expect((await decides(id)).latest).toBe('Clay under the bed')
    expect(await unread(id)).toContain(`decides: ${DECISION}`)
    const told = await toldNext()
    expect(told).toContain(`${id}: your decision there still waits for him`)
    expect(told).toContain(`thread_update {"id":"${id}","state":"wip"}`)
    expect(await toldNext()).not.toContain('your decision there still waits')
    // The way it names takes it off.
    await update({ id, state: 'wip' })
    expect((await card(id)).state).toBe('working')
  }, 120_000)

  it('a turn after: a done line takes the decision off, as the node says', async () => {
    const { rows, id } = await asked('Is the clay a problem?')
    await asks(id)
    await questionAfter(await turnEnds(rows, 'It is on the card.'))
    await questionAfter(await noticeTurnEnds(NOTICE, `The neighbour broke the clay up for free, nothing is left to choose.\n\n${line(id, 'done')}`))
    await settled()
    expect((await card(id)).state).toBe('answered')
  }, 90_000)

  it('beside its own update of seconds before: the receipt names it, and the one short call leaves him the decision alone', async () => {
    const { rows, id } = await asked('How wet is the pear bed?')
    expect(await tells(id)).not.toContain('Beside this decision')
    const receipt = await asks(id)
    const first = (await said(id)).find((x) => x.text === UPDATE)!
    expect(receipt).toContain('he still has a message of the same Request to read')
    expect(receipt).toContain(first.at)
    expect(await unread(id)).toEqual([UPDATE, `decides: ${DECISION}`].sort())
    await update({ id, covers: first.at })
    expect(await unread(id)).toEqual([`decides: ${DECISION}`])
    await decides(id)
    expect((await said(id)).map((x) => x.text)).toContain(UPDATE)
    await questionAfter(await turnEnds(rows, 'It is on the card.'))
  }, 90_000)

  it('beside an unread reply to another question of his: the receipt says nothing', async () => {
    const { rows, id } = await asked('Which spade for the pear bed?')
    await questionAfter(await turnEnds(rows, `The long one, for clay.\n\n${line(id, 'done')}`))
    await settled()
    await say('And the pear bed itself?', id)
    const next = await cliTakes()
    cliStarts(next)
    expect(await asks(id)).not.toContain('Beside this decision')
    await questionAfter(await turnEnds(next, 'It is on the card.'))
  }, 90_000)
})
