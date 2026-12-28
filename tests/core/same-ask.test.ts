/**
 * One decision, asked once (src/core/same-ask.ts, same-ask-tree.ts): the sameness test, the fold of
 * an ancestor's ask under the subtask that asks the same, and the tree a write is checked against.
 * Pure. Non-ASCII strings below are test data (CJK asks), written as \u escapes.
 */
import { describe, it, expect } from 'vitest'
import { answerFor, answerHolds, answeredAbove, askedInWords, askKey, foldSameAsk, keptAnswers, withdrawnAtOf, sameAskReworded, sameAskText, sameMatterMessage, sameAskReasonOf } from '../../src/core/same-ask.js'
import { answerContextOf } from '../../src/core/ask-decision.js'
import { relativeAsksIndex, teamKeysOf, teammatesIndex, treeAround, treeAsksOf } from '../../src/core/same-ask-tree.js'
import { answeredHold, standsAbove, unansweredHold } from '../../src/core/sessions/ask-answer.js'
import { readStatusReport } from '../../src/core/session-hooks/builtins.js'
import type { RolledAsk, UserStatus } from '../../src/core/user-status.js'
import type { Task } from '../../src/core/types.js'

// "Should we create three alpha test accounts?" and a reworded copy, in Chinese.
const ZH_A = '\u8981\u4e0d\u8981\u5efa\u4e09\u4e2a alpha \u6d4b\u8bd5\u8d26\u53f7\uff1f'
const ZH_B = '\u662f\u5426\u5efa\u4e09\u4e2a alpha \u6d4b\u8bd5\u8d26\u53f7'
const ZH_OTHER = '\u8bf7\u5728\u5f00\u53d1\u673a\u4e0a\u91cd\u65b0\u767b\u5f55'

describe('sameAskText', () => {
  it('reads a reworded copy of one question as the same, in English and in CJK', () => {
    expect(sameAskText('Should we create three alpha test accounts?', 'should we create three alpha test accounts')).toBe(true)
    expect(sameAskText('Create the three alpha test accounts?', 'Should we create three alpha test accounts?')).toBe(true)
    expect(sameAskText('Should we create 3 alpha test accounts?', 'Create 3 alpha test accounts?')).toBe(true)
    expect(sameAskText(ZH_A, ZH_B)).toBe(true)
  })

  it('never folds two asks that differ in one content word (the 2026-11-04 review\'s pairs)', () => {
    const pairs: Array<[string, string]> = [
      ['Should I delete the staging database?', 'Should I delete the production database?'],
      ['Rotate the API key for Slack?', 'Rotate the API key for GitHub?'],
      ['Merge the PR to main?', 'Merge the PR to release?'],
      ['Approve sending the email to the customer?', 'Approve sending the email to the vendor?'],
      ['Approve the release', 'Approve the release notes and then publish the release to npm'],
      ['Approve creating the three alpha test accounts', 'Approve creating the three alpha test accounts, so the alpha stages deploy before Monday'],
    ]
    for (const [a, b] of pairs) expect(sameAskText(a, b), `${a} / ${b}`).toBe(false)
  })

  it('reads the order and a "no", and never folds an ask of fewer than three content words by its words', () => {
    expect(sameAskText('Copy the database from staging to production?', 'Copy the database from production to staging?')).toBe(false)
    expect(sameAskText('Ship the release with no tests?', 'Ship the release with tests?')).toBe(false)
    expect(sameAskText('Merge it?', 'Merge it?')).toBe(false)
    expect(sameAskText('Approve the release?', 'Approve the release?')).toBe(false)
    expect(sameAskText('Approve the npm release?', 'approve the npm release')).toBe(true)
  })

  it('never folds two different decisions, numbers that differ, or empty words', () => {
    expect(sameAskText('Should we create three alpha test accounts?', 'Sign in again on the dev box?')).toBe(false)
    expect(sameAskText(ZH_A, ZH_OTHER)).toBe(false)
    expect(sameAskText('Approve change 1234?', 'Approve change 5678?')).toBe(false)
    expect(sameAskText('', 'Approve?')).toBe(false)
    expect(sameAskText('Approve?', 'Merge?')).toBe(false)
  })
})

const needs = (ask: string, extra: Partial<UserStatus> = {}): UserStatus => ({ state: 'needs', source: 'session', ask, now: 'Accounts drafted', at: '2026-11-04T10:00:00.000Z', ...extra })
/** One decision id: held by two tasks, their asks are one decision, whatever their words. */
const ONE = { id: 'ask-acc0001', key: 'ask-acc0001' }
const child: RolledAsk = { id: 'child', title: 'Alpha stages', ask: 'Create the three alpha test accounts?', decision: ONE }

