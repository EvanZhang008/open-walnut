/**
 * A decision line alike the task's own open ask (src/core/org/ask-alike.ts; the owner, 2026-12-15):
 * the Stop check asks the session once which it is, never for other choices, the same words exactly,
 * decision="new", an id named, or a line asking its card's own decision again (review round 2, N1: a
 * card holding an id of its own but asking other words is asked like any other); only its answer naming the task's id
 * (decision="ask-...") makes the card's id the task's for certain (thread-report-ask.ts cardDecision),
 * never decision="same" alone (thread-return.ts's own meaning). Invented garden data.
 */
import { describe, it, expect } from 'vitest'
import { alikeOpenAsk, declaresTaskDecision, lineAlike, sameDecisionExactly } from '../../../src/core/org/ask-alike.js'
import { cardDecision, openTaskAsk } from '../../../src/core/org/card-decision.js'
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
/** A card's own words on another decision: the fence. */
const FENCE: Partial<OrgThread> = { title: 'Fence', ask: 'Which colour for the fence?', options: [{ id: 'c1', label: 'Green' }, { id: 'c2', label: 'Grey' }] as OrgThread['options'] }

describe('a decision line alike the task\'s own open ask', () => {
  it('is alike by the one task\'s words rule, and is named with its place on another card', () => {
    const open = openTaskAsk(report())!
    expect(open).toMatchObject({ id: 'ask-a991e001', ask: 'Which day should the apple trees be pruned?' })
    expect(lineAlike(open, HEDGE)).toBe(true)
    const place = thread('th-aaaaaa02', { title: 'Orchard', state: 'working', ask: undefined, options: undefined, reportAsk: { id: open.id, ask: open.ask, at: AT } as OrgThread['reportAsk'] })
    // The line puts its card up (not yet in needs, so it asks nothing of its own again).
    const up = thread(HEDGE.thread, { state: 'working' })
    expect(alikeOpenAsk([up, place], HEDGE, open)).toEqual({ id: 'ask-a991e001', ask: 'Which day should the apple trees be pruned?', on: 'th-aaaaaa02' })
    // Its place on the line's own card is no other card.
    expect(alikeOpenAsk([{ ...up, reportAsk: place.reportAsk }], HEDGE, open)).toEqual({ id: 'ask-a991e001', ask: 'Which day should the apple trees be pruned?' })
  })

  it('never for other choices, no open ask, the same words exactly, a line saying decision="new" or naming an id, or a line asking its card\'s own decision again', () => {
    const open = openTaskAsk(report())!
    expect(alikeOpenAsk([thread(HEDGE.thread)], { ...HEDGE, options: ['Saturday', 'Sunday'] }, open)).toBeNull()
    expect(alikeOpenAsk([thread(HEDGE.thread)], HEDGE, openTaskAsk(report({ state: 'working', ask: undefined, ask_id: undefined })))).toBeNull()
    // Word for word once case and spaces are set aside: the same decision, nothing to ask (H2a).
    expect(alikeOpenAsk([thread(HEDGE.thread)], { ...HEDGE, ask: '  which day should the APPLE trees  be pruned? ', options: ['monday', 'Tuesday'] }, open)).toBeNull()
    // A new decision is its own card (thread-return.ts): never asked to be the task's (M1).
    expect(alikeOpenAsk([thread(HEDGE.thread)], { ...HEDGE, decision: 'new' }, open)).toBeNull()
    expect(alikeOpenAsk([thread(HEDGE.thread)], { ...HEDGE, decision: 'same', decisionId: open.id }, open)).toBeNull()
    expect(alikeOpenAsk([thread(HEDGE.thread, { askId: open.id })], HEDGE, open)).toBeNull()
    // Its card's own decision asked again keeps the card's id (cardDecision `again`): nothing to ask,
    // whether that id is certain or was given by words.
    expect(alikeOpenAsk([thread(HEDGE.thread, { askId: 'ask-4ed9e001' })], HEDGE, open)).toBeNull()
    expect(alikeOpenAsk([thread(HEDGE.thread, { askId: open.id, askIdByWords: `apart:${open.id}` })], HEDGE, open)).toBeNull()
    // A line going up on a card not yet in needs asks nothing again of it: asked.
    expect(alikeOpenAsk([thread(HEDGE.thread, { state: 'working' })], HEDGE, open)).not.toBeNull()
    // decision="same" alone joins nothing (thread-return.ts, H1): a card asking other words is still asked.
    expect(alikeOpenAsk([thread(HEDGE.thread, { ...FENCE, state: 'working' })], { ...HEDGE, decision: 'same' }, open)).not.toBeNull()
    // An id given by likeness of words joins nothing: a card holding one and asking other words is asked.
    expect(alikeOpenAsk([thread(HEDGE.thread, { ...FENCE, askId: open.id, askIdByWords: `apart:${open.id}` })], HEDGE, open)).not.toBeNull()
  })

  it('a card holding an id of its own for certain but asking other words now is asked like any other (review round 2, P4)', () => {
    const open = openTaskAsk(report())!
    const r = report()
    // Answered earlier on the fence, under its own card id for certain; now its line asks the hedge.
    const answered = thread(HEDGE.thread, { ...FENCE, state: 'answered', askId: 'ak-fe0ce001' })
    expect(alikeOpenAsk([answered], HEDGE, open)).toEqual({ id: 'ask-a991e001', ask: 'Which day should the apple trees be pruned?' })
    // Unasked, the line would take the apple trees' id by words only: two show, which is why it is asked.
    expect(cardDecision(answered, HEDGE, r)).toEqual({ id: 'ask-a991e001', how: 'words' })
    // The same card still in needs on the fence: asked the same.
    const waiting = thread(HEDGE.thread, { ...FENCE, askId: 'ak-fe0ce001' })
    expect(alikeOpenAsk([waiting], HEDGE, open)).toEqual({ id: 'ask-a991e001', ask: 'Which day should the apple trees be pruned?' })
    // ...and one holding the task's id for certain but reworded away from its own words: asked, so the
    // answer naming the id keeps it certain (unasked, cardDecision would give it by words).
    const task = thread(HEDGE.thread, { ...FENCE, askId: open.id })
    expect(alikeOpenAsk([task], HEDGE, open)).not.toBeNull()
    expect(cardDecision(task, { ...HEDGE, decisionId: open.id }, r)).toEqual({ id: 'ask-a991e001', how: 'certain' })
  })

  it('a needs card with no decision id of its own asking its own words again is asked: cardDecision would give it the task\'s id by words (review round 3, P2)', () => {
    const open = openTaskAsk(report())!
    // No id: stampAskIds runs only with the pop-up switch on (threads-store.ts).
    const bare = thread(HEDGE.thread)
    expect(bare.askId).toBeUndefined()
    expect(alikeOpenAsk([bare], HEDGE, open)).toEqual({ id: 'ask-a991e001', ask: 'Which day should the apple trees be pruned?' })
    expect(cardDecision(bare, HEDGE, report())).toEqual({ id: 'ask-a991e001', how: 'words' })
    // An id of the report's kind is a decision id too: the card asking its own words again keeps it, unasked.
    expect(alikeOpenAsk([thread(HEDGE.thread, { askId: 'ask-4ed9e001' })], HEDGE, open)).toBeNull()
  })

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
})
