/**
 * The frozen-list reads of src/core/task-tree-index.ts (a sealed list's shape check kept, the rows-only
 * treeAroundTasks) answer exactly what the code before them answered (tests/core/task-tree-index-before.ts,
 * a copy of it): a seeded random run of boards and of the lists a store hands out after each write,
 * the same calls made on both, every answer compared row for row and by object.
 *
 * The boards: leader chains (some broken), Main, leads with projects and org_leads, plugin-only
 * tasks, router areas, open and finished tasks, creation-time ties. The lists after each step: the
 * same rows in a new list; a row replaced by a copy with a non-tree field changed (the shape holds)
 * or a tree field changed (a new shape); a task added or removed; and edits in place, read again on
 * the list they were made on (where a sealed list's shortcut fires) and on the next one:
 *   loose boards (a test's list): rows and lists not frozen, a row edited, its org_leads pushed to;
 *   frozen boards (the store, and WALNUT_STORE_FREEZE=0, where the list is frozen and its rows are not):
 *     frozen lists of mostly sealed rows, some rows not frozen (edited with Object.assign) and some
 *     frozen with org_leads not frozen (pushed to); one in three starts with every row sealed, so the
 *     sealed list's shortcut is compared too;
 *   sealed-row boards: every row sealed, the list not frozen, an element of it replaced in place.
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
/** A row frozen at its top only: its org_leads can still be pushed to. */
function halfSealRow(r: Rng, t: Task): Task {
  if (!t.org_leads) (t as { org_leads?: string[] }).org_leads = [r.pick(PROJECTS)]
  return Object.freeze(t)
}

type Mode = 'loose' | 'frozen' | 'sealed-rows'
interface Board { mode: Mode; list: Task[] | readonly Task[] }