describe('foldSameAsk', () => {
  const report = { at: '2026-11-04T10:00:00.000Z' }
  const NOW = '2026-11-04T10:05:00.000Z'

  it('shows an ancestor\'s same ask as Waiting on the subtask that asks it, keeping its words', () => {
    const out = foldSameAsk('lead', { ...needs('Should we create three alpha test accounts?', { decision: ONE }), asks: [child] }, [child], { report, nowIso: NOW })
    expect(out).toMatchObject({ state: 'waiting', kind: 'task', now: 'Accounts drafted', asks: [child], sameAsk: { id: 'child', title: 'Alpha stages', at: NOW } })
    expect(out.waitingOn).toContain('Alpha stages')
    expect(out).not.toHaveProperty('ask')
    expect(out).not.toHaveProperty('source')
  })

  it('the same words, with no id both hold or under two ids, are two decisions: both show', () => {
    for (const decision of [undefined, { id: 'ask-acc0002', key: 'ask-acc0002' }]) {
      const own = needs(child.ask, decision ? { decision } : {})
      expect(foldSameAsk('lead', own, [child], { report })).toBe(own)
      expect(foldSameAsk('lead', own, [], { report, relatives: [{ ...child, createdAt: '2026-11-01T00:00:00.000Z' }], selfCreatedAt: '2026-11-03T00:00:00.000Z' })).toBe(own)
    }
  })

  it('leaves a different ask, a live prompt, a failure, a letter, a person\'s mark and every other state alone', () => {
    const other = needs('Sign in again on the dev box?')
    expect(foldSameAsk('lead', other, [child], { report })).toBe(other)
    for (const source of ['prompt', 'error', 'letter'] as const) {
      const s = needs('Create the three alpha test accounts?', { source, decision: ONE })
      expect(foldSameAsk('lead', s, [child], { report }), source).toBe(s)
    }
    const marked = needs('It was set to need you by hand: open it.', { source: undefined })
    expect(foldSameAsk('lead', marked, [{ ...child, ask: 'It was set to need you by hand: open it.' }], {})).toBe(marked)
    const working: UserStatus = { state: 'working' }
    expect(foldSameAsk('lead', working, [child], { report })).toBe(working)
    // A Board choice folds like a session's ask.
    expect(foldSameAsk('lead', needs('Create the three alpha test accounts?', { source: 'choice', decision: ONE }), [child], {})).toMatchObject({ state: 'waiting' })
  })

  it('takes explicit owner references but never lets a different label duplicate one decision id', () => {
    const differentWords = needs('Go ahead with the stage plan?')
    expect(foldSameAsk('lead', differentWords, [child], { report: { ...report, same_as: 'child' } })).toMatchObject({ state: 'waiting', sameAsk: { id: 'child' } })
    expect(foldSameAsk('lead', differentWords, [child], { report, declared: (id) => (id === 'child' ? { same_as: 'lead' } : null) }))
      .toMatchObject({ state: 'waiting', sameAsk: { id: 'child' } })
    const same = needs('Should we create three alpha test accounts?', { decision: ONE })
    expect(foldSameAsk('lead', same, [child], { report: { ...report, ask_distinct: true } })).toMatchObject({ state: 'waiting' })
    expect(foldSameAsk('lead', same, [child], { report: { ...report, ask_distinct: true }, declared: () => ({ same_as: 'lead' }) })).toMatchObject({ state: 'waiting' })
    expect(foldSameAsk('lead', same, [child], { report, declared: () => ({ ask_distinct: true }) })).toMatchObject({ state: 'waiting' })
    expect(foldSameAsk('lead', differentWords, [child], { report: { ...report, ask_distinct: true } })).toBe(differentWords)
  })

  it('keeps the fold once the subtask asks no more only when the user wrote to it after the fold', () => {
    const own = needs('Should we create three alpha test accounts?', { decision: ONE })
    const folded = foldSameAsk('lead', own, [child], { report, nowIso: NOW })
    // The user wrote to the subtask after the fold: the answer went there, until the lead reports anew.
    const after = foldSameAsk('lead', own, [], { report, prev: folded, personInputAt: () => '2026-11-04T10:06:00.000Z' })
    expect(after).toMatchObject({ state: 'waiting', kind: 'task', sameAsk: { id: 'child', answered: true } })
    expect(after.waitingOn).toContain('the same decision, answered in')
    expect(foldSameAsk('lead', own, [], { report, prev: after })).toMatchObject({ sameAsk: { answered: true } })
    expect(foldSameAsk('lead', own, [], { report: { at: '2026-11-04T12:00:00.000Z' }, prev: after })).toBe(own)
    // No word from the user (the subtask was moved away, snoozed, or asks something else): its own ask is back.
    expect(foldSameAsk('lead', own, [], { report, prev: folded })).toBe(own)
    expect(foldSameAsk('lead', own, [], { report, prev: folded, personInputAt: () => '2026-11-04T09:00:00.000Z' })).toBe(own)
    // The subtask still holds it (its turn runs on it, it is snoozed with it): the fold stays as it is.
    const held = foldSameAsk('lead', own, [], { report, prev: folded, stillAsks: (id, ask) => id === 'child' && ask === child.ask })
    expect(held).toMatchObject({ state: 'waiting', sameAsk: { id: 'child', at: NOW } })
    expect(held.sameAsk).not.toHaveProperty('answered')
    // A refold keeps the time it was first folded.
    expect(foldSameAsk('lead', own, [child], { report, prev: folded, nowIso: '2026-11-04T11:00:00.000Z' }).sameAsk?.at).toBe(NOW)
  })
})

const task = (id: string, extra: Partial<Task> = {}): Task => ({ id, title: id.toUpperCase(), phase: 'NEED_ACTION', project: 'Garden', ...extra }) as Task

