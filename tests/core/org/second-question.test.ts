/**
 * One decision waits on a card and the agent asks a second, different one there (2026-12-27): the second takes the first
 * one's place, as the agents' instructions say ("It replaces the last one"). The first stays on the card as replaced, with its
 * choices, and the second asks with its own. By a card line and by thread_update, in a later turn, in the very turn whose
 * thread_update asked the first (its line yielded: the words were filed as a plain answer and he was never asked), and when no
 * turn end is known (after a restart). Each text stands once. A line that asks the same decision again still leaves the
 * thread_update's words and choices up. Through the turn end's own write, on both stores. Invented garden data.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-second-question'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import * as store from '../../../src/core/org/threads-store.js'
import { applyReplyCards, resetHeldCards } from '../../../src/core/org/reply-card.js'
import { setAnswerBeforeAsk } from '../../../src/core/org/answer-before-ask-switch.js'
import { _forgetNumberMarks } from '../../../src/core/org/thread-numbers.js'
import { requestsOf } from '../../../src/core/org/thread-requests.js'
import { status5Of } from '../../../src/core/org/thread-status5.js'
import { refreshPromptInputs } from '../../../src/core/sessions/prompt-inputs.js'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags.js'

let NODE = '', n = 0
const SID = '5e55104a-0000-4000-8000-0000000b0a02'
const NOW = Date.parse('2026-12-26T12:00:00.000Z')
const ago = (min: number) => new Date(NOW - min * 60_000).toISOString()
const Q1 = 'Larch or oak for the raised bed?', P1 = ['Larch', 'Oak'], W1 = 'The raised bed needs boards that stand wet soil.'
const Q2 = 'Where does the compost bin go?', P2 = ['By the shed', 'Behind the hedge'], W2 = 'The compost bin came today and stands on the path.'
const KIND = { user_kind: 'user_own', user_kind_why: 'It is his garden.' }
const LATEST = 'Bin: where it goes'
const line = (id: string, options: readonly string[], more = '') => `<walnut-card thread="${id}" needs="you"${options.length ? ` options="${options.join('; ')}"` : ''} kind="user_own" why="It is his garden." latest="${LATEST}"${more}/>`
const ends = (reply: string, prev: number | null, min = 1) => {
  vi.setSystemTime(NOW - min * 60_000)
  return applyReplyCards({ task: { id: NODE, title: 'Garden', threads_on: true } as never, sessionId: SID, reply, replies: [reply], endedAt: ago(min), ...(prev === null ? {} : { prevEndedAt: ago(prev), turn: { after: ago(prev), upTo: ago(min) } as never }) })
}
afterAll(async () => { vi.useRealTimers(); setAnswerBeforeAsk(false); _resetThreadsBackendForTesting(undefined); closeThreadsDb(); await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {}) })

describe.each([['JSON files', false], ['the Threads database', true]] as const)('on %s', (_, db) => {
  let id = ''
  const op = (ask: string, reply: string, options: string[], min: number) => { vi.setSystemTime(NOW - min * 60_000); return store.patchThread(NODE, id, { state: 'needs', ask, reply, options, ...KIND } as never, `task:${NODE}`, { sid: SID } as never) }
  /** The card as he reads it: what it asks now, and every message there with its choices and how it ended. */
  const card = async (of = id) => {
    const t = (await store.readThreads(NODE)).threads.find((x) => x.id === of)!
    return { state: t.state, ask: t.ask, options: t.options?.map((o) => o.label), waits: status5Of(t as never, Date.now()).thread, said: requestsOf(t).flatMap((r) => r.replies).map((r) => ({ kind: r.kind, text: r.text, options: r.options, over: r.acted?.how ?? null })) }
  }
  const others = async () => (await store.readThreads(NODE)).threads.filter((t) => t.id !== id)
  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: NOW })
    NODE = `node-second-${++n}`
    closeThreadsDb(); resetHeldCards(); _forgetNumberMarks()
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true }); await fsp.mkdir(WALNUT_HOME, { recursive: true })
    _resetThreadsBackendForTesting(db)
    await updateConfig({ experimental: LIVE_THREADS_FLAGS } as never); await refreshPromptInputs(); setAnswerBeforeAsk(true)
    vi.setSystemTime(NOW - 60 * 60_000)
    id = (await store.fileThreadMessage(NODE, { text: 'How is the raised bed?', via: 'chat', at: ago(60) })).thread.id
  })
  /** The first question, put before him five minutes ago by a thread_update or by the line of a turn that ended then. */
  const firstBy = { thread_update: () => op(Q1, W1, P1, 5), line: () => ends(`${W1}\n\n${line(id, P1, ` ask="${Q1}"`)}`, 10, 5) }
  const FIRST = { kind: 'ask', text: W1, options: P1, over: 'legacy' }

  describe.each([['in a later turn', 3], ['in the turn that asked the first', 10], ['with no turn end known', null]] as const)('the second asked %s', (_when, prev) => {
    describe.each(['thread_update', 'line'] as const)('the first by %s', (by) => {
      it.each([['its choices alone', '', LATEST], ['the id of another decision', ' decision="ask-0a1b2c3d4e5f"', LATEST], ['a question of its own', ` ask="${Q2}"`, Q2]])('by a card line with %s: the first is replaced, the second asks', async (_n, more, ask) => {
        await firstBy[by]()
        const out = await ends(`${W2}\n\n${line(id, P2, more)}`, prev)
        expect(await card()).toEqual({ state: 'needs', ask, options: P2, waits: 'decide', said: [FIRST, { kind: 'ask', text: W2, options: P2, over: null }] })
        expect([out.refused, await others()]).toEqual([[], []])
      })
      it('by thread_update: the same', async () => {
        await firstBy[by]()
        await op(Q2, W2, P2, 1)
        expect(await card()).toEqual({ state: 'needs', ask: Q2, options: P2, waits: 'decide', said: [FIRST, { kind: 'ask', text: W2, options: P2, over: null }] })
      })
      it('by a card line that calls it new: on a card of its own, the first replaced', async () => {
        await firstBy[by]()
        await ends(`${W2}\n\n${line(id, P2, ' decision="new"')}`, prev)
        expect((await card()).said).toEqual([FIRST])
        const [next, ...more] = await others()
        expect(more).toEqual([])
        expect(await card(next!.id)).toMatchObject({ state: 'needs', options: P2, waits: 'decide', said: [{ kind: 'ask', text: W2, options: P2, over: null }] })
      })
      it('after a plain reply left the first open: it is replaced too, that reply stays his to read', async () => {
        await firstBy[by]()
        vi.setSystemTime(NOW - 4 * 60_000)
        await store.patchThread(NODE, id, { state: 'answered', done: true, reply: 'The soil came.' } as never, `task:${NODE}`, { sid: SID } as never)
        await ends(`${W2}\n\n${line(id, P2)}`, prev)
        expect((await card()).said).toEqual([FIRST, { kind: 'answer', text: 'The soil came.', options: undefined, over: null }, { kind: 'ask', text: W2, options: P2, over: null }])
      })
    })
    it('a yes and a no fit any question: the bold one of its words says it is another', async () => {
      const YES = ['Yes', 'No'], words = '**Shall I order the compost for 90 euros?** It comes on Friday.'
      await op('Shall I paint the shed green?', W1, YES, 5)
      await ends(`${words}\n\n${line(id, YES)}`, prev)
      expect(await card()).toMatchObject({ ask: 'Shall I order the compost for 90 euros?', said: [{ text: W1, over: 'legacy' }, { text: words, options: YES, over: null }] })
    })
    it('a line with a question and no words above it: the words of the first stay with the first', async () => {
      await op(Q1, W1, P1, 5)
      await ends(line(id, P2, ` ask="${Q2}"`), prev)
      expect((await card()).said).toEqual([FIRST, { kind: 'ask', text: Q2, options: P2, over: null }])
    })
    it('a question with no choices never stands over the choices of the first', async () => {
      await op(Q1, W1, P1, 5)
      await ends(`${W2}\n\n${line(id, [], ` ask="${Q2}"`)}`, prev)
      expect(await card()).toMatchObject({ ask: Q2, options: undefined, said: [FIRST, { text: W2, over: null }] })
    })
  })

  it.each([['its choices worded shorter', '', ['Larch', 'Oak wood']], ['its question in other words', ' ask="For the raised bed, larch or oak?"', P1]])('the same decision again in its own turn, with %s: the thread_update stands', async (_n, more, options) => {
    await op(Q1, W1, P1, 5)
    await ends(`Both are in stock.\n\n${line(id, options, more)}`, 10)
    expect(await card()).toMatchObject({ state: 'needs', ask: Q1, options: P1, waits: 'decide' })
    expect((await card()).said.filter((r) => r.kind === 'ask')).toEqual([{ ...FIRST, over: null }])
  })
})
