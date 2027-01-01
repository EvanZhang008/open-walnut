/**
 * What he answered on a card is asked nowhere else on the page, in whatever order the page hears of it: his press, the write's answer,
 * the thread's row from before it and after it, and every status of the task. A turn that starts or ends gives the same question its
 * other name (the decision's id, or the id of its words: src/core/user-status.ts), and lists it again until it is taken off the report:
 * the strip above the chat asked it once more for a moment. Told apart by the records alone, never by a wait. Invented garden data.
 */
import { describe, expect, it } from 'vitest'
import type { Task } from '@open-walnut/core'
import type { ActionItem } from '../../src/core/action-needed.js'
import type { OrgThread } from '../../web/src/api/org-threads'
import { tasksHeard } from '../../web/src/api/task-heard'
import { answeredMarksOf, liveMarks, noteAsksNow } from '../../web/src/components/actions/ask-pages'
import { answeredHere, overOnCard, type AnsweredHere } from '../../web/src/components/org/answered-asks-here'
import { heardOn } from '../../web/src/components/org/thread-drawn-now'
import { stripItems, topThreads } from '../../web/src/components/org/top-thread-model'

const NOW = Date.parse('2026-01-01T12:00:00.000Z'), at = (min: number) => new Date(NOW + min * 60_000).toISOString()
const Q = 'Which tree goes by the gate?', SAID = 'The oak'
/** The question by its decision's id, and by its words once its report is no longer the latest turn's. */
const named = { id: 'ask-tree01', kind: 'ask', summary: Q, since: at(-2) } as unknown as ActionItem
const byWords = { ...named, id: 'ask-7f3a90', decision: 'ask-tree01' } as unknown as ActionItem
const card = (more: object = {}) => ({ id: 'th-1', title: 'The gate', state: 'needs', createdAt: at(-60), updatedAt: at(-2), needsAt: at(-2), askId: 'ask-tree01', ask: Q, reply: Q, heldAsk: { id: 'ask-tree01', ask: Q, was: 'working', at: at(-2) }, messages: [{ id: 'tm-0', at: at(-60), text: 'Plan the gate', via: 'chat', replies: [{ id: 'rp-1', name: 'A1', at: at(-2), filedAt: at(-2), kind: 'ask', from: 'ask', askId: 'ask-tree01', text: Q, ask: Q }] }], ...more }) as unknown as OrgThread
const before = card()
/** The same row once the server filed his answer. */
const filed = (acted: object | null = { at: at(0), how: 'choice' }) => card({ state: 'working', heldAsk: undefined, updatedAt: at(0), messages: [
  { ...before.messages[0], replies: [{ ...(before.messages[0] as unknown as { replies: object[] }).replies[0], ...(acted ? { acted } : {}) }] },
  { id: 'tm-1', at: at(0), text: SAID, via: 'follow-up', chose: true, onQuestion: { askId: 'ask-tree01', named: true } },
] })

let n = 0
/** A page that heard of the task what `steps` say, in that order; each step's strip, as SessionActionStrip.tsx draws it. */
function page(steps: readonly string[]) {
  const id = `task-order${++n}`
  let status: ActionItem[] = [named], row = before, here: AnsweredHere | null = null, ok = false
  const task = (actions: ActionItem[]) => ({ id, user_status: { state: 'needs', actions } }) as unknown as Task
  const strip = () => { const marks = liveMarks(status, answeredMarksOf(id)); return stripItems(status, topThreads([row], NOW), NOW).filter((i) => !marks[i.id]?.onCard && !overOnCard(i, [row])).map((i) => i.id) }
  const hear = (actions: ActionItem[]) => { status = actions; tasksHeard([task(actions)]) }
  const check = () => { if (ok && here?.check(row)) ok = false }
  const DO: Record<string, () => void> = {
    press: () => { const now = heardOn(before, undefined, SAID, at(0)); here = answeredHere(task(status), before, now, SAID); row = now },
    'write answered': () => { ok = true },
    'old row': () => { row = heardOn(before, undefined, SAID, at(0)); check() },
    'new row': () => { row = filed(); check() },
    'old status': () => hear([named]),
    'status by its words': () => hear([byWords]),
    'new status': () => hear([]),
    // A task's event from before its status is worked out again carries none: the rows are drawn with nothing asked.
    'no status': () => { status = []; noteAsksNow(id, [], 'drawn') },
  }
  return steps.map((s) => { DO[s]!(); return [s, strip()] as const })
}
const orders = (of: readonly string[]): string[][] => (of.length < 2 ? [[...of]] : of.flatMap((x, i) => orders([...of.slice(0, i), ...of.slice(i + 1)]).map((o) => [x, ...o])))