describe('a fold stored by an older Walnut', () => {
  const W = 'Merge the finished pump change into the main line now?'
  const AT = '2026-12-28T09:00:00.000Z'
  const derived = { state: 'needs', source: 'session', ask: W, decision: { id: 'ask-2222', key: 'k2' } } as UserStatus
  const stored = (over: Record<string, unknown> = {}) => ({ state: 'waiting', kind: 'task', sameAsk: { id: 'one', title: 'Pump one', ask: W, key: askKey(W), stamp: `report:${AT}`, at: AT, team: true, ...over } }) as UserStatus
  const see = (prev: UserStatus, report: Record<string, unknown> = {}, ctx: Record<string, unknown> = {}) =>
    foldSameAsk('two', derived, [], { report: { at: AT, ...report } as never, prev, stillAsks: () => true, ...ctx } as never)

  it('by equal words alone it is dropped, answered there or not: the task\'s own question is on him again', () => {
    for (const over of [{}, { decision: 'ask-1111' }, { answered: true }]) expect(see(stored(over)), JSON.stringify(over)).toBe(derived)
  })

  it('it holds on what makes two asks one: an id both hold, a shared matter, a word or a pointer of either task', () => {
    const rests: Array<[string, UserStatus]> = [
      ['id', see(stored({ decision: 'ask-2222' }))],
      ['matter', see(stored({ matter: 'BED-12' }))],
      ['its own word', see(stored(), { same_as: 'one' })],
      ['its pointer', see(stored(), { decision_owner: { taskId: 'one', askKey: askKey(W) } })],
      ['the other task\'s word', see(stored(), {}, { declared: (id: string) => (id === 'one' ? { same_as: 'two' } : null) })],
    ]
    for (const [what, s] of rests) expect(s.sameAsk, what).toMatchObject({ id: 'one' })
  })

  it('one this build makes says so, and outlives the record that made it', () => {
    const asks = [{ id: 'one', title: 'Pump one', ask: W, decision: { id: 'ask-2222', key: 'k2' } }]
    const made = foldSameAsk('two', derived, asks as never, { report: { at: AT } as never })
    expect(made.sameAsk).toMatchObject({ id: 'one', said: true })
    expect(see(made).sameAsk).toMatchObject({ id: 'one' })
  })
})

