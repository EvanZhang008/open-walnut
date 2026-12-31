/** When the question a task's report asks him is over, and what the next report keeps of it (src/core/open-ask-kept.ts). Pure. */
import { describe, expect, it } from 'vitest'
import { ASK_OVER, askDecisionQuestion, memoryOf, stampAskDecision, stampSaidDecision } from '../../src/core/ask-decision.js'
import { reportAfterReopen } from '../../src/core/org/ask-taken-report.js'
import { askStamped, leavesQuestion, withOpenQuestion, type AskFacts } from '../../src/core/open-ask-kept.js'
import { takenOff } from '../../src/core/org/ask-taken-report.js'
import { ASK_FIELDS, workReportOf } from '../../src/core/turn-said.js'
import { deriveUserStatus, type StatusReport } from '../../src/core/user-status.js'

const T = (min: number) => new Date(Date.parse('2026-12-24T22:20:00Z') + min * 60_000).toISOString()
const asks = (more: Partial<StatusReport> = {}): StatusReport => ({ state: 'needs', ask: 'Peat or bark for the beds?', ask_id: 'ask-garden01', ask_kind: 'single', ask_options: [{ id: 'o1', label: 'Peat' }, { id: 'o2', label: 'Bark' }], ask_more: 'Bark lasts longer.', ask_since: T(0), needs_since: T(0), at: T(0), ...more })
const plain = (more: Partial<StatusReport> = {}): StatusReport => ({ state: 'working', now: 'The beds are dug.', at: T(4), ...more })
const next = (report: StatusReport, prev: StatusReport, facts: AskFacts = {}) => withOpenQuestion(report, prev, facts, 'task:garden', T(4))

