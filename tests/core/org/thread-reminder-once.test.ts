/**
 * The threads' reminder names a thread once until he writes on it again (src/core/org/thread-reminded.ts), replayed as it went
 * wrong on 2026-12-26: he wrote four messages in one matter, each got "working on it", the result came under the last one, and
 * the agent, obeying each reminder, was reminded again by what it had just written: four rewrites in 50 minutes. Through the
 * real pass, the real store and the switches of daily use; only the send into the session is stood in. Invented garden data.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-reminder-once', { IS_EPHEMERAL: false }))
const notes = vi.hoisted(() => [] as string[])
vi.mock('../../../src/core/session-message-queue.js', async (orig) => ({
  ...await orig<typeof import('../../../src/core/session-message-queue.js')>(),
  sendMessageToSession: async (_sid: string, message: string) => { notes.push(message); return { messageId: `qm-${notes.length}` } },
}))

import { WALNUT_HOME } from '../../../src/constants.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { _resetOrgEnabledForTesting } from '../../../src/core/org/org-enabled.js'
import { status5Of } from '../../../src/core/org/thread-status5.js'
import { runThreadRecheck } from '../../../src/core/org/thread-recheck.js'
import { compactNode } from '../../../src/core/org/thread-compact-run.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { fileThreadMessage, patchThread, readThreads, setThreadAnswers } from '../../../src/core/org/threads-store.js'
import { createSessionRecord, updateSessionRecord } from '../../../src/core/session-tracker.js'
import { refreshPromptInputs } from '../../../src/core/sessions/prompt-inputs.js'
import { addTask, updateTaskRaw } from '../../../src/core/task-manager.js'

type Any = any
const SID = '5e55104a-0000-4000-8000-0000000ca4d6'
const T0 = Date.UTC(2026, 11, 26, 8, 0, 0)
const MIN = 60_000
let id = '', T = ''

const clock = (min: number) => vi.setSystemTime(T0 + min * MIN)
const his = async (min: number, text: string) => {
  clock(min)
  const made = await fileThreadMessage(id, { text, via: T ? 'follow-up' : 'chat', at: new Date().toISOString(), sid: SID, ...(T ? { threadId: T } : {}) } as Any)
  T = made.thread.id
}
const agent = async (min: number, patch: Any) => { clock(min); await patchThread(id, T, patch, `task:${id}` as Any, { sid: SID, host: '__local__' } as Any) }
/** The agent's reply under his `n`th message, as its chat line files it; `held`: a line that says the work goes on, or (`to`) that a task has it. */
const under = async (min: number, n: number, text: string, held = false, to?: string) => {
  clock(min)
  await setThreadAnswers(id, new Map([[(await thread()).messages[n].id, { text, at: new Date().toISOString(), sid: SID, host: '__local__', part: true, ...(held ? { interim: true } : {}), ...(to ? { interim: true, handedTo: [to] } : {}) }]]) as Any)
}
const thread = async (): Promise<Any> => (await readThreads(id)).threads.find((t) => t.id === T)!
/** A pass every five minutes, as the timer makes them; `obey` is what the agent does about each note. Returns when each note went. */
const passes = async (from: number, to: number, obey: (note: string, min: number, nth: number) => Promise<void>) => {
  const went: number[] = []
  for (let min = from; min <= to; min += 5) {
    clock(min)
    const before = notes.length
    await runThreadRecheck(Date.now())
    for (const note of notes.slice(before)) { went.push(min); await obey(note, min, went.length) }
  }
  return went
}
/** What an agent does that takes each reminder at its word: asked how unread replies are shown it combines them; told a message has no answer, it answers again, under two of his messages. */
const obeys = async (note: string, min: number, nth: number) => {
  if (note.includes('thread_compact')) await compactNode(id, { min: 2, by: `task:${id}` as Any, only: T, words: { text: null } })
  if (!/only your holding words|has no reply on this thread/.test(note)) return
  const text = `All four beds are planted, told again for the ${nth}. time: carrots, peas, beans and leeks, netted since noon.`
  await under(min + 1, 0, text); await under(min + 1.1, 2, text)
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: T0 })
  notes.length = 0; T = ''
  closeThreadsDb()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }); await fsp.mkdir(WALNUT_HOME, { recursive: true })
  _resetOrgEnabledForTesting(true)
  await updateConfig({ experimental: { ...LIVE_THREADS_FLAGS } } as Any); await refreshPromptInputs()
  id = (await addTask({ title: 'Vegetable beds', category: 'Garden', project: 'Beds' } as Any)).task.id
  await createSessionRecord(SID, id, 'Beds', WALNUT_HOME)
  await updateSessionRecord(SID, { process_status: 'stopped' })
  await updateTaskRaw(id, () => ({ threads_on: true, session_id: SID, phase: 'IN_PROGRESS', status: 'in_progress' } as Any), { push: false })
})
afterEach(async () => { vi.useRealTimers(); _resetOrgEnabledForTesting(); closeThreadsDb(); await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {}) })

