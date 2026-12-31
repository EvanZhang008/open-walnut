/**
 * Every way an agent says a waiting question is put anew (supersedes by its id, decision="same", covers="yes", the question's id,
 * the very same question again) is one meaning, through a card line and through thread_update alike: the stored card and what
 * waits on it are the same after either door. A temp home on both stores; garden data.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-rewrite-both-doors'))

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
import { questionsOn } from '../../../src/core/org/undecided.js'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags.js'
import type { ThreadPatch } from '../../../src/core/org/thread-patch-types.js'

type Raw = Record<string, any>
let NODE = '', n = 0
const SID = '5e55104a-0000-4000-8000-0000000b0d00'
const NOW = Date.parse('2026-12-29T12:00:00.000Z')
const ago = (min: number) => new Date(NOW - min * 60_000).toISOString()
const KIND = { kind: 'user_own', why: 'It is his garden.' }
const OLD = { ask: 'Which wall gets the trellis?', words: 'Both walls are sound. I recommend the south one for the sun.', options: ['South wall', 'East wall'] }
const NEW = { ask: 'Which wall gets the trellis, now the east one is cracked?', words: 'The east wall cracked in the frost. I recommend the south one.', options: ['South wall', 'Fence'] }
const read = async (id: string): Promise<Raw> => (await store.readThreads(NODE)).threads.find((t) => t.id === id) as never
const at = (min: number) => vi.setSystemTime(NOW - min * 60_000)
const asking = (t: Raw): Raw[] => [t.opener, ...t.messages].flatMap((m: Raw) => m?.replies ?? []).filter((r: Raw) => r.kind === 'ask' && !r.acted)
const esc = (s: string) => s.replace(/"/g, '&quot;')

/** The card as he is shown it, and what waits on it, with no id or time: the same after either door. */
const shown = async (id: string) => {
  const t = await read(id), asking = [t.opener, ...t.messages].flatMap((m: Raw) => m?.replies ?? []).filter((r: Raw) => r.kind === 'ask')
  const own = asking.find((r: Raw) => r.askId === t.askId && !r.acted)
  return {
    state: t.state, ask: t.ask, title: t.title, latest: t.latest, reply: t.reply, req: (t.messages as Raw[]).map((m) => m.title ?? null), options: (t.options ?? []).map((o: Raw) => o.label),
    own: own ? { ask: own.ask, text: own.text, options: (own.options ?? []).map((o: Raw) => typeof o === 'string' ? o : o.label) } : null,
    beside: questionsOn(t as never).filter((r) => r.askId !== t.askId).map((r) => r.ask ?? r.text),
    open: asking.filter((r: Raw) => !r.acted).length,
  }
}