describe('an answer to one decision in the words of another', () => {
  const W = 'Merge the finished gate change into the main line now?'
  const answer = (askId?: string) => ({ key: askKey(W), ask: W, text: 'Yes', by: 'lead', byTitle: 'Lead', at: new Date().toISOString(), ...(askId ? { askId } : {}) })
  it('two ids that differ: no words are read; an id missing on either side: the same words count', () => {
    expect(answerHolds(answer('ask-1111'), W, Date.now(), { id: 'ask-2222' })).toBe(false)
    expect(answerHolds(answer('ask-1111'), W, Date.now(), { id: 'ASK-1111' })).toBe(true)
    expect(answerHolds(answer('ask-1111'), W)).toBe(true)
    expect(answerHolds(answer(), W, Date.now(), { id: 'ask-2222' })).toBe(true)
  })
  it('a report\'s id goes with its own question alone', () => {
    const report = { ask: W, ask_id: 'ask-2222' }
    expect(answerContextOf(report).id).toBe('ask-2222')
    expect(answerContextOf(report, undefined, 'Paint the shed door green this week?').id).toBeUndefined()
  })
  it('close words, a part of it, or the same words in another order are a question of their own', () => {
    for (const [was, now] of [
      [W, 'Please merge the finished gate change into the main line now?'],
      [W, 'Merge the finished gate change?'],
      ['Move the pots from the shed to the porch?', 'Move the pots to the shed from the porch?'],
      ['Mend the gate, and paint the fence?', 'Paint the fence?'],
    ]) {
      const a = { ...answer(), ask: was!, key: askKey(was) }
      expect(answerHolds(a, now), now).toBe(false)
      expect(answerHolds({ ...a, askId: 'ask-1111' }, now, Date.now(), { id: 'ask-1111' }), `${now}: an id kept from the words`).toBe(false)
    }
    expect(answerHolds(answer(), `  ${W.toUpperCase().replace(' ', '\n ')}`)).toBe(true)
  })
  it('word for word sets case, spaces and punctuation aside, and drops or moves no word', () => {
    for (const [a, b] of [
      ['Mend the garden gate before the rain?', 'Mend the garden gate before the rain'],
      ['Mend the garden gate before the rain?', 'mend the  garden gate\nbefore the rain!'],
      ['Mend the "garden" gate, before the rain?', 'Mend the garden gate before the rain.'],
      ['Mend the gate (the small one) \u2014 now?', 'Mend the gate the small one now?!'],
      ['Mend Ann\u2019s gate?', "Mend Ann's gate"],
      // Chinese, its marks full-width or left out: "Mend the garden gate, all right?"
      ['\u4fee\u82b1\u56ed\u7684\u95e8\uff0c\u597d\u5417\uff1f', '\u4fee\u82b1\u56ed\u7684\u95e8 \u597d\u5417'],
      ['\u4fee\u82b1\u56ed\u7684\u95e8\uff0c\u597d\u5417\uff1f', '\u4fee\u82b1\u56ed\u7684\u95e8\u597d\u5417?'],
    ]) expect(askedInWords(a, b), `${a} | ${b}`).toBe(true)
    for (const [a, b] of [
      ['Mend the garden gate?', 'Please mend the garden gate?'],
      ['Mend the garden gate?', 'Mend a garden gate?'],
      ['Mend the garden gate?', 'Mend the gate garden?'],
      ['Mend the garden gate?', 'Mend the garden gates?'],
      // A mark that says a value or sits inside a word is no punctuation of the sentence.
      ['Keep the greenhouse at -5?', 'Keep the greenhouse at 5?'],
      ['Water 50% of the beds?', 'Water 50 of the beds?'],
      ['Dig the pond 1.5 metres deep?', 'Dig the pond 15 metres deep?'],
      ['Water at 10:30?', 'Water at 1030?'],
      ['Plant row C#?', 'Plant row C?'],
      ['?', '!'], ['', ''],
    ]) expect(askedInWords(a, b), `${a} | ${b}`).toBe(false)
  })
  it('an answer holds, is kept once and is taken back whatever the punctuation; one more word or another order is another question', () => {
    const bare = W.replace('?', ''), loud = W.replace('?', '!')
    const gone = { ...answer('ask-1111'), at: '2026-11-01T00:00:00.000Z', withdrawn: true as const }
    const back = (ask: string) => [{ key: askKey(ask), ask, text: 'x', answeredBy: 'a', answeredByTitle: 'A', answeredAt: gone.at, by: 'b', byTitle: 'B', at: gone.at, needsAgain: true, told: 'now' as const }]
    for (const now of [bare, loud]) {
      expect(answerHolds(answer('ask-1111'), now, Date.now(), { id: 'ask-1111' }), now).toBe(true)
      expect(answerHolds(gone, now), now).toBe(true)
      expect(keptAnswers([answer()], { ...answer(), ask: now }), now).toHaveLength(1)
      expect(withdrawnAtOf(back(W), now), now).toBe(gone.at)
    }
    for (const now of [`Please ${W}`, 'Merge the finished gate change now into the main line?']) {
      expect(answerHolds(answer('ask-1111'), now, Date.now(), { id: 'ask-1111' }), now).toBe(false)
      expect(answerHolds(gone, now), now).toBe(false)
      expect(keptAnswers([answer()], { ...answer(), ask: now }), now).toHaveLength(2)
      expect(withdrawnAtOf(back(W), now), now).toBeNull()
    }
  })
  it('the id a session names, or a fold keeps, holds in any words, until a new fact is named', () => {
    const asked = 'Shall the gate go in with the rest?'
    const a = { ...answer('ask-1111'), decisionKey: 'ask-1111|r0|d|' }
    const now = { state: 'needs', ask: asked, ask_id: 'ask-1111', at: a.at } as const
    expect(answerFor([a], asked, Date.now(), answerContextOf({ ...now, ask_said: true } as never))).toBe(a)
    expect(answerFor([a], asked, Date.now(), answerContextOf(now as never))).toBeNull()
    expect(answerFor([a], asked, Date.now(), answerContextOf({ ...now, ask_said: true, ask_rev: 1 } as never))).toBeNull()
    // The report asks something else by now: the id alone says it.
    expect(answerFor([a], asked, Date.now(), answerContextOf({ ...now, ask_id: 'ask-2222' } as never, undefined, asked, 'ask-1111'))).toBe(a)
    expect(answerFor([a], asked, Date.now(), answerContextOf({ ...now, ask_id: 'ask-2222' } as never, undefined, asked, 'ask-3333'))).toBeNull()
  })
  it('a decision named by its id holds by it while the report still carries that id, until a new fact is named', () => {
    const asked = 'Shall the gate go in with the rest?'
    const a = { ...answer('ask-1111'), decisionKey: 'ask-1111|r0|d|' }
    const now = { state: 'needs', ask: asked, ask_id: 'ask-1111', at: a.at } as const
    expect(answerFor([a], asked, Date.now(), answerContextOf(now as never, undefined, asked, 'ask-1111'))).toBe(a)
    expect(answerFor([a], asked, Date.now(), answerContextOf({ ...now, ask_rev: 1 } as never, undefined, asked, 'ask-1111'))).toBeNull()
  })
  it('both answers are kept: the first is not pushed out by the second one\'s equal words', () => {
    expect(keptAnswers([answer('ask-1111')], answer('ask-2222')).map((a) => a.askId)).toEqual(['ask-1111', 'ask-2222'])
    expect(keptAnswers([answer('ask-1111')], answer('ask-1111'))).toHaveLength(1)
    const close = { ...answer(), ask: 'Merge the finished gate change into this main line now?' }
    expect(keptAnswers([close], answer())).toHaveLength(2)
  })
  it('a second answer to one decision replaces the first in other words too, so taking it back asks him again', () => {
    const asked = 'Please merge the finished gate change into this main line now?'
    const first = { ...answer('ask-1111'), decisionKey: 'ask-1111|r0|d|' }
    const second = { ...first, key: askKey(asked), ask: asked, text: 'No', askId: 'ASK-1111' }
    const kept = keptAnswers([first], second)
    expect(kept.map((a) => a.text)).toEqual(['No'])
    const status = { state: 'needs', source: 'session', ask: asked, decision: { id: 'ask-1111', key: 'ask-1111|r0|d|', said: true } } as const
    expect(answeredAbove(status as never, kept).state).toBe('waiting')
    expect(answeredAbove(status as never, kept.filter((a) => a.text !== 'No'))).toBe(status)
    // One he withdrew for good stays beside a plain answer to it.
    expect(keptAnswers([{ ...first, withdrawn: true as const }], second).map((a) => a.text)).toEqual(['Yes', 'No'])
  })
  it('it settles what a close left for him in the same words alone; one an older Walnut settled by close words opens again with it', () => {
    const owedOf = (ask: string, settled?: object) => ({ owed: { at: '2026-12-28T09:00:00.000Z', ask, items: [ask], ...(settled ? { settled } : {}) } }) as never
    expect(answeredHold(owedOf(W), answer())).toMatchObject({ result_report: { owed: { settled: { by: 'task:lead', how: 'taken' } } } })
    const close = 'Merge the finished gate change into the main line now, before the rain?'
    expect(answeredHold(owedOf(close), answer())).toEqual({})
    const { settled } = (answeredHold(owedOf(W), answer()) as { result_report: { owed: { settled: object } } }).result_report.owed
    expect(unansweredHold(owedOf(close, settled), answer())).toMatchObject({ result_report: { owed: expect.not.objectContaining({ settled: expect.anything() }) } })
    expect(unansweredHold(owedOf(close, settled), { ...answer(), text: 'No' })).toEqual({})
  })
})

