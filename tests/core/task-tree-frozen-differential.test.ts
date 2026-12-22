/**
 * The frozen-list reads of src/core/task-tree-index.ts (a sealed list's shape check kept, the rows-only
 * treeAroundTasks) answer exactly what the code before them answered (tests/core/task-tree-index-before.ts,
 * a copy of it): a seeded random run of boards and of the lists a store hands out after each write,
 * the same calls made on both, every answer compared row for row and by object.
 *
 * The boards: leader chains (some broken), Main, leads with projects and org_leads, plugin-only
 * tasks, router areas, open and finished tasks, creation-time ties. The lists after each step: the
 * same rows in a new list; a row replaced by a copy with a non-tree field changed (the shape holds)
 * or a tree field changed (a new shape); a task added or removed; and, for the boards whose rows are
 * not frozen (WALNUT_STORE_FREEZE=0, a test's list), a row edited in place, its org_leads pushed to,
 * read on the list it was indexed on and on the next one. Frozen boards mix in one unfrozen row.
 */
import { describe, expect, it } from 'vitest'
import type { Task } from '../../src/core/types.js'
import * as now from '../../src/core/task-tree-index.js'
import * as before from './task-tree-index-before.js'

/** mulberry32: the same run from the same seed. */
function rng(seed: number) {
  let a = seed >>> 0
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  return { next, int: (n: number) => Math.floor(next() * n), pick: <T,>(xs: readonly T[]): T => xs[Math.floor(next() * xs.length)]!, chance: (p: number) => next() < p }
}
type Rng = ReturnType<typeof rng>

const PROJECTS = ['Orchard', 'Mill', 'Greenhouse', 'Inbox', '', 'orchard ']
const PHASES = ['TODO', 'IN_PROGRESS', 'WAITING', 'NEED_ACTION', 'COMPLETE'] as const
const AREAS = [undefined, undefined, 'area-a', 'area-b']
const STAMPS = ['2026-12-01T00:00:00Z', '2026-12-02T00:00:00Z', '2026-12-02T00:00:00Z', '', '2026-12-03T00:00:00Z']

let made = 0
function randomTask(r: Rng, ids: readonly string[]): Task {
  const id = `t${made++}`
  const phase = r.pick(PHASES)
  const t: Record<string, unknown> = {
    id, title: id, project: r.pick(PROJECTS), phase, status: phase === 'COMPLETE' && r.chance(0.8) ? 'done' : 'todo', created_at: r.pick(STAMPS),
  }
  if (ids.length && r.chance(0.6)) t.parent_task_id = r.chance(0.05) ? 'gone' : r.pick(ids)
  if (r.chance(0.04)) t.org_role = 'main'
  else if (r.chance(0.1)) { t.org_role = 'lead'; if (r.chance(0.6)) t.org_leads = [r.pick(PROJECTS), r.pick(PROJECTS)] }
  if (r.chance(0.05)) t.plugin_only = 'plug'
  const area = r.pick(AREAS)
  if (area) t.router_area_id = area
  if (r.chance(0.3)) t.user_status = { state: r.chance(0.5) ? 'needs' : 'working', source: 'session', ask: 'Which one?' }
  return t as unknown as Task
}

/** Frozen as the store freezes a row: the row and its org_leads. */
function sealRow(t: Task): Task {
  if (t.org_leads) Object.freeze(t.org_leads)
  return Object.freeze(t)
}

interface Board { frozen: boolean; list: Task[] | readonly Task[] }

/** The next list the store would hand out, by one random write. */
function step(r: Rng, b: Board): { list: readonly Task[]; inPlace: boolean } {
  const rows = [...b.list]
  const copyOf = (t: Task, over: Partial<Task>) => { const c = { ...t, ...over } as Task; if (c.org_leads && over.org_leads === undefined) c.org_leads = [...c.org_leads]; return b.frozen && !r.chance(0.1) ? sealRow(c) : c }
  const i = r.int(rows.length)
  const t = rows[i]!
  const kind = r.int(b.frozen ? 6 : 9)
  let inPlace = false
  switch (kind) {
    case 0: break // a new list of the same rows
    case 1: rows[i] = copyOf(t, { user_status: { state: 'needs', source: 'session', ask: `Now ${made++}?` } as Task['user_status'] }); break
    case 2: rows[i] = copyOf(t, { phase: r.pick(PHASES), status: r.chance(0.5) ? 'done' : 'todo' }); break
    case 3: rows[i] = copyOf(t, r.chance(0.5) ? { project: r.pick(PROJECTS) } : { parent_task_id: r.pick(rows).id }); break
    case 4: rows.splice(r.int(rows.length + 1), 0, b.frozen ? sealRow(randomTask(r, rows.map((x) => x.id))) : randomTask(r, rows.map((x) => x.id))); break
    case 5: if (rows.length > 3) rows.splice(i, 1); break
    // Unfrozen boards only: the row edited in place, read on the old list too.
    case 6: Object.assign(t, r.chance(0.5) ? { phase: r.pick(PHASES) } : { parent_task_id: r.pick(rows).id }); inPlace = true; break
    case 7: if (t.org_leads) (t.org_leads as string[]).push(r.pick(PROJECTS)); else Object.assign(t, { org_role: 'lead', org_leads: [r.pick(PROJECTS)] }); inPlace = true; break
    case 8: Object.assign(t, { project: r.pick(PROJECTS), router_area_id: r.pick(AREAS) }); inPlace = true; break
  }
  return { list: b.frozen && r.chance(0.9) ? Object.freeze(rows) : rows, inPlace }
}

