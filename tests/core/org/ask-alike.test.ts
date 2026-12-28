/**
 * How a card line's decision is compared with the task's own ask (src/core/org/ask-alike.ts): only an
 * id the line names (decision="ask-...") or the same words exactly, on the one card that has it, make it the
 * task's for certain (card-decision.ts cardDecision, hadByAnother), never decision="same" alone (thread-return.ts's own meaning), and
 * never likeness. Invented garden data.
 */
import { describe, it, expect } from 'vitest'
import { declaresTaskDecision, sameDecisionExactly } from '../../../src/core/org/ask-alike.js'
import { cardDecision, hadByAnother } from '../../../src/core/org/card-decision.js'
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
    const alike = cardDecision(thread(HEDGE.thread), HEDGE, r, [])
    expect(alike).toEqual({ id: expect.stringMatching(/^ask-/), how: 'certain' })
    expect(alike.id, 'a line in words alike is a decision of its own').not.toBe('ask-a991e001')
    expect(cardDecision(thread(HEDGE.thread), { ...HEDGE, decision: 'same', decisionId: 'ASK-A991E001' }, r, [])).toEqual({ id: 'ask-a991e001', how: 'certain' })
    // A card an older build gave the ask's id by its words, back in needs with decision="same": it keeps that id as it was given.
    const byWords = thread(HEDGE.thread, { askId: 'ask-a991e001', askIdByWords: 'apart:ask-a991e001' })
    expect(cardDecision(byWords, { ...HEDGE, decision: 'same' }, r, [])).toEqual({ id: 'ask-a991e001', how: 'words' })
    expect(cardDecision(byWords, { ...HEDGE, decision: 'same', decisionId: 'ask-a991e001' }, r, [])).toEqual({ id: 'ask-a991e001', how: 'certain' })
    // ...and against a settled ask (last_ask) "same" gives nothing for certain either.
    const settled = report({ state: 'working', ask: undefined, ask_id: undefined, ask_options: undefined, last_ask: { id: 'ask-a991e001', ask: 'Which day should the apple trees be pruned?', at: AT, options: ['Monday', 'Tuesday'] } } as Partial<StatusReport>)
    expect(cardDecision(byWords, { ...HEDGE, decision: 'same' }, settled, [], Date.parse(AT) + 60_000).how).toBe('words')
    // Another id named is no declaration of the task's.
    expect(declaresTaskDecision({ ...HEDGE, decisionId: 'ask-0ther001' }, { id: 'ask-a991e001' })).toBe(false)
    expect(declaresTaskDecision({ ...HEDGE, decision: 'same' }, { id: 'ask-a991e001' })).toBe(false)
    // A card that asks its own decision for certain keeps it: likeness never takes it away.
    const own = thread(HEDGE.thread, { askId: 'ask-4ed9e001' })
    expect(cardDecision(own, { ...HEDGE, decision: 'same' }, r, [])).toEqual({ id: 'ask-4ed9e001', how: 'certain' })
  })

  it('the same words exactly are the same decision, for certain (H2a)', () => {
    expect(sameDecisionExactly({ ask: 'Which day should the apple trees be pruned?', options: ['Monday', 'Tuesday'] }, { ask: 'which day should the apple trees  be PRUNED?', options: ['monday', 'tuesday'] })).toBe(true)
    expect(sameDecisionExactly({ ask: 'Which day should the apple trees be pruned?', options: ['Monday', 'Tuesday'] }, { ask: 'Which day should the apple trees be pruned?', options: ['Tuesday', 'Monday', 'Friday'] })).toBe(false)
    expect(sameDecisionExactly({ ask: 'Which day should the apple trees be pruned?' }, { ask: 'Which day should the hedge be trimmed?' })).toBe(false)
    expect(cardDecision(thread(HEDGE.thread), { ...HEDGE, ask: 'Which day should the apple trees be pruned?' }, report(), [])).toEqual({ id: 'ask-a991e001', how: 'certain' })
  })

  // One row per way another card of the task has the report's decision, or had it once.
  const R = 'ask-a991e001', asked = { name: 'A1', at: AT, filedAt: AT, kind: 'ask', text: 'Prune them?', from: 'ask', ask: 'Which day should the apple trees be pruned?', askId: R }
  const his = { id: 'tm-1', at: AT, text: 'Monday', via: 'chat' }
  it.each<[string, Partial<OrgThread>]>([
    ['waits on him under it', { askId: R }],
    ['was asked under it in another case', { askId: R.toUpperCase() }],
    ['is closed', { askId: R, state: 'answered', closed: { at: AT, by: 'human' } as never }],
    ['moved to another task', { askId: R, movedTo: { task: 'task-shed', title: 'Shed', at: AT, by: 'human' } as never }],
    ['asked it in a message, and asks another now', { askId: 'ask-4ed9e001', messages: [{ ...his, replies: [asked] }] as never }],
    ['asked it in its first post', { state: 'working', opener: { text: 'Prune them?', at: AT, replies: [asked] } as never }],
    ['holds his answer to it', { state: 'working', messages: [{ ...his, answers: { ask_id: R } }] as never }],
    ['holds his changed pick on it', { state: 'working', messages: [{ ...his, repick: { was: 'Tuesday', options: ['Monday', 'Tuesday'], askId: R } }] as never }],
    ['holds words of his that took it off the card', { state: 'working', messages: [{ ...his, took: { ask: asked.ask, askId: R } }] as never }],
  ])('equal words give the report\'s id to one card only: another that %s keeps it', (_how, over) => {
    const same = { ...HEDGE, ask: 'Which day should the apple trees be pruned?' }, other = thread('th-aaaaaa04', over)
    expect(hadByAnother([other], R, HEDGE.thread)).toBe(true)
    const given = cardDecision(thread(HEDGE.thread), same, report(), [other])
    expect(given).toEqual({ id: expect.stringMatching(/^ask-/), how: 'certain' })
    expect(given.id).not.toBe(R)
    // The agent naming that id is its own word: it is that decision.
    expect(cardDecision(thread(HEDGE.thread), { ...same, decisionId: R }, report(), [other])).toEqual({ id: R, how: 'certain' })
    // The card itself is no other card, and one that only shows the report's question in its place had none of its own.
    expect(hadByAnother([other], R, other.id)).toBe(false)
  })
  it('a card that shows the report\'s question in its place, or holds its id by likeness of words alone, never had it', () => {
    const place = thread('th-aaaaaa04', { state: 'working', ask: undefined, options: undefined, reportAsk: { id: R, at: AT, ask: asked.ask } as never })
    const marked = thread('th-aaaaaa05', { askId: R, askIdByWords: `apart:${R}` })
    const opened = thread('th-aaaaaa06', { state: 'working', ask: undefined, options: undefined, askThread: { id: R, at: AT } as never, opener: { text: 'Prune them?', at: AT, replies: [asked] } as never })
    expect(hadByAnother([place, marked, opened], R)).toBe(false)
    // Answered there, that decision is that card's.
    expect(hadByAnother([{ ...opened, messages: [{ ...his, answers: { ask_id: R } }] as never }], R)).toBe(true)
    expect(cardDecision(thread(HEDGE.thread), { ...HEDGE, ask: asked.ask }, report(), [place, marked])).toEqual({ id: R, how: 'certain' })
  })

  it('the choices in another order are the same decision; one more, one fewer, or one twice is another (2026-12-27)', () => {
    const ask = 'Which day should the apple trees be pruned?', of = (...options: string[]) => ({ ask, options })
    expect(sameDecisionExactly(of('Monday', 'Tuesday', 'Friday'), of('friday', 'Monday', ' Tuesday'))).toBe(true)
    expect(sameDecisionExactly(of('Monday', 'Tuesday'), of('Tuesday', 'Monday', 'Friday'))).toBe(false)
    expect(sameDecisionExactly(of('Monday', 'Tuesday', 'Friday'), of('Tuesday', 'Monday'))).toBe(false)
    expect(sameDecisionExactly(of('Monday', 'Tuesday', 'Tuesday'), of('Tuesday', 'Monday', 'Monday'))).toBe(false)
  })
})