describe('the tree around a task', () => {
  const tasks = [
    task('vp', { org_role: 'lead', project: 'Garden', user_status: { state: 'waiting' } }),
    task('lead', { parent_task_id: 'top', user_status: needs('Should we create three alpha test accounts?') }),
    task('top', { project: 'Garden', user_status: needs('Pick a launch date?') }),
    task('child', { parent_task_id: 'lead', user_status: needs('Create the three alpha test accounts?') }),
    task('grand', { parent_task_id: 'child', user_status: needs('Rename the stage?') }),
    task('done', { parent_task_id: 'lead', phase: 'COMPLETE', user_status: needs('Old?') }),
    task('elsewhere', { project: 'Orchard', user_status: needs('Should we create three alpha test accounts?') }),
  ]

  it('walks up the leader chain and down every level, and a lead\'s team too', () => {
    expect(treeAround('child', tasks).map((a) => `${a.task.id}:${a.relation}`).sort()).toEqual(['grand:descendant', 'lead:ancestor', 'top:ancestor'])
    expect(treeAround('vp', tasks).map((a) => a.task.id).sort()).toEqual(['child', 'done', 'grand', 'lead', 'top'])
  })

  it('the status question lists every open ask around it, ancestors\' and letters too', () => {
    const letters = [{ id: 'lt-1', subject: 'Pick a launch date for the alpha', taskId: 'top' }, { id: 'lt-2', subject: 'Unrelated', taskId: 'elsewhere' }]
    expect(treeAsksOf('lead', tasks, letters).map((a) => `${a.taskId}:${a.where}:${a.relation}`)).toEqual(['child:status:descendant', 'grand:status:descendant', 'top:status:ancestor', 'top:letter:ancestor'])
    expect(treeAsksOf('child', tasks, []).map((a) => a.taskId)).toEqual(['grand', 'lead', 'top'])
    // Not what one left for him at its own close: no other task's question is that.
    const left = tasks.map((t) => (t.id === 'lead' ? { ...t, user_status: { ...t.user_status, heldAsk: true } } as Task : t))
    expect(treeAsksOf('child', left, []).map((a) => a.taskId)).toEqual(['grand', 'top'])
  })

  it('the refusal of an ask about another team\'s matter names that task, the matter and where he answers it', () => {
    const said = sameMatterMessage({ taskId: 'other', title: 'Pond liner', ask: 'Order the liner?', where: 'status', relation: 'elsewhere', matter: 'jira:POND-12' } as never, 'letter')
    expect(said).toMatch(/^Not sent: "Pond liner" \(other\), in another team, already asks the user about /)
    expect(said).toContain('"Order the liner?"')
    expect(said).toContain('same_ask_reason')
  })

  it('takes a reason of ten characters or more, and none shorter', () => {
    expect(sameAskReasonOf({ same_ask_reason: 'short' })).toBe('')
    expect(sameAskReasonOf({ same_ask_reason: '  a different account set  ' })).toBe('a different account set')
  })
})

