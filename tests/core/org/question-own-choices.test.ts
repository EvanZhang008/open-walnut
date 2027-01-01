/**
 * A question has only the choices written for it. While "Which wall gets the trellis?" waits with South wall and East wall, a new
 * question put with no choices ("Which paint is it?") shows no buttons: never the other question's, where a press would answer the
 * wrong thing. Choices carry over only when the writer names it the same question (decision="same", or its id). Every door that
 * puts a question (a card line, thread_update, a line stored before the turn ends) on both stores. A temp home; garden data.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-question-own-choices'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { refreshPromptInputs } from '../../../src/core/sessions/prompt-inputs.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import * as store from '../../../src/core/org/threads-store.js'
import { cardReadNow } from '../../../src/core/org/card-read-now.js'
import { holdCards } from '../../../src/core/org/reply-card-held.js'
import { applyReplyCards, resetHeldCards } from '../../../src/core/org/reply-card.js'
import { askHeldDecisions } from '../../../src/core/org/reply-held-decision.js'
import { resetToldRefusals } from '../../../src/core/org/reply-card-told.js'
import { _forgetNumberMarks } from '../../../src/core/org/thread-numbers.js'
import { questionsOn } from '../../../src/core/org/undecided.js'
import { readTurnBlocks } from '../../../src/lib/card-turn-blocks.js'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags.js'
import type { ThreadPatch } from '../../../src/core/org/thread-patch-types.js'

type Raw = Record<string, any>
let NODE = '', n = 0
const SID = '5e55104a-0000-4000-8000-0000000b0f00'
const NOW = Date.parse('2026-12-29T12:00:00.000Z')
const ago = (min: number) => new Date(NOW - min * 60_000).toISOString()
const at = (min: number) => vi.setSystemTime(NOW - min * 60_000)
const KIND = { kind: 'user_own', why: 'It is his garden.' }
const WALL = 'Which wall gets the trellis?', PAINT = 'Which paint is it?'
const read = async (id: string): Promise<Raw> => (await store.readThreads(NODE)).threads.find((t) => t.id === id) as never
const labels = (os: unknown): string[] => ((os as Raw[] | undefined) ?? []).map((o) => (typeof o === 'string' ? o : o.label))

/** The card's choices and those of the question asked last, as he is shown them. */
const shown = async (id: string) => {
  const t = await read(id)
  const newest = questionsOn(t as never).reduce<Raw | undefined>((a, q) => (!a || q.at >= a.at ? q : a), undefined)
  return { ask: t.ask, card: labels(t.options), newest: newest ? { ask: newest.ask, options: labels(newest.options) } : null }
}

afterAll(async () => {
  vi.useRealTimers()
  _resetThreadsBackendForTesting(undefined); closeThreadsDb()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe.each([['JSON files', false], ['the Threads database', true]] as const)('on %s', (_, db) => {
  let id = '', askId = ''
  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: NOW })
    closeThreadsDb(); resetHeldCards(); resetToldRefusals()
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
    await fsp.mkdir(WALNUT_HOME, { recursive: true })
    _resetThreadsBackendForTesting(db)
    _forgetNumberMarks()
    await updateConfig({ experimental: LIVE_THREADS_FLAGS } as never); await refreshPromptInputs()
    NODE = `node-own-choices-${++n}`
    at(90); id = (await store.fileThreadMessage(NODE, { text: 'Where does the trellis go?', via: 'chat', at: ago(90) })).thread.id
    at(80); await store.patchThread(NODE, id, { state: 'needs', ask: WALL, reply: 'Both walls are sound.', options: [{ label: 'South wall', recommended: true }, { label: 'East wall' }], user_kind: KIND.kind, user_kind_why: KIND.why } as ThreadPatch, `task:${NODE}`, { sid: SID } as never, { author: true })
    askId = (await read(id)).askId
  })
  const end = (reply: string) => applyReplyCards({ task: { id: NODE, title: 'Garden', threads_on: true } as never, sessionId: SID, reply, replies: [reply], endedAt: ago(30), prevEndedAt: ago(45), turn: { after: ago(45), upTo: ago(30) } as never })
  const line = (attrs: string) => `The paint matters for the frame.\n\n<walnut-card thread="${id}" needs="you" ${attrs} kind="${KIND.kind}" why="${KIND.why}" latest="Trellis: the paint"/>`
  const doors: Array<[string, (attrs: string, fields: Raw) => Promise<unknown>]> = [
    ['a card line', async (attrs) => { at(30); await end(line(attrs)) }],
    ['thread_update', async (_attrs, fields) => { at(30); await store.patchThread(NODE, id, { state: 'needs', reply: 'The paint matters for the frame.', user_kind: KIND.kind, user_kind_why: KIND.why, ...fields } as ThreadPatch, `task:${NODE}`, { sid: SID } as never, { author: true }) }],
    ['a line stored before the turn ends', async (attrs) => {
      at(30)
      const reply = line(attrs), cards = readTurnBlocks([reply], cardReadNow()).reads.flatMap((r) => r.cards)
      holdCards(SID, cards, Date.now())
      await askHeldDecisions({ sid: SID, reply, waits: { taskId: NODE, cards, prevEndedAt: ago(45) } as never })
      await end(reply)
    }],
  ]

  it.each(doors)('another question with no choices, by %s: no buttons, never the other question\'s', async (_door, put) => {
    await put(`ask="${PAINT}"`, { ask: PAINT })
    const s = await shown(id)
    expect(s.ask).toBe(PAINT)
    expect(s.card).toEqual([])
    expect(s.newest?.options ?? []).toEqual([])
  })

  it.each(doors)('named the same question, by %s: its choices stay', async (_door, put) => {
    await put(`ask="${WALL}" decision="same"`, { ask: WALL, decision: 'same' })
    expect((await shown(id)).card).toEqual(['South wall', 'East wall'])
  })

  it.each(doors)('named by its id, by %s: its choices stay', async (_door, put) => {
    await put(`ask="${WALL}" decision="${askId}"`, { ask: WALL, decision: askId })
    expect((await shown(id)).card).toEqual(['South wall', 'East wall'])
  })
})
