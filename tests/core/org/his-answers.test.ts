/**
 * The one reader of the decisions he answered on a thread (src/core/org/his-answers.ts), over stored shapes: what the
 * asking message keeps is his answer, what makes it none, and the older record it falls back to. The writes that make
 * these shapes are walked in tests/e2e/answered-decision-asked-again.test.ts. Invented garden data.
 */
import { describe, expect, it } from 'vitest'
import { answeredAsksOn } from '../../../src/core/org/his-answers.js'
import type { ThreadReply } from '../../../src/core/org/thread-requests.js'
import type { OrgThread, ThreadMessage } from '../../../src/core/org/threads-model.js'

const at = (h: number) => `2026-06-10T${String(h).padStart(2, '0')}:00:00.000Z`
const ASK = 'Lime the north bed, or leave it?'
const OPTIONS = ['Lime it', 'Leave it']
const asked = (over: Partial<ThreadReply> = {}): ThreadReply => ({
  name: 'A1', at: at(8), filedAt: at(8), kind: 'ask', text: ASK, from: 'ask', ask: ASK, options: OPTIONS, askId: 'ask-11aa22bb', acted: { at: at(9), how: 'choice', pick: { label: 'Lime it' } }, ...over,
} as ThreadReply)
const his = (over: Partial<ThreadMessage> = {}): ThreadMessage => ({ id: 'tm-1', at: at(9), text: 'Lime it', via: 'follow-up', ...over } as ThreadMessage)
const card = (replies: ThreadReply[], messages: ThreadMessage[] = [his()], over: Partial<OrgThread> = {}): OrgThread => ({
  id: 'th-1', title: 'North bed', state: 'working', createdAt: at(7), updatedAt: at(9),
  opener: { text: 'The north bed is sour.', at: at(7), from: 'node', req: 1, round: 'A', replies }, messages, ...over,
} as OrgThread)

describe('his answer, as the message that asked keeps it', () => {
  it('his pick, with the question, its choices and its id', () => {
    expect(answeredAsksOn(card([asked()]))).toEqual([{ ask: ASK, options: OPTIONS, decision: 'ask-11aa22bb', certain: true, pick: 'Lime it', chose: 'Lime it', at: at(9) }])
  })

  it('stays through a later answer, another question that waits, and a close', () => {
    const next = asked({ name: 'A2', at: at(10), filedAt: at(10), ask: 'Which spade?', askId: 'ask-33cc44dd', acted: undefined })
    expect(answeredAsksOn(card([asked(), next], [his()], { state: 'needs', ask: 'Which spade?', askId: 'ask-33cc44dd', needsAt: at(10) })).map((a) => a.ask)).toEqual([ASK])
    expect(answeredAsksOn(card([asked()], [his()], { closed: { at: at(11), by: 'human' } } as Partial<OrgThread>))).toHaveLength(1)
  })

  it('in words of his own, which stand on the card he wrote them on', () => {
    const r = asked({ acted: { at: at(9), how: 'reply', ended: true } })
    expect(answeredAsksOn(card([r], [his({ text: 'Half of it' })]))[0]).toMatchObject({ chose: 'Half of it', decision: 'ask-11aa22bb' })
    expect(answeredAsksOn(card([r], [his({ text: 'Half of it' })]))[0]).not.toHaveProperty('pick')
    expect(answeredAsksOn(card([r], []))).toEqual([])
  })

  it.each<[string, OrgThread]>([
    ['the same question asked again since, in the same words', card([asked(), asked({ name: 'A2', at: at(10), filedAt: at(10), askId: 'ak-9', acted: undefined })])],
    ['asked again since in other words under the same id', card([asked(), asked({ name: 'A2', at: at(10), filedAt: at(10), ask: 'Lime it at all?', acted: undefined })])],
    ['the card asks it again and no message keeps that yet', card([asked()], [his()], { state: 'needs', ask: ASK, askId: 'ask-11aa22bb', needsAt: at(10) })],
    ['another task answered for him', card([asked({ acted: { at: at(9), how: 'choice' } })], [his({ text: 'Lime it', delivery: { state: 'delivered', at: at(9), by: 'task:node-b' } })])],
    ['he took it back', card([asked({ acted: undefined })], [his({ delivery: { state: 'dropped', at: at(9), withdrawn: true } })])],
    ['a letter\'s card', card([asked()], [his()], { letter: { id: 'lt-1' } } as Partial<OrgThread>)],
    ['he only read it', card([asked({ acted: { at: at(9), how: 'ack' } })], [])],
  ])('%s: none', (_name, t) => { expect(answeredAsksOn(t)).toEqual([]) })

  it('a question of his counts as any other words: with no choice it picks none, and under his choice it goes with it', () => {
    const [back] = answeredAsksOn(card([asked({ acted: { at: at(9), how: 'reply', ended: true } })], [his({ text: 'How sour is it?' })]))
    expect([back?.chose, back?.pick]).toEqual(['How sour is it?', undefined])
    expect(answeredAsksOn(card([asked()], [his({ text: 'Lime it\nor is ash enough?' })]))[0]).toMatchObject({ pick: 'Lime it', chose: 'Lime it\nor is ash enough?' })
  })

  it('an id given by likeness of words is held, but not for certain', () => {
    for (const t of [
      card([asked({ askIdAlike: true })]),
      card([asked()], [his()], { askId: 'ask-11aa22bb', askIdByWords: 'apart:ask-11aa22bb' }),
      card([asked()], [his({ took: { ask: ASK, askId: 'ask-11aa22bb', askIdByWords: 'apart:ask-11aa22bb' } })]),
    ]) expect(answeredAsksOn(t)[0]).toMatchObject({ decision: 'ask-11aa22bb', certain: false })
  })
})

describe('an answer from before its asking message kept it', () => {
  it('a choice settled with no pick on it: read from his message', () => {
    expect(answeredAsksOn(card([asked({ acted: { at: at(9), how: 'choice' } })]))[0]).toMatchObject({ pick: 'Lime it', options: OPTIONS })
  })

  const took = { ask: ASK, options: OPTIONS.map((label) => ({ label })), askId: 'ask-11aa22bb', needsAt: at(8) }
  it('no asking message at all: the question his message took off the card, answered by one of its choices', () => {
    expect(answeredAsksOn(card([], [his({ took })]))).toEqual([{ ask: ASK, options: OPTIONS, decision: 'ask-11aa22bb', certain: true, pick: 'Lime it', chose: 'Lime it', at: at(9) }])
    expect(answeredAsksOn(card([], [his({ took, text: 'I will look tomorrow' })]))).toEqual([])
  })

  it('the asking message says that question is not settled: none, whatever his message names', () => {
    expect(answeredAsksOn(card([asked({ acted: undefined })], [his({ answers: { ask_id: 'ask-11aa22bb' }, took })]))).toEqual([])
  })
})
