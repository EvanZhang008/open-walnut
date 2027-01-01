/**
 * Several questions of one task, each kept, ended and answered by its record (an id, a time, a field), never by a guess from its words:
 * which one a reason ends, one put again, what makes him asked again, on whom a wait is, and what his consent was given to.
 * Invented garden data. Pure.
 */
import { describe, expect, it } from 'vitest'
import { askDecisionQuestion, besideAsks, pointsElsewhere, readDeclared, stampSaidDecision } from '../../src/core/ask-decision.js'
import { closeOf } from '../../src/core/open-ask-kept.js'
import { askedOn, newCountedAs, newOnCard, withApart } from '../../src/core/org/ask-apart.js'
import { looseTaken, takenAgain, takenOff, takenOnCard, withoutAnswered, withoutTaken } from '../../src/core/org/ask-taken-report.js'
import { keepThreadDecisions, stampAskIds } from '../../src/core/org/thread-popup-rules.js'
import type { OrgThread, ThreadsFile } from '../../src/core/org/threads-model.js'
import { heldAfterReport, idBesideHeld } from '../../src/core/sessions/hold-items.js'
import { phaseForReport } from '../../src/core/sessions/report-phase.js'
import { reportOfChange } from '../../src/core/sessions/report-set.js'
import { wholeAsk } from '../../src/core/sessions/standing-asks.js'
import { readStatusReport } from '../../src/core/session-hooks/builtins.js'
import { exactWords, type AskAnswer } from '../../src/core/same-ask.js'
import { reportWaitsOnUser, type StatusReport } from '../../src/core/user-status.js'

const T = (min: number) => new Date(Date.parse('2026-12-24T09:00:00Z') + min * 60_000).toISOString()
const PAINT = 'Which paint for the fence?', SHED = 'Where shall the shed stand?', POT = 'Which pot for the basil?'
const asks = (ask: string, id: string, min: number, more: Partial<StatusReport> = {}): StatusReport => ({ state: 'needs', ask, ask_id: id, at: T(min), ...more })
/** The report asks SHED, and PAINT waits beside it (`card`: on that card). */
const two = (card = ''): StatusReport => takenOff(asks(SHED, 'ask-shed01', 2), asks(PAINT, 'ask-paint1', 0), card, T(2))
const says = (more: Partial<StatusReport> = {}): StatusReport => ({ state: 'working', at: T(5), close_why: 'The fence is gone.', ...more })
const answer = (askId: string, ask: string, over: Partial<AskAnswer> = {}): AskAnswer => ({ key: exactWords(ask), ask, askId, text: 'Linseed oil', by: 'lead', byTitle: 'Lead', at: T(4), ...over })
const waiting = (r: StatusReport) => besideAsks(r).map((q) => [q.ask_id, q.thread])

describe('one that waited beside another and was answered for him', () => {
  const given = answer('ask-paint1', PAINT, { waited: looseTaken(two(), 'ask-paint1') })
  it('is off a report made before the answer and stored after it, and back beside the other once the answer is taken back', () => {
    const off = withoutAnswered(two(), [given])
    expect(waiting(off)).toEqual([])
    expect(waiting(takenAgain(off, given.waited!))).toEqual([['ask-paint1', '']])
    // The report asks it itself by then: once is enough.
    expect(waiting(takenAgain(asks(PAINT, 'ask-paint1', 6), given.waited!))).toEqual([])
    // Asked anew after the answer, it is another round of it.
    expect(waiting(withoutAnswered(two(), [{ ...given, at: T(-1) }]))).toEqual([['ask-paint1', '']])
    expect(waiting(withoutAnswered(two(), [answer('ask-paint1', PAINT)]))).toEqual([['ask-paint1', '']])
  })
  it('put again by its id or in its very words, it is the one he has an answer to, never a new one', () => {
    const now = asks(SHED, 'ask-shed01', 2), put = (more: Partial<StatusReport>) => stampSaidDecision({ state: 'needs', ask: PAINT, at: T(6), ...more }, now, { mint: () => 'ask-minted', answered: [given] }).ask_id
    expect(put({})).toBe('ask-paint1')
    expect(put({ ask: 'What shall the fence be painted with?', ask_id: 'ask-paint1' })).toBe('ask-paint1')
    expect(put({ ask: POT })).toBe('ask-minted')
  })
  it('one its task ended is remembered as over, with why', () => {
    expect(withoutTaken(two(), 'ask-paint1', { why: 'The fence is gone.', by: 'task:t', at: T(5) }).last_ask).toMatchObject({ id: 'ask-paint1', ask: PAINT, over: { why: 'The fence is gone.' } })
  })
})

