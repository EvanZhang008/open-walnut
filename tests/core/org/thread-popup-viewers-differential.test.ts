/**
 * The holders of threads below each viewer, from one walk of the holders (thread-popup.ts
 * keepersOfEachViewer, kept per task list in poppedIndex), are the ones keepersBelow finds for that
 * viewer alone; and a listed row of a read-only thread is one object while what it is made of holds.
 *
 * 2026-12-14, his data: every Threads read walked all 196 holders of the board (viewersOf,
 * orgNodesAbove, pickLead: 16,000 project keys) to find the ones below the node read, 7 to 9 ms a
 * read; and each listed row was a new object every read, so nothing kept per thread held for it.
 *
 * What's real: thread-popup.ts, thread-follow.ts, keeps-threads.ts. Nothing is mocked; the boards
 * are seeded random org trees of made-up garden work.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { keepersBelow, keepersOfEachViewer, poppedRow } from '../../../src/core/org/thread-popup'
import { markReadOnly } from '../../../src/core/org/thread-kept'
import { orgPlaces } from '../../../src/core/org/thread-follow'
import { setThreadsForEveryTask, setThreadsModes, _resetThreadsForEveryTaskForTesting } from '../../../src/core/org/keeps-threads'
import type { Task } from '../../../src/core/types'
import type { OrgThread } from '../../../src/core/org/threads-model'

afterEach(() => { _resetThreadsForEveryTaskForTesting(); setThreadsModes(false) })

function rng(seed: number) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** Main, a few leads (some sharing a project, one closed), tasks in chains under them or loose in a project. */
function board(r: () => number): Task[] {
  const rows: Task[] = []
  const add = (t: Partial<Task> & { id: string }) => rows.push({ title: `Task ${t.id}`, phase: 'IN_PROGRESS', status: 'todo', created_at: '2026-12-01T00:00:00.000Z', updated_at: '2026-12-01T00:00:00.000Z', ...t } as Task)
  const projects = ['Grove 0', 'Grove 1', 'Grove 2', '', 'Far field']
  add({ id: 'main', org_role: 'main', project: '' })
  const leads = 2 + Math.floor(r() * 4)
  for (let l = 0; l < leads; l++) {
    add({ id: `lead-${l}`, org_role: 'lead', project: projects[Math.floor(r() * 3)]!, parent_task_id: r() < 0.7 ? 'main' : undefined, ...(r() < 0.15 ? { phase: 'COMPLETE', status: 'done' } : {}), ...(r() < 0.1 ? { threads_on: false } : {}) } as never)
  }
  for (let i = 0; i < 60; i++) {
    const parent = r() < 0.6 && rows.length > 1 ? rows[1 + Math.floor(r() * (rows.length - 1))]!.id : undefined
    add({
      id: `g-${i}`, project: projects[Math.floor(r() * projects.length)]!, ...(parent ? { parent_task_id: parent } : {}),
      ...(r() < 0.3 ? { threads_on: true } : r() < 0.1 ? { threads_on: false } : {}),
      ...(r() < 0.4 ? { phase: 'COMPLETE', status: 'done' } : {}),
    } as never)
  }
  return rows
}

describe('the holders below each viewer, from one walk', () => {
  for (const seed of [1, 2, 3, 4, 5, 6]) {
    it(`seed ${seed}: each viewer's holders are keepersBelow's, in its order`, () => {
      const r = rng(seed)
      let found = 0
      for (let round = 0; round < 8; round++) {
        setThreadsForEveryTask(r() < 0.5)
        setThreadsModes(r() < 0.5)
        const all = board(r)
        const byId = new Map(all.map((t) => [t.id, t] as const))
        const places = r() < 0.85 ? orgPlaces(all) : null
        const held = all.filter(() => r() < 0.6).map((t) => t.id)
        const heldSet = new Set(held)
        const map = keepersOfEachViewer(held, byId, places)
        for (const list of map.values()) found += list.length
        for (const viewer of all.map((t) => t.id)) {
          expect((map.get(viewer) ?? []).map((t) => t.id), `round ${round}, viewer ${viewer}`)
            .toEqual(keepersBelow(viewer, all, places, heldSet, byId).map((t) => t.id))
        }
      }
      expect(found, 'holders found below some viewer').toBeGreaterThan(50)
    })
  }
})

describe('a listed row', () => {
  const thread = { id: 'th-row-1', title: 'Seed order', state: 'needs', messages: [], options: ['Larch', 'Oak'], createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z' } as unknown as OrgThread
  // As the store hands its threads out: read only (thread-kept.ts).
  markReadOnly(thread)
  const owner = { id: 'g-1', title: 'Order the seeds', phase: 'IN_PROGRESS', status: 'todo' } as Task

  it('is one object per thread while its owner, answerability and reasons hold', () => {
    const row = poppedRow(thread, owner, true)
    expect(poppedRow(thread, owner, true)).toBe(row)
    expect(poppedRow(thread, { ...owner }, true), 'the same owner as a new row of the store').toBe(row)
  })

  it('of a thread not handed out read only (a write\'s own) is made afresh each time', () => {
    const own = { ...thread } as OrgThread
    expect(poppedRow(own, owner, true)).not.toBe(poppedRow(own, owner, true))
  })

  it('is made again when what it is made of changes', () => {
    const row = poppedRow(thread, owner, true)
    const cases = [
      ['answerable', poppedRow(thread, owner, false), (x: typeof row) => x.can_answer_now === false],
      ['owner renamed', poppedRow(thread, { ...owner, title: 'Order the spring seeds' }, true), (x: typeof row) => x.owner.title === 'Order the spring seeds'],
      ['another owner', poppedRow(thread, { ...owner, id: 'g-2' }, true), (x: typeof row) => x.owner.task_id === 'g-2'],
      ['reasons', poppedRow(thread, owner, true, ['unread']), (x: typeof row) => x.above?.join() === 'unread' && !('options' in x)],
      ['the thread changed', poppedRow({ ...thread, title: 'Seed order, east rows' } as OrgThread, owner, true), (x: typeof row) => x.title === 'Seed order, east rows'],
    ] as const
    for (const [label, again, says] of cases) {
      expect(again, label).not.toBe(row)
      expect(says(again), label).toBe(true)
    }
  })
})
