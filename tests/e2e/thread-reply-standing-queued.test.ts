/**
 * A summary a turn's end writes never stands as the reply to a message of his that turn had not
 * read (src/core/org/thread-reply-standing.ts; review of 2026-11-30). His message comes in while a
 * turn runs another job and waits in the session's queue; the turn ends, and its status line about
 * the earlier work would write the thread's summary after his message, reading as its reply. The
 * line is fenced at what the turn read (sessions/status-thread-question.ts listForQuestion), so it
 * writes nothing there, and the next turn, which reads him, gives the thread its line.
 * Nothing is called by hand: the phone's send route, the queue, the runner's turn-end event, and the
 * status question the turn-complete hook arms (tests/helpers/reply-card-flow.ts).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-reply-standing-queued', { IS_EPHEMERAL: true }))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { getQueue } from '../../src/core/session-message-queue.js'
import { readThreads } from '../../src/core/org/threads-store.js'
import { hisLastUnanswered } from '../../src/core/org/thread-reply-standing.js'
import { cliTakes, filedUnder, flow, noticeTurnEnds, of, questionAfter, say, setTag, startFlow, stopFlow, turnEnds } from '../helpers/reply-card-flow.js'

const SID = '5e55104a-0000-4000-8000-00000000b0a7'
const NOTICE = '<walnut-message kind="notification" from="Walnut: subtask" outcome="done">The soil probe reader finished: its result is in its report.</walnut-message>'

/** The session's status answer: a line for the thread the question lists under `title`, if it lists it. */
const lineFor = (title: string, state: string, words: string) => (prompt: string): string => {
  const ref = new RegExp(`(t\\d+) "${title}`).exec(prompt)?.[1]
  return ['FOR_USER_STATE: working', 'FOR_USER_NOW: Tending the beds.', ...(ref ? [`FOR_USER_THREAD: ${ref} | ${state} | ${words}`] : [])].join('\n')
}

beforeAll(async () => {
  await startFlow({ sid: SID, title: 'Kitchen garden helper', project: 'Garden' })
  await setTag(false, {})
}, 40_000)

afterAll(stopFlow)

describe('a turn end\'s line over a message of his it never read', () => {
  it('writes no summary there; the next turn, which read him, does', async () => {
    flow.statusAnswer = lineFor('Water the beans', 'working', 'Watering the beans now.')
    await say('Water the beans today, please.')
    const rows = await cliTakes()
    const beans = filedUnder(rows[0])
    await questionAfter(await turnEnds(rows, 'Watering the beans now.'))
    const first = of((await readThreads(flow.taskId)).threads, beans)!
    expect(first.reply).toBe('Watering the beans now.')
    expect(hisLastUnanswered(first)).toBe(false)

    // He writes again on it while a teammate's result wakes the node: his line waits in the queue, unread.
    await say('And the peas next to them?', beans)
    expect((await getQueue(SID)).filter((r) => r.status === 'pending')).toHaveLength(1)
    flow.statusAnswer = lineFor('Water the beans', 'working', 'The soil probe says the beans are wet enough.')
    await questionAfter(await noticeTurnEnds(NOTICE, 'The probe reader is done; the beans are wet enough.'))
    const fenced = of((await readThreads(flow.taskId)).threads, beans)!
    expect(fenced.reply).toBe('Watering the beans now.')
    expect(fenced.replyAt! < fenced.messages[fenced.messages.length - 1].at).toBe(true)
    expect(hisLastUnanswered(fenced)).toBe(true)

    // The next turn reads his message: its line is written and answers him.
    flow.statusAnswer = lineFor('Water the beans', 'answered', 'Beans and peas are both watered.')
    const next = await cliTakes()
    await questionAfter(await turnEnds(next, 'The peas are watered too.'))
    const done = of((await readThreads(flow.taskId)).threads, beans)!
    expect(done).toMatchObject({ reply: 'Beans and peas are both watered.' })
    expect(hisLastUnanswered(done)).toBe(false)
  }, 60_000)
})
