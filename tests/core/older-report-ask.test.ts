/**
 * An ask whose report is not of the task's latest turn still stands (user-status.ts askingReportOf), and so does
 * all its report says of it: the place it was left to, his answer there, that it is another decision. Never of
 * anything else the task shows: what it left for him when it tried to close (heldAsk) is no report's question, so
 * nothing said of a question hides it, and no task that left its question to that one waits behind it.
 */
import { describe, it, expect } from 'vitest'
import { statusOf, childrenByParent, completeStatusFacts, type StatusFacts } from '../../src/core/user-status-sync.js'
import { exactWords } from '../../src/core/same-ask.js'
import type { Task } from '../../src/core/types.js'
import type { UserStatus } from '../../src/core/user-status.js'

const at = (time: string): string => `2026-11-04T${time}:00.000Z`
const NOW = Date.parse(at('12:00'))
const ASK = 'Which seed tray goes on the kitchen sill?'
const LEFT = 'Left for you when this task was closed: order the twine by Friday'

/** A task whose phase moved at 11:00, after every report here: a turn since wrote none. */
const task = (id: string, over: object = {}): Task => ({ id, title: id, phase: 'NEED_ACTION', project: 'Garden', status: 'todo', created_at: at('00:00'), phase_changed_at: at('11:00'), session_id: `sid-${id}`, ...over }) as unknown as Task
const asks = (over: object = {}) => ({ state: 'needs', ask: ASK, ask_own: { kind: 'user_own', why: 'He picks the tray' }, at: at('09:00'), rule: 2, ...over })
const works = { state: 'working', now: 'Sowing the beans', at: at('10:30'), rule: 2 }
const pointer = (over: object = {}) => ({ taskId: 'tray', askKey: exactWords(ASK), at: at('09:00'), told_at: at('10:00'), ...over })
const root = task('root', { phase: 'IN_PROGRESS', status_report: works })
const tray = (over: object = {}): Task => task('tray', { parent_task_id: 'root', phase: 'IN_PROGRESS', status_report: works, ...over })
const sill = (report: object, over: object = {}): Task => task('sill', { parent_task_id: 'root', status_report: report, ...over })

/** `person`: when he last wrote to a task; `running`: the tasks in a turn. */
function shown(tasks: Task[], id = 'sill', person: Record<string, string> = {}, running: string[] = []): UserStatus {
  const facts = { sessions: new Map(), letters: new Map(), choices: new Map(), requestsFrom: new Map(), triggers: new Map(), schedules: new Map(), titles: new Map(), sessionsOf: new Map() } as unknown as StatusFacts
  for (const t of tasks) {
    facts.sessions.set(t.session_id!, { processStatus: running.includes(t.id) ? 'running' : 'stopped', taskId: t.id, startedAt: at('08:00') } as never)
    facts.sessionsOf.set(t.id, [t.session_id!])
  }
  completeStatusFacts(facts, tasks)
  facts.personInputAt = new Map(Object.entries(person))
  return statusOf(tasks.find((t) => t.id === id)!, facts, childrenByParent(tasks), NOW).status
}

const hold = (over: object = {}) => ({ result_report: { owed: { items: ['You: order the twine by Friday'], ask: LEFT, at: at('11:00'), by: 'task:sill', told: ['sill'], ...over }, via: 'complete', at: at('11:00') } })
const held = hold()