describe('the turn-end report', () => {
  const base = 'FOR_USER_STATE: needs-you\nFOR_USER_ASK: Create the accounts?\nFOR_USER_ASK_OWN: spending: it creates paid accounts\n'
  it('reads FOR_USER_ASK_SAME as the task it is the same as, or a different decision', () => {
    expect(readStatusReport(`${base}FOR_USER_ASK_SAME: [abcd1234-5678]\nFOR_USER_NOW: drafted`)).toMatchObject({ state: 'needs', same_as: 'abcd1234-5678', now: 'drafted' })
    expect(readStatusReport(`${base}FOR_USER_ASK_SAME: [abcd1234-5678] Alpha stages (your subtask)\n`)).toMatchObject({ same_as: 'abcd1234-5678' })
    expect(readStatusReport(`${base}FOR_USER_ASK_SAME: different\n`)).toMatchObject({ ask_distinct: true })
    const plain = readStatusReport(`${base}FOR_USER_ASK_SAME: none\n`)!
    expect(plain).not.toHaveProperty('same_as')
    expect(plain).not.toHaveProperty('ask_distinct')
    expect(plain.ask).toBe('Create the accounts?')
  })

  it.each([
    ['different from th-7e4a0001', true], ['"different" from abcd1234-5678', true], ['**different**, th-7e4a0001 is about gravel', true],
    ['none: th-7e4a0001 is about gravel', false], ['None of these (lt-20260101-abcdef, rq-0123456789ab)', false],
  ])('a line that opens with its word on them all names no place, whatever id follows: %s', (line, distinct) => {
    const r = readStatusReport(`${base}FOR_USER_ASK_SAME: ${line}\n`)!
    expect(r).not.toHaveProperty('same_as')
    expect(r).not.toHaveProperty('same_as_request')
    expect(!!r.ask_distinct).toBe(distinct)
    expect(r.ask).toBe('Create the accounts?')
  })
})

describe('askKey', () => {
  it('folds case, width and spacing', () => {
    expect(askKey('  Create   THE accounts? ')).toBe(askKey('create the accounts'))
  })
})

// ── Teammates beside each other (2026-11-04, a VP's reflection: a lead and the review task beside
// it asked the user the same design decision with opposite picks) ──