describe('which question close_why ends', () => {
  it('the only one; of several the one it names; with none named it ends none and says which there are', () => {
    expect(closeOf(says(), asks(PAINT, 'ask-paint1', 0))).toEqual({ last: true })
    expect(closeOf(says({ close_ask: 'ask-paint1' }), two())).toEqual({ beside: { id: 'ask-paint1', ask: PAINT } })
    expect(closeOf(says({ close_ask: 'ASK-SHED01' }), two())).toEqual({ last: true })
    const none = closeOf(says(), two())
    expect([none.last, none.beside, none.stored]).toEqual([undefined, undefined, undefined])
    expect(none.line).toContain(`ask-shed01 "${SHED}"; ask-paint1 "${PAINT}"`)
    const nowhere = closeOf(says({ close_ask: 'ask-nothere' }), two())
    expect(nowhere).toMatchObject({ unknown: 'ask-nothere', line: expect.stringContaining('Send it again without close_why') })
    expect(nowhere.stored).toBeUndefined()
    expect(closeOf(says({ close_why: undefined }), two())).toEqual({})
  })
  it('one on a card of its own ends by closing that card, so the other is the only one', () => {
    expect(closeOf(says(), two('th-0a0b0c0d'))).toEqual({ last: true })
    expect(closeOf(says({ close_ask: 'ask-paint1' }), two('th-0a0b0c0d')).line).toContain('Close that card with close_why')
    expect(closeOf(says({ close_ask: 'ask-paint1' }), two('th-0a0b0c0d')).stored).toBe(true)
  })
  it('one answered for him waits no more, so the other is the only one', () => {
    const task = { asks_answered: [{ ...answer('ask-shed01', SHED), at: new Date().toISOString() }] }
    expect(closeOf(says(), two(), task)).toEqual({ beside: { id: 'ask-paint1', ask: PAINT } })
  })
  it('beside a new question it is the one before; with several before, it must be named', () => {
    const next = (ask: string, more: Partial<StatusReport> = {}) => says({ state: 'needs', ask, ...more })
    expect(closeOf(next(SHED), asks(PAINT, 'ask-paint1', 0))).toEqual({ last: true })
    expect(closeOf(next(POT), two()).line).toBeTruthy()
    // The older one put again: the reason is for the other.
    expect(closeOf(next(PAINT), two())).toEqual({ last: true })
    expect(closeOf(next(PAINT, { close_ask: 'ask-paint1' }), two())).toMatchObject({ stored: true, line: expect.stringContaining('asks that same question') })
  })
  it('beside the same question again it is told in one line, never dropped in silence', () => {
    const again = closeOf(says({ state: 'needs', ask: PAINT }), asks(PAINT, 'ask-paint1', 0))
    expect(again).toMatchObject({ stored: true, line: expect.stringContaining('ask-paint1') })
    expect(again.line).not.toContain('\n')
  })
  it('a status answer names it by leading with its id, and is asked to only where he is asked several', () => {
    const read = (line: string) => readStatusReport(`FOR_USER_STATE: working\nFOR_USER_ASK_CLOSE_WHY: ${line}`)
    expect(read('ask-paint1: the fence is gone')).toMatchObject({ close_ask: 'ask-paint1', close_why: 'the fence is gone' })
    expect(read('the fence is gone')).not.toHaveProperty('close_ask')
    expect(askDecisionQuestion(two())).toContain('Start it with the id')
    expect(askDecisionQuestion(asks(PAINT, 'ask-paint1', 0))).not.toContain('Start it with the id')
  })
  it('a report set by a task names it by ask_id beside close_why, or leads the reason with it beside a question of its own', () => {
    const set = (c: object) => reportOfChange(c, 'self', undefined, Date.parse(T(5)))
    expect(set({ state: 'working', close_why: 'The fence is gone.', ask_id: 'ask-paint1' })).toMatchObject({ close_ask: 'ask-paint1' })
    expect(set({ state: 'working', ask_id: 'ask-paint1' })).not.toHaveProperty('close_ask')
    expect(set({ state: 'working', close_why: 'The fence is gone.', ask_id: 'new' })).not.toHaveProperty('close_ask')
    const needs = { state: 'needs', ask: POT, user_kind: 'user_own', user_kind_why: 'He grows it himself' }
    expect(set({ ...needs, ask_id: 'ask-pot001', close_why: 'ask-paint1: The fence is gone.' })).toMatchObject({ ask_id: 'ask-pot001', close_ask: 'ask-paint1', close_why: 'The fence is gone.' })
    expect(set({ ...needs, ask_id: 'ask-pot001', close_why: 'The fence is gone.' })).not.toHaveProperty('close_ask')
    expect(() => set({ state: 'working', close_why: 'ask-paint1:' })).toThrow('close_why is empty')
  })
  it('the one that is over leaves the report, and one that got its card keeps its place', () => {
    expect(waiting(withoutTaken(two(), 'ask-paint1'))).toEqual([])
    expect(withoutTaken(two(), undefined)).toEqual(two())
    expect(waiting(takenOnCard(two(), 'ask-paint1', 'th-0a0b0c0d'))).toEqual([['ask-paint1', 'th-0a0b0c0d']])
  })
})

