/**
 * The tasks whose own Threads may hold a node's thread (src/core/org/thread-subject-pairs.ts
 * ownThreadTaskIds), read as the server does: each node on its own part of the board (treeAroundTasks),
 * whose id map answers from the board's places (src/core/tasks-by-id.ts PartById). Until 2026-12-26 each
 * part had a Map of its rows and an index with two more: about 100 parts held 70 MB of a server's heap.
 */
import { describe, expect, it } from 'vitest'
import { ownThreadTaskIds } from '../../../src/core/org/thread-subject-pairs.js'
import { treeAroundTasks } from '../../../src/core/same-ask-tree.js'
import { PartById, tasksByIdOf } from '../../../src/core/tasks-by-id.js'
import { sealedList } from '../../../src/lib/frozen-list.js'
import type { OrgThread } from '../../../src/core/org/threads-model.js'
import type { Task } from '../../../src/core/types.js'

const NOW = Date.parse('2026-11-15T12:00:00Z')

/** Repeatable numbers in [0, n). */
function dice(seed: number) {
  let x = Math.imul(seed, 0x9e3779b1)
  return (n: number) => { x = Math.imul(x ^ (x >>> 15), 0x2c1b3c6d) + 0x297a2d39 | 0; return ((x ^ (x >>> 12)) >>> 0) % n }
}

type Row = Pick<Task, 'id'> & { router_area_id?: string; parent_task_id?: string; asks: boolean }

function board(rows: Row[]): Task[] {
  return rows.map(({ asks, ...r }) => ({
    ...r, title: r.id, phase: 'NEED_ACTION', status: 'todo',
    user_status: asks ? { state: 'needs', source: 'thread', ask: 'Pick one' } : { state: 'working' },
  }) as unknown as Task)
}

const thread = (id: string, tasks: string[]): OrgThread => ({
  id, title: id, titled: true, state: 'working', tasks, messages: [],
  createdAt: new Date(NOW - 7200_000).toISOString(), updatedAt: new Date(NOW - 3600_000).toISOString(),
}) as unknown as OrgThread

/** The rule said plainly: each named task, and each task up to BELOW links below it that asks him. */
function plain(node: Row, named: string[], rows: Row[]): string[] {
  const byId = new Map(rows.map((r) => [r.id, r]))
  const area = (r: Row) => r.router_area_id?.trim() ?? ''
  const wanted = new Set(named.filter((n) => n !== node.id))
  return rows.filter((r) => {
    if (r.id === node.id || area(r) !== area(node)) return false
    if (wanted.has(r.id)) return true
    if (!r.asks) return false
    for (let up = byId.get(r.parent_task_id ?? ''), d = 0; up && d < BELOW; up = byId.get(up.parent_task_id ?? ''), d++) if (wanted.has(up.id)) return true
    return false
  }).map((r) => r.id)
}
const BELOW = 4

describe('the tasks whose Threads a node reads', () => {
  it('are the ones the rule names, whatever the areas, parents and asks', () => {
    let some = 0
    for (let seed = 1; seed <= 60; seed++) {
      const roll = dice(seed)
      const rows: Row[] = Array.from({ length: 24 }, (_, i) => ({
        id: `t-${i}`, asks: roll(3) === 0,
        ...(roll(4) ? {} : { router_area_id: `area-${roll(2)}` }),
        // Any other task, itself and a loop included: the walk is bounded.
        ...(roll(3) ? { parent_task_id: `t-${roll(24)}` } : {}),
      }))
      const tasks = board(rows)
      for (let n = 0; n < 24; n++) {
        const named = [`t-${roll(24)}`, `t-${roll(24)}`, 't-gone']
        const got = [...ownThreadTaskIds(rows[n]!, [thread('th-000001', named)], tasks, NOW, true)]
        expect(got, `seed ${seed}, node ${n}, named ${named}`).toEqual(plain(rows[n]!, named, rows))
        some += got.length
      }
    }
    expect(some).toBeGreaterThan(500)
  })

  it('are the same on a node\'s own part of the board as on a plain list of the same rows', () => {
    let some = 0
    for (let seed = 1; seed <= 40; seed++) {
      const roll = dice(seed)
      const rows: Row[] = Array.from({ length: 40 }, (_, i) => ({
        id: `t-${i}`, asks: roll(3) === 0, ...(roll(4) ? {} : { router_area_id: `area-${roll(2)}` }),
        ...(roll(4) ? { parent_task_id: `t-${roll(40)}` } : {}),
      }))
      const everything = sealedList(board(rows).map((t, i) => Object.freeze({ ...t, project: `p${i % 3}`, ...(i % 11 ? {} : { org_role: 'lead' }) }) as Task))
      for (let n = 0; n < 40; n += 3) {
        const part = treeAroundTasks(`t-${n}`, everything, { allOpen: true })
        const byId = tasksByIdOf(part)
        expect(byId).toBeInstanceOf(PartById)
        expect([...byId]).toEqual([...new Map(part.map((t) => [t.id, t]))])
        expect([byId.size, [...byId.keys()].length]).toEqual([part.length, part.length])
        for (const t of everything) expect(byId.get(t.id)).toBe(part.find((x) => x.id === t.id))
        const named = [`t-${roll(40)}`, `t-${roll(40)}`, `t-${roll(40)}`]
        const got = [...ownThreadTaskIds(rows[n]!, [thread('th-000001', named)], part, NOW, true)]
        expect(got).toEqual([...ownThreadTaskIds(rows[n]!, [thread('th-000001', named)], [...part], NOW, true)])
        some += got.length
      }
    }
    expect(some).toBeGreaterThan(200)
  })
})
