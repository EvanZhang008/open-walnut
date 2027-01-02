/**
 * Two questions wait on one card (a merge brought the second): the one put again by its id takes the place of its own older
 * message, and the other waits on. Named by nothing but its text it would stand twice, for the same text may be another
 * matter ("Shall I go on?"). Through thread_update and a card line, on both stores. Garden data.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-question-asked-by-id'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { refreshPromptInputs } from '../../../src/core/sessions/prompt-inputs.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import * as store from '../../../src/core/org/threads-store.js'
import { othersAskNote } from '../../../src/core/org/asked-answer.js'
import { replyOnThread } from '../../../src/core/org/thread-reply.js'
import { applyReplyCards, resetHeldCards } from '../../../src/core/org/reply-card.js'
import { applyNeedsCard } from '../../../src/core/org/reply-card-decision.js'
import { resetToldRefusals } from '../../../src/core/org/reply-card-told.js'
import { _forgetNumberMarks } from '../../../src/core/org/thread-numbers.js'
import { setAnswerBeforeAsk } from '../../../src/core/org/answer-before-ask-switch.js'
import { messageStatus, statusItemsOf } from '../../../src/core/org/thread-status5.js'
import { hisOwnAct, type ThreadReply } from '../../../src/core/org/thread-requests.js'
import { REPLACED_WHY } from '../../../src/core/org/undecided-write.js'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags.js'
import type { ThreadPatch } from '../../../src/core/org/thread-patch-types.js'

const BARN = 'What colour is the barn door?'
let NODE = '', n = 0
const SID = '5e55104a-0000-4000-8000-0000000a5c06'
const NOW = Date.parse('2026-12-28T12:00:00.000Z')
const ago = (min: number) => new Date(NOW - min * 60_000).toISOString()
const OTHER_LAMP = 'Tall lamp or low lamp, then?', ASK = 'Shall I order the seed?', WHOLE = 'The seed comes in small bags and two bags cover the bed.', LAMP = 'The lamp is round and lights the whole bed.', LAMP_ASK = 'Which lamp shall I buy?', NEW = 'The shop has both, and the tall one is brighter.'
const read = async (id: string) => (await store.readThreads(NODE)).threads.find((t) => t.id === id)!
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
  let id = '', lampId = ''
  /** What the card serves as waiting for his choice (each message's status, as his page reads it): each question with the words it stands with, by its text. */
  const waits = async () => statusItemsOf(await read(id) as never).flatMap((x) => (messageStatus(x.item, Date.now()) === 'decide' && x.reply ? [[x.reply.r.ask, x.reply.r.text.replace(x.reply.r.ask!, '').trim()]] : [])).sort((a, b) => (a[0]! < b[0]! ? -1 : 1))
  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: NOW })
    NODE = `node-asked-by-id-${++n}`
    closeThreadsDb(); resetHeldCards(); resetToldRefusals()
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
    await fsp.mkdir(WALNUT_HOME, { recursive: true })
    _resetThreadsBackendForTesting(db)
    _forgetNumberMarks()
    await updateConfig({ experimental: LIVE_THREADS_FLAGS } as never); await refreshPromptInputs(); setAnswerBeforeAsk(true)
    id = (await writes('How is the seed bed?', 60)).thread.id
    await ends(`${WHOLE}\n\n${line(id)}`, 70, 50)
    const b = (await writes('What of the lamp?', 45)).thread.id
    await ends(`${LAMP}\n\n<walnut-card thread="${b}" needs="you" ask="${LAMP_ASK}" options="The tall one; The low one" kind="spending" why="It is a choice about the garden." latest="Lamp"/>`, 46, 42)
    lampId = (await read(b)).askId!
    await store.mergeThread(NODE, b, id, `task:${NODE}` as never, { sameDecision: true } as never)
    expect(await waits()).toEqual([[ASK, WHOLE], [LAMP_ASK, LAMP]])
  })

  const op = (more: object) => { vi.setSystemTime(NOW - 30 * 60_000); return store.patchThread(NODE, id, { state: 'needs', user_kind: 'spending', user_kind_why: 'It is a choice about the garden.', ...more } as ThreadPatch, `task:${NODE}`, { sid: SID } as never, { author: true }) }
  const lamp = (more: string) => `<walnut-card thread="${id}" needs="you" options="The tall one; The low one" kind="spending" why="It is a choice about the garden." latest="Lamp" decision="${lampId}"${more}/>`

  it.each<[string, string, string, () => Promise<unknown>]>([
    ['a thread_update with new words', LAMP_ASK, NEW, () => op({ decision: lampId, ask: LAMP_ASK, reply: NEW, options: [{ label: 'The tall one' }, { label: 'The low one' }] })],
    ['a thread_update that gives its id alone', LAMP_ASK, LAMP, () => op({ decision: lampId })],
    ['a thread_update that puts it in another text', 'Tall lamp or low lamp?', NEW, () => op({ decision: lampId, ask: 'Tall lamp or low lamp?', reply: NEW })],
    ['a card line with new words', LAMP_ASK, NEW, () => ends(`${NEW}\n\n${lamp(` ask="${LAMP_ASK}"`)}`, 38, 30)],
    ['a card line that gives its id alone', LAMP_ASK, LAMP, () => ends(lamp(''), 38, 30)],
  ])('%s: one message for it, and the other question waits as it stood', async (_n, ask, words, write) => {
    await write()
    expect(await waits()).toEqual([[ASK, WHOLE], [ask, words]].sort((a, b) => (a[0]! < b[0]! ? -1 : 1)))
    expect(await read(id)).toMatchObject({ state: 'needs', ask, askId: lampId, options: [{ label: 'The tall one' }, { label: 'The low one' }] })
    // Each is his to answer still, by itself.
    vi.setSystemTime(NOW - 20 * 60_000)
    await store.fileThreadMessage(NODE, { text: 'The tall one', via: 'follow-up', at: ago(20), threadId: id } as never)
    expect((await waits()).map(([q]) => q)).toContain(ASK)
  })

  it('its own question by its id is that question in new words; an id that waits nowhere on the card is refused, and nothing changes', async () => {
    const own = (await read(id)).askId!
    await op({ decision: own, reply: NEW })
    expect(await waits()).toEqual([[ASK, NEW], [LAMP_ASK, LAMP]])
    const before = await read(id)
    await expect(op({ decision: 'ask-zzzz99', reply: WHOLE })).rejects.toMatchObject({ status: 400, message: expect.stringContaining('the id of a question that waits on this card') })
    expect(await read(id)).toEqual(before)
  })

  // One of two questions is answered and put again with no word of which it is: the other one is still open.
  it.each([['the card\'s own', ASK, 'Order it', LAMP_ASK], ['the one beside it', LAMP_ASK, 'The tall one', ASK]].flatMap((q) => (['a thread_update', 'a card line'] as const).map((by) => [q[0]!, by, q[1]!, q[2]!, q[3]!] as const)))('%s, answered, told by %s how it goes, and then put again in the same words with no id: the other one still waits', async (_n, by, answered, pick, other) => {
    const stood = (await waits()).find(([q]) => q === other)
    const its = [(await read(id)).opener, ...(await read(id)).messages].flatMap((m) => (m as { replies?: Array<{ ask?: string; askId?: string }> } | undefined)?.replies ?? []).find((r) => r.ask === answered)!
    vi.setSystemTime(NOW - 40 * 60_000)
    await store.fileThreadMessage(NODE, { text: pick, via: 'follow-up', at: ago(40), threadId: id, press: { ask: its.askId, pick, drewTo: ago(40) } } as never)
    expect(await waits(), 'his answer ends that one alone').toEqual([stood])
    vi.setSystemTime(NOW - 35 * 60_000)
    if (by === 'a card line') await ends(`Done: it comes on Friday.\n\n<walnut-card thread="${id}" state="done" latest="On its way"/>`, 41, 35)
    else await store.patchThread(NODE, id, { state: 'answered', reply: 'Done: it comes on Friday.' } as ThreadPatch, `task:${NODE}`, { sid: SID } as never, { author: true })
    expect(await waits(), 'a plain answer ends nothing').toEqual([stood])
    await op({ ask: answered, reply: NEW, options: answered === ASK ? [{ label: 'Order it' }, { label: 'Not yet' }] : [{ label: 'The tall one' }, { label: 'The low one' }] })
    expect((await waits()).map(([q]) => q)).toEqual([answered, other].sort())
    expect((await waits()).find(([q]) => q === other), 'as it stood').toEqual(stood)
  })

  const said = async () => { const t = await read(id); return [t.opener, ...t.messages].flatMap((m) => (m as { replies?: ThreadReply[] } | undefined)?.replies ?? []) }

  it('put in other words with no word of which it is: the receipt names each other one that waits, and supersedes with its id ends that one alone', async () => {
    const asked = { ask: OTHER_LAMP, options: [{ label: 'The tall one' }, { label: 'The low one' }] }
    const before = await read(id)
    await op({ ...asked, reply: NEW })
    const card = await read(id), all = await waits()
    expect(all.map(([q]) => q), 'the older one stands beside it').toEqual(expect.arrayContaining([LAMP_ASK, OTHER_LAMP]))
    const note = othersAskNote(before, card, asked as ThreadPatch)!
    for (const part of [`asks him 3 questions now: ${card.askId} "${OTHER_LAMP}", just put`, `${lampId} "${LAMP_ASK}"`, `{"id":"${id}","supersedes":["`]) expect(note).toContain(part)
    for (const it of [{ ...asked, decision: lampId }, { reply: NEW }] as ThreadPatch[]) expect(othersAskNote(before, card, it), JSON.stringify(it)).toBeUndefined()

    const stood = await said(), older = stood.find((r) => r.askId === lampId)!
    const places: string[] = [], over = (ids: string[]) => store.patchThread(NODE, id, { supersedes: ids } as ThreadPatch, `task:${NODE}`, { sid: SID } as never, { author: true, placesOut: places })
    await over([lampId])
    expect(places, 'it took one off').toEqual([])
    expect(await waits()).toEqual(all.filter(([q, words]) => !(q === LAMP_ASK && words === LAMP)))
    expect(await read(id)).toMatchObject({ state: 'needs', ask: OTHER_LAMP, askId: card.askId })
    // The older one stays where it was said, whole, and names the one that replaced it: no act of his, so neither answered nor acknowledged.
    const now = await said(), ended = now.find((r) => r.id === older.id)!
    expect(now.map((r) => [r.id, r.at, r.text]), 'no message is gone or moved').toEqual(stood.map((r) => [r.id, r.at, r.text]))
    expect(ended).toMatchObject({ ask: LAMP_ASK, askId: lampId, voidWhy: REPLACED_WHY, replacedBy: card.askId })
    expect(hisOwnAct(ended.acted?.how)).toBe(false)
    expect(statusItemsOf(await read(id) as never).find((x) => x.reply?.r.id === older.id)!.ended, 'told as history').toBe('history')
    const left = await waits()
    // The card's own question, and one that is over, are none it can take off: the answer says so.
    await over([lampId, card.askId!])
    expect(places.join()).toContain(`took nothing off for ${lampId}, ${card.askId}`)
    expect(await waits()).toEqual(left)
  })

  it.each<[string, () => Promise<unknown>]>([
    ['a thread_update with decision="same"', () => op({ decision: 'same', ask: 'Which lamp goes there?', reply: NEW })],
    ['a thread_update with covers', async () => op({ covers: (await read(id)).replyAt, ask: 'Which lamp goes there?', reply: NEW })],
    ['a card line with covers', () => ends(`${NEW}\n\n${line(id, ' ask="Which lamp goes there?" covers="yes"')}`, 38, 30)],
  ])('where two wait, %s says of none which it is: the new one stands beside both', async (_n, write) => {
    const before = await waits()
    await write()
    expect((await waits()).map(([q]) => q)).toEqual([...before.map(([q]) => q), 'Which lamp goes there?'].sort())
    for (const w of before) expect(await waits()).toContainEqual(w)
  })

  it('words for "same" with no question of their own go to the card\'s own one, and the receipt says which that is', async () => {
    const before = await read(id), patch = { decision: 'same', reply: NEW } as ThreadPatch
    await op(patch)
    expect(await waits()).toEqual([[ASK, NEW], [LAMP_ASK, LAMP]])
    const note = othersAskNote(before, await read(id), { ...patch, state: 'needs' })!
    for (const part of [`its own question, ${before.askId} "${before.ask}"`, `Also still asked there: ${lampId}`]) expect(note).toContain(part)
  })

  // One question waits, unanswered, with a long explanation; then the task asks on the same card.
  describe('one question waits', () => {
    const GATE = 'Which gate do we paint?', PAINT = 'The paint covers one gate.', gate = { ask: GATE, reply: PAINT, options: [{ label: 'North' }, { label: 'South' }] }
    const gateLine = (more = '') => `${PAINT}\n\n<walnut-card thread="${id}" needs="you" ask="${GATE}" options="North; South" kind="user_own" why="It is a choice about the garden." latest="Gate"${more}/>`
    beforeEach(async () => {
      id = (await writes('What of the hose?', 40)).thread.id
      await ends(`${WHOLE}\n\n${line(id)}`, 41, 35)
      expect(await waits()).toEqual([[ASK, WHOLE]])
    })

    it.each<[string, () => Promise<unknown>]>([
      ['a thread_update', () => op(gate)], ['a thread_update with decision="new"', () => op({ ...gate, decision: 'new' })],
      ['a card line', () => ends(gateLine(), 34, 30)], ['a card line with decision="new"', () => ends(gateLine(' decision="new"'), 34, 30)],
    ])('another one put by %s ends nothing: both wait, each with its explanation', async (_n, write) => {
      const before = await read(id)
      await write()
      expect(await waits()).toEqual([[ASK, WHOLE], [GATE, PAINT]].sort((a, b) => (a[0]! < b[0]! ? -1 : 1)))
      const older = (await said()).find((r) => r.ask === ASK)!
      expect(older).toMatchObject({ askId: before.askId, undecided: true })
      expect(older.acted).toBeUndefined()
      expect(othersAskNote(before, await read(id), { state: 'needs', ask: GATE })).toContain(`${before.askId} "${ASK}", not answered yet`)
    })

    // Said to be new, it is another question whatever its words (ask-id-words.ts, rule 1): ended by its words, the first was never answered and its agent heard nothing.
    const SECOND = 'The second bed needs seed of its own.', sameChoices = ['Order it', 'Not yet'], others = ['Order two bags', 'Wait for spring']
    const inItsWords = (options: string[]) => ({ ask: ASK, reply: SECOND, options: options.map((label, i) => ({ label, ...(i === 0 ? { recommended: true } : {}) })), decision: 'new' as const })
    const lineInItsWords = (options: string[], words = SECOND) => `${words}\n\n<walnut-card thread="${id}" needs="you" ask="${ASK}" options="${options.join('; ')}" kind="spending" why="It is a choice about the garden." latest="Seed" decision="new"/>`
    const open = async () => statusItemsOf(await read(id) as never).flatMap((x) => (messageStatus(x.item, Date.now()) === 'decide' && x.reply ? [x.reply.r] : [])).sort((a, b) => (a.at < b.at ? -1 : 1))
    it.each<[string, string[], () => Promise<unknown>]>([
      ['a thread_update', sameChoices, () => op(inItsWords(sameChoices))], ['a thread_update with other choices', others, () => op(inItsWords(others))],
      ['a card line', sameChoices, () => ends(lineInItsWords(sameChoices), 34, 30)], ['a card line with other choices', others, () => ends(lineInItsWords(others), 34, 30)],
    ])('the very same question said to be new by %s is another: both wait, each with its id, words and choices', async (_n, options, write) => {
      const before = await read(id)
      await write()
      const now = await open(), after = await read(id)
      expect(now.map((r) => [r.ask, r.text.replace(ASK, '').trim(), r.options])).toEqual([[ASK, WHOLE, sameChoices], [ASK, SECOND, options]])
      expect(now[0]!.askId).toBe(before.askId)
      expect(now[1]!.askId).toBe(after.askId)
      expect(after.askId).not.toBe(before.askId)
      expect(othersAskNote(before, after, { state: 'needs', ask: ASK, decision: 'new' })).toContain(before.askId)
    })

    // With threads_request_response off, undecided.ts questionsOn does not name the card's own question: it waits on all the same.
    it.each<[string, string, () => Promise<unknown>]>([
      ['in other words, by a thread_update', BARN, () => op({ ...inItsWords(others), ask: BARN })], ['in the very same words, by a thread_update', ASK, () => op(inItsWords(sameChoices))],
      ['in other words, by a card line', BARN, () => ends(lineInItsWords(others).replace(ASK, BARN), 34, 30)], ['in the very same words, by a card line', ASK, () => ends(lineInItsWords(sameChoices), 34, 30)],
    ])('one said to be new ends none with the messages of a card not read one by one: %s', async (_n, ask, write) => {
      await updateConfig({ experimental: { ...LIVE_THREADS_FLAGS, threads_request_response: false } } as never); await refreshPromptInputs()
      const before = await read(id)
      await write()
      const asks = [(await read(id)).opener, ...(await read(id)).messages].flatMap((m) => (m as { replies?: ThreadReply[] } | undefined)?.replies ?? []).filter((r) => r.kind === 'ask')
      expect(asks.map((r) => [r.ask, r.acted?.how ?? 'waits'])).toEqual([[ASK, 'waits'], [ask, 'waits']])
      expect(asks[0]!.askId).toBe(before.askId)
    })

    const LONG = `${'The far bed is wide and dry. '.repeat(900)}End.`
    it.each<[string, () => Promise<unknown>]>([
      ['a thread_update', () => op(inItsWords(sameChoices))], ['a card line', () => ends(lineInItsWords(sameChoices), 34, 30)], ['a card line under a very long text', () => ends(lineInItsWords(sameChoices, LONG), 34, 30)],
    ])('%s that says so, sent twice, asks it once', async (_n, write) => {
      await write()
      const first = (await open()).map((r) => r.askId)
      expect(first).toHaveLength(2)
      await write()
      expect((await open()).map((r) => r.askId)).toEqual(first)
    })

    it.each<[string, () => Promise<unknown>]>([
      ['a thread_update', () => op({ ...inItsWords(sameChoices), reply: WHOLE })], ['a card line', () => ends(lineInItsWords(sameChoices, WHOLE), 34, 30)],
    ])('%s that says so of all he reads there already is that write again', async (_n, write) => {
      const before = await read(id)
      await write()
      expect((await open()).map((r) => r.askId)).toEqual([before.askId])
    })

    it('a line that draws the one its own turn just put by a thread_update, both called new, asks no third', async () => {
      await op(inItsWords(sameChoices))
      const two = (await open()).map((r) => r.askId)
      await ends(lineInItsWords(sameChoices, 'Two small bags are enough.'), 34, 28)
      expect((await open()).map((r) => r.askId)).toEqual(two)
    })

    it('put by a line on a card of its own, in the words of the one that waits here, it is not taken for that one', async () => {
      const other = (await writes('What of the far bed?', 33)).thread.id, before = await read(id)
      await ends(lineInItsWords(sameChoices).replace(id, other), 33, 30)
      expect((await open()).map((r) => r.askId)).toEqual([before.askId])
      expect(await read(other)).toMatchObject({ state: 'needs', ask: ASK })
      expect((await read(other)).askId).not.toBe(before.askId)
    })

    // A says "the first", B the one put beside it in the same words.
    it.each<[string, object]>([['with other words', { reply: 'The far bed is smaller than I said.' }], ['with other choices', { reply: SECOND, options: [{ label: 'One bag' }, { label: 'Two bags' }] }]])('a later thread_update in those words %s, that says not which it is, is of the card\'s own alone', async (_n, more) => {
      await op(inItsWords(sameChoices))
      const both = (await open()).map((r) => r.askId)
      await op({ ask: ASK, ...more })
      const now = await open()
      expect(now.map((r) => r.askId)).toContain(both[0])
      expect(now.find((r) => r.askId === both[0])).toMatchObject({ text: expect.stringContaining(WHOLE) })
      expect(now).toHaveLength(2)
    })

    it.each<[string, string, () => Promise<unknown>]>([
      ['in the same words', 'a thread_update', () => op(inItsWords(sameChoices))], ['in the same words', 'a card line', () => ends(lineInItsWords(sameChoices), 34, 30)],
      ['in other words', 'a thread_update', () => op({ ...gate, decision: 'new' })], ['in other words', 'a card line', () => ends(gateLine(' decision="new"'), 34, 30)],
    ])('the first write comes again after a question %s is up by %s: no third', async (_w, _n, write) => {
      await write()
      const two = (await open()).map((r) => r.askId).sort()
      await op({ ...inItsWords(sameChoices), reply: WHOLE })
      expect((await open()).map((r) => r.askId).sort()).toEqual(two)
      await ends(lineInItsWords(sameChoices, WHOLE), 29, 27)
      expect((await open()).map((r) => r.askId).sort()).toEqual(two)
    })

    it.each([[1, 'the newer'], [0, 'the older']])('his press on one of the two (%i, %s) leaves the other waiting', async (at) => {
      await op(inItsWords(sameChoices))
      const both = await open()
      vi.setSystemTime(NOW - 20 * 60_000)
      await replyOnThread({ viewer: NODE, node: NODE, threadId: id, text: 'Order it', by: 'human', at: ago(20), askId: both[at]!.askId, pick: 'Order it' } as never)
      expect((await open()).map((r) => r.askId)).toEqual([both[1 - at]!.askId])
    })

    it.each<[string, () => Promise<unknown>]>([
    ['decision="same"', () => op({ ...gate, decision: 'same' })], ['its id', async () => op({ ...gate, decision: (await read(id)).askId })],
    ['its id in supersedes', async () => op({ ...gate, supersedes: [(await read(id)).askId!] })], ['covers', async () => op({ ...gate, covers: (await read(id)).replyAt })],
    ['decision="same" on a line', () => ends(gateLine(' decision="same"'), 34, 30)], ['covers="yes" on a line', () => ends(gateLine(' covers="yes"'), 34, 30)],
  ])('put in other words with %s, it is that one: one question waits, and the older words stay on the card', async (_n, write) => {
    const before = await read(id)
    await write()
    expect(await waits()).toEqual([[GATE, PAINT]])
    const older = (await said()).filter((r) => r.text.includes(WHOLE))
    expect(older).toHaveLength(1)
    expect(hisOwnAct(older[0]!.acted?.how)).toBe(false)
    expect(othersAskNote(before, await read(id), { state: 'needs', ask: GATE })).toBeUndefined()
  })
  })

  // `supersedes`: what it says is read from the card after the write. Every question it did not end waits on, and the task hears so.
  it.each([['a thread_update', false], ['a card line', true]] as const)('%s whose supersedes names no question of the card is told so, and both wait on', async (_how, byLine) => {
    const before = await read(id), gone = 'ask-zz99zz', said: string[] = []
    if (byLine) {
      const asked: string[] = []
      vi.setSystemTime(NOW - 30 * 60_000)
      const out = await applyNeedsCard(NODE, SID, { thread: id, state: 'needs', ask: BARN, options: ['Green', 'Blue'], kind: 'spending', why: 'It is a choice about the garden.', supersedes: [gone] } as never)
      if (out.others) asked.push(out.others[1])
      said.push(...asked)
    } else {
      vi.setSystemTime(NOW - 30 * 60_000)
      await store.patchThread(NODE, id, { state: 'needs', ask: BARN, reply: 'The door is painted once a year.', options: [{ label: 'Green' }, { label: 'Blue' }], user_kind: 'spending', user_kind_why: 'It is a choice about the garden.', supersedes: [gone] } as ThreadPatch, `task:${NODE}`, { sid: SID } as never, { author: true, placesOut: said })
      said.push(othersAskNote(before, await read(id), { state: 'needs', ask: BARN, supersedes: [gone] })!)
    }
    expect((await waits()).map(([q]) => q)).toEqual([ASK, BARN, LAMP_ASK].sort())
    expect(said.join(' ')).toContain(`supersedes took nothing off for ${gone}`)
    expect(said.join(' ')).toContain(`${before.askId} "${ASK}"`)
  })

  it.each([['its own question', true], ['the one left open beside it', false]] as const)('a thread_update whose supersedes ends %s says nothing was left', async (_which, own) => {
    const before = await read(id), named = own ? before.askId! : lampId, said: string[] = []
    vi.setSystemTime(NOW - 30 * 60_000)
    await store.patchThread(NODE, id, { state: 'needs', ask: BARN, reply: 'The door is painted once a year.', options: [{ label: 'Green' }, { label: 'Blue' }], user_kind: 'spending', user_kind_why: 'It is a choice about the garden.', supersedes: [named] } as ThreadPatch, `task:${NODE}`, { sid: SID } as never, { author: true, placesOut: said })
    expect((await waits()).map(([q]) => q)).toEqual([BARN, own ? LAMP_ASK : ASK].sort())
    expect(said).toEqual([])
  })
})