describe('a question put again while another was asked since', () => {
  const put = (ask: string, more: Partial<StatusReport> = {}) => stampSaidDecision({ state: 'needs', ask, at: T(5), ...more }, two()).ask_id
  it('is the one that waits, by its very words, and has its id', () => {
    expect(put(`  ${PAINT.toUpperCase()}`)).toBe('ask-paint1')
    expect(put(SHED)).toBe('ask-shed01')
  })
  it('in other words, or under another id, it is a question of its own', () => {
    expect(put('What shall the fence be painted with?')).not.toMatch(/ask-(paint1|shed01)/)
    expect(put(PAINT, { ask_id: 'ask-shed01' })).toBe('ask-shed01')
    expect(put(PAINT, { ask_id: 'new', ask_kind: 'single', ask_options: [{ id: '1', label: 'Oil' }] })).not.toBe('ask-paint1')
  })
  it('said to be new, the same words are another question: his yes to one thing is never the yes to the next', () => {
    const shed: StatusReport = { state: 'needs', ask: 'Go ahead?', ask_more: 'I paint the shed.', ask_id: 'ask-shed99', at: T(5) }
    const said = (over: Partial<StatusReport>, prev: StatusReport = shed) => stampSaidDecision({ state: 'needs', ask: 'Go ahead?', ask_id: 'new', at: T(6), ...over }, prev).ask_id
    expect(said({ ask_more: 'I cut the hedge.' })).not.toBe('ask-shed99')
    expect(said({})).not.toBe('ask-shed99')
    // Answered, the first is over: the next needs his own yes, told the same way or not.
    expect(said({ ask_more: shed.ask_more }, { state: 'working', at: T(5), last_ask: { id: 'ask-shed99', ask: 'Go ahead?', at: T(4) } })).not.toBe('ask-shed99')
    // The very same write sent twice while it waits asks him once; a choice explained in other words is another.
    expect(said({ ask_more: shed.ask_more })).toBe('ask-shed99')
    const told = (detail: string): Partial<StatusReport> => ({ ask_more: shed.ask_more, ask_kind: 'single', ask_options: [{ id: '1', label: 'Yes', detail }] })
    expect(said(told('Cut the hedge'), { ...shed, ...told('Paint the shed') })).not.toBe('ask-shed99')
  })
  it('a card\'s new question is not the one the report asks in the same words, but for one turn\'s two doors and a write sent twice', () => {
    const shed: StatusReport = { state: 'needs', ask: 'Go ahead?', ask_more: 'I paint the shed.', ask_id: 'ask-shed99', at: T(4) }
    const card = (more: object = {}) => ({ id: 'th-abc124', title: 'The hedge', state: 'needs', ask: 'Go ahead?', askId: 'ask-hedge1', needsAt: T(6), reply: 'I cut the hedge.', messages: [], createdAt: T(0), updatedAt: T(6), ...more }) as unknown as OrgThread
    const ids = (read: ReturnType<typeof newOnCard>) => (read && 'apart' in read ? read.apart.ask_apart : undefined), SAME = { same: true }
    expect(ids(newOnCard(shed, askedOn(card()), T(5)))).toEqual(['ask-hedge1'])
    // The turn that reported it put the card too. Nobody knows when its turn began: two, for one too many is seen and one joined is not.
    expect(newOnCard(shed, askedOn(card()), T(3))).toEqual(SAME)
    expect(ids(newOnCard(shed, askedOn(card()), undefined))).toEqual(['ask-hedge1'])
    // Asked since an earlier turn, it is that turn's, however often it was reported again.
    expect(ids(newOnCard({ ...shed, at: T(5.5), ask_since: shed.at }, askedOn(card()), T(5)))).toEqual(['ask-hedge1'])
    expect(newOnCard(shed, askedOn(card({ reply: shed.ask_more })), T(5))).toEqual(SAME)
    expect(newOnCard(shed, askedOn(card({ ask: 'Which hedge?' })), T(5))).toBeUndefined()
    expect(newOnCard(shed, askedOn(card({ askId: shed.ask_id })), T(5))).toBeUndefined()
  })
  it('a report that says new and is counted as one asked already is told which', () => {
    const hedge: StatusReport = { state: 'needs', ask: 'Go ahead?', ask_more: 'I cut the hedge.', ask_id: 'new', at: T(6) }, shed: StatusReport = { ...hedge, ask_more: 'I paint the shed.', ask_id: 'ask-shed99', at: T(4) }
    const card = { id: 'th-abc124', title: 'The hedge', state: 'needs', ask: 'Go ahead?', askId: 'ask-hedge1', needsAt: T(5), reply: 'I cut it back.', messages: [], createdAt: T(0), updatedAt: T(5) } as unknown as OrgThread
    expect(newCountedAs(hedge, undefined, [card]), 'its own turn put it on a card').toBe('ask-hedge1')
    expect(newCountedAs(hedge, { state: 'working', at: T(5.5) }, [card]), 'an earlier turn did').toBeUndefined()
    expect(newCountedAs({ ...hedge, ask_more: shed.ask_more }, shed, []), 'sent twice').toBe('ask-shed99')
    expect([newCountedAs(hedge, shed, []), newCountedAs({ ...hedge, ask_id: undefined }, undefined, [card])]).toEqual([undefined, undefined])
  })
  it('said to be new, it is none of those in the same words on a card or in a refused close, and keeps that when it is put again', () => {
    const hedge: StatusReport = { state: 'needs', ask: 'Go ahead?', ask_more: 'I cut the hedge.', ask_id: 'new', at: T(6) }
    const card = (needsAt: string) => ({ id: 'th-abc123', title: 'The shed', state: 'needs', ask: 'Go ahead?', askId: 'ask-shed99', needsAt, reply: 'I paint the shed.', messages: [], createdAt: T(0), updatedAt: needsAt }) as unknown as OrgThread
    const was: StatusReport = { state: 'working', at: T(5) }
    expect(withApart(hedge, was, [card(T(4))]).ask_apart).toEqual(['ask-shed99'])
    // Put on the card since that report, it is the question of this turn itself; said without "new", its words join it.
    expect(withApart(hedge, was, [card(T(5.5))])).not.toHaveProperty('ask_apart')
    expect(withApart({ ...hedge, ask_id: undefined }, was, [card(T(4))])).not.toHaveProperty('ask_apart')
    const now = { ...hedge, ask_id: 'ask-hedge1', ask_apart: ['ask-shed99'] }
    for (const ask_id of ['new', 'ask-hedge1', undefined]) expect(withApart({ ...hedge, ask_id, at: T(7) }, now, []).ask_apart, String(ask_id)).toEqual(['ask-shed99'])
    // By its id, in other words and back, it is none of them still; so does the stamp of a report that says its id alone.
    expect(withApart({ ...now, ask: 'May I cut the hedge now?' }, now, []).ask_apart).toEqual(['ask-shed99'])
    expect(stampSaidDecision({ state: 'needs', ask: 'May I cut the hedge now?', ask_id: 'ask-hedge1', at: T(7) }, now).ask_apart).toEqual(['ask-shed99'])
    const held = { result_report: { at: T(1), owed: { items: ['Go ahead?'], ask: 'Go ahead?', ids: { 'Go ahead?': 'ask-shed99' }, at: T(1), by: 'self', forms: { 'Go ahead?': { more: 'I paint the shed.' } } } } } as unknown as Parameters<typeof idBesideHeld>[0]
    expect(idBesideHeld(held, hedge)).toBeUndefined()
    expect(idBesideHeld(held, { ...hedge, ask_more: 'I paint the shed.' })).toBe('ask-shed99')
    expect(idBesideHeld(held, { ...hedge, ask_id: undefined })).toBe('ask-shed99')
    expect(idBesideHeld({ ...held, status_report: now }, { ...hedge, ask_id: undefined })).toBeUndefined()
  })
})

