/**
 * Which of his replies on a card are to the decision a task points at (src/core/org/card-pointer.ts hisRepliesSince), where the
 * card holds more than one question. 2026-12-27, a review: a card that kept A was merged into one that asked B; he pressed "Yes"
 * on B, and the task that waited on A was told "He wrote there: Yes. His reply ended that decision there", while A still waited.
 * The cards are written by the real store, so each reply has the marks it has in use. Invented garden data.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-pointed-replies'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { cardAnswerFit } from '../../../src/core/org/card-answer-thread.js'
import { setAnswerBeforeAsk } from '../../../src/core/org/answer-before-ask-switch.js'
import { cardPointed, goneOn, hisAnswersSince, type DecisionPointer } from '../../../src/core/org/card-pointer.js'
import { waitingDecision } from '../../../src/core/org/kept-served.js'
import { replyOnThread } from '../../../src/core/org/thread-reply.js'
import type { OrgThread } from '../../../src/core/org/threads-model.js'
import { mergeThread, readThreads, writeThreadsFor } from '../../../src/core/org/threads-store.js'
import { exactWords } from '../../../src/core/same-ask.js'
import { refreshPromptInputs } from '../../../src/core/sessions/prompt-inputs.js'
import { addTask, getTask, updateTaskRaw } from '../../../src/core/task-manager.js'
import type { Task } from '../../../src/core/types.js'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags.js'

type Raw = Record<string, any>
const A = 'Larch or oak for the raised bed?', B = 'Carry on with the pump?', LATER = 'The seed list is sorted by month now.'
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString()
let node = '', n = 0

beforeAll(async () => {
  await fsp.mkdir(WALNUT_HOME, { recursive: true })
  await updateConfig({ experimental: { ...LIVE_THREADS_FLAGS } } as never); await refreshPromptInputs(); setAnswerBeforeAsk(true)
  node = (await addTask({ title: 'Garden lead', project: 'Garden' } as never)).task.id
  await updateTaskRaw(node, { threads_on: true, phase: 'IN_PROGRESS' } as never, { source: 'test' })
})
afterAll(async () => { setAnswerBeforeAsk(false); await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {}) })

const kept = (name: string, askId: string, ask: string, options: string[], min: number, over: Raw = {}): Raw => ({ name, id: `rp-${askId.slice(4)}`, at: ago(min), filedAt: ago(min), kind: 'ask', text: ask, ask, from: 'ask', askId, options, undecided: true, keptOpen: ago(min - 5), ...over })
const askA = (id: string, over: Raw = {}) => kept('A1', `ask-aaaa${id}`, A, ['Larch', 'Oak'], 40, over)
const askB = (id: string, over: Raw = {}) => kept('A2', `ask-bbbb${id}`, B, ['Yes', 'No'], 35, over)
/** A card whose agent answered another Request (#2) after the questions it keeps on #1. */
const card = (id: string, replies: Raw[], over: Raw = {}): OrgThread => ({
  id: `th-0000000000${id}`, title: `Card ${id}`, titled: true, tno: ++n, state: 'working', by: `task:${node}`, createdAt: ago(60), updatedAt: ago(20), needsAt: ago(40), reply: LATER, replyAt: ago(20), reply_by: `task:${node}`,
  messages: [
    { id: `tm-0000000001${id}`, at: ago(58), text: 'How are the beds?', via: 'chat', req: n * 10, round: 'A', replies },
    { id: `tm-0000000002${id}`, at: ago(30), text: 'Sort the seed list.', via: 'chat', req: n * 10 + 1, round: 'B', answer: { text: LATER, at: ago(20) }, replies: [{ name: 'B1', id: `rp-0002${id}`, at: ago(20), filedAt: ago(20), kind: 'answer', text: LATER, from: 'answer' }] },
  ], ...over,
} as unknown as OrgThread)
const put = async (c: OrgThread): Promise<void> => { await writeThreadsFor(node, (cur) => ({ file: { ...cur, threads: [...cur.threads.filter((t) => t.id !== c.id), c] }, out: null, changed: { kind: 'updated', threadId: c.id } })) }
const rows = async () => (await readThreads(node)).threads
const read = async (id: string) => (await rows()).find((t) => t.id === `th-0000000000${id}`)!
const says = (id: string, text: string, over: Raw = {}) => replyOnThread({ viewer: node, node, threadId: `th-0000000000${id}`, text, by: 'human', at: new Date().toISOString(), ...over } as never)
/** The pointer of a task that waits on A, or on B, of the card `id`. */
const on = (id: string, which: 'aaaa' | 'bbbb' = 'aaaa', over: Partial<DecisionPointer> = {}): DecisionPointer => ({ taskId: node, thread: `th-0000000000${id}`, decisionId: `ask-${which}${id}`, askKey: exactWords(which === 'aaaa' ? A : B), at: ago(32), ...over })
const stands = async (id: string, ref = on(id)) => cardPointed((await getTask(node)) as Task, await rows(), ref)

