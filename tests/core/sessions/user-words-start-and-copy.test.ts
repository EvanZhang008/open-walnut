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
import { carryUserWords, fileLaunchWords, prepareUserAskCapture, readUserAsks, wordsRecordFor } from '../../../src/core/sessions/user-asks.js'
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

  it('a rewind leaves out the message it went back to and all after it', async () => {
    const [a, b] = [await newTask(), await newTask()]
    const t0 = Date.now() - 3_600_000
    await say(a, 'use the blue pots', t0)
    await say(a, 'paint them green', t0 + 600_000)
    await say(a, 'no, stop', t0 + 1_200_000)
    await carryUserWords(a.id, b.id, { before: 'paint them green' })
    expect(await textsOf(b.id)).toEqual(['use the blue pots'])
  })
})