/** The next list the store would hand out, by one random write. */
function step(r: Rng, b: Board): { list: readonly Task[]; inPlace: boolean } {
  const rows = [...b.list]
  const seal = (c: Task) => (b.mode === 'sealed-rows' || (b.mode === 'frozen' && !r.chance(0.1)) ? sealRow(c) : c)
  const copyOf = (t: Task, over: Partial<Task>) => { const c = { ...t, ...over } as Task; if (c.org_leads && over.org_leads === undefined) c.org_leads = [...c.org_leads]; return seal(c) }
  const i = r.int(rows.length)
  const t = rows[i]!
  const KINDS: Record<Mode, readonly number[]> = { loose: [0, 1, 2, 3, 4, 5, 6, 7, 8], frozen: [0, 1, 2, 3, 4, 5, 9, 9, 10, 10], 'sealed-rows': [0, 1, 2, 3, 4, 5, 11, 11, 11] }
  const kind = r.pick(KINDS[b.mode])
  let inPlace = false
  switch (kind) {
    case 0: break // a new list of the same rows
    case 1: rows[i] = copyOf(t, { user_status: { state: 'needs', source: 'session', ask: `Now ${made++}?` } as Task['user_status'] }); break
    case 2: rows[i] = copyOf(t, { phase: r.pick(PHASES), status: r.chance(0.5) ? 'done' : 'todo' }); break
    case 3: rows[i] = copyOf(t, r.chance(0.5) ? { project: r.pick(PROJECTS) } : { parent_task_id: r.pick(rows).id }); break
    case 4: rows.splice(r.int(rows.length + 1), 0, seal(randomTask(r, rows.map((x) => x.id)))); break
    case 5: if (rows.length > 3) rows.splice(i, 1); break
    // Unfrozen boards only: the row edited in place, read on the old list too.
    case 6: Object.assign(t, r.chance(0.5) ? { phase: r.pick(PHASES) } : { parent_task_id: r.pick(rows).id }); inPlace = true; break
    case 7: if (t.org_leads) (t.org_leads as string[]).push(r.pick(PROJECTS)); else Object.assign(t, { org_role: 'lead', org_leads: [r.pick(PROJECTS)] }); inPlace = true; break
    case 8: Object.assign(t, { project: r.pick(PROJECTS), router_area_id: r.pick(AREAS) }); inPlace = true; break
    // Frozen boards: a row the store left unfrozen edited in place, on a frozen list.
    case 9: {
      const loose = rows.filter((x) => !Object.isFrozen(x))
      if (loose.length) { Object.assign(r.pick(loose), r.chance(0.5) ? { parent_task_id: r.pick(rows).id } : { phase: r.pick(PHASES), project: r.pick(PROJECTS) }); inPlace = true }
      break
    }
    // Frozen boards: a frozen row whose org_leads is not frozen, pushed to.
    case 10: {
      const half = rows.filter((x) => Object.isFrozen(x) && x.org_leads && !Object.isFrozen(x.org_leads))
      if (half.length) { (r.pick(half).org_leads as string[]).push(r.pick(PROJECTS)); inPlace = true }
      break
    }
    // Sealed-row boards: the list (not frozen) gets a row of another tree in place of one of its rows,
    // mostly one not frozen (a sealed one in its place is missed alike by the code before: the same
    // object in the same list is all the shape check sees), and the next list a sealed copy of it.
    case 11: {
      const over = r.chance(0.5) ? { parent_task_id: r.pick(rows).id } : { project: r.pick(PROJECTS), router_area_id: r.pick(AREAS) }
      const fresh = () => ({ ...t, ...over, ...(t.org_leads ? { org_leads: [...t.org_leads] } : {}) }) as Task
      ;(b.list as Task[])[i] = r.chance(0.7) ? fresh() : sealRow(fresh())
      rows[i] = sealRow(fresh())
      inPlace = true
      break
    }
  }
  return { list: b.mode === 'frozen' && r.chance(0.9) ? Object.freeze(rows) : rows, inPlace }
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
    const inPlaceSteps: Record<Mode, number> = { loose: 0, frozen: 0, 'sealed-rows': 0 }
    for (let seed = 1; seed <= SEEDS; seed++) {
      const r = rng(seed)
      const mode: Mode = (['loose', 'frozen', 'frozen', 'sealed-rows'] as const)[seed % 4]!
      const frozen = mode !== 'loose'
      const allSealed = mode === 'frozen' && r.chance(1 / 3)
      const n = 8 + r.int(40)
      const first: Task[] = []
      for (let k = 0; k < n; k++) first.push(randomTask(r, first.map((x) => x.id)))
      let board: Board = {
        mode,
        list: mode === 'loose' ? first
          : mode === 'sealed-rows' ? first.map(sealRow)
          : Object.freeze(allSealed ? first.map(sealRow) : first.map((x) => { const u = r.next(); return u < 0.85 ? sealRow(x) : u < 0.93 ? halfSealRow(r, x) : x })),
      }
      let prev: readonly Task[] | null = null
      const steps = 4 + r.int(6)
      for (let s = 0; s <= steps; s++) {
        const list = board.list
        const where = `seed ${seed} step ${s} ${mode}${frozen && Object.isFrozen(list) ? ' list frozen' : ''}`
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
          inPlaceSteps[mode]++
          // Read every node again on the list the edit was made on, both opennesses (a key not read
          // yet on it goes through the shape check), then go on with a new list of its rows.
          for (const [k, id] of list.map((x) => x.id).entries()) {
            const open = k % 2 === 0
            compareTasks(id, list, open, `${where} edited in place`); compare(id, list, !open, `${where} edited in place`); reads += 2
          }
        }
        prev = list
        board = { mode, list: next.list }
      }
    }
    expect(differences).toEqual([])
    expect(reads).toBeGreaterThan(SEEDS * 50)
    for (const m of ['loose', 'frozen', 'sealed-rows'] as const) expect(inPlaceSteps[m], `${m} boards' in-place edits`).toBeGreaterThan(50)
  })
})
