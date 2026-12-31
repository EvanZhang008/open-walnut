/** What an answer's sender is told when the session it goes to runs here and nothing was written into it (away-resume.ts notTakenWords). */
import { expect, it } from 'vitest'
import { notTakenWords } from '../../src/replica/away-resume.js'

const refused = (code?: string) => ({ kind: 'refused', code: 'needs_leader', message: 'no', detail: { why: 'not_started', ...(code ? { code } : {}) } }) as unknown as Parameters<typeof notTakenWords>[1]

it('a session in a turn is said to be in a turn, never stopped by the user', () => {
  expect(notTakenWords('the asking session (aaaaaaaa)', refused('turn_active'))).toBe('A turn is running in the asking session (aaaaaaaa), and it takes no message before that ends')
  for (const r of [refused('budget_paused'), refused()]) expect(notTakenWords('it', r)).toBe('Nothing was written into it now')
  expect(notTakenWords('it', 'user_stopped')).toBe('The user stopped it')
})
