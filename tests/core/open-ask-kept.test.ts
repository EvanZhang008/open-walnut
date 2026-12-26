/** When the question a task's report asks him is over, and what the next report keeps of it (src/core/open-ask-kept.ts). Pure. */
import { describe, expect, it } from 'vitest'
import { ASK_OVER, askDecisionQuestion, stampSaidDecision } from '../../src/core/ask-decision.js'
import { leavesQuestion, withAskOver, withOpenQuestion, type AskFacts } from '../../src/core/open-ask-kept.js'
import { deriveUserStatus, type StatusReport } from '../../src/core/user-status.js'

const T = (min: number) => new Date(Date.parse('2026-12-24T22:20:00Z') + min * 60_000).toISOString()
const asks = (more: Partial<StatusReport> = {}): StatusReport => ({ state: 'needs', ask: 'Peat or bark for the beds?', ask_id: 'ask-garden01', ask_kind: 'single', ask_options: [{ id: 'o1', label: 'Peat' }, { id: 'o2', label: 'Bark' }], ask_more: 'Bark lasts longer.', ask_since: T(0), needs_since: T(0), at: T(0), ...more })
const plain = (more: Partial<StatusReport> = {}): StatusReport => ({ state: 'working', now: 'The beds are dug.', at: T(4), ...more })
const next = (report: StatusReport, prev: StatusReport, facts: AskFacts = {}) => withOpenQuestion(report, prev, facts, 'task:garden', T(4))

describe('a report that asks nothing', () => {
  it.each([['working', plain()], ['done', plain({ state: 'done' })], ['a wait', plain({ state: 'waiting', waiting_kind: 'outside', waiting_on: 'the delivery' })], ['a needs-you with no question', plain({ state: 'needs' })], ['a question of no kind of his', plain({ state: 'waiting', waiting_kind: 'lead', waiting_on: 'Which spade?', kindless_ask: true })]])('%s: the question stays as it was asked, with the new words', (_what, report) => {
    const r = next(report, asks())
    expect([r.kept, r.over]).toEqual([true, undefined])
    expect(r.report).toMatchObject({ state: 'needs', ask: 'Peat or bark for the beds?', ask_options: asks().ask_options, ask_more: 'Bark lasts longer.', now: 'The beds are dug.', at: T(4) })
    for (const k of ['waiting_on', 'waiting_kind', 'kindless_ask']) expect(r.report).not.toHaveProperty(k)
    // The one decision still, by its id; read as Needs you by the rule every reader asks.
    const stamped = stampSaidDecision(r.report, asks())
    expect([stamped.ask_id, stamped.ask_rev]).toEqual(['ask-garden01', undefined])
    expect(deriveUserStatus({ phase: 'IN_PROGRESS', status: 'in_progress', report: stamped } as never, Date.parse(T(5)))).toMatchObject({ state: 'needs', source: 'session', ask: 'Peat or bark for the beds?' })
  })

  it('what it waits on is said as what comes next, when it says nothing else of that', () => {
    const waits = plain({ state: 'waiting', waiting_kind: 'outside', waiting_on: 'the delivery' })
    expect(next(waits, asks()).report.next).toBe('the delivery')
    expect(next({ ...waits, next: 'I plant.' }, asks()).report.next).toBe('I plant.')
  })

  it.each([
    ['he answered on the card', plain(), { onCard: true }, { why: ASK_OVER.card }],
    ['he wrote in the chat', plain(), { inChat: true }, { why: ASK_OVER.chat }],
    ['it was answered for him', plain(), { forHim: 'Garden lead' }, { why: 'Answered for you by Garden lead.' }],
    ['the task says why', plain({ close_why: ' Bark  came. ' }), {}, { why: 'Bark came.', by: 'task:garden' }],
    ['the task says why, and he wrote in the chat', plain({ close_why: 'Bark came.' }), { inChat: true }, { why: 'Bark came.', by: 'task:garden' }],
    ['he set the line himself', plain({ by: 'human' }), {}, { why: ASK_OVER.set }],
  ])('%s: it ends, and the report remembers how', (_what, report, facts, over) => {
    const r = next(report, asks(), facts)
    expect([r.kept, r.over]).toEqual([undefined, { ...over, at: T(4) }])
    expect(r.report).not.toHaveProperty('close_why')
    const stored = withAskOver(stampSaidDecision(r.report, asks()), asks(), r.over)
    expect([stored.ask, stored.last_ask]).toMatchObject([undefined, { id: 'ask-garden01', over }])
    // The report after it asks nothing either: how it ended is still known.
    expect(stampSaidDecision(plain({ at: T(9) }), stored).last_ask?.over).toMatchObject(over)
  })

  it('an empty reason ends nothing', () => { expect(next(plain({ close_why: '  ' }), asks()).kept).toBe(true) })

  it.each([['asked on another place', { decision_owner: { taskId: 'x', askKey: 'k' } }], ['a line he wrote himself', { by: 'human' as const }], ['no question', { ask: undefined }], ['a wait', { state: 'waiting' as const }]])('the report before held %s: nothing of his is kept or ended', (_what, more) => {
    const r = next(plain(), asks(more as Partial<StatusReport>), { inChat: true })
    expect(r).toEqual({ report: plain() })
  })
})

it('a report with a question of its own replaces the one before', () => {
  const now = plain({ state: 'needs', ask: 'Which fence is painted?' })
  expect(leavesQuestion(now, asks())).toBe(false)
  expect(next(now, asks())).toEqual({ report: now })
})

it('the turn-end question names the way to end it only while one stands', () => {
  expect(askDecisionQuestion(asks())).toMatch(/FOR_USER_ASK_CLOSE_WHY/)
  expect(askDecisionQuestion(plain())).toBe('')
})