describe('a question he answered on a card', () => {
  it('is never asked again above the chat, in every order of the write\'s answer, the rows and the statuses', () => {
    for (const other of ['old status', 'status by its words']) for (const o of orders(['write answered', 'old row', 'new row', other, 'no status', 'new status'])) {
      // The server's own row comes before it takes the question off the task's report: a status that lists it after that one is the late word.
      if (o.indexOf('new status') < o.indexOf(other) && o.indexOf('new row') > o.indexOf(other)) continue
      // Once the page has the row that says he answered, the row of before is an older read, which the threads' own store refuses.
      if (o.indexOf('old row') > o.indexOf('new row')) continue
      const steps = ['press', ...o], drawn = page(steps)
      expect(drawn.filter(([, asks]) => asks.length), steps.join(', ')).toEqual([])
    }
  })
  it('the turn he answered into ends, and its status lists it once more by its words: still answered', () => {
    expect(page(['press', 'write answered', 'new row', 'new status', 'status by its words', 'new status']).flatMap(([, asks]) => asks)).toEqual([])
  })
  it('the thread\'s record says it: not before he answered, not for words that are not his, and not once he took it back or is asked anew', () => {
    expect(overOnCard(named, [before])).toBe(false)
    expect(overOnCard(named, [filed()])).toBe(true)
    expect(overOnCard(byWords, [filed()]), 'by either name').toBe(true)
    expect(overOnCard(named, [filed(null)]), 'taken back: nothing of his stands on it').toBe(false)
    expect(overOnCard(named, [filed({ at: at(0), how: 'done' })]), 'ended by its agent').toBe(false)
    expect(overOnCard({ ...named, since: at(3) } as ActionItem, [filed()]), 'asked anew').toBe(false)
    expect(overOnCard({ ...named, since: undefined } as ActionItem, [filed()]), 'an older server says no time').toBe(false)
  })
  it('a message of another\'s on the thread says nothing of his answer: the mark stays until his own is filed', () => {
    const task = { id: 'task-other', user_status: { state: 'needs', actions: [named] } } as unknown as Task, here = answeredHere(task, before, heardOn(before, undefined, SAID, at(0)), SAID)!
    const others = card({ messages: [...before.messages, { id: 'tm-9', at: at(0), text: 'The gate is painted.', via: 'follow-up', delivery: { by: 'agent', state: 'delivered' } }] })
    expect(here.check(others)).toBe(false)
    expect(Object.keys(answeredMarksOf('task-other'))).toEqual(['ask-tree01'])
  })
  it('a send that did not go asks it again, whatever name the status gives it by then', () => {
    const task = { id: 'task-back2', user_status: { state: 'needs', actions: [named] } } as unknown as Task, here = answeredHere(task, before, heardOn(before, undefined, SAID, at(0)), SAID)!
    tasksHeard([{ id: 'task-back2', user_status: { state: 'needs', actions: [byWords] } } as unknown as Task])
    expect(Object.keys(liveMarks([byWords], answeredMarksOf('task-back2')))).toEqual(['ask-7f3a90'])
    here.back()
    expect(answeredMarksOf('task-back2')).toEqual({})
  })
})