describe('what asks him again', () => {
  it('a line that says what is new; one with no value of the format is no line', () => {
    for (const empty of ['', ' ', 'none', 'None', 'n/a', '-']) expect(readDeclared('ask-paint1', empty).newFact, JSON.stringify(empty)).toBeUndefined()
    for (const fact of ['None of the paint is left.', 'nothing is left', '- the oil is sold out']) expect(readDeclared('ask-paint1', fact).newFact).toBe(fact)
  })
  it('the instruction says so, in no more bytes than before', () => {
    const line = askDecisionQuestion(asks(PAINT, 'ask-paint1', 0)).split('\n').find((l) => l.startsWith('FOR_USER_ASK_NEW:'))!
    expect(line).toMatch(/ask him that same decision again, as this line does.*Otherwise none\./)
    expect(Buffer.byteLength(line)).toBeLessThanOrEqual(237)
  })
})

describe('on whom a wait is', () => {
  const set = (c: object) => reportOfChange({ state: 'waiting', ...c }, 'self', undefined, Date.parse(T(5)))
  it('the kind its first word names, the same for a report set by a call and one of a status answer', () => {
    for (const words of ['you: pick a pot', 'user: pick a pot', 'You\uff1a pick a pot', 'lead: to land it', 'machine: free disk']) {
      const said = readStatusReport(`FOR_USER_STATE: waiting\nFOR_USER_WAITING_ON: ${words}`)!
      expect(set({ waiting_on: words }), words).toMatchObject({ waiting_kind: said.waiting_kind, waiting_on: said.waiting_on })
    }
    const mine = set({ waiting_on: 'you: pick a pot' })
    expect([reportWaitsOnUser(mine), phaseForReport(mine, {} as never, true)]).toEqual([true, 'NEED_ACTION'])
  })
  it('a kind the caller names stands, and other words name none', () => {
    expect(set({ waiting_on: 'you: pick a pot', waiting_kind: 'outside' })).toMatchObject({ waiting_kind: 'outside', waiting_on: 'you: pick a pot' })
    expect(set({ waiting_on: 'what you decide' })).not.toHaveProperty('waiting_kind')
  })
  it('a report an older Walnut stored as written is his too', () => {
    expect(reportWaitsOnUser({ state: 'waiting', waiting_on: 'you: pick a pot', at: T(0) })).toBe(true)
    expect(reportWaitsOnUser({ state: 'waiting', waiting_on: 'lead: to pick a pot', at: T(0) })).toBe(false)
  })
})

