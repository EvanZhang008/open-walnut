/**
 * Guard: what holds a card at his Acknowledge is the open work it lists, whatever its state
 * (src/core/org/thread-ack-outcome.ts ackOutcome via thread-ack.ts ackWaitsOf): an acknowledged card
 * goes to Closed, Working or Waiting by the work left on it, and closes when nothing holds it.
 * Every kind of wait is enumerated from its own answer: each, alone and all together,
 * holds a thread in every state, an answered one (its result delivered) included, and a listed task
 * holds it whatever either is titled. A new kind of wait with no case here fails the test.
 *
 * Also: every group the server draws by is one the web and the phone name, in the same words.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import type { OrgThread, ThreadState } from '../../../src/core/org/threads-model.js'
import { ackWaitsOf, type AckTask, type AckWaits } from '../../../src/core/org/thread-ack.js'
import { THREAD_GROUPS, THREAD_GROUP_LABELS } from '../../../src/core/org/thread-groups.js'

const AT = '2026-11-20T06:00:00.000Z'
const OPEN_TASKS = new Map<string, AckTask>([['t-oven', { id: 't-oven', title: 'Fix the oven timer', phase: 'IN_PROGRESS' }]])
/** The same task under a title that shares no word with the thread's. */
const OTHER_TITLE = new Map<string, AckTask>([['t-oven', { id: 't-oven', title: 'Paint the garden shed', phase: 'IN_PROGRESS' }]])

function thread(state: ThreadState, extra: Partial<OrgThread> = {}): OrgThread {
  return {
    id: 'th-aaaaaaaaaaaa', title: 'Oven timer', state, createdAt: AT, updatedAt: AT,
    messages: [{ id: 'tm-aaaaaaaaaaaa', at: AT, text: 'Fix the oven timer', via: 'chat' }],
    ...extra,
  }
}

/** One way to make each kind of wait true on a thread. */
const WAIT_MAKERS: Record<keyof AckWaits, Partial<OrgThread>> = {
  tasks: { tasks: ['t-oven'] },
  replies: { messages: [{ id: 'tm-bbbbbbbbbbbb', at: AT, text: 'and the clock', via: 'chat', delivery: { state: 'pending', at: AT } }] },
  letter: { letter: { id: 'lt-1', task: 'lead-1', options: [] } },
}

const all = (Object.values(WAIT_MAKERS) as Partial<OrgThread>[]).reduce((a, b) => ({ ...a, ...b }), {})
/** Every state, answered (its result delivered) included. */
const STATES: ThreadState[] = ['new', 'working', 'pending', 'needs', 'answered']

describe('open work it lists holds an acknowledged thread', () => {
  it('every kind of wait is listed here', () => {
    const kinds = Object.keys(ackWaitsOf(thread('working', all), OPEN_TASKS) ?? {}).sort()
    expect(kinds.length).toBeGreaterThan(0)
    expect(kinds).toEqual(Object.keys(WAIT_MAKERS).sort())
  })

  for (const kind of Object.keys(WAIT_MAKERS) as Array<keyof AckWaits>) {
    it(`${kind}: holds a thread in every state, an answered one included`, () => {
      for (const state of STATES) {
        const w = ackWaitsOf(thread(state, WAIT_MAKERS[kind]), OPEN_TASKS)
        expect(w, `${state} with ${kind}`).not.toBeNull()
        expect(w![kind] === true || (Array.isArray(w![kind]) && (w![kind] as unknown[]).length > 0), `${state} with ${kind}`).toBe(true)
      }
    })
  }

  it('a task it lists holds it whatever either is titled; unlinked or complete, it holds nothing', () => {
    const done = new Map([...OTHER_TITLE].map(([id, t]) => [id, { ...t, phase: 'COMPLETE' }]))
    for (const state of STATES) {
      expect(ackWaitsOf(thread(state, WAIT_MAKERS.tasks), OTHER_TITLE)?.tasks.map((t) => t.id), state).toEqual(['t-oven'])
      expect(ackWaitsOf(thread(state), OTHER_TITLE), state).toBeNull()
      expect(ackWaitsOf(thread(state, WAIT_MAKERS.tasks), done), state).toBeNull()
    }
  })
})

describe('every group has its place on each surface, in his words', () => {
  const root = path.resolve(import.meta.dirname, '../../..')
  const read = (p: string) => fs.readFileSync(path.join(root, p), 'utf8')

  it('the web draws each group by the shared labels', () => {
    expect(read('web/src/components/org/OrgThreadsByState.tsx')).toContain('groupLabel(g)')
    expect(read('src/core/org/thread-groups.ts')).toMatch(/export function groupLabel[^\n]*\n[^\n]*THREAD_GROUP_LABELS\[g\]/)
    for (const g of THREAD_GROUPS) expect(THREAD_GROUP_LABELS[g], g).toBeTruthy()
  })

  it('the phone has the same groups, ids and words', () => {
    const model = read('ios-native/Walnut/Views/Org/OrgThreadModel.swift')
    const words = read('ios-native/Walnut/Views/Org/OrgStatusWords.swift')
    // Every group, `finished` too: the phone reads a done thread's kind off the thread
    // (OrgThreadDoneKind.swift) and draws its own Done with the switches on.
    expect(model).toContain(`case ${THREAD_GROUPS.join(', ')}\n`)
    // `read` aside: with the finished kind's switches off the phone still draws it as a Done of its own (tests/web/ios-thread-done-group-guard.test.ts).
    for (const g of THREAD_GROUPS) if (g !== 'read') {
      // Written out, or a word of the phone's one table of status words (OrgStatusWords.swift).
      const said = new RegExp(`case \\.${g}: return (?:"([^"]*)"|OrgStatusWords\\.(\\w+))`).exec(model)
      const word = said?.[1] ?? new RegExp(`static let ${said?.[2]} = "([^"]*)"`).exec(words)?.[1]
      expect(word, g).toBe(THREAD_GROUP_LABELS[g])
    }
    // Its folds' ids, in the server's order: tests/web/thread-folds-guard.test.ts.
  })
})
