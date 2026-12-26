/**
 * Every way a card can stop asking him is an end the task that waits on it is told
 * (src/core/sessions/card-end.ts). Read from what the card, its task and the record it left show,
 * over every state and close there is, so a new one fails here until its end has words. And the one
 * rule for whether a note may tell a task that card's words (mayBeToldIn).
 * The notes themselves: tests/e2e/ask-card-ended.test.ts.
 */
import { describe, expect, it } from 'vitest'
import { cardEnd, endsForGood, endWords, mayBeToldIn, type CardEnd } from '../../../src/core/sessions/card-end.js'
import { THREAD_STATES } from '../../../src/core/org/threads-model-facts.js'
import { THREAD_CLOSE_HOWS } from '../../../src/core/org/thread-types.js'
import type { OrgThread } from '../../../src/core/org/threads-model.js'
import type { Task } from '../../../src/core/types.js'

const at = '2026-12-24T08:00:00.000Z'
const open = { phase: 'IN_PROGRESS', status: 'in_progress' } as const
const complete = { phase: 'COMPLETE', status: 'done' } as const
const card = (over: Partial<OrgThread>): OrgThread => ({ id: 'th-0a0b0c0d', title: 'Stake the dahlias', state: 'needs', messages: [], createdAt: at, updatedAt: at, by: 'agent', ...over }) as OrgThread

describe('how a card a task waits on ended', () => {
  it('no state of an open card is left without an end but the ones that still wait on him or on its task', () => {
    const waits = THREAD_STATES.filter((state) => cardEnd(card({ state }), open, false) === null)
    // needs: he is asked there. new, working: its task has his words and moves the card next.
    expect([...waits].sort()).toEqual(['needs', 'new', 'working'])
    // A card that only points at a task's own ask asks him nothing itself.
    expect(cardEnd(card({ askOwner: { taskId: 't-1' } } as never), open, false)).toEqual({ how: 'off' })
  })

  it('nothing waits on a card whose task is complete or gone, whatever its state', () => {
    for (const state of THREAD_STATES) {
      expect(cardEnd(card({ state }), complete, false), state).toEqual({ how: 'done' })
      expect(cardEnd(card({ state }), undefined, false), state).toEqual({ how: 'gone' })
    }
    expect(cardEnd(undefined, open, false)).toEqual({ how: 'gone' })
  })

  it('every close is an end, by whomever it was made', () => {
    for (const how of THREAD_CLOSE_HOWS) {
      for (const by of ['human', 'agent', 'task:t-1'] as const) {
        for (const state of THREAD_STATES) {
          expect(cardEnd(card({ state, closed: { how, at, by } as OrgThread['closed'] }), open, false), `${how} ${by} ${state}`).toEqual({ how: 'closed', byHim: by === 'human' })
        }
      }
    }
    expect(cardEnd(card({ closed: { how: 'acked', at, by: 'agent', settled: 'complete' } as OrgThread['closed'] }), complete, false)).toEqual({ how: 'closed', byHim: false })
  })

  it('another decision on the card is an end, and only an open card is followed on', () => {
    expect(cardEnd(card({}), open, true)).toEqual({ how: 'changed' })
    const ends: CardEnd[] = [{ how: 'merged', to: 'card th-1a2b3c4d of the task t-2' }, { how: 'moved', to: 'the task t-2' }, { how: 'closed', byHim: true }, { how: 'changed' }, { how: 'gone' }, { how: 'off' }, { how: 'done' }]
    expect(ends.filter((e) => !endsForGood(e)).map((e) => e.how)).toEqual(['off', 'done'])
    expect(endsForGood(null)).toBe(false)
    // Each has its own words.
    expect(new Set(ends.map((e) => endWords(e))).size).toBe(ends.length)
  })

  it('a card that went on: where it is by name or by ids, the call that reads it there once a note, and none for a place it left too', () => {
    const read = 'thread_get {"id":"th-1a2b3c4d","task":"t-2"}'
    const byIds: CardEnd = { how: 'merged', to: 'card th-1a2b3c4d of the task t-2', read }
    expect(endWords(byIds)).toBe(`was merged into card th-1a2b3c4d of the task t-2 (${read} reads it)`)
    expect(endWords({ ...byIds, how: 'moved', to: 'the task t-2' })).toBe(`was moved to the task t-2 (${read} reads it)`)
    expect(endWords(byIds, `He wrote more there: read it (${read}).`)).toBe('was merged into card th-1a2b3c4d of the task t-2')
    expect(endWords({ how: 'moved', to: '"Glass house" (t-2)' })).toBe('was moved to "Glass house" (t-2)')
    expect(endWords({ how: 'moved', to: 'the task t-2', gone: true })).toBe('was moved to the task t-2 and is no longer there')
  })
})