describe('what he approves', () => {
  const card = (over: Partial<OrgThread>): OrgThread => ({ id: 'th-0a0b0c0d', title: 'Gate', state: 'needs', ask: 'Merge the gate change?', needsAt: T(0), createdAt: T(0), updatedAt: T(0), messages: [], ...over } as OrgThread)
  const file = (t: OrgThread) => ({ version: 1, threads: [t] }) as unknown as ThreadsFile
  const same = new Map([['th-0a0b0c0d', 'same' as const]])
  it.each([
    ['another link', 'https://garden.example/changes/41', 'https://garden.example/changes/42'],
    ['another item', 'It is #41.', 'It is #42.'],
  ])('the same words about %s are a new question, "same" said or not', (_what, was, now) => {
    for (const askId of ['ak-0123456789', 'ask-gate01']) {
      const before = card({ askId, reply: was }), after = card({ askId, reply: now })
      const run = (t: OrgThread, decides?: typeof same) => stampAskIds(file(before), keepThreadDecisions(file(before), file(t), undefined, decides), decides).threads[0]!.askId
      expect(run(after, same), askId).not.toBe(askId)
      expect(run(after), askId).not.toBe(askId)
      // One more line about the same thing leaves it as it is.
      expect(run(card({ askId, reply: `${was} The hinges are in.` }), same), askId).toBe(askId)
    }
  })
  it('compares identifiers alone', () => {
    expect(pointsElsewhere('Merge #41', 'Merge #42')).toBe(true)
    expect(pointsElsewhere('Merge #41', 'Merge #41 and #42')).toBe(false)
    expect(pointsElsewhere('Merge the gate', 'Drop the shed')).toBe(false)
  })
})