describe('what a task left for him at its close, beside a question it left to another task', () => {
  const places: Array<[string, Task, object]> = [
    ['he answered there', tray(), pointer()],
    ['it still asks him there', tray({ phase: 'NEED_ACTION', phase_changed_at: at('08:00'), status_report: asks(), user_status: { state: 'needs', source: 'session', ask: ASK, at: at('09:00') } }), pointer({ told_at: undefined })],
  ]
  it.each(places)('reads Needs you in its own words: %s', (_how, holder, ref) => {
    expect(shown([root, holder, sill(asks({ same_as: 'tray', decision_owner: ref }), held)])).toMatchObject({ state: 'needs', ask: LEFT, heldAsk: true })
  })
  it.each(places)('and so while the report is of its latest turn, with no word of the question that waits there: %s', (_how, holder, ref) => {
    const s = shown([root, holder, sill(asks({ at: at('11:05'), same_as: 'tray', decision_owner: ref }), held)])
    expect(s).toMatchObject({ state: 'needs', ask: LEFT, heldAsk: true })
    expect([s.sameAsk, s.line, s.askForm, s.decision]).toEqual([undefined, undefined, undefined, undefined])
  })
  const answer = (ask: string) => ({ asks_answered: [{ key: exactWords(ask), ask, text: 'The tin one', by: 'root', byTitle: 'root', at: at('11:20') }] })
  it('and so when the question of its latest report was answered for him, whatever the two have in common', () => {
    expect(shown([root, sill(asks({ at: at('11:05') }), { ...held, ...answer(ASK) })])).toMatchObject({ state: 'needs', ask: LEFT, heldAsk: true })
    const both = `Left for you when this task was closed: ${ASK} And order the twine by Friday`
    expect(shown([root, sill(asks(), { ...hold({ items: [`You: ${ASK} And order the twine by Friday`], ask: both }), ...answer(ASK) })])).toMatchObject({ state: 'needs', ask: both, heldAsk: true })
  })
  it('and speaks after a question of its latest report that nobody took', () => {
    expect(shown([root, sill(asks({ at: at('11:05') }), held)])).toMatchObject({ state: 'needs', ask: ASK })
  })
  it('stands though a teammate said in its report that its own question is this task\'s', () => {
    const mate = tray({ created_at: '2026-11-03T00:00:00.000Z', phase: 'NEED_ACTION', status_report: asks({ same_as: 'sill' }), user_status: { state: 'needs', source: 'session', ask: ASK, at: at('09:00') } })
    expect(shown([root, mate, sill(asks({ ask: 'Which pot holds the basil?' }), held)])).toMatchObject({ state: 'needs', ask: LEFT })
  })
})