describe('a pointer an older Walnut set on a card with no decision id, its words cut to some of them', () => {
  const OLD: Partial<DecisionPointer> = { decisionId: undefined, askKey: 'larch oak raised bed' }
  const own = (id: string, min = 40) => askA(id, { askId: `ak-aaaaaaaa${id}`, at: ago(min), filedAt: ago(min) })
  it('is of what waited there as it was set: it waits with it, and his answer there is its answer', async () => {
    await put(card('71', [own('71')]))
    expect(await stands('71', on('71', 'aaaa', OLD))).toMatchObject({ ask: A })
    expect((await stands('71', on('71', 'aaaa', OLD)))?.answered).toBeUndefined()
    await says('71', 'Oak', { askId: 'ak-aaaaaaaa71' })
    expect(await stands('71', on('71', 'aaaa', OLD))).toMatchObject({ ask: A, answered: true })
  })
  it('is not of a question put there later', async () => {
    await put(card('72', [own('72', 25)], { needsAt: ago(25) }))
    expect(await stands('72', on('72', 'aaaa', OLD))).toBeUndefined()
  })
  it('of two that waited there as it was set, it is of neither', async () => {
    await put(card('74', [own('74'), askB('74', { askId: 'ak-bbbbbbbb74', at: ago(45), filedAt: ago(45) })]))
    expect(await stands('74', on('74', 'aaaa', OLD))).toBeUndefined()
  })
  it('a card with no record of its questions goes by its own times', async () => {
    const bare = (id: string, over: Raw = {}) => card(id, [], { state: 'needs', ask: A, askId: `ak-aaaaaaaa${id}`, reply: undefined, updatedAt: ago(40), messages: [{ id: `tm-0000000001${id}`, at: ago(58), text: 'How are the beds?', via: 'chat' }], ...over })
    await put(bare('73'))
    expect(await stands('73', on('73', 'aaaa', OLD))).toMatchObject({ ask: A })
    await says('73', 'Oak')
    expect(await stands('73', on('73', 'aaaa', OLD))).toMatchObject({ answered: true })
    // Its agent wrote there after the pointer was set, and he replied to that: which question it was, nothing tells.
    const replied = (id: string, over: Raw = {}) => bare(id, { state: 'working', updatedAt: ago(5), messages: [{ id: `tm-0000000001${id}`, at: ago(5), text: 'Oak', via: 'chat' }], ...over })
    await put(replied('75'))
    expect(await stands('75', on('75', 'aaaa', OLD))).toMatchObject({ answered: true })
    await put(replied('76', { reply: B, replyAt: ago(10) }))
    expect(await stands('76', on('76', 'aaaa', OLD))).toBeUndefined()
  })
})

