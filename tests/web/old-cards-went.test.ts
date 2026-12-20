/**
 * A move note line says what happened only where "Moved to" would not (web/src/components/org/thread-went.ts
 * moveLineSaid). Invented garden data.
 */
import { describe, expect, it } from 'vitest'
import { moveLineSaid } from '../../web/src/components/org/thread-went'

describe('a move note line says what happened only where "Moved to" would not (CI 49165056071, :323)', () => {
  it('a close and a plain move say nothing of their own: the line reads "Moved to <group>"', () => {
    expect(moveLineSaid({ word: 'Closed' })).toBeNull()
    expect(moveLineSaid({ word: 'Moved to', name: 'Done' })).toBeNull()
    expect(moveLineSaid(null)).toBeNull()
  })
  it('a Snooze and a merge say what happened', () => {
    expect(moveLineSaid({ word: 'Snoozed until 4 PM' })).toEqual({ word: 'Snoozed until 4 PM' })
    expect(moveLineSaid({ word: 'Merged into', name: 'The medlar graft' })).toEqual({ word: 'Merged into', name: 'The medlar graft' })
  })
})
