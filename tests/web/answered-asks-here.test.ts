/**
 * A question he answered on a thread's card is answered in every place of the page at once: the thread holds it no more in that
 * moment, and the task's status still lists it till the server has filed his answer. The strip above the chat drew it again
 * meanwhile, as if never answered.
 */
import { describe, expect, it } from 'vitest'
import type { Task } from '@open-walnut/core'
import type { ActionItem } from '../../src/core/action-needed.js'
import type { OrgThread } from '../../web/src/api/org-threads'
import { answeredHere } from '../../web/src/components/org/answered-asks-here'
import { heardOn } from '../../web/src/components/org/thread-drawn-now'
import { stripItems, topThreads } from '../../web/src/components/org/top-thread-model'
import { answeredMarksOf, liveMarks, noteAsksNow } from '../../web/src/components/actions/ask-pages'

const NOW = Date.parse('2026-01-01T12:00:00.000Z'), at = (min: number) => new Date(NOW + min * 60_000).toISOString()
const Q = 'Which tree goes by the gate?', TYPED = 'The oak, by the wall'
const item = { id: 'ask-1', kind: 'ask', summary: Q, since: at(-2) } as unknown as ActionItem
const taskOf = (id: string, actions: ActionItem[]) => ({ id, user_status: { state: 'needs', actions } }) as unknown as Task
const card = (more: object = {}) => ({ id: 'th-1', title: 'The bird table', state: 'needs', createdAt: at(-60), updatedAt: at(-2), needsAt: at(-2), askId: 'ask-1', ask: Q, reply: Q, heldAsk: { id: 'ask-1', ask: Q, was: 'working', at: at(-2) }, messages: [], ...more }) as unknown as OrgThread
/** What the strip above the chat asks, as SessionActionStrip.tsx draws it. */
const strip = (task: Task, threads: OrgThread[]) => {
  const all = task.user_status!.actions as ActionItem[], marks = liveMarks(all, answeredMarksOf(task.id))
  return stripItems(all, topThreads(threads, NOW), NOW).filter((i) => !marks[i.id]?.onCard).map((i) => i.id)
}

describe('a question he answered on a card', () => {
  for (const [how, said] of [['in his own words', TYPED], ['by an option', 'The oak']] as const) {
    it(`${how}: the strip above the chat asks it no more, from his press on`, () => {
      const task = taskOf(`task-${said}`, [item]), was = card(), now = heardOn(was, undefined, said, at(0))
      expect(strip(task, [was]), 'its thread asks it').toEqual([])
      expect(strip(task, [now]), 'without the mark the strip asks it again').toEqual(['ask-1'])
      answeredHere(task, was, now, said)
      expect(strip(task, [now])).toEqual([])
    })
  }
  for (const [kind, holds] of [['letter', { letter: { id: 'it-1', task: 'task-l', subject: Q, options: [], createdAt: 0 } }], ['choice', { choice: { board: 'b-1', id: 'it-1', title: Q, options: [] } }]] as const) {
    it(`a ${kind} the thread holds: the same, though the thread keeps it until it is settled`, () => {
      const its = { id: 'it-1', kind, summary: Q, ...(kind === 'choice' ? { board: 'b-1' } : {}) } as unknown as ActionItem, task = taskOf(`task-${kind}`, [its])
      const was = card({ askId: undefined, heldAsk: undefined, ...holds }), now = heardOn(was, undefined, 'The oak', at(0))
      expect(strip(task, [was]), 'its thread asks it').toEqual([])
      const here = answeredHere(task, was, now, 'The oak')
      expect(strip(task, [now])).toEqual([])
      expect(here!.check({ ...was, messages: [{ id: 'tm-1', at: at(0), text: 'The oak', via: 'follow-up' }] } as unknown as OrgThread), 'it asks him still').toBe(true)
      expect(answeredMarksOf(task.id)).toEqual({})
    })
  }
  it('a letter that stands behind another question of its thread is not answered with it', () => {
    const its = { id: 'it-1', kind: 'letter', summary: Q } as unknown as ActionItem, task = taskOf('task-behind', [its]), was = card({ opener: { text: Q, at: at(-9), from: 'letter', ref: 'it-1' }, letter: { id: 'it-1', done: true } })
    expect(answeredHere(task, was, heardOn(was, undefined, TYPED, at(0)), TYPED)).toBeNull()
  })
  it('an answer that did not go: it is asked again', () => {
    const task = taskOf('task-back', [item]), was = card(), now = heardOn(was, undefined, TYPED, at(0))
    answeredHere(task, was, now, TYPED)!.back()
    expect(strip(task, [now])).toEqual(['ask-1'])
  })
  it('one the server left open on the card is his again everywhere, judged once a read holds his answer', () => {
    const task = taskOf('task-open', [item]), was = card(), now = heardOn(was, undefined, 'What do they cost?', at(0)), here = answeredHere(task, was, now)!, marked = () => !!answeredMarksOf('task-open')['ask-1']
    const filed = { id: 'tm-1', at: at(0), text: 'What do they cost?', via: 'follow-up' }
    expect(here.check(was), 'a read from before it was filed').toBe(false)
    expect(here.check({ ...was, messages: now.messages } as OrgThread), 'his words as the page draws them').toBe(false)
    expect(marked()).toBe(true)
    expect(here.check({ ...now, askId: undefined, messages: [filed] } as unknown as OrgThread), 'the thread is past it').toBe(true)
    expect(marked()).toBe(true)
    expect(here.check({ ...was, messages: [filed] } as unknown as OrgThread), 'it asks him still').toBe(true)
    expect(marked()).toBe(false)
  })
  it('asked anew later, or dropped and asked again: a new question', () => {
    const was = card(), now = heardOn(was, undefined, TYPED, at(0)), task = taskOf('task-anew', [item])
    answeredHere(task, was, now, TYPED)
    expect(strip(taskOf('task-anew', [{ ...item, since: at(3) } as ActionItem]), [now])).toEqual(['ask-1'])
    noteAsksNow('task-anew', [])
    expect(strip(task, [now]), 'rows drawn before that status was').toEqual([])
    noteAsksNow('task-anew', [item])
    expect(strip(task, [now])).toEqual(['ask-1'])
  })
  it('leaves every other ask of the task, and a card that held none of them, alone', () => {
    const other = { id: 'ask-2', kind: 'ask', summary: 'Which paint does the bench get?' } as unknown as ActionItem, task = taskOf('task-two', [item, other]), was = card()
    answeredHere(task, was, heardOn(was, undefined, TYPED, at(0)), TYPED)
    expect(strip(task, [heardOn(was, undefined, TYPED, at(0))])).toEqual(['ask-2'])
    const plain = card({ heldAsk: undefined, askId: 'ask-9' })
    answeredHere(taskOf('task-none', [item]), plain, heardOn(plain, undefined, TYPED, at(0)), TYPED)
    expect(answeredMarksOf('task-none')).toEqual({})
  })
})
