/**
 * A turn that no message of his started (a reminder, a helper's notice) and that names no card: its words are never the answer
 * of a question of his that still waits (src/core/org/thread-answer-rows.ts answerAfter).
 *
 * What's real: server, routes, stores, the send path, the turn end, the read of the chat. Mocked: constants, the daemon file reader, the CLI. Made-up data.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-reminder-turn-words-e2e', { IS_EPHEMERAL: true }))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { LIVE_THREADS_FLAGS } from '../helpers/live-threads-flags.js'
import { readThreads } from '../../src/core/org/threads-store.js'
import { status5Of } from '../../src/core/org/thread-status5.js'
import { cliStarts, cliTakes, flow, noticeTurnEnds, of, opensHisChat, questionAfter, say, setTag, startFlow, stopFlow, turnEnds } from '../helpers/reply-card-flow.js'

const SID = '5e55104a-0000-4000-8000-0000000c33d1'
const NOTICE = '<task-notification><task-id>b9e1</task-id><status>completed</status></task-notification>'
const PEER = '<walnut-message kind="task" from="Sample mixer" note="from another task">The large sample file is ready.</walnut-message>'
const card = async (id: string) => of((await readThreads(flow.taskId)).threads, id)!
const stored = async (id: string) => JSON.stringify((await card(id)).messages)
const waits = async (id: string) => (status5Of(await card(id) as never, Date.now()).unanswered ?? []).length
const settled = () => fetch(`${flow.base}/api/v1/tasks/${flow.taskId}/threads`)

beforeAll(async () => { await startFlow({ sid: SID, title: 'Sample helper', project: 'Samples' }); await setTag(true, { ...LIVE_THREADS_FLAGS }) }, 60_000)
afterAll(stopFlow)

describe('a turn a reminder started, with words and no card line', () => {
  const cases: Array<[string, (id: string) => string]> = [
    ['his question on a card, its own turn ended on a line alone', (id: string) => `<walnut-card thread="${id}" state="wip" latest="Looking"/>`],
    ['its own turn ended on words outside the line', (id: string) => `<walnut-card thread="${id}" state="wip" latest="Looking"/>\n\nI run it now.`],
    ['its own turn ended on an emoji, the answer still owed', (id: string) => `<walnut-card thread="${id}" react="\u{1F44D}" owed="yes"/>`],
  ]
  it.each(cases.flatMap(([name, first]) => [[`${name}, then a helper's notice`, first, NOTICE], [`${name}, then another task's message`, first, PEER]] as const))('%s', async (_name, first, notice) => {
    await say('Does the small sample file load?')
    let rows = await cliTakes(); cliStarts(rows)
    const id = await opensHisChat('Small sample file')
    await questionAfter(await turnEnds(rows, `<walnut-card open="${id}"/>\n\nIt loads in two seconds.\n\n<walnut-card thread="${id}" state="done" latest="Loads"/>`))
    await say('How many lines has it?', id)
    rows = await cliTakes(); cliStarts(rows)
    await questionAfter(await turnEnds(rows, first(id)))
    await questionAfter(await noticeTurnEnds(notice, 'Read.'))
    for (let i = 0; i < 4; i++) { await settled(); await new Promise((r) => setTimeout(r, 500)) }
    expect(await stored(id)).not.toContain('"Read."')
    expect(await waits(id)).toBe(1)
    // A line of his card in a later turn of that kind still answers him.
    await questionAfter(await noticeTurnEnds(notice, `Ten lines.\n\n<walnut-card thread="${id}" state="done" latest="Ten lines"/>`))
    await vi.waitFor(async () => { await settled(); expect(await waits(id)).toBe(0) }, { timeout: 10_000, interval: 300 })
    expect(await stored(id)).toContain('Ten lines.')
  }, 60_000)

  it('his question is in the chat and on a card of its own, its own turn said nothing of it', async () => {
    await say('Which column of the large sample file is empty?')
    const rows = await cliTakes(); cliStarts(rows)
    const id = await opensHisChat('Large sample file')
    await questionAfter(await turnEnds(rows, `<walnut-card thread="${id}" state="wip" latest="Looking"/>`))
    await questionAfter(await noticeTurnEnds(NOTICE, 'Read.'))
    for (let i = 0; i < 4; i++) { await settled(); await new Promise((r) => setTimeout(r, 500)) }
    expect(await stored(id)).not.toContain('"Read."')
    expect(await waits(id)).toBe(1)
  }, 60_000)

  it.each([
    ['a line', (id: string) => `<walnut-card thread="${id}" state="wip" latest="Looking"/>`],
    ['an emoji, the answer still owed', (id: string) => `<walnut-card thread="${id}" react="\u{1F44D}" owed="yes"/>`],
  ])('a question he sent while that turn worked, taken right after it, keeps the plain words of its own turn: the turn before ended on %s', async (_name, first) => {
    await say('Does the medium sample file load?')
    const rows = await cliTakes(); cliStarts(rows)
    const id = await opensHisChat('Medium sample file')
    await say('How long is it?', id)
    const ended = await turnEnds(rows, first(id)), next = await cliTakes()
    cliStarts(next)
    await questionAfter(ended)
    await questionAfter(await turnEnds(next, 'It is nine metres long.'))
    await vi.waitFor(async () => { await settled(); expect(await stored(id)).toContain('"It is nine metres long."') }, { timeout: 12_000, interval: 400 })
    const last = (await card(id)).messages.at(-1)!
    expect([last.text, last.needsLine]).toEqual(['How long is it?', undefined])
  }, 60_000)
})