describe('a report that asks nothing', () => {
  it.each([['working', plain()], ['a wait', plain({ state: 'waiting', waiting_kind: 'outside', waiting_on: 'the delivery' })], ['a needs-you with no question', plain({ state: 'needs' })]])('%s: the question stays as it was asked, with the new words', (_what, report) => {
    const r = next(report, asks())
    expect([r.kept, r.over]).toEqual([true, undefined])
    expect(r.report).toMatchObject({ state: 'needs', ask: 'Peat or bark for the beds?', ask_options: asks().ask_options, ask_more: 'Bark lasts longer.', now: 'The beds are dug.', at: T(4) })
    for (const k of ['waiting_on', 'waiting_kind', 'kindless_ask']) expect(r.report).not.toHaveProperty(k)
    // The one decision still, by its id; read as Needs you by the rule every reader asks.
    const stamped = askStamped(r.report, asks(), r)
    expect([stamped.ask_id, stamped.ask_rev]).toEqual(['ask-garden01', undefined])
    expect(deriveUserStatus({ phase: 'IN_PROGRESS', status: 'in_progress', report: stamped } as never, Date.parse(T(5)))).toMatchObject({ state: 'needs', source: 'session', ask: 'Peat or bark for the beds?' })
  })

  // The item of his list, and with it what he put aside, goes by these: stamped as if the session named its id, it was another item.
  it('every field of the question stays as it was: said by its session or not, and since when', () => {
    for (const more of [{}, { ask_said: true as const, ask_rev: 2, ask_new: 'Bark is cheaper now', ask_since: T(-60) }, { ask_legacy_key: 'ask:abc123' }]) {
      const was = asks(more), r = next(plain(), was), stored = askStamped(r.report, was, r)
      for (const k of ASK_FIELDS) expect([k, stored[k]]).toEqual([k, was[k]])
    }
    // One an older Walnut stored with no id gets one, as ever.
    const old = asks({ ask_id: undefined }), r = next(plain(), old)
    expect(askStamped(r.report, old, r).ask_id).toMatch(/^ask-/)
  })

  it('what it waits on is said with what comes next', () => {
    const waits = plain({ state: 'waiting', waiting_kind: 'outside', waiting_on: 'the delivery' })
    expect(next(waits, asks()).report.next).toBe('the delivery')
    expect(next({ ...waits, next: 'I plant.' }, asks()).report.next).toBe('the delivery; I plant.')
    // The question's own words, or words for its lead, are no line of his.
    for (const said of [{ ...waits, waiting_on: 'Peat or bark for the beds?' }, { ...waits, waiting_kind: 'lead' as const }]) expect(next({ ...said, next: 'I plant.' }, asks()).report.next).toBe('I plant.')
  })

  // 2026-12-26, live for hours: the kept question hid the two from the task's lead.
  it.each([
    ['working', plain()],
    ['done', plain({ state: 'done' })],
    ['on another place', plain({ state: 'waiting', waiting_kind: 'outside', waiting_on: 'the delivery', next: 'I plant.' })],
    ['on its lead', plain({ state: 'waiting', waiting_kind: 'lead', waiting_on: 'the lead, to merge the fence' })],
    ['a question for its lead', plain({ state: 'waiting', waiting_kind: 'lead', waiting_on: 'Which spade?', kindless_ask: true })],
  ])('what the turn said of the work stays beside it, word for word: %s', (_what, said) => {
    const r = next(said, asks())
    expect(r.report).toMatchObject({ state: 'needs', ask: 'Peat or bark for the beds?' })
    const stored = askStamped(r.report, asks(), r)
    expect(workReportOf(stored)).toEqual(said)
    // The next report says its own.
    const later = askStamped(next(plain({ at: T(9) }), stored).report, stored, { kept: true })
    expect(workReportOf(later)).toEqual(plain({ at: T(9) }))
    expect(workReportOf(next(plain({ state: 'needs', ask: 'Which fence?' }), stored).report)).not.toHaveProperty('turn_said')
  })

  it.each([
    ['he answered on the card', plain(), { onCard: true }, { why: ASK_OVER.card }],
    ['he wrote in the chat', plain(), { inChat: true }, { why: ASK_OVER.chat }],
    ['he closed its card', plain(), { closed: true }, { why: ASK_OVER.closed }],
    ['it was answered for him', plain(), { forHim: 'Garden lead' }, { why: 'Answered for you by Garden lead.' }],
    ['the task says why', plain({ close_why: ' Bark  came. ' }), {}, { why: 'Bark came.', by: 'task:garden' }],
    ['the task says why, and he wrote in the chat', plain({ close_why: 'Bark came.' }), { inChat: true }, { why: 'Bark came.', by: 'task:garden' }],
    ['he set the line himself', plain({ by: 'human' }), {}, { why: ASK_OVER.set }],
  ])('%s: it ends, and the report remembers how', (_what, report, facts, over) => {
    const r = next(report, asks(), facts)
    expect([r.kept, r.over]).toEqual([undefined, { ...over, at: T(4) }])
    expect(r.report).not.toHaveProperty('close_why')
    const stored = askStamped(r.report, asks(), r)
    expect([stored.ask, stored.last_ask]).toMatchObject([undefined, { id: 'ask-garden01', over }])
    // The report after it asks nothing either: how it ended is still known.
    expect(stampSaidDecision(plain({ at: T(9) }), stored).last_ask?.over).toMatchObject(over)
  })

  // Days, not minutes: `T` counts hours of one day.
  const D = (day: number, hour = 1) => new Date(Date.UTC(2026, 0, day, hour)).toISOString()
  it('a question that waits is never dropped for its age: a report every week for two months, and it is asked as it was', () => {
    let stored: StatusReport = asks({ at: D(1) })
    for (const day of [9, 17, 25, 40, 61]) { const r = next(plain({ at: D(day) }), stored); stored = askStamped(r.report, stored, r) }
    expect(stored).toMatchObject({ state: 'needs', ask: 'Peat or bark for the beds?', ask_id: 'ask-garden01', at: D(61) })
  })
  it('a question he ended after it waited for weeks can be asked again for a week from then, however many reports come between', () => {
    const waited = asks({ at: D(1) }), r = withOpenQuestion(plain({ at: D(20) }), waited, { onCard: true }, 'task:garden', D(20))
    let stored = askStamped(r.report, waited, r)
    for (const day of [20, 21, 26]) stored = stampSaidDecision(plain({ at: D(day, 5) }), stored)
    expect(stored.last_ask).toMatchObject({ id: 'ask-garden01', at: D(1), over: { why: ASK_OVER.card, at: D(20) } })
    expect(stampSaidDecision(plain({ at: D(28) }), stored)).not.toHaveProperty('last_ask')
  })
  it.each([
    ['he took the answer back, and a card asks it in the report\'s place', (): StatusReport => ({ ...plain({ at: D(20) }), last_ask: { ...memoryOf(asks({ at: D(1) }))!, since: D(20) } })],
    ['its task was closed on it and is opened again', (): StatusReport => reportAfterReopen(asks({ at: D(1) }), D(18), D(20))!],
  ])('a question weeks old that left the report with no end said (%s) keeps its id for a week from then', (_how, left) => {
    let stored = left()
    for (const day of [21, 26]) stored = stampSaidDecision(plain({ at: D(day) }), stored)
    expect(stampAskDecision(asks({ at: D(26, 5), ask_id: undefined }), stored, { id: 'ask-garden01' })).toMatchObject({ ask_id: 'ask-garden01' })
    expect(stampSaidDecision(plain({ at: D(28) }), stored)).not.toHaveProperty('last_ask')
  })

  it('an empty reason ends nothing', () => { expect(next(plain({ close_why: '  ' }), asks()).kept).toBe(true) })

  it.each([['asked on another place', { decision_owner: { taskId: 'x', askKey: 'k' } }], ['a line he wrote himself', { by: 'human' as const }], ['no question', { ask: undefined }], ['a wait', { state: 'waiting' as const }]])('the report before held %s: nothing of his is kept or ended', (_what, more) => {
    const r = next(plain(), asks(more as Partial<StatusReport>), { inChat: true })
    expect(r).toEqual({ report: plain() })
  })
})

