/**
 * How a card line's decision is compared with the task's own ask (src/core/org/ask-alike.ts): only an
 * id the line names (decision="ask-...") or the same words exactly make it the task's for certain
 * (card-decision.ts cardDecision), never decision="same" alone (thread-return.ts's own meaning), and
 * never likeness. Invented garden data.
 */
import { describe, it, expect } from 'vitest'
import { declaresTaskDecision, sameDecisionExactly } from '../../../src/core/org/ask-alike.js'
import { cardDecision } from '../../../src/core/org/card-decision.js'
import type { OrgThread } from '../../../src/core/org/threads-model.js'
import type { StatusReport } from '../../../src/core/user-status.js'

const AT = '2026-12-15T09:00:00.000Z'
const DAYS = [{ id: 'o1', label: 'Monday' }, { id: 'o2', label: 'Tuesday' }]
const report = (over: Partial<StatusReport> = {}): StatusReport => ({
  state: 'needs', at: AT, ask: 'Which day should the apple trees be pruned?', ask_id: 'ask-a991e001', ask_options: DAYS, ...over,
} as StatusReport)
const thread = (id: string, over: Partial<OrgThread> = {}): OrgThread => ({
  id, title: 'Hedge', titled: true, state: 'needs', ask: 'Which day should the hedge be trimmed?', options: DAYS, messages: [], createdAt: AT, updatedAt: AT, ...over,
} as OrgThread)
const HEDGE = { thread: 'th-aaaaaa03', ask: 'Which day should the hedge be trimmed?', options: ['Monday', 'Tuesday'] }

describe('a decision line and the task\'s own open ask', () => {

  it('only the task\'s id named on the line makes it the task\'s for certain; decision="same" or likeness never do', () => {
    const r = report()
    expect(cardDecision(thread(HEDGE.thread), HEDGE, r)).toEqual({ id: 'ask-a991e001', how: 'words' })
    expect(cardDecision(thread(HEDGE.thread), { ...HEDGE, decision: 'same', decisionId: 'ASK-A991E001' }, r)).toEqual({ id: 'ask-a991e001', how: 'certain' })
    // H1 (review 2026-12-15): the hedge card holds the ask's id by words and returns to needs with the required decision="same": still by words.
    const byWords = thread(HEDGE.thread, { askId: 'ask-a991e001', askIdByWords: 'apart:ask-a991e001' })
    expect(cardDecision(byWords, { ...HEDGE, decision: 'same' }, r)).toEqual({ id: 'ask-a991e001', how: 'words' })
    expect(cardDecision(byWords, { ...HEDGE, decision: 'same', decisionId: 'ask-a991e001' }, r)).toEqual({ id: 'ask-a991e001', how: 'certain' })
    // ...and against a settled ask (last_ask) "same" gives nothing for certain either.
    const settled = report({ state: 'working', ask: undefined, ask_id: undefined, ask_options: undefined, last_ask: { id: 'ask-a991e001', ask: 'Which day should the apple trees be pruned?', at: AT, options: ['Monday', 'Tuesday'] } } as Partial<StatusReport>)
    expect(cardDecision(byWords, { ...HEDGE, decision: 'same' }, settled, Date.parse(AT) + 60_000).how).toBe('words')
    // Another id named is no declaration of the task's.
    expect(declaresTaskDecision({ ...HEDGE, decisionId: 'ask-0ther001' }, { id: 'ask-a991e001' })).toBe(false)
    expect(declaresTaskDecision({ ...HEDGE, decision: 'same' }, { id: 'ask-a991e001' })).toBe(false)
    // A card that asks its own decision for certain keeps it: likeness never takes it away.
    const own = thread(HEDGE.thread, { askId: 'ask-4ed9e001' })
    expect(cardDecision(own, { ...HEDGE, decision: 'same' }, r)).toEqual({ id: 'ask-4ed9e001', how: 'certain' })
  })

  it('the same words exactly are the same decision, for certain (H2a)', () => {
    expect(sameDecisionExactly({ ask: 'Which day should the apple trees be pruned?', options: ['Monday', 'Tuesday'] }, { ask: 'which day should the apple trees  be PRUNED?', options: ['monday', 'tuesday'] })).toBe(true)
    expect(sameDecisionExactly({ ask: 'Which day should the apple trees be pruned?', options: ['Monday', 'Tuesday'] }, { ask: 'Which day should the apple trees be pruned?', options: ['Tuesday', 'Monday', 'Friday'] })).toBe(false)
    expect(sameDecisionExactly({ ask: 'Which day should the apple trees be pruned?' }, { ask: 'Which day should the hedge be trimmed?' })).toBe(false)
    expect(cardDecision(thread(HEDGE.thread), { ...HEDGE, ask: 'Which day should the apple trees be pruned?' }, report())).toEqual({ id: 'ask-a991e001', how: 'certain' })
  })

  it('the choices in another order are the same decision; one more, one fewer, or one twice is another (2026-12-27)', () => {
    const ask = 'Which day should the apple trees be pruned?', of = (...options: string[]) => ({ ask, options })
    expect(sameDecisionExactly(of('Monday', 'Tuesday', 'Friday'), of('friday', 'Monday', ' Tuesday'))).toBe(true)
    expect(sameDecisionExactly(of('Monday', 'Tuesday'), of('Tuesday', 'Monday', 'Friday'))).toBe(false)
    expect(sameDecisionExactly(of('Monday', 'Tuesday', 'Friday'), of('Tuesday', 'Monday'))).toBe(false)
    expect(sameDecisionExactly(of('Monday', 'Tuesday', 'Tuesday'), of('Tuesday', 'Monday', 'Monday'))).toBe(false)
  })
})
