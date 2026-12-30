/**
 * An emoji in place of "got it", on a real server with only the CLI faked (src/core/org/message-reactions.ts): it stands on his
 * message, leaves him nothing to read and nothing owed; a question that is still worked on stays owed; a result beside an emoji
 * is his to read as ever. Invented garden data.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-message-reactions'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { readThreads } from '../../src/core/org/threads-store.js'
import { statusItemsOf } from '../../src/core/org/thread-status5.js'
import { getTask } from '../../src/core/task-manager.js'
import { cardOf, cliTakes, flow, of, questionAfter, say, setTag, startFlow, stopFlow, stopHook, turnEnds } from '../helpers/reply-card-flow.js'

const SID = '5e55104a-0000-4000-8000-0000000f0987'
const UP = '\u{1F44D}'
const thread = async (id: string) => of((await readThreads(flow.taskId)).threads, id)!
const owed = async (id: string) => statusItemsOf(await thread(id) as never).filter((x) => x.owed).length

beforeAll(async () => {
  await startFlow({ sid: SID, title: 'Garden helper', project: 'Garden' })
  await setTag(true, { threads_kept_by_walnut: true, threads_reply_is_card: true })
}, 40_000)
afterAll(stopFlow)

describe('an emoji on his message', () => {
  it('in place of words: it stands there, no answer is filed and none is owed, and the task does not come back to him', async () => {
    await say('I ordered the seeds already.')
    const rows = await cliTakes(), id = await cardOf(rows[0])
    // The turn may end on it: no card line is asked for, which would be one more message to him.
    expect((await stopHook(`<walnut-card react="${UP}"/>`)).decision).toBeUndefined()
    flow.statusAnswer = 'FOR_USER_STATE: waiting\nFOR_USER_WAITING_ON: outside: the seed shop\nFOR_USER_NOW: Seeds.'
    await questionAfter(await turnEnds(rows, `<walnut-card react="${UP}"/>`))
    await vi.waitFor(async () => { expect((await thread(id)).messages[0]?.reactions?.[0]?.emoji).toBe(UP) }, { timeout: 10_000, interval: 100 })
    const t = await thread(id)
    expect(t.messages[0]!.answer).toBeUndefined()
    expect((t.messages[0]!.replies ?? []).filter((r) => r.text.trim())).toEqual([])
    expect(await owed(id)).toBe(0)
    await vi.waitFor(async () => { expect((await getTask(flow.taskId))?.status_report?.now).toContain('Seeds') }, { timeout: 10_000, interval: 100 })
    expect((await getTask(flow.taskId))!.status_report!.answered_person).toBeUndefined()
    // His task holds nothing new for him either: no red dot.
    expect((await getTask(flow.taskId))!.unread ?? false).toBe(false)
  }, 60_000)

  it('on a question still worked on: it stands there and the answer is still owed', async () => {
    await say('How long a hose do I need?')
    const rows = await cliTakes(), id = await cardOf(rows[0])
    flow.statusAnswer = 'FOR_USER_STATE: working\nFOR_USER_NOW: Hose.'
    await questionAfter(await turnEnds(rows, `<walnut-card thread="${id}" state="wip" react="${UP}" owed="yes" latest="Measuring the path"/>`))
    await vi.waitFor(async () => { expect((await thread(id)).messages.at(-1)?.reactions?.[0]?.emoji).toBe(UP) }, { timeout: 10_000, interval: 100 })
    expect(await owed(id)).toBeGreaterThan(0)
  }, 60_000)

  it('beside a result: the result is his to read', async () => {
    await say('How deep should the raised bed be?')
    const rows = await cliTakes(), id = await cardOf(rows[0])
    flow.statusAnswer = 'FOR_USER_STATE: done\nFOR_USER_NOW: Bed.'
    await questionAfter(await turnEnds(rows, `The bed takes 40 cm of soil.\n\n<walnut-card thread="${id}" state="done" react="${UP}"/>`))
    await vi.waitFor(async () => { expect((await thread(id)).messages.at(-1)?.reactions?.[0]?.emoji).toBe(UP) }, { timeout: 10_000, interval: 100 })
    const m = (await thread(id)).messages.at(-1)!
    expect(m.answer?.text).toBe('The bed takes 40 cm of soil.')
    expect((await getTask(flow.taskId))!.unread).toBe(true)
    expect(m.asksNothing).toBeUndefined()
  }, 60_000)
})