// 2026-12-27: the card it was left to went out of his sight, a card of the task's own asked it, and the next report dropped it.
describe('a question left to another place that a card of the task\'s own holds now (onOwnCard)', () => {
  const left = asks({ same_as: 'x', decision_owner: { taskId: 'x', askKey: 'k', thread: 'th-above001' } })
  it('is kept with the place it was left to, so it can be left to it again', () => {
    const r = next(plain(), left, { onOwnCard: true }), stored = askStamped(r.report, left, r)
    expect(r.kept).toBe(true)
    for (const k of ASK_FIELDS) expect([k, stored[k]]).toEqual([k, left[k]])
    expect(stored.decision_owner).toEqual(left.decision_owner)
  })
  it('left by an older version, which kept only the task it named, it is not asked beside a new question while his page shows it there', () => {
    const old = asks({ same_as: 'x' }), other = asks({ ask_id: 'ask-garden02', ask: 'Water the plum tree tonight?' })
    expect(next(other, old, { onOther: true })).toEqual({ report: other })
    expect(next(other, old).beside).toBe(true)
    expect(next(other, old, { onOther: true, onOwnCard: true }).beside).toBe(true)
  })
  it('ends as any other, and says how', () => {
    const r = next(plain(), left, { onOwnCard: true, onCard: true })
    expect(r).toMatchObject({ report: plain(), over: { why: ASK_OVER.card } })
    expect(askStamped(r.report, left, r)).toMatchObject({ last_ask: { id: 'ask-garden01', over: { why: ASK_OVER.card } } })
    expect(askStamped(r.report, left, r)).not.toHaveProperty('decision_owner')
  })
  it('held by no card of its own, it is that place\'s to end; a line he wrote himself is never kept', () => {
    expect(next(plain(), left, { onCard: true, inChat: true })).toEqual({ report: plain() })
    expect(next(plain(), { ...left, by: 'human' }, { onOwnCard: true })).toEqual({ report: plain() })
  })
})

describe('a report with a question of its own', () => {
  const now = plain({ state: 'needs', ask: 'Which fence is painted?' })
  it('leaves the one before beside it: Walnut never guesses that it replaces it', () => {
    expect(leavesQuestion(now, asks())).toBe(true)
    expect(next(now, asks())).toEqual({ report: now, beside: true })
    // In other words with no id, it is another question; said by its id or in its very words, the same one.
    expect(next({ ...now, ask: 'Shall the beds get peat or bark?' }, asks())).toMatchObject({ beside: true })
    for (const same of [{ ask: 'Shall the beds get peat or bark?', ask_id: 'ask-garden01' }, { ask: ' peat or BARK for the beds? ' }]) expect(next({ ...now, ...same }, asks())).toEqual({ report: { ...now, ...same } })
  })
  it('ends the one before only by his answer, or by the task\'s own reason, and remembers how', () => {
    for (const [r, over] of [[next(now, asks(), { onCard: true }), { why: ASK_OVER.card }], [next({ ...now, close_why: 'Bark came.' }, asks()), { why: 'Bark came.', by: 'task:garden' }]] as const) {
      expect([r.beside, r.over]).toEqual([undefined, { ...over, at: T(4) }])
      expect(askStamped(r.report, asks(), r)).toMatchObject({ ask: 'Which fence is painted?', last_ask: { id: 'ask-garden01', over } })
    }
  })
  it('kept on no card, it is named to the session with the one it asks', () => {
    const r = next(now, asks()), stored = takenOff(askStamped(r.report, asks(), r), asks(), '', T(4))
    expect(askDecisionQuestion(stored)).toContain('You still ask him too: ask-garden01 "Peat or bark for the beds?".')
  })
})

it('the turn-end question names the way to end it only while one stands', () => {
  expect(askDecisionQuestion(asks())).toMatch(/FOR_USER_ASK_CLOSE_WHY/)
  expect(askDecisionQuestion(plain())).toBe('')
})