describe('the task it left its question to shows what that one left for him at its own close', () => {
  const MINE = 'Which tray for the kitchen sill?'
  const shows = (t: Task, running: string[] = [], over: object = {}): Task => ({ ...t, user_status: { ...shown([root, t], t.id, {}, running), ...over } }) as Task
  const trayHeld = (id?: string, over: object = {}): Task => tray({ phase: 'NEED_ACTION', status_report: asks(id ? { ask_id: id } : {}), ...held, ...over })
  /** The other thing alone is left there: its own question gave way to a report that asks nothing. */
  const trayLeft = (id?: string, over: object = {}): Task => trayHeld(id, { status_report: works, ...over })
  const left = (id?: string, over: object = {}) => asks({ ask: MINE, same_as: 'tray', decision_owner: pointer({ told_at: undefined, ...(id ? { decisionId: id } : {}) }), ...over })
  it.each<[string, string | undefined, string]>([
    ['a decision id', 'ask-bbbb', '09:00'], ['no id', undefined, '09:00'], ['a decision id, its report of the latest turn', 'ask-bbbb', '11:05'],
  ])('it goes on waiting while its question stands there, and once the other thing alone is left it asks itself, and what he says of that is no answer to it: %s', (_how, id, reported) => {
    const there = shows(trayHeld(id)), holder = shows(trayLeft(id))
    expect(there.user_status).toMatchObject({ ask: ASK, actions: [{ summary: ASK, also: ['order the twine by Friday'] }] })
    expect(there.user_status!.heldAsk).toBeUndefined()
    expect(holder.user_status).toMatchObject({ ask: LEFT, heldAsk: true })
    const mine = sill(left(id, { at: at(reported) }))
    expect(shown([root, there, mine])).toMatchObject({ state: 'waiting', sameAsk: { id: 'tray', ask: ASK } })
    mine.user_status = shown([root, shows(trayHeld(id, { result_report: undefined })), mine])
    expect(mine.user_status.sameAsk, 'it waited there before').toMatchObject({ id: 'tray', ask: ASK })
    mine.user_status = shown([root, holder, mine])
    expect(mine.user_status).toMatchObject({ state: 'needs', ask: MINE })
    // He answers only that, and the other task goes on: in the turn his words start, and once it is over.
    const person = { tray: at('11:30') }
    const turn = shows(trayLeft(id, { phase: 'IN_PROGRESS', phase_changed_at: at('11:30') }), ['tray'])
    expect(turn.user_status!.state).toBe('working')
    mine.user_status = shown([root, turn, mine], 'sill', person, ['tray'])
    expect(mine.user_status).toMatchObject({ state: 'needs', ask: MINE })
    const after = tray({ status_report: { ...works, at: at('11:40') }, phase_changed_at: at('11:30'), user_status: { state: 'working' }, ...hold({ settled: { at: at('11:35'), how: 'taken' } }) })
    expect(shown([root, after, mine], 'sill', person)).toMatchObject({ state: 'needs', ask: MINE })
  })
  it('put aside until a day, it carries the question no more than when it shows', () => {
    const holder = trayLeft('ask-bbbb', { start_date: '2026-11-09' })
    const asleep = { ...holder, user_status: shown([root, holder], 'tray') } as Task
    expect(asleep.user_status).toMatchObject({ state: 'waiting', snoozed: { ask: LEFT } })
    expect(shown([root, asleep, sill(left('ask-bbbb'))])).toMatchObject({ state: 'needs', ask: MINE })
  })
  it.each([['by its decision id', 'ask-bbbb'], ['by its words', undefined]])('it goes on waiting where that task left the question in its turn: %s', (_how, id) => {
    const bench = task('bench', { parent_task_id: 'root', phase_changed_at: at('08:00'), status_report: asks({ ask_id: 'ask-cccc' }), user_status: { state: 'needs', source: 'session', ask: ASK, decision: { id: 'ask-cccc', key: 'ask-cccc' }, at: at('09:00') } })
    const between = trayHeld(id, { status_report: asks({ ...(id ? { ask_id: id } : {}), same_as: 'bench', decision_owner: { taskId: 'bench', decisionId: 'ask-cccc', askKey: exactWords(ASK), at: at('09:00') } }) })
    const holder = { ...between, user_status: shown([root, bench, between], 'tray') } as Task
    expect(holder.user_status).toMatchObject({ ask: LEFT, heldAsk: true })
    const s = shown([root, bench, holder, sill(left(id))])
    expect(s).toMatchObject({ state: 'waiting', sameAsk: { id: 'bench' } })
    expect(s.sameAsk!.unread, 'it is the question it left there').toBeUndefined()
  })
  it('his answer where that task left it in its turn stands, though the place shows something of its own close since', () => {
    const bench = shows(task('bench', { parent_task_id: 'root', status_report: works, ...held }))
    expect(bench.user_status).toMatchObject({ ask: LEFT, heldAsk: true })
    const between = tray({ status_report: asks({ ask_id: 'ask-bbbb' }), user_status: { state: 'waiting', at: at('09:00'), sameAsk: { id: 'bench', title: 'bench', ask: ASK, key: exactWords(ASK), stamp: `report:${at('09:00')}`, at: at('09:30'), team: true, answered: true } } })
    expect(shown([root, bench, between, sill(left('ask-bbbb'))])).toMatchObject({ state: 'waiting', sameAsk: { id: 'bench', answered: true } })
  })
  it('a fold the Walnut before this one made under those words holds nothing, answered or not', () => {
    for (const answered of [undefined, true]) {
      const was = { user_status: { state: 'waiting', kind: 'task', at: at('09:00'), sameAsk: { id: 'tray', title: 'tray', ask: LEFT, key: exactWords(MINE), stamp: `report:${at('09:00')}`, at: at('11:10'), team: true, ...(answered ? { answered } : {}) } } }
      const after = tray({ phase_changed_at: at('11:30'), user_status: { state: 'working' }, ...hold({ settled: { at: at('11:35'), how: 'taken' } }) })
      expect(shown([root, after, sill(left('ask-bbbb'), was)], 'sill', { tray: at('11:30') })).toMatchObject({ state: 'needs', ask: MINE })
    }
  })
})

describe('an answered fold the Walnut before this one stored', () => {
  // It read an older report as none, so it tied the fold to the words; `at` of a status is its report's.
  const stored = (over: object = {}) => ({ user_status: { state: 'waiting', kind: 'task', waitingOn: 'the same decision', at: at('09:00'), sameAsk: { id: 'tray', title: 'tray', ask: ASK, key: exactWords(ASK), stamp: `session:${exactWords(ASK)}`, at: at('09:30'), team: true, answered: true }, ...over } })
  it('holds for the same report after the upgrade, by its pointer to the task', () => {
    expect(shown([root, tray(), sill(asks({ same_as: 'tray', decision_owner: pointer() }), stored())])).toMatchObject({ state: 'waiting', sameAsk: { id: 'tray', answered: true } })
  })
  // Made by equal words alone: nothing says it is the same decision, so the question is his again.
  it('does not hold with no pointer', () => {
    expect(shown([root, tray(), sill(asks(), stored())])).toMatchObject({ state: 'needs', ask: ASK })
  })
  it('says nothing of a report written since, though it asks in the same words', () => {
    expect(shown([root, tray(), sill(asks({ at: at('10:40') }), stored())])).toMatchObject({ state: 'needs', ask: ASK })
  })
})

