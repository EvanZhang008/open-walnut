/**
 * A send that names a question by its id and the place of another is for the question of the id (pressed-question.ts idOverPlace).
 * What each door does with it: tests/e2e/press-after-merge.test.ts.
 */
import { describe, expect, it } from 'vitest'
import { NO_REPLY } from '../../../src/core/org/box-ref.js'
import { idOverPlace, type PlaceRef } from '../../../src/core/org/pressed-question.js'
import type { OrgThread } from '../../../src/core/org/thread-types.js'

const AT = '2027-01-01T08:00:00.000Z'
const ask = (name: string, askId: string, words: string, more: object = {}) => ({ name, id: `tr-${name}`, text: words, kind: 'ask', from: 'ask', ask: words, askId, options: ['Oak', 'Pine'], at: AT, filedAt: AT, ...more })
const WHICH = 'Which tree goes by the gate?', POND = 'Which tree goes by the pond?'
const t = {
  id: 'th-aaaaaaaaaaaa', title: 'Trees', state: 'needs', ask: POND, askId: 'ask-pond01', options: [{ label: 'Oak' }, { label: 'Pine' }], messages: [
    { id: 'tm-aaaaaaaaaaaa', at: AT, text: 'Which trees?', via: 'chat', replies: [
      { name: 'A1', id: 'tr-A1', text: 'Two places are free.', at: AT, filedAt: AT },
      ask('A2', 'ask-gate01', WHICH),
      // Put under the card's own id since, in the same words: one question with it.
      ask('A3', 'ask-pond00', POND, { acted: { at: AT, how: 'legacy' } }),
    ] },
  ],
} as unknown as OrgThread
const at = (more: Partial<PlaceRef>): PlaceRef => ({ re: 'tm-aaaaaaaaaaaa', ...more })

describe('the id of a question beside a place', () => {
  it.each<[string, string, PlaceRef | undefined, 'other' | 'unknown' | undefined]>([
    ['the place of another question', 'ask-pond01', at({ reReplies: ['A2'] }), 'other'],
    ['another question, named by the reply he pressed Reply on', 'ask-pond01', at({ reReply: { id: 'tr-A2' } }), 'other'],
    ['the place of the same question', 'ask-gate01', at({ reReplies: ['A2'] }), undefined],
    ['several places, one of them its own', 'ask-gate01', at({ reReplies: ['A3', 'A2'] }), undefined],
    ['an earlier asking of the same question', 'ask-pond01', at({ reReplies: ['A3'] }), undefined],
    ['the question by the id of its earlier asking, in the place of another', 'ask-pond00', at({ reReplies: ['A2'] }), 'other'],
    ['an id the card does not know', 'ask-zzzzzz', at({ reReplies: ['A2'] }), 'unknown'],
    ['a place that names an answer, no question', 'ask-pond01', at({ reReplies: ['A1'] }), undefined],
    ['a place alone', 'ask-pond01', at({ reReplies: [NO_REPLY] }), undefined],
    ['no place', 'ask-pond01', undefined, undefined],
  ])('%s', (_what, id, place, over) => {
    expect(idOverPlace(t, { ask: id }, place)).toBe(over)
  })

  it('a place with no id beside it counts', () => {
    expect(idOverPlace(t, undefined, at({ reReplies: ['A2'] }))).toBeUndefined()
  })
})
