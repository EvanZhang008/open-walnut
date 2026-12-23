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
import { wordsReadbackText } from '../../../src/core/sessions/user-words-readback.js'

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
    expect(wordsReadbackText((await wordsRecordFor(task))!)).toContain(plan)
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

  // The row's words and time decide, never what he sends instead: that may be empty, edited or said before.
  it('a rewind leaves out the message it went back to and all after it, in place or in a copy', async () => {
    const [a, b] = [await newTask(), await newTask()]
    const t0 = Date.now() - 3 * 3_600_000
    for (const [i, text] of ['go on', 'use the blue pots', 'go on', 'paint them green', 'go on'].entries()) await sayTo(a, 's1', text, t0 + i * 300_000)
    // To the middle one: the same words were said before it and, within minutes, after it.
    const row = { text: 'go on', timestamp: new Date(t0 + 2 * 300_000 + 2_000).toISOString() }
    await carryUserWords(a.id, b.id, { rewoundTo: row })
    expect(await textsOf(b.id)).toEqual(['go on', 'use the blue pots'])
    await dropRewoundWords(a.id, 's1', row)
    expect(await textsOf(a.id)).toEqual(['go on', 'use the blue pots'])
  })

  it('a rewind of one session never drops what he wrote to another one of the task', async () => {
    const a = await newTask()
    const t0 = Date.now() - 3_600_000
    await sayTo(a, 's1', 'use the blue pots', t0)
    await sayTo(a, 's2', 'use plan two', t0 + 600_000)
    await say(a, 'no session named', t0 + 1_200_000)
    await dropRewoundWords(a.id, 's1', { text: 'use the blue pots', timestamp: new Date(t0 + 1_000).toISOString() })
    expect(await textsOf(a.id)).toEqual(['use plan two', 'no session named'])
  })

  it('messages sent together are one line: going back to it takes them all, by id or by words', () => {
    const at = (i: number) => new Date(1_000_000 + i * 1_000).toISOString()
    const mk = (i: number, text: string, extra = {}) => ({ id: `ua-000${i}`, at: at(i), text, via: 'chat' as const, state: 'closed' as const, ...extra })
    const line = [{ msgId: 'q-1', lineUuid: 'L', text: 'first do this', timestamp: at(9) }, { msgId: 'L', text: 'then that', timestamp: at(9) }]
    const row = rowOfHis([{ msgId: 'x', text: 'before' }, ...line], line[1])
    expect(row.ids).toEqual(['q-1', 'L'])
    expect(keptByRewind([mk(0, 'before'), mk(1, 'first do this'), mk(2, 'then that'), mk(20, 'later')], row).map((x) => x.text)).toEqual(['before'])
    expect(keptByRewind([mk(0, 'before'), mk(1, 'reworded', { key: 'q-1' }), mk(2, 'then that')], row).map((x) => x.text)).toEqual(['before'])
    // Pictures only: sent before its row was written.
    expect(keptByRewind([mk(0, 'before'), mk(1, '', { images: ['/p.png'] })], { text: '', timestamp: at(9) }).map((x) => x.text)).toEqual(['before'])
  })

  it('a row whose words match nothing is placed by its time; one with neither drops nothing', () => {
    const asks = [0, 1, 2].map((i) => ({ id: `ua-000${i}`, at: new Date(i * 60_000).toISOString(), text: `m${i}`, via: 'chat' as const, state: 'closed' as const }))
    expect(keptByRewind(asks, { text: 'other', timestamp: new Date(60_000).toISOString() }).map((x) => x.text)).toEqual(['m0'])
    expect(keptByRewind(asks, {})).toHaveLength(3)
  })
})