describe('what a refused close left him', () => {
  const left = (ask: string, id: string) => ({ result: 'x', at: T(0), owed: { items: [ask], ask, at: T(0), by: 'self', ids: { [ask]: id } } }) as never
  const ended = (next: StatusReport, prev = asks(PAINT, 'ask-paint1', 0)) => (heldAfterReport(left(PAINT, 'ask-paint1'), prev, next, false).result_report as { owed?: { ended?: Array<{ note?: string }> } } | undefined)?.owed?.ended?.[0]?.note
  it('a question that waits beside the new one, or at another place, is not over', () => {
    expect(ended(two())).toBeUndefined()
    expect(ended(asks(SHED, 'ask-shed01', 2), asks(PAINT, 'ask-paint1', 0, { decision_owner: { taskId: 'other', askKey: 'k' } }))).toBeUndefined()
  })
  it('one the task says is over ends with its reason, beside a new question too', () => {
    const over = { why: 'The fence is gone.', by: 'task:garden', at: T(2) }
    expect(ended(asks(SHED, 'ask-shed01', 2, { last_ask: { id: 'ask-paint1', ask: PAINT, at: T(0), over } }))).toBe('The fence is gone.')
  })
})

describe('a question another task follows', () => {
  const long = `${'Shall the fence along the lower meadow be painted green, '.repeat(5)}or left as it is?`
  const mark = (said: string, key: string) => ({ said, key }) as never
  it('is read whole where its shown words were cut', () => {
    expect(exactWords(wholeAsk(mark(long.slice(0, 200), exactWords(long))))).toBe(exactWords(long))
  })
  it('is read as shown where they were not: an older key holds only some of them', () => {
    expect(wholeAsk(mark(PAINT, 'paint fence'))).toBe(exactWords(PAINT))
  })
})
