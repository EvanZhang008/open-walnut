/**
 * An ask whose report is not of the task's latest turn still stands (user-status.ts askingReportOf), and so does
 * all its report says of it: the place it was left to, his answer there, that it is another decision. Never of
 * anything else the task shows: what it left for him when it tried to close (heldAsk) is no report's question.
 */
import { describe, it, expect } from 'vitest'
import { statusOf, childrenByParent, completeStatusFacts, type StatusFacts } from '../../src/core/user-status-sync.js'
import { askKey } from '../../src/core/same-ask.js'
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
const pointer = (over: object = {}) => ({ taskId: 'tray', askKey: askKey(ASK), at: at('09:00'), told_at: at('10:00'), ...over })
const root = task('root', { phase: 'IN_PROGRESS', status_report: works })
const tray = (over: object = {}): Task => task('tray', { parent_task_id: 'root', phase: 'IN_PROGRESS', status_report: works, ...over })
const sill = (report: object, over: object = {}): Task => task('sill', { parent_task_id: 'root', status_report: report, ...over })

function shown(tasks: Task[], id = 'sill'): UserStatus {
  const facts = { sessions: new Map(), letters: new Map(), choices: new Map(), requestsFrom: new Map(), triggers: new Map(), schedules: new Map(), titles: new Map(), sessionsOf: new Map() } as unknown as StatusFacts
  for (const t of tasks) {
    facts.sessions.set(t.session_id!, { processStatus: 'stopped', taskId: t.id, startedAt: at('08:00') } as never)
    facts.sessionsOf.set(t.id, [t.session_id!])
  }
  completeStatusFacts(facts, tasks)
  facts.personInputAt = new Map()
  return statusOf(tasks.find((t) => t.id === id)!, facts, childrenByParent(tasks), NOW).status
}

describe('what a task left for him at its close, beside an older question it left to another task', () => {
  const held = { result_report: { owed: { items: ['You: order the twine by Friday'], ask: LEFT, at: at('11:00'), by: 'task:sill', told: ['sill'] }, via: 'complete', at: at('11:00') } }
  it.each<[string, Task, object]>([
    ['he answered there', tray(), pointer()],
    ['it still asks him there', tray({ phase: 'NEED_ACTION', phase_changed_at: at('08:00'), status_report: asks(), user_status: { state: 'needs', source: 'session', ask: ASK, at: at('09:00') } }), pointer({ told_at: undefined })],
  ])('reads Needs you in its own words: %s', (_how, holder, ref) => {
    expect(shown([root, holder, sill(asks({ same_as: 'tray', decision_owner: ref }), held)])).toMatchObject({ state: 'needs', ask: LEFT, heldAsk: true })
  })
})

describe('an answered fold the Walnut before this one stored', () => {
  // It read an older report as none, so it tied the fold to the words; `at` of a status is its report's.
  const stored = (over: object = {}) => ({ user_status: { state: 'waiting', kind: 'task', waitingOn: 'the same decision', at: at('09:00'), sameAsk: { id: 'tray', title: 'tray', ask: ASK, key: askKey(ASK), stamp: `session:${askKey(ASK)}`, at: at('09:30'), team: true, answered: true }, ...over } })
  it.each<[string, object]>([['no pointer', {}], ['a pointer to the task', { same_as: 'tray', decision_owner: pointer() }]])('holds for the same report after the upgrade: %s', (_how, over) => {
    expect(shown([root, tray(), sill(asks(over), stored())])).toMatchObject({ state: 'waiting', sameAsk: { id: 'tray', answered: true } })
  })
  it('says nothing of a report written since, though it asks in the same words', () => {
    expect(shown([root, tray(), sill(asks({ at: at('10:40') }), stored())])).toMatchObject({ state: 'needs', ask: ASK })
  })
})

describe('an answer taken back on the task it left its question to', () => {
  const back = (ask: string, over: object = {}) => tray({ asks_withdrawn: [{ key: askKey(ask), ask, at: at('10:45'), ...over }] })
  const told = sill(asks({ same_as: 'tray', decision_owner: pointer() }))
  it('brings the question back only when it is the answer to that question', () => {
    expect(shown([root, back('Is the greenhouse door painted green?'), told])).toMatchObject({ state: 'waiting', sameAsk: { id: 'tray', answered: true } })
    expect(shown([root, back(ASK), told])).toMatchObject({ state: 'needs', ask: ASK })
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
  it('is no word on what that task left for him at its close', () => {
    const t = other({ ask_distinct: true })
    expect(shown([root, { ...t, user_status: { ...t.user_status!, ask: LEFT, heldAsk: true } } as Task, names]).sameAsk?.id).toBe('tray')
  })
})
