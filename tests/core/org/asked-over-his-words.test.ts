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
    const over = told.notes.map((x) => x.reason).filter((x) => !x.includes('with no words under it') && !x.includes('asks him 2 questions now'))
    expect(over).toEqual([expect.stringContaining(`he still waits for an answer to "${HIS}" (${his})`)])
    // Answered then, on the same card: nothing waits, and nothing is told.
    const next = await ends(`${ANSWER}\n\n${line(id, ` ask="${ASK}" continues="${his}"`)}`, 30, 20)
    expect(await waiting(id)).toEqual([])
    expect(next.notes.filter((x) => !x.reason.includes('questions now'))).toEqual([])
  })

  it('another question on a line that names his message answers it: nothing waits, and it is told only that the question has no words and the first one waits on', async () => {
    const told = await ends(line(id, ` ask="Shade from which wall?" continues="${his}"`), 45, 30)
    expect(await waiting(id)).toEqual([])
    expect(told.notes.map((x) => x.reason)).toEqual([expect.stringContaining('asks him 2 questions now'), expect.stringContaining('with no words under it')])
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

  describe('what stands under a question asked again', () => {
    const SECOND = 'Shall I order the bulbs?', RESULT = 'The bed is dug.'
    const texts = async (): Promise<string[]> => { const t = await read(id) as never as { opener?: unknown; messages: unknown[] }; return [t.opener, ...t.messages].flatMap((m) => ((m as { replies?: Array<{ text: string }> } | undefined)?.replies ?? []).map((r) => r.text)) }
    const asking = async () => { const t = await read(id) as never as { messages: Array<{ replies?: Array<{ kind: string; text: string; ask?: string; askId?: string; acted?: unknown }> }> }; return t.messages.flatMap((m) => m.replies ?? []).filter((r) => r.kind === 'ask' && !r.acted) }
    const op = (patch: Record<string, unknown>, min = 30) => { vi.setSystemTime(NOW - min * 60_000); const places: string[] = []; return store.patchThread(NODE, id, { state: 'needs', user_kind: 'spending', user_kind_why: 'It is a choice about the garden.', ...patch } as ThreadPatch, `task:${NODE}`, { sid: SID } as never, { author: true, placesOut: places }).then(() => places) }

    it.each<[string, () => Promise<string[]>]>([
      ['a card line', async () => (await ends(line(id, ` ask="${SECOND}"`), 45, 30)).notes.map((x) => x.reason)],
      ['a thread_update', () => op({ ask: SECOND })],
    ])('%s with another question and no words: it stands with its own words alone, the old ones stay with the old question, and the agent is told', async (_how, puts) => {
      const told = await puts()
      expect(await read(id)).toMatchObject({ state: 'needs', ask: SECOND })
      expect((await read(id)).reply ?? '').toBe('')
      const [first, ...rest] = await asking()
      expect([[first!.ask, first!.text], ...rest.map((r) => [r.ask, r.text])]).toEqual([[ASK, WHOLE], [SECOND, SECOND]])
      expect((await texts()).filter((x) => x.includes(WHOLE))).toHaveLength(1)
      // A thread_update hears it in its receipt (org-threads-v1.ts), not in the places of its words.
      if (_how === 'a card line') expect(told.join('\n')).toContain(`"supersedes":["${first!.askId}"]`)
      // As it was told to, for the same question in other words: asked once, and the words of the older one stay where they were.
      const again = await op({ supersedes: [first!.askId!] }, 20)
      expect(await read(id)).toMatchObject({ state: 'needs', ask: SECOND })
      expect((await asking()).map((r) => r.ask)).toEqual([SECOND])
      expect((await texts()).filter((x) => x.includes(WHOLE))).toHaveLength(1)
      expect(again.join('\n')).not.toContain('questions now')
    })

    it.each([['reworded', 'Which bed should go first?'], ['in its own text', 'Which bed first?']])('decision="same" on a question with other choices than an older one takes none of its words, %s', async (_n, text) => {
      const bed = (ask: string, more = '') => `<walnut-card thread="${id}" needs="you" options="Left bed; Right bed" kind="spending" why="It is a choice about the garden." latest="Which bed" ask="${ask}"${more}/>`
      await ends(bed('Which bed first?'), 45, 30)
      expect((await asking()).map((r) => [r.ask, r.text])).toEqual([[ASK, WHOLE], ['Which bed first?', 'Which bed first?']])
      await ends(bed(text, ' decision="same"'), 30, 20)
      expect((await read(id)).reply ?? '').toBe('')
      expect((await asking()).filter((r) => r.ask !== ASK).map((r) => r.text).join('\n')).not.toContain(WHOLE)
    })

    it.each<[string, () => Promise<unknown>]>([
      ['a card line', () => ends(line(id, ` ask="${SECOND}" decision="same"`), 45, 30)],
      ['a thread_update', () => op({ ask: SECOND, decision: 'same' })],
    ])('%s that says it is the same question in other words keeps its explanation', async (_how, puts) => {
      await puts()
      expect((await read(id)).reply).toBe(WHOLE)
      expect((await asking()).map((r) => r.text)).toEqual([WHOLE])
    })

    describe.each<[string, boolean, 'op' | 'line']>([['it was left open', true, 'op'], ['his words ended it', false, 'op'], ['a line said the result', true, 'line']])('on a card at rest whose question waits, %s', (_open, left, by) => {
      beforeEach(async () => {
        id = (await writes('How deep is the bed?', 29)).thread.id
        await ends(`${WHOLE}\n\n${line(id)}`, 29, 28)
        if (by === 'op') await op({ state: 'answered', reply: RESULT, user_kind: undefined, user_kind_why: undefined }, 27)
        else await ends(`${RESULT}\n\n<walnut-card thread="${id}" state="done" latest="Bed dug"/>`, 28, 27)
        if (!left) await writes('Which shop is it?', 26, id)
        his = (await writes(HIS, 25, id)).message.id
      })
      it.each([['decision="same"', ' decision="same"'], ['its question', ` ask="${ASK}"`]])('the question put again by %s: with all its words, his stay "No reply yet", and the agent is told', async (_n, more) => {
        const told = await ends(line(id, more), 26, 20)
        expect(await read(id)).toMatchObject({ state: 'needs', ask: ASK, reply: WHOLE })
        expect((await asking()).map((r) => r.text)).toEqual([WHOLE])
        expect(await waiting(id)).toContain(his)
        expect(told.notes.map((x) => x.reason).join('\n')).toContain(`"${HIS}" (${his})`)
        expect((await texts()).filter((x) => x === RESULT)).toHaveLength(1)
      })
    })
  })

  // A picked answer needs a word of what came of it before the same question stands there again.
  describe('he picked, and nothing the agent wrote came after', () => {
    const PICK = 'Order it', OTHER = 'Which shop shall I order from?'
    let pick = ''
    const presses = async (text = PICK) => { vi.setSystemTime(NOW - 39 * 60_000); return (await store.fileThreadMessage(NODE, { text, via: 'follow-up', at: ago(39), threadId: id })).message.id }
    const op = (more: object, min = 30) => { vi.setSystemTime(NOW - min * 60_000); return store.patchThread(NODE, id, { state: 'needs', ask: ASK, reply: WHOLE, options: [{ label: PICK }, { label: 'Not yet' }], user_kind: 'spending', user_kind_why: 'It is a choice about the garden.', ...more } as ThreadPatch, `task:${NODE}`, { sid: SID } as never, { author: true }) }
    const asksHim = async (ask: string) => (await store.readThreads(NODE)).threads.some((t) => t.state === 'needs' && t.ask === ask)
    beforeEach(async () => {
      await ends(`${ANSWER}\n\n${line(id, ` ask="${ASK}" continues="${his}"`)}`, 45, 41)
      pick = await presses()
      expect(await read(id)).toMatchObject({ state: 'working' })
    })

    it.each([
      ['the question again', () => line(id)],
      ['decision="same"', () => line(id, ' decision="same"')],
      ['decision="same" and other words for it', () => line(id, ' ask="Is the seed to be ordered?" decision="same"')],
      ['the question again, called new', () => line(id, ` ask="${ASK}" decision="new"`)],
      ['the words he read before', () => `${ANSWER}\n\n${line(id)}`],
    ])('a line with %s: it is not put to him, and the agent is told his pick', async (_n, reply) => {
      const told = await ends(reply(), 38, 30)
      expect(await asksHim(ASK)).toBe(false)
      expect(told.refused.map((x) => x.reason).join('\n')).toContain(`He picked "${PICK}" on this very question (${pick})`)
      expect((await read(id)).messages.map((m) => m.id)).toContain(pick)
    })

    it.each<[string, object]>([
      ['the question again', {}],
      ['no question named', { ask: undefined, options: undefined }],
      ['decision="same" and other words for it', { ask: 'Is the seed to be ordered?', decision: 'same' }],
      ['the question again, called new', { decision: 'new' }],
      ['new words of the question', { reply: 'It comes in paper bags now.' }],
    ])('a thread_update with %s: refused with his pick, and nothing on the card changes', async (_n, more) => {
      const before = await read(id)
      await expect(op(more)).rejects.toMatchObject({ code: 'returned_ask', status: 409, message: expect.stringContaining(`He picked "${PICK}" on this very question (${pick})`), gives: [expect.objectContaining({ id: pick })] })
      expect(await read(id)).toEqual(before)
    })

    it.each<[string, string, () => Promise<unknown>]>([
      ['a line that says what came of it', ASK, () => ends(`The shop has none left until May.\n\n${line(id)}`, 38, 30)],
      ['a thread_update that says so (since_you_wrote)', ASK, () => op({ since_you_wrote: 'The shop has none left until May.' })],
      ['a thread_update after one that said it', ASK, async () => { await op({ state: 'answered', ask: undefined, options: undefined, user_kind: undefined, user_kind_why: undefined, reply: 'The shop has none left until May.' }, 35); await op({}) }],
      ['another question on a line', OTHER, () => ends(`Two shops have it.\n\n${line(id, ` ask="${OTHER}"`)}`, 38, 30)],
      ['another question alone on a line', OTHER, () => ends(line(id, ` ask="${OTHER}"`), 38, 30)],
      ['another question on a line, called new', OTHER, () => ends(`Two shops have it.\n\n${line(id, ` ask="${OTHER}" decision="new"`)}`, 38, 30)],
      ['another question by thread_update', OTHER, () => op({ ask: OTHER, reply: 'Two shops have it.' })],
    ])('%s goes up', async (_n, ask, write) => {
      await write()
      expect(await asksHim(ask)).toBe(true)
    })

    it('his pick with words under it, with no answer yet: another question is refused too, and the refusal quotes them', async () => {
      await ends(`Ordered.\n\n${line(id, ` ask="${OTHER}"`)}`, 38, 36)
      vi.setSystemTime(NOW - 34 * 60_000)
      const m = (await store.fileThreadMessage(NODE, { text: `${PICK}\n\nBut only one bag.`, via: 'follow-up', at: ago(34), threadId: id })).message.id
      await expect(op({ ask: OTHER })).rejects.toMatchObject({ gives: [expect.objectContaining({ id: m })], message: expect.stringContaining(`he wrote "${PICK} But only one bag."`) })
    })
  })

  // A typed answer that picks no button needs a word too, before the same buttons stand there again.
  describe('he wrote to the decision instead of pressing, and has no answer', () => {
    const TYPED = 'Neither, I have seed of last year.', OTHER = 'Which shop shall I order from?', SAID = 'I sow what you kept.'
    let typed = '', number = 0
    const types = async (text = TYPED, min = 39) => { vi.setSystemTime(NOW - min * 60_000); return (await store.fileThreadMessage(NODE, { text, via: 'follow-up', at: ago(min), threadId: id })).message.id }
    const op = (more: object, min = 30, by = NODE) => { vi.setSystemTime(NOW - min * 60_000); return store.patchThread(NODE, id, { state: 'needs', ask: ASK, reply: WHOLE, options: [{ label: 'Order it' }, { label: 'Not yet' }], user_kind: 'spending', user_kind_why: 'It is a choice about the garden.', ...more } as ThreadPatch, `task:${by}`, { sid: SID } as never, { author: true }) }
    const asked = async () => { const t = await read(id); return t.state === 'needs' ? t.ask : undefined }
    beforeEach(async () => {
      await ends(`${ANSWER}\n\n${line(id, ` ask="${ASK}" continues="${his}"`)}`, 45, 39.5)
      typed = await types()
      const t = await read(id)
      expect([t.state, await waiting(id)]).toEqual(['working', [typed]])
      number = t.messages.find((m) => m.id === typed)!.req!
    })

    it.each([
      ['the question again', () => line(id)],
      ['decision="same"', () => line(id, ' decision="same"')],
      ['the question again, his message named', () => line(id, ` ask="${ASK}" continues="${typed}"`)],
      ['the words he read before', () => `${ANSWER}\n\n${line(id)}`],
      ['another question', () => line(id, ` ask="${OTHER}"`)],
      ['another question, called new', () => line(id, ` ask="${OTHER}" decision="new"`)],
    ])('a line with %s: it is not put to him, his words wait, and the agent is told them; the answer lets it through', async (_n, reply) => {
      const told = await ends(reply(), 38, 30)
      expect([await asked(), await waiting(id)]).toEqual([undefined, [typed]])
      const why = told.refused.map((x) => x.reason).join('\n')
      expect(why).toContain(`he wrote "${TYPED}", which has no answer yet`)
      expect(why).toContain(`request="#${number}"`)
      await ends(`${SAID}\n\n${line(id, ` ask="${OTHER}" continues="#${number}"`)}`, 30, 20)
      expect([await asked(), await waiting(id)]).toEqual([OTHER, []])
    })

    it.each<[string, object, string?]>([
      ['the question again', {}],
      ['no question named', { ask: undefined, options: undefined }],
      ['decision="same"', { decision: 'same' }],
      ['another question', { ask: OTHER }],
      ['a line on his words that his card shows nowhere (since_you_wrote)', { since_you_wrote: SAID }],
      ['the question again, by another task', {}, 'node-of-the-shop'],
    ])('a thread_update with %s: refused with his words, and nothing on the card changes', async (_n, more, by) => {
      const before = await read(id)
      await expect(op(more, 30, by)).rejects.toMatchObject({ code: 'returned_ask', status: 409, message: expect.stringContaining(`he wrote "${TYPED}"`), gives: [expect.objectContaining({ id: typed })] })
      expect(await read(id)).toEqual(before)
    })

    it.each<[string, string, () => Promise<unknown>]>([
      ['a line that answers him', ASK, () => ends(`${SAID}\n\n${line(id)}`, 38, 30)],
      ['a line under his answer on an earlier line of the turn', ASK, async () => { vi.setSystemTime(NOW - 30 * 60_000); const first = `${SAID}\n\n${line(id)}`, last = line(id); await applyReplyCards({ task: { id: NODE, title: 'Garden', threads_on: true } as never, sessionId: SID, reply: last, replies: [first, last], endedAt: ago(30), prevEndedAt: ago(38), turn: { after: ago(38), upTo: ago(30) } as never }) }],
      ['a line that answers him and says decision="same" with no ask=: the question the card holds, never its latest=', ASK, () => ends(`${SAID}\n\n${line(id, ' decision="same"')}`, 38, 30)],
      ['another question that names his message', OTHER, () => ends(line(id, ` ask="${OTHER}" continues="${typed}"`), 38, 30)],
      ['a thread_update after one that answered him', ASK, async () => { await op({ state: 'answered', ask: undefined, options: undefined, user_kind: undefined, user_kind_why: undefined, reply: SAID }, 35); await op({}) }],
    ])('%s puts the question, and nothing of his waits', async (_n, ask, write) => {
      await write()
      expect([await asked(), await waiting(id)]).toEqual([ask, []])
    })

    it('two messages of his: both are quoted, and a long one names the call that reads it', async () => {
      const long = `${'The bed by the wall stays wet. '.repeat(50)}End.`, second = await types(long, 38)
      await expect(op({})).rejects.toMatchObject({ gives: [expect.objectContaining({ id: typed })], message: expect.stringContaining(`"message":"${second}"`) })
    })
  })
})
