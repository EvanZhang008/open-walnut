/**
 * One decision waits on a card and the agent asks a second, different one there: both wait on him, each with its words and its
 * choices, for he has not answered the first (undecided.ts). Told which one the second is (covers="yes" on the line), it takes the first
 * one's place. By a card line and by thread_update, in a later turn, in the very turn whose
 * thread_update asked the first (its line yielded: the words were filed as a plain answer and he was never asked), and when no
 * turn end is known (after a restart). Each text stands once. Another decision is what the line says is one: decision="new",
 * or other choices, as a set of labels. No words, links or numbers are compared: with the same choices, or none, the
 * thread_update's question keeps its words and buttons, and a line whose ask= is not that question's is told how to ask
 * another. Labels are compared as the line's reader reads them, and a question that waits with none takes its first ones from
 * a line. Through the turn end's own write, on both stores. Invented garden data.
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
import { refusal, UNHEARD_ASK } from '../../../src/core/org/reply-card-told.js'
import { clearRiding, ridingLine } from '../../../src/core/sessions/status-riding.js'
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
  const op = (ask: string, reply: string, options: ReadonlyArray<string | { label: string; detail: string }>, min: number) => { vi.setSystemTime(NOW - min * 60_000); return store.patchThread(NODE, id, { state: 'needs', ask, reply, options, ...KIND } as never, `task:${NODE}`, { sid: SID } as never) }
  /** The card as he reads it: what it asks now, and every message there with its choices and how it ended. */
  const card = async (of = id) => {
    const t = (await store.readThreads(NODE)).threads.find((x) => x.id === of)!
    return { state: t.state, ask: t.ask, options: t.options?.map((o) => o.label), waits: status5Of(t as never, Date.now()).thread, said: requestsOf(t).flatMap((r) => r.replies).map((r) => ({ kind: r.kind, text: r.text, options: r.options, over: r.acted?.how ?? null })) }
  }
  const others = async () => (await store.readThreads(NODE)).threads.filter((t) => t.id !== id)
  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: NOW })
    NODE = `node-second-${++n}`
    closeThreadsDb(); resetHeldCards(); _forgetNumberMarks(); clearRiding()
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true }); await fsp.mkdir(WALNUT_HOME, { recursive: true })
    _resetThreadsBackendForTesting(db)
    await updateConfig({ experimental: LIVE_THREADS_FLAGS } as never); await refreshPromptInputs(); setAnswerBeforeAsk(true)
    vi.setSystemTime(NOW - 60 * 60_000)
    id = (await store.fileThreadMessage(NODE, { text: 'How is the raised bed?', via: 'chat', at: ago(60) })).thread.id
  })
  /** The first question, put before him five minutes ago by a thread_update or by the line of a turn that ended then. */
  const firstBy = { thread_update: () => op(Q1, W1, P1, 5), line: () => ends(`${W1}\n\n${line(id, P1, ` ask="${Q1}"`)}`, 10, 5) }
  const FIRST = { kind: 'ask', text: W1, options: P1, over: null }

  describe.each([['in a later turn', 3], ['in the turn that asked the first', 10], ['with no turn end known', null]] as const)('the second asked %s', (_when, prev) => {
    describe.each(['thread_update', 'line'] as const)('the first by %s', (by) => {
      it.each([['its choices alone', '', LATEST], ['the id of another decision', ' decision="ask-0a1b2c3d4e5f"', LATEST], ['a question of its own', ` ask="${Q2}"`, Q2]])('by a card line with %s: both ask', async (_n, more, ask) => {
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
      it.each([['calls it new: both ask', ' decision="new"', null], ['says it holds the first: that one is over, by no act of his', ' covers="yes"', 'legacy']])('by a card line that %s', async (_n, more, over) => {
        await firstBy[by]()
        const out = await ends(`${W2}\n\n${line(id, P2, more)}`, prev)
        // Over by its line's word: no longer a question that waits on him, its words still there (kept as the question that was, or as words of the card).
        const said = (await card()).said, waits = (r: (typeof said)[number]) => r.kind === 'ask' && !r.over
        expect(said.map((r) => [r.text, r.options, waits(r)])).toEqual([[W1, P1, !over], [W2, P2, true]])
        if (!over) expect(said[0]).toEqual(FIRST)
        expect(await others()).toEqual([])
        // Told of the older one, with the call that ends it, only where it waits still.
        expect(out.notes.filter((x) => x.reason.includes('"supersedes":["ask-'))).toHaveLength(over ? 0 : 1)
      })
      it('after a plain reply left the first open: it waits on beside the second, that reply stays his to read', async () => {
        await firstBy[by]()
        vi.setSystemTime(NOW - 4 * 60_000)
        await store.patchThread(NODE, id, { state: 'answered', done: true, reply: 'The soil came.' } as never, `task:${NODE}`, { sid: SID } as never)
        await ends(`${W2}\n\n${line(id, P2)}`, prev)
        expect((await card()).said).toEqual([FIRST, { kind: 'answer', text: 'The soil came.', options: undefined, over: null }, { kind: 'ask', text: W2, options: P2, over: null }])
      })
    })
    it('a line with a question and no words above it: the words of the first stay with the first', async () => {
      await op(Q1, W1, P1, 5)
      await ends(line(id, P2, ` ask="${Q2}"`), prev)
      expect((await card()).said).toEqual([FIRST, { kind: 'ask', text: Q2, options: P2, over: null }])
    })
    it('a line that calls it new, with the same choices: it asks with its own words, and no button says what the first one\'s led to', async () => {
      await op(Q1, W1, P1.map((label) => ({ label, detail: `${label} lasts ten years.` })), 5)
      await ends(`${W2}\n\n${line(id, P1, ` ask="${Q2}" decision="new"`)}`, prev)
      const t = (await store.readThreads(NODE)).threads.find((x) => x.state === 'needs')!
      expect([t.ask, t.reply, t.options!.map((o) => [o.label, o.detail])]).toEqual([Q2, W2, P1.map((l) => [l, undefined])])
      expect((await card()).said[0]).toMatchObject({ text: W1, over: null })
    })
    it('a line that calls it new, with no choices: never over the choices of the first', async () => {
      await op(Q1, W1, P1, 5)
      await ends(`${W2}\n\n${line(id, [], ` ask="${Q2}" decision="new"`)}`, prev)
      expect(await card()).toMatchObject({ ask: Q2, options: undefined, said: [FIRST, { text: W2, over: null }] })
    })
    it('a choice worded another way is another choice: no words are compared', async () => {
      await op(Q1, W1, P1, 5)
      await ends(`${W2}\n\n${line(id, ['Larch', 'Oak wood'])}`, prev)
      expect((await card()).said).toEqual([FIRST, { kind: 'ask', text: W2, options: ['Larch', 'Oak wood'], over: null }])
    })
  })

  const GO = ['Approve', 'Not now'], GREEN = 'Approve the greenhouse change?', TOLD = () => ridingLine(SID, `card-line:${id}:yielded`)
  describe.each([['in the turn that asked it', 10], ['with no turn end known', null]] as const)('the same choices or none, %s: the first question stays with its words and buttons', (_when, prev) => {
    it.each([
      ['a link to something else', 'The change is at https://garden.example/pr/12.', GO, 'The checks passed: https://garden.example/run/9.'],
      ['another number', 'The change is #12.', GO, 'It also closes #7.'],
      ['a bold question over yes and no', W1, ['Yes', 'No'], '**Shall I order the compost for 90 euros?** It comes on Friday.'],
    ])('a line that gives no ask=, its words with %s: they stand in that one message', async (_n, first, options, words) => {
      await op(GREEN, first, options, 5)
      const out = await ends(`${words}\n\n${line(id, options)}`, prev)
      expect(await card()).toEqual({ state: 'needs', ask: GREEN, options, waits: 'decide', said: [{ kind: 'ask', text: `${first}\n\n${words}`, options, over: null }] })
      expect([out.refused, TOLD(), await others()]).toEqual([[], undefined, []])
    })
    it.each([
      ['the same choices', GO, 'Do you approve what I changed in the greenhouse?'], ['the same choices, about another number', GO, 'Approve change #7?'], ['no choices', [], 'Do you approve what I changed in the greenhouse?'],
    ])('a line with an ask= of its own and %s: its words are an answer once its turn is known, and the session is told how to ask another', async (_n, options, ask) => {
      const first = 'The change is #12: https://garden.example/pr/12.', words = 'The checks passed: https://garden.example/run/9.'
      await op(GREEN, first, GO, 5)
      const out = await ends(`${words}\n\n${line(id, options, ` ask="${ask}"`)}`, prev)
      const now = await card()
      expect(now).toMatchObject({ state: 'needs', ask: GREEN, options: GO, waits: 'decide' })
      // With no turn end known no message of his is this turn's to file them under: the session is told they were not written.
      expect(now.said.map((r) => [r.kind, r.text, r.over])).toEqual([['ask', first, null], ...(prev === null ? [] : [['answer', words, null]])])
      expect(out.refused).toEqual([{ thread: id, reason: refusal.yielded({ thread: id }, prev === null).reason }])
      expect(TOLD()).toContain(UNHEARD_ASK)
    })
    it.each([['that question\'s own text', ` ask="${GREEN}"`], ['decision="same"', ' ask="Is the greenhouse change fine?" decision="same"']])('a line with no choices and %s is told nothing of asking another', async (_n, more) => {
      await op(GREEN, 'The change is #12.', GO, 5)
      await ends(`The checks passed.\n\n${line(id, [], more)}`, prev)
      expect(await card()).toMatchObject({ state: 'needs', ask: GREEN, options: GO, waits: 'decide' })
      expect(TOLD()).toBeDefined()
      expect(TOLD()).not.toContain(UNHEARD_ASK)
    })
    it('told so, the next turn asks it with decision="new": it asks him, beside the first', async () => {
      await op(GREEN, 'The change is #12.', GO, 5)
      await ends(`${W2}\n\n${line(id, GO, ' ask="Approve change #7?"')}`, prev, 2)
      await ends(`Change #7 moves the door.\n\n${line(id, GO, ' ask="Approve change #7?" decision="new"')}`, 2)
      const up = (await store.readThreads(NODE)).threads.filter((t) => t.state === 'needs')
      expect(up.map((t) => [t.ask, t.reply, t.options!.map((o) => o.label)])).toEqual([['Approve change #7?', 'Change #7 moves the door.', GO]])
      expect((await card()).said.find((r) => r.text === 'The change is #12.')).toMatchObject({ kind: 'ask', over: null })
    })
  })

  it('in a later turn a line with an ask= of its own and the same choices is a new asking: the buttons stay', async () => {
    await op(GREEN, 'The change is #12.', GO, 5)
    const out = await ends(`The checks passed.\n\n${line(id, GO, ' ask="Do you approve what I changed in the greenhouse?"')}`, 3)
    expect(await card()).toMatchObject({ state: 'needs', ask: 'Do you approve what I changed in the greenhouse?', options: GO, waits: 'decide' })
    expect(out.refused).toEqual([])
  })

  // A question has only the choices written for it (threads-model.ts updateThread): one not named the same never shows the other's buttons.
  it('in a later turn a line with an ask= of its own and no choices is a new asking: no buttons, and the agent is told the call that adds them', async () => {
    await op(GREEN, 'The change is #12.', GO, 5)
    const out = await ends(`The checks passed.\n\n${line(id, [], ' ask="Do you approve what I changed in the greenhouse?"')}`, 3)
    expect(await card()).toMatchObject({ state: 'needs', ask: 'Do you approve what I changed in the greenhouse?', options: undefined, waits: 'decide' })
    expect(out.refused).toEqual([])
    expect(out.notes.map((x) => x.reason).join('\n')).toContain('your line asked him with no options=')
  })

  // 2026-12-27, a review: the same decision was taken for another where its labels read another way on the line, or where the line gave a question its choices.
  const idOf = async () => { const t = (await store.readThreads(NODE)).threads.find((x) => x.id === id)!; return { askId: t.askId, message: requestsOf(t).flatMap((r) => r.replies).find((r) => r.kind === 'ask')!.id } }
  const details = async () => (await store.readThreads(NODE)).threads.find((x) => x.id === id)!.options!.map((o) => [o.label, o.detail, !!o.recommended])
  const MARKED = ['Larch (recommended)', 'Oak'], SEMI = ['Ship it; then tell them', 'Wait'], MORE = 'Larch costs 20 euros more.'
  const TURNS = [['in the turn that asked it', 10], ['with no turn end known', null]] as const
  describe.each(TURNS)('the same choices as the line reads them, %s: that question again', (_when, prev) => {
    it.each([
      ['a label that says (recommended)', MARKED, MARKED], ['such a label, the line without the mark', MARKED, P1], ['such a label on the second choice', ['Oak', 'Larch (recommended)'], ['Oak', 'Larch (recommended)']], ['a label with a semicolon', SEMI, SEMI],
    ])('%s: one question, its buttons and its words once', async (_n, asked, said) => {
      await op(Q1, W1, asked, 5)
      const was = await idOf()
      const out = await ends(`${W1}\n\n${line(id, said)}`, prev)
      expect(await card()).toMatchObject({ state: 'needs', ask: Q1, waits: 'decide', said: [{ kind: 'ask', text: W1, over: null }] })
      expect((await card()).options).toHaveLength(2)
      expect([await idOf(), out.refused, TOLD(), await others()]).toEqual([was, [], undefined, []])
    })
    it('a label with a semicolon, the line picks the other choice: that one first, both whole, each with what it leads to', async () => {
      await op(Q1, W1, SEMI.map((label) => ({ label, detail: `${label}, by Friday.` })), 5)
      await ends(`${MORE}\n\n${line(id, [SEMI[1]!, SEMI[0]!])}`, prev)
      expect(await details()).toEqual([[SEMI[1], `${SEMI[1]}, by Friday.`, true], [SEMI[0], `${SEMI[0]}, by Friday.`, false]])
      expect((await card()).said).toMatchObject([{ kind: 'ask', text: `${W1}\n\n${MORE}`, over: null }])
    })
  })
  it.each([['in a later turn', 3], ...TURNS] as const)('a question with no choices, %s: a line that gives some and says it is that question gives it buttons; it keeps its id and place, and its words unless a later turn gives it others', async (when, prev) => {
    const later = when === 'in a later turn'
    for (const [more, words, text] of [[` ask="${Q1}"`, MORE, `${W1}\n\n${MORE}`], [` ask="${Q1}"`, `**${Q1}**`, W1], [' decision="same"', '', W1]] as const) {
      id = (await store.fileThreadMessage(NODE, { text: `How is the raised bed? ${n += 1}`, via: 'chat', at: ago(60) })).thread.id
      await op(Q1, W1, [], 5)
      const was = await idOf(), out = await ends(`${words}\n\n${line(id, P1, more)}`, prev)
      expect(await card(), more + words).toEqual({ state: 'needs', ask: Q1, options: P1, waits: 'decide', said: later && words === MORE ? [{ kind: 'answer', text: W1, over: null }, { kind: 'ask', text: MORE, options: P1, over: null }] : [{ kind: 'ask', text, options: P1, over: null }] })
      const now = await idOf()
      // The words he was told first stay the message they were; the question keeps its id.
      expect([later && words === MORE ? now.askId : now, out.refused, TOLD()], more + words).toEqual([later && words === MORE ? was.askId : was, [], undefined])
    }
    expect((await others()).every((t) => !t.ask || t.ask === Q1)).toBe(true)
  })
  it.each([['Oak; Larch', 'without the mark'], ['Oak (recommended); Larch', 'with it']])('a label that says (recommended), the line picks the other one %s: one message, the mark off both', async (options) => {
    await op(Q1, W1, MARKED, 5)
    await ends(`${MORE}\n\n${line(id, [options])}`, 10)
    expect(await card()).toEqual({ state: 'needs', ask: Q1, options: ['Oak', 'Larch'], waits: 'decide', said: [{ kind: 'ask', text: `${W1}\n\n${MORE}`, options: ['Oak', 'Larch'], over: null }] })
  })
  // 2026-12-27: words that said the question again were stored a second time, as a settled message under his own.
  it.each([['the question first', 'Which boards should I buy?'], ['a follow-up of his', 'Is larch dearer?']])('the closing words of a line with the same choices, his message of this turn (%s): once, with the decision', async (_n, his) => {
    for (const [words, text] of [[MORE, `${W1}\n\n${MORE}`], [W1, W1], [`${W1}\n\n${MORE}`, `${W1}\n\n${MORE}`], [`**${Q1}**`, W1], [`${MORE}\n\n${W1}\n\nOak is dry.`, `${MORE}\n\n${W1}\n\nOak is dry.`], [`${MORE}\n\n**${Q1}**`, `${W1}\n\n${MORE}`]] as const) for (const asked of [P1, []]) {
      id = (await store.fileThreadMessage(NODE, his.startsWith('Which') ? { text: `${his} ${n += 1}`, via: 'chat', at: ago(8) } : { text: `How is the raised bed? ${n += 1}`, via: 'chat', at: ago(60) })).thread.id
      if (!his.startsWith('Which')) await store.fileThreadMessage(NODE, { text: his, via: 'follow-up', at: ago(8), threadId: id, by: 'human' } as never)
      await op(Q1, W1, asked, 5)
      const out = await ends(`${words}\n\n${line(id, P1, asked.length ? '' : ` ask="${Q1}"`)}`, 10)
      expect([(await card()).said, out.refused, asked.length], words).toEqual([[{ kind: 'ask', text, options: P1, over: null }], [], asked.length])
    }
  })
  it('closing words of which the explanation says one paragraph in the middle: the rest is added, and nothing is stored a second time', async () => {
    id = (await store.fileThreadMessage(NODE, { text: 'Which boards should I buy?', via: 'chat', at: ago(8) })).thread.id
    await op(Q1, `${W1}\n\nThey come on Friday.`, P1, 5)
    await ends(`${MORE}\n\n${W1}\n\nOak is dry.\n\n${line(id, P1)}`, 10)
    const { said } = await card()
    expect(said).toMatchObject([{ kind: 'ask', options: P1, over: null }])
    expect(said[0]!.text.split('\n\n').sort()).toEqual([W1, 'They come on Friday.', MORE, 'Oak is dry.'].sort())
  })
  it('a question with no choices, a line that calls its own new: it is another', async () => {
    await op(Q1, W1, [], 5)
    await ends(`${W2}\n\n${line(id, P2, ' decision="new"')}`, 10)
    expect((await store.readThreads(NODE)).threads.filter((t) => t.state === 'needs').map((t) => [t.reply, t.options!.map((o) => o.label)])).toEqual([[W2, P2]])
  })
  it('a question with no choices, a later line with some and no ask=: they are never put under it, for it may ask another; that line asks, and his Yes is to it', async () => {
    await op(Q1, W1, [], 5)
    await ends(`**Shall I order the compost for 90 euros?**\n\n${line(id, ['Yes', 'No'])}`, 3)
    const now = await card()
    expect(now).toMatchObject({ state: 'needs', options: ['Yes', 'No'], waits: 'decide' })
    expect(now.ask).not.toBe(Q1)
    expect(now.said.filter((r) => r.kind === 'ask' && !r.over).map((r) => [r.text.includes('compost for 90'), r.options])).toEqual([[false, undefined], [true, ['Yes', 'No']]])
  })
  it.each(TURNS)('a question with no choices, a line with some and no ask=, %s: no button goes under it, and the session is told how to ask another', async (_when, prev) => {
    await op(Q1, W1, [], 5)
    await ends(`**Shall I order the compost for 90 euros?**\n\n${line(id, ['Yes', 'No'])}`, prev)
    expect(await card()).toMatchObject({ state: 'needs', ask: Q1, options: undefined, waits: 'decide' })
    expect(TOLD()).toContain(UNHEARD_ASK)
  })
  it.each(TURNS)('a question with no choices, a line with another ask= and some, %s: the question stays as it is, and the session is told how to ask another', async (_when, prev) => {
    await op(Q1, W1, [], 5)
    await ends(`${W2}\n\n${line(id, P2, ` ask="${Q2}"`)}`, prev)
    expect(await card()).toMatchObject({ state: 'needs', ask: Q1, options: undefined, waits: 'decide' })
    expect(TOLD()).toContain(UNHEARD_ASK)
  })
})
