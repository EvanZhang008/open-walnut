/**
 * Which needs card takes a task's own question off its report (src/core/org/thread-report-ask.ts
 * keepAskOnThread, needsThreadOf, putUpByTask; review 2026-12-15). Once a card takes it the report
 * asks nothing, so a card that only looks like the question would hide a decision of his: near misses
 * by words never match, and only a card the task's own session put up takes it.
 *
 * Pure; invented garden data.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { needsThreadOf, putUpByTask } from '../../../src/core/org/thread-report-ask.js'
import { setReplyTag } from '../../../src/core/org/reply-card-switch.js'
import type { OrgThread } from '../../../src/core/org/threads-model.js'

const AT = '2026-12-15T10:00:00.000Z'
const BEDS = ['South bed', 'East bed']
const ASK = { id: 'ask-beans101', ask: 'Which bed do the broad beans go in: the south bed or the east bed?', options: BEDS }

const card = (id: string, ask: string, options: string[], extra: Partial<OrgThread> = {}): OrgThread => ({
  id, title: 'Bed', titled: true, state: 'needs', ask, options: options.map((label, i) => ({ id: `o${i}`, label })),
  createdAt: AT, updatedAt: AT, by: 'task:t1', reply_by: 'task:t1', messages: [], ...extra,
} as OrgThread)

afterEach(() => setReplyTag(false))

describe('a needs card carries the task\'s question only when it asks the same decision', () => {
  it('the same question with the same choices is found', () => {
    setReplyTag(true)
    expect(needsThreadOf([card('th-same0001', ASK.ask, BEDS)], ASK)?.id).toBe('th-same0001')
  })

  const misses: Array<[string, string, string[]]> = [
    ['another crop, the same beds', 'Which bed do the peas go in: the south bed or the east bed?', BEDS],
    ['the same crop, other beds', 'Which bed do the broad beans go in: the north bed or the west bed?', ['North bed', 'West bed']],
    ['reworded, other choices', 'Where should the broad beans be planted?', ['North bed', 'West bed']],
    ['most words shared, another question', 'Should the broad beans in the south bed be staked or left to sprawl?', ['Staked', 'Left to sprawl']],
    ['the same words, turned around', 'Which bed do the broad beans not go in: the south bed or the east bed?', BEDS],
  ]
  for (const [what, ask, options] of misses) {
    it(`a near miss is never found: ${what}`, () => {
      setReplyTag(true)
      expect(needsThreadOf([card('th-miss0001', ask, options)], ASK)).toBeNull()
    })
  }

  it('a card of another decision id with other words is never found', () => {
    setReplyTag(true)
    expect(needsThreadOf([card('th-other001', 'Should the compost bin have a lid?', ['Lid', 'No lid'], { askId: 'ask-compost1' })], ASK)).toBeNull()
  })

  it('only a card the task\'s own session put up takes the question', () => {
    const own = card('th-own00001', ASK.ask, BEDS)
    expect(putUpByTask(own, 't1')).toBe(true)
    // Another session's summary (the lead's), or a card he or Walnut wrote last.
    expect(putUpByTask({ ...own, reply_by: 'task:lead' }, 't1')).toBe(false)
    expect(putUpByTask({ ...own, reply_by: undefined, by: 'human' }, 't1')).toBe(false)
    expect(putUpByTask({ ...own, reply_by: undefined, by: 'walnut' }, 't1')).toBe(false)
    expect(putUpByTask({ ...own, reply_by: undefined, by: 'task:t1' }, 't1')).toBe(true)
  })
})