afterAll(async () => {
  vi.useRealTimers(); setAnswerBeforeAsk(false)
  _resetThreadsBackendForTesting(undefined); closeThreadsDb()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe.each([['JSON files', false], ['the Threads database', true]] as const)('on %s', (_, db) => {
  let id = '', askId = ''
  /** A card of its own whose question waits, asked by thread_update. */
  const opens = async (node: string) => {
    NODE = node
    at(90); id = (await store.fileThreadMessage(NODE, { text: 'Where does the trellis go?', via: 'chat', at: ago(90) })).thread.id
    at(80); await store.patchThread(NODE, id, { state: 'needs', ask: OLD.ask, reply: OLD.words, options: OLD.options.map((label) => ({ label })), user_kind: KIND.kind, user_kind_why: KIND.why } as ThreadPatch, `task:${NODE}`, { sid: SID } as never, { author: true })
    askId = (await read(id)).askId
  }
  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: NOW })
    closeThreadsDb(); resetHeldCards(); resetToldRefusals()
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
    await fsp.mkdir(WALNUT_HOME, { recursive: true })
    _resetThreadsBackendForTesting(db)
    _forgetNumberMarks()
    await updateConfig({ experimental: LIVE_THREADS_FLAGS } as never); await refreshPromptInputs(); setAnswerBeforeAsk(true)
  })

  // Each form as a line's attributes and as the thread_update fields they stand for.
  const newest = async () => { const t = await read(id); return [t.opener, ...t.messages].flatMap((m: Raw) => m?.replies ?? []).map((r: Raw) => r.at as string).sort().pop()! }
  const forms: Array<[string, () => Promise<[string, Raw]>]> = [
    ['supersedes, by its id', async () => [` supersedes="${askId}"`, { supersedes: [askId] }]],
    ['decision="same"', async () => [' decision="same"', { decision: 'same' }]],
    ['decision="same" with covers="yes"', async () => [' decision="same" covers="yes"', { decision: 'same', covers: await newest() }]],
    ['covers="yes"', async () => [' covers="yes"', { covers: await newest() }]],
    ['decision="same" with covers="yes", no ask= (the question stays, its choices change)', async () => [' decision="same" covers="yes" noask', { decision: 'same', covers: await newest() }]],
    ['its id', async () => [` decision="${askId}"`, { decision: askId }]],
  ]
  const byLine = async (attrs: string) => {
    at(30)
    const noAsk = attrs.includes(' noask'), more = attrs.replace(' noask', '')
    const reply = `${NEW.words}\n\n<walnut-card thread="${id}" needs="you"${noAsk ? '' : ` ask="${esc(NEW.ask)}"`} options="${NEW.options.join('; ')}" kind="${KIND.kind}" why="${KIND.why}" latest="${noAsk ? esc(NEW.ask) : 'Trellis: south wall or fence'}"${more}/>`
    return applyReplyCards({ task: { id: NODE, title: 'Garden', threads_on: true } as never, sessionId: SID, reply, replies: [reply], endedAt: ago(30), prevEndedAt: ago(45), turn: { after: ago(45), upTo: ago(30) } as never })
  }
  const byCall = async ({ noask, ...fields }: Raw) => {
    at(30)
    await store.patchThread(NODE, id, { state: 'needs', ...(noask ? {} : { ask: NEW.ask }), reply: NEW.words, options: NEW.options.map((label) => ({ label })), user_kind: KIND.kind, user_kind_why: KIND.why, latest: 'Trellis: south wall or fence', ...fields } as ThreadPatch, `task:${NODE}`, { sid: SID } as never, { author: true })
  }

  // A write repeated: the older of two that wait, put again in its very words with the same choices (the card's own too), is that one.
  it.each(['a card line', 'thread_update'])('two wait with the same choices; the older put again word for word by %s: still two, under their ids', async (door) => {
    n++
    await opens(`node-both-doors-again-${n}`)
    const LATER = 'Which wall gets the bean frame?'
    at(60); await store.patchThread(NODE, id, { state: 'needs', ask: LATER, reply: 'The frame fits either wall.', options: OLD.options.map((label) => ({ label })), user_kind: KIND.kind, user_kind_why: KIND.why } as ThreadPatch, `task:${NODE}`, { sid: SID } as never, { author: true })
    const ids = async () => questionsOn(await read(id) as never).map((r) => r.askId).sort()
    const was = await ids()
    expect(was).toHaveLength(2)
    at(30)
    if (door === 'thread_update') await store.patchThread(NODE, id, { state: 'needs', ask: OLD.ask, reply: 'Still open.', options: OLD.options.map((label) => ({ label })), user_kind: KIND.kind, user_kind_why: KIND.why } as ThreadPatch, `task:${NODE}`, { sid: SID } as never, { author: true })
    else {
      const reply = `Still open.\n\n<walnut-card thread="${id}" needs="you" ask="${OLD.ask}" options="${OLD.options.join('; ')}" kind="${KIND.kind}" why="${KIND.why}" latest="Trellis"/>`
      await applyReplyCards({ task: { id: NODE, title: 'Garden', threads_on: true } as never, sessionId: SID, reply, replies: [reply], endedAt: ago(30), prevEndedAt: ago(45), turn: { after: ago(45), upTo: ago(30) } as never })
    }
    expect(await ids()).toEqual(was)
    expect(asking(await read(id)).map((r) => r.ask).sort()).toEqual([LATER, OLD.ask].sort())
  })

  // A line that has ask= has a question of its own, whatever its latest= or title= say: the reading keeps that fact (card-tag.ts noAsk), it compares no texts.
  it.each([' decision="same"', ' decision="same" covers="yes"', ' covers="yes"', ''].flatMap((attrs) => (['latest', 'title'] as const).map((same) => [attrs || ' (a plain new one)', same, attrs] as const)))('a line%s whose ask= is word for word its %s=: its question is taken', async (_n, same, attrs) => {
    n++
    await opens(`node-both-doors-asked-${n}`)
    at(30)
    const reply = `${NEW.words}\n\n<walnut-card thread="${id}" needs="you" ask="${esc(NEW.ask)}" options="${NEW.options.join('; ')}" kind="${KIND.kind}" why="${KIND.why}" ${same}="${esc(NEW.ask)}"${attrs}/>`
    const told = await applyReplyCards({ task: { id: NODE, title: 'Garden', threads_on: true } as never, sessionId: SID, reply, replies: [reply], endedAt: ago(30), prevEndedAt: ago(45), turn: { after: ago(45), upTo: ago(30) } as never })
    const card = await shown(id)
    expect(JSON.stringify(told)).not.toContain('no ask=')
    expect(card).toMatchObject({ state: 'needs', ask: NEW.ask, options: NEW.options })
    expect(card.own).toMatchObject({ ask: NEW.ask, options: NEW.options })
    // Said to be that one, it is the one question; a plain new one stands beside the first, which waits on.
    expect([card.open, card.beside]).toEqual(attrs ? [1, []] : [2, [OLD.ask]])
  })

  it.each(forms)('%s: one question, the new one whole, and the same card by a line as by thread_update', async (_n, form) => {
    n++
    await opens(`node-both-doors-line-${n}`)
    const [attrs] = await form()
    const noAsk = attrs.includes(' noask'), told = await byLine(attrs)
    const line = await shown(id)
    // "Same" with no ask= is that question: it stays as it was, with the new choices, and the agent is told so (reply-card-told.ts sameNoAsk).
    expect(JSON.stringify(told).includes('the question stays as it was')).toBe(noAsk)
    expect(JSON.stringify(told).includes('gave no ask=')).toBe(false)
    await opens(`node-both-doors-call-${n}`)
    const [, fields] = await form()
    await byCall({ ...fields, ...(noAsk ? { noask: true, latest: NEW.ask } : {}) })
    const call = await shown(id)
    const ask = noAsk ? OLD.ask : NEW.ask
    expect(line).toMatchObject({ state: 'needs', ask, options: NEW.options, beside: [], open: 1 })
    expect(line.own).toEqual({ ask, text: NEW.words, options: NEW.options })
    expect(call).toEqual(line)
  })
})