describe('foldSameAsk beside it in its team', () => {
  const report = { at: '2026-11-04T10:00:00.000Z' }
  const NOW = '2026-11-04T10:05:00.000Z'
  const ASK = 'Should the handler wait for the plugin rollout?'
  const ONE_R = { id: 'ask-roll001', key: 'ask-roll001' }
  const sib = { id: 'sib', title: 'CR reviews', ask: 'Should the handler wait for the plugin rollout', decision: ONE_R, createdAt: '2026-11-01T00:00:00.000Z' }

  it('a newcomer asking what a teammate already shows waits on it', () => {
    const out = foldSameAsk('lead', needs(ASK, { decision: ONE_R }), [], { report, nowIso: NOW, relatives: [sib], selfCreatedAt: '2026-11-03T00:00:00.000Z' })
    expect(out).toMatchObject({ state: 'waiting', kind: 'task', sameAsk: { id: 'sib', team: true, at: NOW } })
    expect(out.waitingOn).toMatch(/^the same decision in "CR reviews", beside it in its team/)
  })

  it('of two that both show it, the older keeps it and the newer waits, never both', () => {
    const shown = (id: string) => ({ state: 'needs' as const, source: 'session' as const, ask: ASK })
    const older = foldSameAsk('old', needs(ASK, { decision: ONE_R }), [], { report, prev: shown('old'), relatives: [{ ...sib, id: 'new', createdAt: '2026-11-03T00:00:00.000Z' }], selfCreatedAt: '2026-11-01T00:00:00.000Z' })
    expect(older.state).toBe('needs')
    const newer = foldSameAsk('new', needs(ASK, { decision: ONE_R }), [], { report, prev: shown('new'), relatives: [{ ...sib, id: 'old', createdAt: '2026-11-01T00:00:00.000Z' }], selfCreatedAt: '2026-11-03T00:00:00.000Z' })
    expect(newer).toMatchObject({ state: 'waiting', sameAsk: { id: 'old', team: true } })
  })

  it('keeps one holder for one decision id even when a teammate labels it different', () => {
    const other = needs('Do we block the deploy until the CRD is ready?')
    expect(foldSameAsk('lead', other, [], { report: { ...report, same_as: 'sib' }, relatives: [sib] })).toMatchObject({ state: 'waiting', sameAsk: { id: 'sib' } })
    expect(foldSameAsk('lead', other, [], { report, relatives: [sib], declared: (id) => (id === 'sib' ? { same_as: 'lead' } : null) })).toMatchObject({ sameAsk: { id: 'sib' } })
    expect(foldSameAsk('lead', needs(ASK, { decision: ONE_R }), [], { report: { ...report, ask_distinct: true }, relatives: [sib] }).state).toBe('waiting')
    expect(foldSameAsk('lead', needs(ASK, { decision: ONE_R }), [], { report, relatives: [sib], declared: () => ({ ask_distinct: true }) }).state).toBe('waiting')
    expect(foldSameAsk('lead', needs('Rename the stage?'), [], { report, relatives: [sib] }).state).toBe('needs')
  })

  it('a subtask below it wins over a teammate beside it', () => {
    const below: RolledAsk = { id: 'kid', title: 'Kid', ask: ASK, decision: ONE_R }
    expect(foldSameAsk('lead', needs(ASK, { decision: ONE_R }), [below], { report, relatives: [sib] }).sameAsk).toMatchObject({ id: 'kid' })
  })

  it('a teammate asking what a lead, VP or Main already answered beside it reads it answered at once', () => {
    const shown = { state: 'needs' as const, source: 'session' as const, ask: ASK }
    const out = foldSameAsk('late', needs(ASK, { decision: ONE_R }), [], { report, prev: shown, relatives: [{ ...sib, answered: true }], selfCreatedAt: '2026-10-01T00:00:00.000Z' })
    expect(out).toMatchObject({ state: 'waiting', sameAsk: { id: 'sib', team: true, answered: true } })
  })

  it('stays answered once a lead, VP or Main answered the teammate\'s ask there', () => {
    const folded = foldSameAsk('lead', needs(ASK, { decision: ONE_R }), [], { report, nowIso: NOW, relatives: [sib] })
    expect(foldSameAsk('lead', needs(ASK, { decision: ONE_R }), [], { report, prev: folded, answeredAt: () => '2026-11-04T10:30:00.000Z' })).toMatchObject({ state: 'waiting', sameAsk: { id: 'sib', answered: true } })
    expect(foldSameAsk('lead', needs(ASK, { decision: ONE_R }), [], { report, prev: folded, answeredAt: () => '2026-11-04T09:00:00.000Z' }).state).toBe('needs')
  })

  it('an answer taken back there (sessions/ask-withdraw.ts): a teammate that read it answered reads it so no more: its own ask returns, or folds open while that task asks again', () => {
    const folded = foldSameAsk('lead', needs(ASK, { decision: ONE_R }), [], { report, nowIso: NOW, relatives: [sib] })
    const answered = foldSameAsk('lead', needs(ASK, { decision: ONE_R }), [], { report, prev: folded, answeredAt: () => '2026-11-04T10:30:00.000Z' })
    expect(answered).toMatchObject({ sameAsk: { answered: true } })
    // The answer was taken back after the fold: no evidence left, its own ask is back.
    const taken = () => '2026-11-04T11:00:00.000Z'
    expect(foldSameAsk('lead', needs(ASK, { decision: ONE_R }), [], { report, prev: answered, withdrawnAt: taken }).state).toBe('needs')
    // That task asks it again: still one ask, shown there, open.
    const open = foldSameAsk('lead', needs(ASK, { decision: ONE_R }), [], { report, prev: answered, withdrawnAt: taken, stillAsks: () => true })
    expect(open).toMatchObject({ state: 'waiting', sameAsk: { id: 'sib' } })
    expect(open.sameAsk?.answered).toBeUndefined()
    // The user answered there after the withdrawal: answered again.
    expect(foldSameAsk('lead', needs(ASK, { decision: ONE_R }), [], { report, prev: answered, withdrawnAt: taken, personInputAt: () => '2026-11-04T11:30:00.000Z' }))
      .toMatchObject({ sameAsk: { answered: true } })
    // A withdrawal from before the fold says nothing about it.
    expect(foldSameAsk('lead', needs(ASK, { decision: ONE_R }), [], { report, prev: answered, withdrawnAt: () => '2026-11-01T00:00:00.000Z' })).toMatchObject({ sameAsk: { answered: true } })
  })

  it('withdrawnAtOf reads the task\'s own withdrawals of that ask, the newest', () => {
    const w = (at: string, ask: string, via?: { id: string; title: string }) => ({ key: askKey(ask), ask, text: 'x', answeredBy: 'a', answeredByTitle: 'A', answeredAt: at, by: 'b', byTitle: 'B', at, needsAgain: true, told: 'now' as const, ...(via ? { via } : {}) })
    expect(withdrawnAtOf([w('2026-11-01T00:00:00.000Z', ASK), w('2026-11-02T00:00:00.000Z', ASK)], ASK)).toBe('2026-11-02T00:00:00.000Z')
    expect(withdrawnAtOf([w('2026-11-02T00:00:00.000Z', 'Rename the pear bucket to plum now?')], ASK)).toBeNull()
    // One told to a teammate is not that task's own.
    expect(withdrawnAtOf([w('2026-11-02T00:00:00.000Z', ASK, { id: 'x', title: 'X' })], ASK)).toBeNull()
  })

  it('withdrawnAtOf: an answer taken back to one question is none taken back to a part of it, or to one in close words', () => {
    const at = '2026-11-02T00:00:00.000Z'
    const w = (ask: string, askId?: string) => [{ key: askKey(ask), ask, text: 'x', answeredBy: 'a', answeredByTitle: 'A', answeredAt: at, by: 'b', byTitle: 'B', at, needsAgain: true, told: 'now' as const, ...(askId ? { askId } : {}) }]
    const BOTH = 'Mend the garden gate and paint the shed door green?'
    expect(withdrawnAtOf(w(BOTH), 'Paint the shed door green?')).toBeNull()
    expect(withdrawnAtOf(w(BOTH), 'Mend the garden gate and paint the shed door green before the winter rain?')).toBeNull()
    // Its words, or their key (all a pointer keeps); a question with no word of its own by its words alone.
    expect(withdrawnAtOf(w(BOTH), ` ${BOTH.toUpperCase()}`)).toBe(at)
    expect(withdrawnAtOf(w(BOTH), askKey(BOTH))).toBe(at)
    expect(withdrawnAtOf(w('Should we do it?'), 'Is it ok now?')).toBeNull()
    expect(withdrawnAtOf(w('Should we do it?'), 'Should we do it?')).toBe(at)
    // Both ids: they decide alone.
    expect(withdrawnAtOf(w(BOTH, 'ask-1111'), 'Paint the shed door green?', 'ASK-1111')).toBe(at)
    expect(withdrawnAtOf(w(BOTH, 'ask-1111'), BOTH, 'ask-2222')).toBeNull()
    expect(withdrawnAtOf(w(BOTH, 'ask-1111'), null, 'ask-1111')).toBe(at)
    expect(withdrawnAtOf(w(BOTH), null)).toBeNull()
  })
})