describe('a card that keeps two decisions', () => {
  it('his press on one answers that one alone', async () => {
    await put(card('01', [askA('01'), askB('01')]))
    await says('01', 'Yes', { askId: 'ask-bbbb01' })
    expect(hisAnswersSince(await read('01'), on('01'))).toEqual([])
    expect(await stands('01')).toMatchObject({ ask: A, decision: { id: 'ask-aaaa01' } })
    expect((await stands('01'))?.answered).toBeUndefined()
    expect(hisAnswersSince(await read('01'), on('01', 'bbbb'))).toEqual(['Yes'])
    expect(await stands('01', on('01', 'bbbb'))).toMatchObject({ ask: B, answered: true })
  })
  it('words that name one are to that one', async () => {
    await put(card('02', [askA('02'), askB('02')]))
    await says('02', 'Oak, but only for the long side.', { askId: 'ask-aaaa02' })
    expect(await stands('02')).toMatchObject({ ask: A, answered: true })
    expect(hisAnswersSince(await read('02'), on('02', 'bbbb'))).toEqual([])
    expect(await stands('02', on('02', 'bbbb'))).toMatchObject({ ask: B })
  })
  it('plain words answer neither, and once one is over none of them turns into its answer', async () => {
    await put(card('03', [askA('03'), askB('03')]))
    await says('03', 'I will look on Sunday.')
    for (const which of ['aaaa', 'bbbb'] as const) expect(hisAnswersSince(await read('03'), on('03', which)), which).toEqual([])
    await says('03', 'Larch', { askId: 'ask-aaaa03' })
    expect(hisAnswersSince(await read('03'), on('03'))).toEqual(['Larch'])
    expect(hisAnswersSince(await read('03'), on('03', 'bbbb'))).toEqual([])
  })
  it('one over by his answer, the card has gone on to the other', async () => {
    await put(card('04', [askA('04'), askB('04')], { askId: 'ask-aaaa04' }))
    await says('04', 'Oak', { askId: 'ask-aaaa04' })
    const now = await read('04')
    expect(waitingDecision(now)?.ask).toBe(B)
    expect(goneOn(now, on('04'))).toBe(true)
    expect(goneOn(now, on('04', 'bbbb'))).toBe(false)
  })
  it('a pointer with no decision id is read by its words', async () => {
    await put(card('05', [askA('05'), askB('05')]))
    await says('05', 'Yes', { askId: 'ask-bbbb05' })
    expect(hisAnswersSince(await read('05'), on('05', 'aaaa', { decisionId: undefined }))).toEqual([])
    expect(hisAnswersSince(await read('05'), on('05', 'bbbb', { decisionId: undefined }))).toEqual(['Yes'])
  })
})

describe('a card that keeps one decision and is merged into one that asks another', () => {
  const merged = async (one: string, two: string) => {
    await put(card(one, [askA(one)]))
    await put(card(two, [], { state: 'needs', ask: B, askId: `ask-bbbb${two}`, needsAt: ago(25), reply: B, options: [{ id: '1', label: 'Yes' }, { id: '2', label: 'No' }] }))
    await mergeThread(node, `th-0000000000${one}`, `th-0000000000${two}`, 'human')
  }
  it.each([['a press', '11', '12', { askId: 'ask-bbbb12' }], ['plain words', '13', '14', {}]] as const)('%s on the other leaves the pointed one waiting; his answer to it comes after', async (_how, one, two, over) => {
    await merged(one, two)
    await says(two, 'Yes', over)
    expect((await read(two)).state).toBe('working')
    expect(await stands(one)).toMatchObject({ ask: A, card: `th-0000000000${two}` })
    expect((await stands(one))?.answered).toBeUndefined()
    await says(two, 'Oak.')
    expect(await stands(one)).toMatchObject({ ask: A, answered: true })
    expect(hisAnswersSince(await read(two), on(two, 'aaaa', { decisionId: `ask-aaaa${one}` }))).toEqual(['Oak.'])
  })
})

