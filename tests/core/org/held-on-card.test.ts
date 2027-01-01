/** What a write on a task's card does to the question its refused close keeps there (src/core/org/held-on-card.ts). */
import { describe, expect, it } from 'vitest'
import { heldOnCards } from '../../../src/core/org/held-on-card.js'
import type { OrgThread } from '../../../src/core/org/threads-model.js'

const AT = '2026-12-30T08:00:00.000Z', LATER = '2026-12-30T08:05:00.000Z'
const HELD = { id: 'ask-aaaaaa', at: AT, ask: 'Which bed for the violas?' }
const card = (extra: object = {}): OrgThread => ({ id: 'th-1', title: 'Violas', state: 'pending', createdAt: AT, updatedAt: AT, messages: [], reportAsk: HELD, ...extra }) as never
const his = (extra: object = {}) => ({ id: 'tm-aaaaaa', at: LATER, from: 'human', text: 'The north one', delivery: { state: 'queued', by: 'human' }, ...extra })
const closed = (extra: object) => card({ closed: { how: 'dropped', at: LATER, ...extra } })
const other = (extra: object = {}): OrgThread => card({ id: 'th-2', reportAsk: undefined, ...extra })

describe('a write on the card that holds the question', () => {
  it.each<[string, OrgThread, object | undefined]>([
    ['his words there end it', card({ messages: [his()] }), { by: 'human', at: LATER }],
    ['words an agent sent there do not', card({ messages: [his({ delivery: { state: 'queued', by: 'agent' } })] }), undefined],
    ['his words about one box of the card do not', card({ messages: [his({ re: 'opener' })] }), undefined],
    ['his answer in the box of the question, left open there, ends it', card({ messages: [his({ re: 'opener', inBox: true })], opener: { at: AT, replies: [{ name: 'A1', at: AT, filedAt: AT, kind: 'ask', from: 'ask', text: 'Dug.', ask: HELD.ask, askId: HELD.id, undecided: true, keptOpen: AT, acted: { at: LATER, how: 'reply', ended: true } }] } }), { by: 'human', at: LATER }],
    ['words of his that never went do not', card({ messages: [his({ delivery: { state: 'dropped', by: 'human' } })] }), undefined],
    ['his close ends it', closed({ by: 'human' }), { by: 'human', note: 'You closed its card.' }],
    ['a close of its session with a reason ends it, in that reason', closed({ by: 'agent', why: 'The bed is dug.' }), { by: 'agent', note: 'The bed is dug.' }],
    ['a close with no reason and no word of his does not', closed({ by: 'agent' }), undefined],
    ['a close of Walnut\'s own does not', closed({ by: 'agent', why: 'The task asks you something else now.', told: true }), undefined],
    ['a card that went into another does not', card({ mergedInto: { id: 'th-2' }, closed: { how: 'dropped', at: LATER, by: 'agent', why: 'Merged.' } }), undefined],
  ])('%s', (_name, made, end) => {
    const over = heldOnCards([card()], [made])?.over ?? []
    if (end) expect(over).toEqual([expect.objectContaining({ id: HELD.id, ...end })])
    else expect(over).toEqual([])
  })
  it('words that came with a merge, from a card that stood before, end nothing', () => {
    expect(heldOnCards([card(), other({ messages: [his()] })], [card({ messages: [his()] }), other()])).toBeNull()
  })
  it('a card nothing was written on is not read', () => {
    const t = card({ messages: [his()] })
    expect(heldOnCards([t], [t])).toBeNull()
  })
})

describe('his words on a card that asks a decision of its own', () => {
  const asks = (extra: object = {}): OrgThread => card({ reportAsk: undefined, state: 'needs', ask: 'Which bed?', askId: 'ask-bbbbbb', needsAt: AT, ...extra })
  it('end that decision, by the id the card holds for certain', () => {
    expect(heldOnCards([asks()], [asks({ state: 'working', messages: [his()] })])?.over).toEqual([{ id: 'ask-bbbbbb', at: LATER, by: 'human', note: 'You answered this on "Violas": The north one.', said: { id: 'tm-aaaaaa', text: 'The north one' } }])
    expect(heldOnCards([asks({ askIdByWords: 'ask-bbbbbb' })], [asks({ askIdByWords: 'ask-bbbbbb', state: 'working', messages: [his()] })])).toBeNull()
  })
  it('said of another question of the card, or on one that asks nothing, they end none', () => {
    expect(heldOnCards([asks()], [asks({ messages: [his({ onQuestion: { askId: 'ask-cccccc', named: true } })] })])).toBeNull()
    expect(heldOnCards([asks({ state: 'working' })], [asks({ state: 'working', messages: [his()] })])).toBeNull()
  })
})

describe('what he takes back', () => {
  it('his words before they were read, though the place is off the card since', () => {
    const was = card({ reportAsk: undefined, messages: [his()] })
    expect(heldOnCards([was], [card({ reportAsk: undefined, messages: [his({ delivery: { state: 'dropped', by: 'human', withdrawn: true } })] })])).toEqual({ over: [], back: [LATER] })
  })
  it('his close, when he opens the card again', () => {
    const opened = new Date(Date.parse(LATER) + 1).toISOString()
    expect(heldOnCards([closed({ by: 'human' })], [card({ by: 'human', reopenedByHim: opened })])?.back).toEqual([LATER])
    // A line on the closed card opens it too, by the user's hand, and takes nothing back.
    expect(heldOnCards([closed({ by: 'human' })], [card({ by: 'human' })])).toBeNull()
    expect(heldOnCards([closed({ by: 'human' })], [card({ by: 'agent' })])).toBeNull()
  })
})