describe('one reminder for one stretch', () => {
  it('four messages, "working on it" under each, the result under the last: an agent that obeys is reminded at most once in two hours', async () => {
    const said = ['Plant the carrots in the first bed.', 'And the peas in the second.', 'Beans in the third, please.', 'Leeks go in the last one.']
    for (const [i, text] of said.entries()) await his(i, text)
    await agent(3.4, { state: 'working' })
    for (const i of said.keys()) await under(3.5 + i / 10, i, `Working on it: bed ${i + 1} is next.`, i === 0 || i === 3)
    await under(21, 3, 'All four beds are planted: carrots, peas, beans, leeks. The netting is up.')
    expect(status5Of(await thread(), Date.now()).unanswered).toBeUndefined()
    const went = await passes(25, 145, obeys)
    expect(went.length, notes.join('\n---\n')).toBeLessThanOrEqual(1)
  })

  it('no result yet: reminded once half an hour after his last message, whatever the agent writes about it, and again only after he writes', async () => {
    await his(0, 'Plant the carrots in the first bed.')
    await his(2, 'And the peas in the second.')
    const progress = async (_n: string, min: number, nth: number) => agent(min + 1, { state: 'working', reply: `Still digging, part ${nth}.` })
    expect(await passes(5, 125, progress)).toEqual([35])
    expect(notes[0]).toContain('has no reply on this thread')
    await his(130, 'How far is it?')
    expect(await passes(135, 255, progress)).toEqual([160])
  })

  it('a later answer stands for his earlier message; his message after it is reminded of', async () => {
    await his(0, 'Plant the carrots in the first bed.')
    await his(1, 'And the peas in the second.')
    await agent(3, { state: 'answered', reply: 'Both are in: carrots in the first bed, peas in the second.' })
    expect(await passes(5, 60, obeys)).toEqual([])
    await his(61, 'And water them?')
    const went = await passes(65, 185, obeys)
    expect(went).toEqual([95])
    expect(notes[0]).toContain('has no reply on this thread')
  })

  describe('a question handed to a task that stops with no result', () => {
    const status = (task: string, min: number, state: 'working' | 'waiting') => updateTaskRaw(task, { user_status: { state, at: new Date(T0 + min * MIN).toISOString(), lines: [] } } as Any, { push: false })
    let other = ''
    const quiet = async () => {}
    beforeEach(async () => {
      other = (await addTask({ title: 'Irrigation', category: 'Garden', project: 'Beds' } as Any)).task.id
      await updateTaskRaw(other, () => ({ phase: 'IN_PROGRESS', status: 'in_progress' } as Any), { push: false })
      await status(id, 0, 'waiting'); await status(other, 0, 'working')
    })
    /** Passes from `from` on, the other task stopping at minute 61, and once more at 200 after it worked again. */
    const stops = async (from: number) => {
      const went = await passes(from, 60, quiet)
      clock(61); await status(other, 61, 'waiting')
      went.push(...await passes(65, 175, quiet))
      clock(180); await status(other, 180, 'working'); went.push(...await passes(180, 195, quiet))
      clock(200); await status(other, 200, 'waiting'); went.push(...await passes(205, 300, quiet))
      return went
    }

    it('it was reminded of before it went there: told once more, after the task stopped', async () => {
      await his(0, 'Is the pump worn?')
      expect(await passes(5, 35, quiet)).toEqual([30])
      await agent(40, { state: 'working', tasks: [other] }); await under(41, 0, 'With the irrigation task.', true, other)
      const went = await stops(45)
      expect(went).toHaveLength(1)
      expect(went[0]).toBeGreaterThan(61)
    })

    it.each([['words that only tell', 'With the irrigation task.'], ['words that say more', 'The irrigation task has the pump now. It takes the housing apart, measures the wear on the two bearings and the seal, and then says whether a new one is needed.']])('his later question was answered while it worked (%s): told once, after the task stopped', async (_name, words) => {
      await his(0, 'Is the pump worn?')
      await agent(1, { state: 'working', tasks: [other] }); await under(1.5, 0, words, true, other)
      await his(5, 'And where do the leeks go?'); await under(8, 1, 'In the last bed, two rows.')
      const went = await stops(10)
      expect(went).toHaveLength(1)
      expect(went[0]).toBeGreaterThan(61)
    })

    it('told of after it stopped, then of a later message while it works again: never told of a second time', async () => {
      await his(0, 'Is the pump worn?')
      await agent(1, { state: 'working', tasks: [other] }); await under(1.5, 0, 'With the irrigation task.', true, other)
      await his(5, 'And where do the leeks go?'); await under(8, 1, 'In the last bed, two rows.')
      clock(61); await status(other, 61, 'waiting')
      expect(await passes(65, 115, quiet)).toHaveLength(1)
      clock(118); await status(other, 118, 'working')
      await his(120, 'And the beans?')
      expect(await passes(125, 180, quiet)).toHaveLength(1)
      clock(181); await status(other, 181, 'waiting')
      expect(await passes(185, 320, quiet)).toEqual([])
    })
  })

  it('a second message of his is told of by itself: the first one\'s "on it" never uses up its reminder', async () => {
    await updateTaskRaw(id, { user_status: { state: 'waiting', at: new Date(T0).toISOString(), lines: [] } } as Any, { push: false })
    await his(0, 'Is the pump worn?'); await agent(1, { state: 'working' }); await under(1.5, 0, 'On it.', true)
    await his(8, 'And where do the leeks go?')
    expect(await passes(10, 120, async () => {})).toEqual([40])
    expect(notes[0]).toContain('has no reply on this thread')
    // Told of the first by the wip line, then he writes again: that one is told of too.
    await his(125, 'And the leeks?'); await under(126, 2, 'On it.', true)
    const later = await passes(130, 200, async () => {})
    expect(later).toHaveLength(1)
  })
})