describe('a card that keeps one decision', () => {
  const message = (id: string, at: string, over: Raw): Raw => ({ id, at, text: 'By colour too, please.', via: 'follow-up', ...over })
  it('his plain words end it, and are its answer', async () => {
    await put(card('21', [askA('21')]))
    await says('21', 'Oak, I think.')
    expect(await stands('21')).toMatchObject({ ask: A, answered: true })
    expect(hisAnswersSince(await read('21'), on('21'))).toEqual(['Oak, I think.'])
  })
  it('his message in another Request leaves it waiting, whatever door it came through', () => {
    for (const over of [{ req: 11 }, { req: 12 }, { req: 12, asks: 'The seed list by colour' }, { req: 12, inBox: true }, { reactsTo: { req: 11 } }]) {
      const c = card('22', [askA('22')]), first = c.messages[1] as Raw
      const t = { ...c, messages: [...c.messages, message('tm-000000000322', ago(5), 'req' in over && over.req === 11 ? { req: first.req } : over)] } as unknown as OrgThread
      expect(hisAnswersSince(t, on('22')), JSON.stringify(over)).toEqual([])
      expect(cardPointed({ id: node, title: 'Garden lead' } as Task, [t], on('22')), JSON.stringify(over)).toMatchObject({ ask: A })
    }
  })
  it('so does one there while the card waits on it in needs, though nothing marks it as left open', () => {
    const c = card('26', [askA('26', { undecided: undefined, keptOpen: undefined })], { state: 'needs', ask: A, askId: 'ask-aaaa26' }), first = c.messages[1] as Raw
    const t = { ...c, messages: [...c.messages, message('tm-000000000326', ago(5), { req: first.req })] } as unknown as OrgThread
    expect(hisAnswersSince(t, on('26', 'aaaa', { at: ago(25) }))).toEqual([])
    expect(goneOn(t, on('26'))).toBe(false)
  })
  it('after his answer, more words of his at its foot are told, those in another Request are not', async () => {
    await put(card('23', [askA('23')]))
    await says('23', 'What does oak cost?')
    await says('23', 'Oak then.')
    const c = await read('23'), other = (c.messages[1] as Raw).req
    expect(hisAnswersSince(c, on('23'))).toEqual(['What does oak cost?', 'Oak then.'])
    for (const over of [{ req: other }, { reactsTo: { req: other } }, { req: 9000, asks: 'The seed list by colour' }]) {
      const t = { ...c, messages: [...c.messages, message('tm-000000000323', new Date(Date.now() + 1000).toISOString(), over)] } as unknown as OrgThread
      expect(hisAnswersSince(t, on('23')), JSON.stringify(over)).toEqual(['What does oak cost?', 'Oak then.'])
    }
  })
  it('asked again in the same words under a new id, his answer to that is one to it', async () => {
    const again = askB('24', { name: 'A3', ask: A, text: A, options: ['Larch', 'Oak'] })
    await put(card('24', [askA('24', { acted: { at: ago(36), how: 'reply', ended: true } }), again]))
    await says('24', 'Oak', { askId: 'ask-bbbb24' })
    expect(hisAnswersSince(await read('24'), on('24'))).toEqual(['Oak'])
    // Beside one that still waits on him it is that one's answer alone.
    await put(card('25', [askA('25'), { ...again, askId: 'ask-bbbb25', id: 'rp-bbbb25', acted: { at: ago(3), how: 'choice', pick: { label: 'Oak' } } }]))
    const t = await read('25')
    const pressed = { ...t, messages: [...t.messages, { id: 'tm-000000000325', at: ago(3), text: 'Oak', via: 'follow-up', answers: { ask_id: 'ask-bbbb25' } }] } as unknown as OrgThread
    expect(hisAnswersSince(pressed, on('25'))).toEqual([])
  })
})

/** It runs over every card of a node (2026-12-27: 75 ms at 400 cards, for 5 before). Counted, never timed: this host is busy. */
describe('over the hundreds of cards a node keeps', () => {
  const node400 = () => {
    let reads = 0
    const cards = Array.from({ length: 400 }, (_, i) => card(String(i + 100), [askA(String(i + 100)), askB(String(i + 100))]))
    const counted = cards.map((c) => new Proxy(c, { get: (t, k, r) => { if (k === 'messages') reads++; return Reflect.get(t, k, r) } }))
    return { cards: counted, reads: () => reads / 400 }
  }
  it('what a card asks is read once for each, not in every step', () => {
    const two = node400()
    expect(cardAnswerFit(two.cards, `Answer to "Paint the wheelbarrow green by Friday?": Yes`)).toBeNull()
    expect(two.reads()).toBeLessThan(4)
  })
})
