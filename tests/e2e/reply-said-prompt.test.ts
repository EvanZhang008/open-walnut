/**
 * What an agent is taught to say about its reply (experiment threads_reply_said, slice 3d), on a real
 * server with only the CLI faked: with the contract in force, the task's prompt carries update among
 * the states and the one sentence (thread-rules.ts SAID_STATES, SAID_RULE, session-context.ts
 * withSaid) and the note on each message of
 * his gives its number (thread-capture.ts, " as #n") and the update state; the number the note gave
 * is the one the store filed his message under, so a line that names it (continues) puts its reply
 * there at a real turn end. With the switch off, neither the sentence nor the number nor update.
 * Invented garden data.
 * What's real: server, routes, task and threads stores, the send path and its hint, the prompt
 * builder, the turn end, the card lines. Mocked: constants, the daemon file reader, the CLI.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-reply-said-prompt'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { readThreads } from '../../src/core/org/threads-store.js'
import { requestsOf } from '../../src/core/org/thread-requests.js'
import { replySaidNow } from '../../src/core/org/reply-said-switch.js'
import { replyIsCardNow } from '../../src/core/org/reply-is-card-switch.js'
import { threadsRequestsNow } from '../../src/core/org/thread-requests-switch.js'
import { SAID_RULE, SAID_STATES } from '../../src/core/org/thread-rules.js'
import { buildSessionContext } from '../../src/core/sessions/session-context.js'
import { cardOf, cliTakes, flow, hintOf, of, questionAfter, say, setTag, startFlow, stopFlow, turnEnds } from '../helpers/reply-card-flow.js'

const SID = '5e55104a-0000-4000-8000-0000000f0b3d'
const SWITCHES = { threads_kept_by_walnut: true, threads_one_matter: true, threads_reply_is_card: true, threads_requests: true }
const DEPTH = 'Plant the tulip bulbs 15 cm deep, pointed end up; in the clay beds too, since clay keeps them cool.'

const bed = async (id: string) => of((await readThreads(flow.taskId)).threads, id)!
const shape = async (id: string) => requestsOf(await bed(id)).map((r) => ({ no: r.no, replies: r.replies.map((x) => `${x.name} ${x.kind}`) }))
const prompt = async () => (await buildSessionContext(flow.taskId)).systemPrompt
/** The number the note on his message gave it. */
const numberIn = (hint: string): number => Number(/(?: as #|\(#)(\d+)[).,:]/.exec(hint)?.[1] ?? NaN)

beforeAll(async () => {
  await startFlow({ sid: SID, title: 'Bulb planting helper', project: 'Garden' })
  flow.statusAnswer = 'FOR_USER_STATE: working\nFOR_USER_NOW: Planting bulbs.'
}, 40_000)
afterAll(stopFlow)

describe('the prompt and the note teach the line\'s word on its reply', () => {
  let id = ''

  it('on: the prompt has the sentence, each note his number and update, and that number is where the store filed him', async () => {
    await setTag(true, { ...SWITCHES, threads_reply_said: true })
    await vi.waitFor(() => { expect(threadsRequestsNow() && replySaidNow() && replyIsCardNow()).toBe(true) }, { timeout: 5000 })
    expect((await prompt()).split(SAID_RULE.trim()).length).toBe(2)
    expect((await prompt()).split(SAID_STATES.to).length).toBe(2)

    await say('How deep do the tulip bulbs go?')
    const first = await cliTakes()
    // His chat is held under no thread; its note gives the number the session opens it by (thread_create from chat).
    const bulbs = numberIn(hintOf(first[0]))
    expect(hintOf(first[0])).toContain(`his message (#${bulbs}) is chat until a thread takes it.`)
    id = await cardOf(first[0])
    await questionAfter(await turnEnds(first, `Checking how clay changes the depth first.\n\n<walnut-card thread="${id}" state="waiting"/>`))

    await say('And should the bed get compost first?', id)
    const second = await cliTakes()
    const compost = numberIn(hintOf(second[0]))
    expect(hintOf(second[0])).toContain(`filed there as #${compost}. End your reply with: `)
    expect(hintOf(second[0])).toContain('(reply state: working, update, waiting, answered, done')
    // The notes' numbers are the store's.
    expect((await bed(id)).messages.map((m) => (m as { req?: number }).req)).toEqual([bulbs, compost])
    expect(compost).toBeGreaterThan(bulbs)

    // The session names the earlier request by the note's number: its result is that request's reply.
    await questionAfter(await turnEnds(second, `${DEPTH}\n\n<walnut-card thread="${id}" state="answered" continues="#${bulbs}"/>`))
    await vi.waitFor(async () => { expect((await shape(id))[0]!.replies).toContain('A2 answer') }, { timeout: 10_000, interval: 200 })
    expect(await shape(id)).toEqual([{ no: bulbs, replies: ['A1 working', 'A2 answer'] }, { no: compost, replies: [] }])
  }, 90_000)

  it('off: no sentence, no number, no update', async () => {
    await setTag(true, { ...SWITCHES, threads_reply_said: false })
    await vi.waitFor(() => { expect(replySaidNow()).toBe(false) }, { timeout: 5000 })
    const text = await prompt()
    expect(text).not.toContain(SAID_RULE.trim())
    expect(text).not.toContain(SAID_STATES.to)
    expect(text).not.toContain('continues=')

    await say('When do they flower?', id)
    const rows = await cliTakes()
    const hint = hintOf(rows[0])
    expect(hint).toContain(`a follow-up in thread ${id} `)
    expect(hint).not.toMatch(/ as #\d/)
    expect(hint).toContain('(reply state: working, waiting, answered, done')
    await questionAfter(await turnEnds(rows, `In April, about three weeks after the daffodils.\n\n<walnut-card thread="${id}" state="answered"/>`))
  }, 90_000)
})
