/**
 * A letter its sender took back is stored as an answer with no `by` (human-inbox/store.ts,
 * WITHDRAWN_ACTION_ID). It is no answer of the user's: a task that pointed at the letter must never
 * be told "he answered" for it (2026-12-24, a review of the letter pointer: a task had answered in
 * words in his place, the pointing task was told, then the sender withdrew the letter).
 */
import { describe, expect, it } from 'vitest'
import type { LetterRecord } from '../../../src/core/human-inbox/types.js'
import { hisAnswerAt, letterEnd, withdrawn } from '../../../src/core/sessions/letter-pointer.js'

const letter = (over: Partial<LetterRecord>): LetterRecord => ({
  id: 'lt-made-up-0001', subject: 'Mulch for the north bed', type: 'action_required', thread: [], ...over,
} as unknown as LetterRecord)

describe('a letter its sender took back', () => {
  const back = letter({
    answered: { actionId: 'withdrawn', label: 'Withdrawn', at: 2_000, freeText: 'The bed is planted already.' },
    thread: [
      { from: 'human', text: 'Go with half shade.', at: 1_000, by: { taskId: 'task-made-up', title: 'Shade plan' } },
      { from: 'agent', text: 'Withdrawn: The bed is planted already.', at: 2_000 },
    ],
  } as unknown as Partial<LetterRecord>)

  it('is not his answer', () => {
    expect(withdrawn(back)).toBe(true)
    expect(hisAnswerAt(back)).toBeUndefined()
  })

  it('ended as closed, never as answered', () => {
    expect(letterEnd(back, { taskId: back.id, letter: back.id, askKey: 'k' } as never)).toEqual({ how: 'closed' })
  })

  it('an option he picked himself is his answer', () => {
    const picked = letter({ answered: { actionId: 'bark', label: 'Bark', at: 3_000 } } as unknown as Partial<LetterRecord>)
    expect(withdrawn(picked)).toBe(false)
    expect(hisAnswerAt(picked)).toBe(3_000)
  })
})
