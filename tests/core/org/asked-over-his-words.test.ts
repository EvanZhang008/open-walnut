/**
 * The agent asks him again and says nothing to what he wrote: the decision goes up, his words stay "No reply yet", and
 * the agent is told at once which words of his wait, in his own words, for a line that
 * holds the question alone says nothing to them. Told by what the line holds beside its
 * question, never by what the words mean. Through the turn end's own write, on both stores. Garden data.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-asked-over-his-words'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { refreshPromptInputs } from '../../../src/core/sessions/prompt-inputs.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import * as store from '../../../src/core/org/threads-store.js'
import { applyReplyCards, resetHeldCards } from '../../../src/core/org/reply-card.js'
import { resetToldRefusals } from '../../../src/core/org/reply-card-told.js'
import { _forgetNumberMarks } from '../../../src/core/org/thread-numbers.js'
import { setAnswerBeforeAsk } from '../../../src/core/org/answer-before-ask-switch.js'
import { unansweredOf } from '../../../src/core/org/thread-status5.js'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags.js'
import type { ThreadPatch } from '../../../src/core/org/thread-patch-types.js'

let NODE = '', n = 0
const SID = '5e55104a-0000-4000-8000-0000000a5c06'
const NOW = Date.parse('2026-12-28T12:00:00.000Z')
const ago = (min: number) => new Date(NOW - min * 60_000).toISOString()
const ASK = 'Shall I order the seed?', WHOLE = 'The seed comes in small bags and two bags cover the bed.', HIS = 'Does it like shade?', ANSWER = 'Yes, half shade suits it.'
const read = async (id: string) => (await store.readThreads(NODE)).threads.find((t) => t.id === id)!
const waiting = async (id: string) => unansweredOf(await read(id) as never)
const line = (id: string, more = ` ask="${ASK}"`) => `<walnut-card thread="${id}" needs="you" options="Order it; Not yet" kind="spending" why="It is a choice about the garden." latest="Seed: order it or not"${more}/>`
const ends = (reply: string, prev: number, min: number) => {
  vi.setSystemTime(NOW - min * 60_000)
  return applyReplyCards({ task: { id: NODE, title: 'Garden', threads_on: true } as never, sessionId: SID, reply, replies: [reply], endedAt: ago(min), prevEndedAt: ago(prev), turn: { after: ago(prev), upTo: ago(min) } as never })
}
const writes = async (text: string, min: number, threadId?: string) => { vi.setSystemTime(NOW - min * 60_000); return store.fileThreadMessage(NODE, { text, via: 'chat', at: ago(min), ...(threadId ? { threadId } : {}) }) }

afterAll(async () => {
  vi.useRealTimers(); setAnswerBeforeAsk(false)
  _resetThreadsBackendForTesting(undefined); closeThreadsDb()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe.each([['JSON files', false], ['the Threads database', true]] as const)('on %s', (_, db) => {
  let id = '', his = ''
  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: NOW })
    NODE = `node-asked-over-${++n}`
    closeThreadsDb(); resetHeldCards(); resetToldRefusals()
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
    await fsp.mkdir(WALNUT_HOME, { recursive: true })
    _resetThreadsBackendForTesting(db)
    _forgetNumberMarks()
    await updateConfig({ experimental: LIVE_THREADS_FLAGS } as never); await refreshPromptInputs(); setAnswerBeforeAsk(true)
    id = (await writes('How is the seed bed?', 60)).thread.id
    await ends(`${WHOLE}\n\n${line(id)}`, 70, 50)
    his = (await writes(HIS, 40, id)).message.id
    expect(await waiting(id)).toEqual([his])
  })

  it.each([
    ['no words', () => line(id)],
    ['no words and decision="same"', () => line(id, ' decision="same"')],
    ['another question and no words', () => line(id, ' ask="Which seed shall I order?"')],
    ['no words, his message named', () => line(id, ` ask="${ASK}" continues="${his}"`)],
    ['no words and decision="same", his message named', () => line(id, ` decision="same" continues="${his}"`)],
    ['its question alone, in bold', () => `**${ASK}**\n\n${line(id)}`],
    ['the words he read before', () => `${WHOLE}\n\n${line(id)}`],
    ['a summary of the words he read before', () => line(id, ` ask="${ASK}" summary="${WHOLE}"`)],
  ])('a line with %s: his words wait, the decision is up, and the agent is told', async (_n, reply) => {
    const told = await ends(reply(), 45, 30)
    expect((await read(id)).state).toBe('needs')
    expect(await waiting(id)).toEqual([his])
    expect(told.notes.map((x) => x.reason)).toEqual([expect.stringContaining(`he still waits for an answer to "${HIS}" (${his})`)])
    // Answered then, on the same card: nothing waits, and nothing is told.
    const next = await ends(`${ANSWER}\n\n${line(id, ` ask="${ASK}" continues="${his}"`)}`, 30, 20)
    expect(await waiting(id)).toEqual([])
    expect(next.notes).toEqual([])
  })

  it('another question on a line that names his message answers it: nothing waits, nothing is told', async () => {
    const told = await ends(line(id, ` ask="Shade from which wall?" continues="${his}"`), 45, 30)
    expect(await waiting(id)).toEqual([])
    expect(told.notes).toEqual([])
  })

  it('two messages of his: both wait, and both are named', async () => {
    const second = (await writes('And how deep does it go?', 38, id)).message.id
    const told = await ends(line(id), 45, 30)
    expect(await waiting(id)).toEqual([his, second])
    const said = told.notes.map((x) => x.reason).join('\n')
    expect(said).toContain('"And how deep does it go?"')
  })

  it('a line that answers him and asks again in one reply: answered, nothing told', async () => {
    const told = await ends(`${ANSWER}\n\n${line(id)}`, 45, 30)
    expect(await read(id)).toMatchObject({ state: 'needs', ask: ASK })
    expect(await waiting(id)).toEqual([])
    expect(told.notes).toEqual([])
  })

  it('his words where the card has nothing new, then the answer in the same turn above an earlier line: answered', async () => {
    vi.setSystemTime(NOW - 30 * 60_000)
    const first = `${ANSWER}\n\n${line(id)}`, last = line(id)
    const told = await applyReplyCards({ task: { id: NODE, title: 'Garden', threads_on: true } as never, sessionId: SID, reply: last, replies: [first, last], endedAt: ago(30), prevEndedAt: ago(45), turn: { after: ago(45), upTo: ago(30) } as never })
    expect(await waiting(id)).toEqual([])
    expect(told.notes).toEqual([])
  })

  it('a thread_update that answers him and asks again, then its bare line: the line passes nothing over', async () => {
    vi.setSystemTime(NOW - 35 * 60_000)
    await store.patchThread(NODE, id, { state: 'needs', ask: ASK, reply: `${ANSWER} ${WHOLE}`, options: [{ label: 'Order it' }, { label: 'Not yet' }], user_kind: 'spending', user_kind_why: 'It is a choice about the garden.' } as ThreadPatch, `task:${NODE}`, { sid: SID } as never, { author: true })
    const told = await ends(line(id), 45, 30)
    expect(told.notes).toEqual([])
  })

  it('a thread_update that asks again is told in its own answer', async () => {
    const places: string[] = []
    vi.setSystemTime(NOW - 30 * 60_000)
    await store.patchThread(NODE, id, { state: 'needs', ask: ASK, reply: WHOLE, options: [{ label: 'Order it' }, { label: 'Not yet' }], user_kind: 'spending', user_kind_why: 'It is a choice about the garden.' } as ThreadPatch, `task:${NODE}`, { sid: SID } as never, { author: true, placesOut: places })
    expect(await waiting(id)).toEqual([his])
    expect(places).toEqual([expect.stringContaining(`"${HIS}" (${his})`)])
  })
})