describe('the teams a task is in', () => {
  const at = (n: number) => `2026-11-0${n}T00:00:00.000Z`
  const tasks = [
    task('main', { org_role: 'main', project: '' }),
    task('vp', { org_role: 'lead', project: 'Garden', org_leads: ['Orchard'], parent_task_id: 'main' }),
    task('a', { project: 'Garden', created_at: at(1) }),
    task('a1', { project: 'Garden', parent_task_id: 'a', created_at: at(2) }),
    task('a2', { project: 'Garden', parent_task_id: 'a', created_at: at(3) }),
    task('b', { project: 'Garden', created_at: at(4) }),
    task('o', { project: 'Orchard', created_at: at(5) }),
    task('w', { project: 'Garden', parent_task_id: 'vp', created_at: at(6) }),
    task('x', { project: 'Meadow', created_at: at(7) }),
    task('y', { project: 'Meadow', created_at: at(8) }),
    task('i1', { project: '', created_at: at(1) }),
    task('i2', { project: '', created_at: at(2) }),
    task('done', { project: 'Garden', phase: 'COMPLETE' }),
  ]
  const of = teammatesIndex(tasks)
  const ids = (id: string) => of(tasks.find((t) => t.id === id)!).map((t) => t.id)

  it('siblings, cousins and a VP\'s other project are teammates; a leader and its subtasks are not', () => {
    expect(ids('a1')).toEqual(['a2', 'b', 'o', 'w'])
    expect(ids('a')).toEqual(['b', 'o', 'w'])
    expect(ids('o')).toEqual(['a', 'a1', 'a2', 'b', 'w'])
  })

  it('a project with no lead teams only under one top-level task; the Inbox and Main are no team', () => {
    expect(ids('x')).toEqual([])
    expect(ids('i1')).toEqual([])
    expect(of(tasks[0]!)).toEqual([])
    expect(teamKeysOf(tasks.find((t) => t.id === 'w')!, new Map(tasks.map((t) => [t.id, t])), tasks.filter((t) => t.org_role === 'lead'))).toEqual(['lead:vp', 'root:w'])
  })

  it('the status question reads the teammates too', () => {
    const asking = tasks.map((t) => (t.id === 'b' ? { ...t, user_status: needs('Should the handler wait for the plugin rollout?') } : t))
    expect(treeAround('a1', asking).find((r) => r.task.id === 'b')?.relation).toBe('team')
    expect(treeAsksOf('a1', asking, []).find((a) => a.taskId === 'b')).toMatchObject({ relation: 'team' })
    expect(relativeAsksIndex(asking)(asking.find((t) => t.id === 'o')!)).toEqual([{ id: 'b', title: 'B', ask: 'Should the handler wait for the plugin rollout?', createdAt: at(4) }])
  })
})

describe('an ask answered above it', () => {
  const answer = { key: askKey('Wait for the rollout before the next stage?'), ask: 'Wait for the rollout before the next stage?', text: 'Yes, wait up to ten minutes.', by: 'main', byTitle: 'Main', at: '2026-11-04T10:00:00.000Z' }
  const NOW = Date.parse('2026-11-04T11:00:00.000Z')

  it('is no longer Needs you while the task asks the same, and says who answered', () => {
    const out = answeredAbove(needs('Wait for the rollout before the next stage?'), answer, NOW)
    expect(out).toMatchObject({ state: 'waiting', kind: 'task', answeredFor: { by: 'main', byTitle: 'Main' } })
    expect(out.waitingOn).toContain('answered by Main for you')
  })

  it('leaves a different ask, a Board choice, a prompt, an old answer and no answer alone', () => {
    const other = needs('Rename the stage?')
    expect(answeredAbove(other, answer, NOW)).toBe(other)
    for (const source of ['choice', 'prompt', 'error', 'letter'] as const) {
      const s = needs('Wait for the rollout before the next stage?', { source })
      expect(answeredAbove(s, answer, NOW), source).toBe(s)
    }
    const s = needs('Wait for the rollout before the next stage?')
    expect(answeredAbove(s, answer, NOW + 8 * 24 * 3600_000)).toBe(s)
    expect(answeredAbove(s, null, NOW)).toBe(s)
  })

  it('only a task it is under, its lead or VP, or Main may answer it', () => {
    const org = [
      task('main', { org_role: 'main' }),
      task('vp', { org_role: 'lead', project: 'Garden' }),
      task('top', { project: 'Garden' }),
      task('kid', { project: 'Garden', parent_task_id: 'top' }),
      task('peer', { project: 'Garden' }),
      task('far', { project: 'Orchard' }),
      task('vp2', { org_role: 'lead', project: 'Orchard' }),
    ]
    const t = (id: string) => org.find((x) => x.id === id)!
    expect(standsAbove(t('top'), t('kid'), org)).toBe(true)
    expect(standsAbove(t('vp'), t('kid'), org)).toBe(true)
    expect(standsAbove(t('main'), t('far'), org)).toBe(true)
    expect(standsAbove(t('peer'), t('kid'), org)).toBe(false)
    expect(standsAbove(t('kid'), t('top'), org)).toBe(false)
    expect(standsAbove(t('vp2'), t('kid'), org)).toBe(false)
  })
})
