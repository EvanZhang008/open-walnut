/**
 * A card split from the question that waits on it (src/core/org/split-ask-id.ts): found by the records alone, on cards as the
 * store holds them. Made-up garden cards.
 */
import { describe, expect, it } from 'vitest'
import { splitAskId } from '../../../src/core/org/split-ask-id.js'

const ask = (askId: string | undefined, acted?: object) => ({ kind: 'ask', from: 'ask', at: '2026-12-20T09:00:00.000Z', text: 'North or south hedge first?', ask: 'North or south hedge first?', options: ['North', 'South'], ...(askId ? { askId } : {}), ...(acted ? { acted } : {}) })
const card = (askId: string | undefined, replies: object[], more: Record<string, unknown> = {}) => ({
  id: 'th-0e0000000001', title: 'The hedge', state: 'needs', ...(askId ? { askId } : {}),
  messages: [{ id: 'tm-0e0000000001', at: '2026-12-20T08:00:00.000Z', text: 'Which hedge first?', replies }], ...more,
})

describe('a card split from the question that waits on it', () => {
  it('one question waits under another id than the card names: the card takes the message\'s', () => {
    expect(splitAskId(card('ask-card01', [ask('ask-mess01')]))).toEqual({ message: 'ask-mess01' })
  })

  it('kept in the first post too', () => {
    expect(splitAskId({ ...card('ask-card01', []), opener: { text: 'The hedges are due.', at: '2026-12-20T07:00:00.000Z', replies: [ask('ask-mess01')] } })).toEqual({ message: 'ask-mess01' })
  })

  it('the card names the one that waits, or one of those that wait: nothing to do', () => {
    expect(splitAskId(card('ask-same01', [ask('ask-same01')]))).toBeNull()
    expect(splitAskId(card('ask-same01', [ask('ask-other1'), ask('ask-same01')]))).toBeNull()
  })

  it('questions of two ids wait, neither the card\'s: counted, never chosen between', () => {
    expect(splitAskId(card('ask-card01', [ask('ask-mess01'), ask('ask-mess02')]))).toBe('several')
    expect(splitAskId(card('ask-card01', [ask('ask-mess01'), ask('ask-mess01')]))).toEqual({ message: 'ask-mess01' })
  })

  it('an answered or ended question, or one with no id, is none that waits', () => {
    expect(splitAskId(card('ask-card01', [ask('ask-mess01', { at: '2026-12-20T10:00:00.000Z', how: 'choice' })]))).toBeNull()
    expect(splitAskId(card('ask-card01', [ask(undefined)]))).toBeNull()
  })

  it('a card with no id, not in needs, closed, moved or merged away: not this case', () => {
    expect(splitAskId(card(undefined, [ask('ask-mess01')]))).toBeNull()
    for (const more of [{ state: 'working' }, { closed: { at: '2026-12-21T09:00:00.000Z', by: 'human' } }, { movedTo: { task: 'task-other' } }, { mergedInto: 'th-0e0000000002' }]) {
      expect(splitAskId(card('ask-card01', [ask('ask-mess01')], more)), JSON.stringify(more)).toBeNull()
    }
  })

  it('reads a card as any build stored it: a reply that is no object, or replies that are no list, are passed over', () => {
    expect(splitAskId(card('ask-card01', [null as never, 'x' as never, ask('ask-mess01')]))).toEqual({ message: 'ask-mess01' })
    expect(splitAskId({ ...card('ask-card01', []), messages: [{ id: 'tm-0e0000000001', replies: 'none' }] })).toBeNull()
  })
})