describe('an answer taken back on the task it left its question to', () => {
  const back = (ask: string, over: object = {}) => tray({ asks_withdrawn: [{ key: exactWords(ask), ask, at: at('10:45'), ...over }] })
  const told = sill(asks({ same_as: 'tray', decision_owner: pointer() }))
  it('brings the question back only when it is the answer to that question', () => {
    expect(shown([root, back('Is the greenhouse door painted green?'), told])).toMatchObject({ state: 'waiting', sameAsk: { id: 'tray', answered: true } })
    expect(shown([root, back(ASK), told])).toMatchObject({ state: 'needs', ask: ASK })
  })
  // Once the status still holds the answered fold, then with that fold gone: one answer both times.
  const AGAIN = 'Which of the seed trays should go on the kitchen sill now?'
  it.each<[string, string, object, object, boolean]>([
    // With an id missing on one side (taken back before 2026-12-28), only the same words say it is that question.
    ['in other words, no id', AGAIN, {}, { decisionId: 'ask-bbbb' }, false],
    ['in other words, no id on the pointer', AGAIN, { askId: 'ask-bbbb' }, {}, false],
    ['in the same words, no id on the pointer', ASK, { askId: 'ask-bbbb' }, {}, true],
    ['in other words, its id in other letters', AGAIN, { askId: 'ASK-BBBB' }, { decisionId: 'ask-bbbb' }, true],
    ['in the same words, no id', ASK, {}, { decisionId: 'ask-bbbb' }, true],
    ['in the same words, another id', ASK, { askId: 'ask-cccc' }, { decisionId: 'ask-bbbb' }, false],
    ['another question', 'Is the greenhouse door painted green?', {}, { decisionId: 'ask-bbbb' }, false],
  ])('says the same whether the answered fold still stands or not: %s', (_how, ask, w, ref, comesBack) => {
    // This task asks it in words of its own, so only the pointer knows the words of the other one.
    const own = 'What do we put on the window ledge?'
    for (const foldAsk of [ASK, own]) {
      const mine = sill(asks({ ask: own, same_as: 'tray', decision_owner: pointer(ref) }), { user_status: { state: 'waiting', kind: 'task', at: at('09:00'), sameAsk: { id: 'tray', title: 'tray', ask: foldAsk, key: exactWords(own), stamp: `report:${at('09:00')}`, at: at('09:30'), team: true, answered: true } } })
      const seen = [0, 1, 2].map(() => (mine.user_status = shown([root, back(ask, w), mine])).state)
      expect(seen, foldAsk).toEqual(Array(3).fill(comesBack ? 'needs' : 'waiting'))
    }
  })
})

describe('what the other task said of its own question', () => {
  // The word of the asked task alone keeps the two apart: the asker names it as the same.
  const other = (over: object) => tray({ phase: 'NEED_ACTION', status_report: asks({ ask: 'Which pot holds the basil?', ...over }), user_status: { state: 'needs', source: 'session', ask: 'Which pot holds the basil?', at: at('09:00') } })
  const names = sill(asks({ same_as: 'tray' }), { created_at: at('01:00') })
  it('that it is another decision holds as long as the question does, not only until its next turn', () => {
    expect(shown([root, other({}), names]).sameAsk?.id).toBe('tray')
    expect(shown([root, other({ ask_distinct: true }), names])).toMatchObject({ state: 'needs', ask: ASK })
  })
  it('and what that task left for him at its close is never the question named, whatever it said of its own', () => {
    for (const over of [{}, { ask_distinct: true }]) {
      const t = other(over)
      expect(shown([root, { ...t, user_status: { ...t.user_status!, ask: LEFT, heldAsk: true } } as Task, names])).toMatchObject({ state: 'needs', ask: ASK })
    }
  })
})
