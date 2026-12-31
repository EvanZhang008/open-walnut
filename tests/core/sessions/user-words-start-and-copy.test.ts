/**
 * The user's words that pass no chat send are kept too: the message a session starts with, and those of
 * a conversation that was copied (a fork, a rewind). 2026-12-23: a real try of the readback after a
 * compaction found every message of a task but its first, often the longest he writes there.
 */
import fs from 'node:fs/promises'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-user-words-start'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { addTask, _resetForTesting } from '../../../src/core/task-manager.js'
import { carryUserWords, dropRewoundWords, fileLaunchWords, keptByRewind, rowOfHis, prepareUserAskCapture, readUserAsks, wordsRecordFor } from '../../../src/core/sessions/user-asks.js'
import { lineUuidFor } from '../../../src/providers/batch-uuid.js'
import { wordsAtOnce } from '../../../src/core/sessions/user-words-readback.js'

let n = 0
const newTask = async () => (await addTask({ title: `Plant the beds ${++n}`, project: 'garden' } as never)).task
const textsOf = async (id: string) => (await readUserAsks(id)).asks.map((a) => a.text)
async function say(task: Awaited<ReturnType<typeof newTask>>, message: string, now: number): Promise<void> {
  await (await prepareUserAskCapture({ task, message, inChat: true, now }))!.commit()
}

beforeEach(async () => {
  _resetForTesting()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  await fs.mkdir(WALNUT_HOME, { recursive: true })
})