describe('whether a note may tell a task the words of a card', () => {
  const PROJECTS = { Garden: { source: 'local' as const }, Orchard: { source: 'local' as const }, Allotment: { source: 'tracker' as never } }
  const task = (id: string, over: Partial<Task> = {}): Task => ({ id, title: id, project: 'Garden', source: 'local', ...over } as Task)
  const MARK = { sync_hold: { target: 'local', state: 'private', by: 'user', at } } as Partial<Task>
  const told = (writer: Task, holder: Task | undefined, listed: Task[] = [], tasks: string[] | null = listed.map((t) => t.id)) =>
    mayBeToldIn(writer, 'holder', tasks, { byId: new Map([writer, ...(holder ? [holder] : []), ...listed].map((t) => [t.id, t] as const)), projects: PROJECTS })

  const HOLDERS: Array<[string, Partial<Task>, Partial<Task>, { plain: boolean; marked: boolean }]> = [
    ['the same project', {}, {}, { plain: true, marked: true }],
    ['the same project in another case', {}, { project: 'gARDEN ' }, { plain: true, marked: true }],
    ['another project', {}, { project: 'Orchard' }, { plain: true, marked: false }],
    // The Inbox is where a task with no project lives: two such tasks are in no project together.
    ['no project, both', { project: '' }, { project: '' }, { plain: true, marked: false }],
    ['the Inbox, both', { project: 'Inbox' }, { project: 'inbox' }, { plain: true, marked: false }],
    ['no project, the holder alone', {}, { project: '' }, { plain: true, marked: false }],
  ]
  it.each(HOLDERS)('%s: without the mark, and with it on the holder, on a task the card lists, or on the reader', (_, writer, holder, want) => {
    expect(told(task('w', writer), task('holder', holder))).toBe(want.plain)
    expect(told(task('w', writer), task('holder', { ...holder, ...MARK }))).toBe(want.marked)
    expect(told(task('w', writer), task('holder', holder), [task('listed', { project: 'Orchard', ...MARK })])).toBe(want.marked)
    expect(told(task('w', { ...writer, ...MARK }), task('holder', holder))).toBe(want.marked)
  })

  it('a project that syncs: its lead is kept from the service, and its own team is told the lead\'s cards all the same', () => {
    const lead = task('holder', { project: 'Allotment' })
    expect(told(task('w', { project: 'Allotment', source: 'tracker' as never }), lead)).toBe(true)
    expect(told(task('w'), lead)).toBe(false)
  })

  it('the holder is gone from the store, or a task its card lists is: what that task was is not known, and it is not told', () => {
    for (const over of [{}, MARK]) expect(told(task('w', over), undefined)).toBe(false)
    for (const over of [{}, MARK, { project: 'Orchard' }]) expect(told(task('w'), task('holder', over), [], ['gone'])).toBe(false)
  })

  it('one project, but the reader, the holder or a task the card lists is of another area: the words of one area never enter another\'s', () => {
    const [mail, chat] = [{ router_area_id: 'area-mail' }, { router_area_id: 'area-chat' }] as Array<Partial<Task>>
    // All of one area: told in full, whatever the mark.
    for (const mark of [{}, MARK]) expect(told(task('w', mail), task('holder', { ...mail, ...mark }), [task('listed', { project: 'Orchard', ...mail, ...mark })])).toBe(true)
    expect(told(task('w'), task('holder', mail))).toBe(false)
    expect(told(task('w', mail), task('holder'))).toBe(false)
    expect(told(task('w', mail), task('holder', chat))).toBe(false)
    expect(told(task('w'), task('holder'), [task('listed', mail)])).toBe(false)
    expect(told(task('w', mail), task('holder', mail), [task('listed')])).toBe(false)
  })

  it('nothing says which tasks the card listed: not told, in the same project and in another', () => {
    for (const project of ['Garden', 'Orchard']) expect(told(task('w'), task('holder', { project }), [], null)).toBe(false)
  })

  it('the reader is gone from the store: no project is known to be theirs', () => {
    expect(mayBeToldIn(task('w'), 'holder', [], { byId: new Map([['holder', task('holder', MARK)]]), projects: PROJECTS })).toBe(false)
  })
})