/** Where the two implementations answered differently (empty: never). */
const differences: string[] = []
const note = (where: string, what: string) => { if (differences.length < 20) differences.push(`${where}: ${what}`) }

/** Both implementations' answers for `id` on `list`, as text and as the row objects themselves. */
function compare(id: string, list: readonly Task[], allOpen: boolean, where: string): void {
  const a = now.treeAround(id, list, { allOpen })
  const b = before.treeAround(id, list, { allOpen })
  const ta = a.map((x) => `${x.task.id}:${x.relation}`).join(' ')
  const tb = b.map((x) => `${x.task.id}:${x.relation}`).join(' ')
  if (ta !== tb) return note(where, `treeAround ${id}${allOpen ? '+' : ''} [${ta}] was [${tb}]`)
  for (let k = 0; k < a.length; k++) if (a[k]!.task !== b[k]!.task) return note(where, `treeAround ${id}: row ${a[k]!.task.id} is another object`)
}
function compareTasks(id: string, list: readonly Task[], allOpen: boolean, where: string): void {
  const a = now.treeAroundTasks(id, list, { allOpen })
  const b = before.treeAround(id, list, { allOpen }).map((x) => x.task)
  if (a.length !== b.length || a.some((x, k) => x !== b[k])) return note(where, `treeAroundTasks ${id}${allOpen ? '+' : ''} [${a.map((x) => x.id).join(' ')}] was [${b.map((x) => x.id).join(' ')}]`)
  if (!Object.isFrozen(a)) note(where, `treeAroundTasks ${id}: not frozen`)
}

const SEEDS = 400

describe('the frozen-list tree reads answer as the code before them did', () => {
  it(`${SEEDS} seeded boards, a run of writes each, every node read by both`, () => {
    let reads = 0
    let inPlaceSteps = 0
    let frozenBoards = 0
    for (let seed = 1; seed <= SEEDS; seed++) {
      const r = rng(seed)
      const frozen = seed % 3 !== 0
      if (frozen) frozenBoards++
      const n = 8 + r.int(40)
      const first: Task[] = []
      for (let k = 0; k < n; k++) first.push(randomTask(r, first.map((x) => x.id)))
      let board: Board = { frozen, list: frozen ? Object.freeze(first.map((x) => (r.chance(0.95) ? sealRow(x) : x))) : first }
      let prev: readonly Task[] | null = null
      const steps = 4 + r.int(6)
      for (let s = 0; s <= steps; s++) {
        const list = board.list
        const where = `seed ${seed} step ${s}${frozen ? ' frozen' : ''}`
        // The two readers in a random order and mix, as the node view, the status pass and the threads above interleave.
        const ids = list.map((x) => x.id)
        const order = [...ids, ...ids.slice(0, 3)].sort(() => r.next() - 0.5)
        for (const id of order) {
          const allOpen = r.chance(0.5)
          if (r.chance(0.5)) compareTasks(id, list, allOpen, where); else compare(id, list, allOpen, where)
          reads++
        }
        // The list before, read again after a write (a reader holding it).
        if (prev && r.chance(0.5)) { const id = r.pick(prev).id; compareTasks(id, prev, true, `${where} old list`); compare(id, prev, true, `${where} old list`); reads += 2 }
        if (s === steps) break
        const next = step(r, board)
        if (next.inPlace) {
          inPlaceSteps++
          // Read the edited rows on the list they were indexed on, then go on with a new list of them.
          for (const id of ids.slice(0, 4)) { compareTasks(id, list, true, `${where} edited in place`); compare(id, list, false, `${where} edited in place`); reads += 2 }
        }
        prev = list
        board = { frozen, list: next.list }
      }
    }
    expect(differences).toEqual([])
    expect(reads).toBeGreaterThan(SEEDS * 50)
    expect(inPlaceSteps).toBeGreaterThan(50)
    expect(frozenBoards).toBeGreaterThan(SEEDS / 2)
  })
})
