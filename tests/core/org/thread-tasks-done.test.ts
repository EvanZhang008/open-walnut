/**
 * A card whose listed tasks are all complete is named once to its keeper, in the list of its threads,
 * and nothing closes it (src/core/org/thread-tasks-done.ts; 2026-12-29: a lead took a finished task off
 * a card, a sweep read the rest as "the matter is over", and the card closed with a step left).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TASKS_DONE_NAMED, tasksDone, tasksDoneLine } from '../../../src/core/org/thread-tasks-done.js'
import { heldStateOf, THREADS_HELD_MAX_BYTES } from '../../../src/core/org/threads-held.js'
import { effectiveHints } from '../../../src/core/hints/hint-registry.js'
import { advanceHintState, planHints } from '../../../src/core/hints/hint-send.js'
import { moveThreadIn, THREAD_STATES, type OrgThread } from '../../../src/core/org/threads-model.js'
import type { SessionHintState } from '../../../src/core/types.js'

const NODE = 'lead-1'
const NOW = Date.parse('2026-12-29T12:00:00Z')
const HOUR = 3600_000
const at = (h: number) => new Date(NOW - h * HOUR).toISOString()
const store = (...rows: Array<[string, string, number?]>) => new Map(rows.map(([id, phase, h]) => [id, { phase, ...(h === undefined ? {} : { completed_at: at(h) }) }] as const)) as never
const card = (id: string, over: Partial<OrgThread> = {}): OrgThread => ({
  id, title: 'Orchard fence', state: 'pending', tasks: ['t-fence'], messages: [], createdAt: at(300), updatedAt: at(200), by: `task:${NODE}`,
  opener: { text: 'The fence', at: at(300), from: 'node', by: `task:${NODE}` }, ...over,
}) as OrgThread

describe('a card whose listed tasks are all complete', () => {
  it('is found by the record alone, whichever task was taken off, and never while one of them is open or unknown', () => {
    const tasks = store(['t-fence', 'COMPLETE', 100], ['t-gate', 'COMPLETE', 50], ['t-roof', 'IN_PROGRESS'], [NODE, 'IN_PROGRESS'])
    expect(tasksDone(NODE, [card('th-a', { tasks: ['t-fence', 't-gate'] }), card('th-b')], tasks, NOW)).toEqual([{ id: 'th-b', at: at(100) }, { id: 'th-a', at: at(50) }])
    // Its own keeper on the list never completes, and says nothing on the others.
    expect(tasksDone(NODE, [card('th-a', { tasks: [NODE, 't-fence'] })], tasks, NOW)).toEqual([{ id: 'th-a', at: at(100) }])
    for (const list of [['t-fence', 't-roof'], ['t-fence', 't-gone'], [NODE], [], undefined]) expect(tasksDone(NODE, [card('th-a', { tasks: list })], tasks, NOW), String(list)).toEqual([])
  })

  it('only in the states that say its matter goes on, and not while snoozed', () => {
    const NAMED: Record<string, boolean> = { new: true, working: true, pending: true, needs: false, answered: false }
    expect([...THREAD_STATES].sort()).toEqual(Object.keys(NAMED).sort())
    const tasks = store(['t-fence', 'COMPLETE', 100])
    for (const state of THREAD_STATES) expect(tasksDone(NODE, [card('th-a', { state })], tasks, NOW).length === 1, state).toBe(NAMED[state])
    expect(tasksDone(NODE, [card('th-a', { snoozed: { until: at(-5), at: at(1), by: `task:${NODE}` } as never })], tasks, NOW)).toEqual([])
    expect(tasksDone(NODE, [card('th-a', { closed: { how: 'acked', at: at(1), by: 'human' } })], tasks, NOW)).toEqual([])
  })

  it('a card moved to another keeper is new to it', () => {
    const told = card('th-a', { tasksDoneSaid: at(100) }), tasks = store(['t-fence', 'COMPLETE', 100])
    expect(tasksDone(NODE, [told], tasks, NOW)).toEqual([])
    const there = moveThreadIn({ version: 1, taskId: 'lead-2', threads: [] }, told, { task: NODE, title: 'Garden' }, 'agent', at(1)).thread
    expect(tasksDone('lead-2', [there], tasks, NOW)).toEqual([{ id: 'th-a', at: at(100) }])
  })

  it('the line names at most eight and leaves the rest to the next list', () => {
    const line = tasksDoneLine(Array.from({ length: 11 }, (_, i) => ({ id: `th-${i}`, at: at(20 - i) })))
    expect(line).toContain(`th-${TASKS_DONE_NAMED - 1} is complete (3 more like it: in your next list).`)
    expect(line).not.toContain(`th-${TASKS_DONE_NAMED} `)
    expect(tasksDoneLine([])).toBe('')
  })
})

describe('said by the list, once', () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(NOW) })
  afterEach(() => { vi.useRealTimers() })
  type Rec = { claudeSessionId: string; hintState?: SessionHintState }

  /** Sends one message; the list's text when it carried it. What it named is kept on the cards, as the commit does. */
  const send = (rec: Rec, box: { threads: OrgThread[] }, tasks: never): string | null => {
    const s = { ...heldStateOf(NODE, box.threads, [], Date.now()), tasksDone: tasksDone(NODE, box.threads, tasks, Date.now()) }
    const plan = planHints({ hints: effectiveHints(null).filter((h) => h.kind === 'threads-held'), target: { sessionId: rec.claudeSessionId, role: 'lead' }, record: rec, config: null, threadsHeld: s })
    rec.hintState = advanceHintState(rec.hintState, rec as never, plan.told, { now: Date.now(), ...(plan.part ? { part: plan.part } : {}) })
    const said = new Map(plan.tasksDone?.said.map((d) => [d.id, d.at]))
    box.threads = box.threads.map((t) => (said.has(t.id) ? { ...t, tasksDoneSaid: said.get(t.id)! } : t))
    return plan.carried[0]?.text ?? null
  }
  const NAMES = 'Every task on th-a is complete. Is the matter over?'
  /** The texts of `n` messages from `from`, a minute apart. */
  const run = (rec: Rec, box: { threads: OrgThread[] }, tasks: never, from: number, n = 40) =>
    Array.from({ length: n }, (_, i) => { vi.setSystemTime(from + i * 60_000); return send(rec, box, tasks) }).filter((t): t is string => !!t)

  it('the next whole list names it, no later one, not in a new conversation, until a task completes again', () => {
    const rec: Rec = { claudeSessionId: 's-1' }, box = { threads: [card('th-a')] }
    expect(send(rec, box, store(['t-fence', 'IN_PROGRESS']))).not.toContain('is complete')
    const done = store(['t-fence', 'COMPLETE', -0.5])
    const texts = run(rec, box, done, NOW + HOUR)
    expect(texts.length).toBeGreaterThan(2)
    expect(texts[0]).toContain(NAMES)
    expect(texts.slice(1).filter((t) => t.includes('is complete'))).toEqual([])
    expect(send({ claudeSessionId: 's-new' }, box, done)).not.toContain('is complete')
    vi.setSystemTime(NOW + 6 * HOUR)
    expect(send(rec, box, store(['t-fence', 'COMPLETE', -5.5]))).toContain(NAMES)
  })

  // The completion is older than the list the session holds in each (review 2026-12-29).
  it('is named however it came to that: a task taken off, his answer, a snooze that ended', () => {
    const tasks = store(['t-fence', 'COMPLETE', 100], ['t-gate', 'IN_PROGRESS'])
    const before: Array<[string, Partial<OrgThread>]> = [
      ['a task taken off', { tasks: ['t-fence', 't-gate'] }], ['it waited on him', { state: 'needs', ask: 'Which hedge?' } as never], ['answered', { state: 'answered' }],
      ['snoozed', { snoozed: { until: at(-0.5), at: at(1), by: `task:${NODE}` } as never }],
    ]
    for (const [what, over] of before) {
      vi.setSystemTime(NOW)
      const rec: Rec = { claudeSessionId: `s-${what}` }, box = { threads: [card('th-a', over)] }
      expect(send(rec, box, tasks), what).not.toContain('is complete')
      box.threads = [card('th-a')]
      expect(run(rec, box, tasks, NOW + HOUR).filter((t) => t.includes(NAMES)), what).toHaveLength(1)
    }
  })

  it('many come eight a list, each once, within the list\'s bytes', () => {
    const ids = Array.from({ length: 60 }, (_, i) => `th-${String(i).padStart(12, '0')}`)
    const box = { threads: ids.map((id, i) => card(id, { title: `Garden row ${i} by the long wall`, latest: 'Waits for the paint to dry before the next coat goes on, then the gate' } as never)) }
    const texts = run({ claudeSessionId: 's-2' }, box, store(['t-fence', 'COMPLETE', 10]), NOW, 81)
    for (const t of texts) expect(Buffer.byteLength(t, 'utf8')).toBeLessThanOrEqual(THREADS_HELD_MAX_BYTES)
    const named = texts.flatMap((t) => /^Every task on (.*?) is complete/m.exec(t)?.[1]!.split(', ') ?? [])
    expect(named.sort()).toEqual(ids)
  })
})