describe('words that pass no chat send', () => {
  it('the message he starts a task with is in the readback, once; an agent\'s start is not', async () => {
    const task = await newTask()
    const plan = `Goal: new beds.\n${'step. '.repeat(300)}\nThe old hose is used by two other beds.`
    await fileLaunchWords({ taskId: task.id, message: plan, source: 'quick-start' })
    await fileLaunchWords({ taskId: task.id, message: plan, source: 'quick-start' })
    await fileLaunchWords({ taskId: task.id, message: 'an agent wrote this', source: 'quick-start', callerSid: 'agent-1' })
    await fileLaunchWords({ taskId: task.id, message: 'a routine wrote this', source: 'routine' })
    expect(await textsOf(task.id)).toEqual([plan])
    expect(wordsAtOnce((await wordsRecordFor(task))!).parts[0]).toContain(plan)
  })

  it('a fork takes his words along, owed by the task they were asked in only', async () => {
    const [a, b] = [await newTask(), await newTask()]
    const t0 = Date.now() - 3_600_000
    await say(a, 'use the blue pots', t0)
    await say(a, 'and water them twice', t0 + 600_000)
    await carryUserWords(a.id, b.id)
    await fileLaunchWords({ taskId: b.id, message: 'try it with clay pots', source: 'quick-start' })
    await carryUserWords(a.id, b.id)
    const kept = (await readUserAsks(b.id)).asks
    expect(kept.map((x) => x.text)).toEqual(['use the blue pots', 'and water them twice', 'try it with clay pots'])
    expect(kept.map((x) => x.state)).toEqual(['closed', 'closed', 'open'])
    expect((await readUserAsks(a.id)).asks.every((x) => x.state === 'open')).toBe(true)
  })

  it('a fork takes what its own conversation holds, not what he wrote to another session of the task', async () => {
    const [a, b] = [await newTask(), await newTask()]
    const t0 = Date.now() - 3_600_000
    for (const [i, [sid, text]] of [['s0', 'the first plan'], ['s1', 'use the blue pots'], ['s2', 'use plan two']].entries()) {
      await (await prepareUserAskCapture({ task: a, message: text, inChat: true, sid, now: t0 + i * 600_000 }))!.commit()
    }
    await carryUserWords(a.id, b.id, { session: { id: 's1', startedAt: new Date(t0 + 300_000).toISOString() } })
    expect(await textsOf(b.id)).toEqual(['the first plan', 'use the blue pots'])
  })

  const sayTo = async (task: Awaited<ReturnType<typeof newTask>>, sid: string, message: string, now: number, key?: string) =>
    (await prepareUserAskCapture({ task, message, inChat: true, sid, now, ...(key ? { key } : {}) }))!.commit()

  // The id he sent the row's message under decides, never words: they may be said before and after it.
  it('a rewind leaves out the message it went back to and all after it, in place or in a copy', async () => {
    const [a, b] = [await newTask(), await newTask()]
    const t0 = Date.now() - 3 * 3_600_000
    for (const [i, text] of ['go on', 'use the blue pots', 'go on', 'paint them green', 'go on'].entries()) await sayTo(a, 's1', text, t0 + i * 300_000, `qm-${i}`)
    // To the middle one: the same words were said before it and, within minutes, after it.
    const row = { ids: ['row-of-it', 'qm-2'], timestamp: new Date(t0 + 2 * 300_000 + 2_000).toISOString() }
    await carryUserWords(a.id, b.id, { rewoundTo: row })
    expect(await textsOf(b.id)).toEqual(['go on', 'use the blue pots'])
    await dropRewoundWords(a.id, 's1', row)
    expect(await textsOf(a.id)).toEqual(['go on', 'use the blue pots'])
  })

  it('a rewind of one session never drops what he wrote to another one of the task', async () => {
    const a = await newTask()
    const t0 = Date.now() - 3_600_000
    await sayTo(a, 's1', 'use the blue pots', t0, 'qm-pots')
    await sayTo(a, 's2', 'use plan two', t0 + 600_000)
    await say(a, 'no session named', t0 + 1_200_000)
    await dropRewoundWords(a.id, 's1', { ids: ['qm-pots'], timestamp: new Date(t0 + 1_000).toISOString() })
    expect(await textsOf(a.id)).toEqual(['use plan two', 'no session named'])
  })

  it('messages sent together are one line: going back to it takes them all, by the ids they were sent under', () => {
    const at = (i: number) => new Date(1_000_000 + i * 1_000).toISOString()
    const mk = (i: number, text: string, key: string) => ({ id: `ua-000${i}`, at: at(i), text, via: 'chat' as const, state: 'closed' as const, key })
    const line = [{ msgId: 'q-1', lineUuid: 'L', timestamp: at(9) }, { msgId: 'L', walnutMessageId: 'q-2', timestamp: at(9) }]
    const row = rowOfHis([{ msgId: 'x' }, ...line], line[1])
    expect(row.ids).toEqual(['q-1', 'L', 'q-2'])
    expect(keptByRewind([mk(0, 'before', 'q-0'), mk(1, 'first do this', 'q-1'), mk(2, 'then that', 'q-2'), mk(20, 'later', 'q-3')], row).map((x) => x.text)).toEqual(['before'])
  })

  // A restart forgets which row a line was sent as (echo-claims.ts): only the line's own id is left of it.
  it('after a restart the row is found by its line: the uuid the send gave it, or the one its queue row names', () => {
    const at = (i: number) => new Date(1_000_000 + i * 60_000).toISOString()
    const mk = (i: number, text: string, more: object) => ({ id: `ua-000${i}`, at: at(i), text, via: 'chat' as const, state: 'open' as const, ...more })
    const asks = [mk(0, 'plant the beds', { key: 'qm-0' }), mk(1, 'take the old shed down', { key: 'qm-1', line: 'line-1' }), mk(2, 'no, keep it', { key: 'qm-2' }), mk(3, 'and paint it', { key: 'qm-3' })]
    const kept = (id: string) => keptByRewind(asks, { ids: [id], timestamp: at(9) }).map((a) => a.text)
    expect(kept('line-1')).toEqual(['plant the beds'])
    expect(kept(lineUuidFor([{ id: 'qm-2' }]))).toEqual(['plant the beds', 'take the old shed down'])
    // Two that waited and went out together are one line.
    expect(kept(lineUuidFor([{ id: 'qm-2' }, { id: 'qm-3' }]))).toEqual(['plant the beds', 'take the old shed down'])
  })

  it('one sent with no line of its own (the phone, the first words) keeps the line its row will have, so going back to a row nobody filed leaves it', async () => {
    const task = await newTask()
    await (await prepareUserAskCapture({ task, message: 'paint the shed green', inChat: true, sid: 's-1', key: 'qm-1', now: 1_000_000 }))!.commit()
    const { asks } = await readUserAsks(task.id)
    expect(asks[0]!.line).toBe(lineUuidFor([{ id: 'qm-1' }]))
    expect(keptByRewind(asks, { ids: ['a press'], timestamp: new Date(1_060_000).toISOString() })).toHaveLength(1)
  })

  it('a row that names none of his messages is placed by its time: what he took back goes, what he wrote before it stays; one with neither drops nothing', () => {
    const asks = [0, 1, 2].map((i) => ({ id: `ua-000${i}`, at: new Date(i * 60_000).toISOString(), text: 'go on', via: 'chat' as const, state: 'closed' as const }))
    // Filed before lines were kept: the newest one before the row is the row's own.
    expect(keptByRewind(asks, { ids: ['another'], timestamp: new Date(60_500).toISOString() })).toHaveLength(1)
    // One that names its line is another message than this row's.
    expect(keptByRewind(asks.map((a) => ({ ...a, line: `line-${a.id}` })), { ids: ['another'], timestamp: new Date(60_500).toISOString() })).toHaveLength(2)
    expect(keptByRewind(asks, {})).toHaveLength(3)
  })
})
