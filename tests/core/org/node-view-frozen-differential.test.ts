/**
 * The node view reads the rows around its node through task-tree-index.ts treeAroundTasks (one frozen
 * list of rows per task list and node) where it read treeAround's { task, relation } and kept the
 * tasks. The view it computes is the one it computed before: a seeded run of random boards and
 * Threads, each node's view computed twice on the same list, once with the rows read as before
 * (tests/core/task-tree-index-before.ts treeAround, mapped to its tasks) and once as now, and the
 * two views and what each says it read (ViewInputs.around, node) compared whole.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-node-view-frozen-differential'))
/** Which tree code the view reads its rows with: the code before (true) or now. */
const mode = vi.hoisted(() => ({ before: false }))
vi.mock('../../../src/core/same-ask-tree.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../../src/core/same-ask-tree.js')>()
  const old = await import('../task-tree-index-before.js')
  return {
    ...real,
    treeAroundTasks: (...a: Parameters<typeof real.treeAroundTasks>) => (mode.before ? old.treeAround(...a).map((r) => r.task) : real.treeAroundTasks(...a)),
  }
})

import { WALNUT_HOME } from '../../../src/constants.js'
import type { Task } from '../../../src/core/types.js'
import type { OrgThread } from '../../../src/core/org/threads-model.js'
import { sortedThreads } from '../../../src/core/org/threads-model.js'
import { computeNodeView } from '../../../src/core/org/node-view-compute.js'

beforeAll(async () => { await fsp.mkdir(WALNUT_HOME, { recursive: true }) })
afterAll(async () => { await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {}) })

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

const AT = new Date(Date.now() - 2 * 86_400_000).toISOString()
const LATER = new Date(Date.now() - 86_400_000).toISOString()
const ASKS = ['Prune the pears this week?', 'Approve the spring budget for the orchard?', 'Pick the seed supplier for the east rows?']
const PROJECTS = ['Orchard', 'Mill', 'Inbox']
const PHASES = ['TODO', 'IN_PROGRESS', 'WAITING', 'NEED_ACTION', 'COMPLETE'] as const

function board(r: Rng, seed: number): Task[] {
  const out: Task[] = []
  const n = 10 + r.int(30)
  for (let k = 0; k < n; k++) {
    const id = `s${seed}-t${k}`
    const phase = r.pick(PHASES)
    const t: Record<string, unknown> = { id, title: `Task ${k}`, project: r.pick(PROJECTS), phase, status: phase === 'COMPLETE' ? 'done' : 'todo', created_at: AT }
    if (k === 0) { t.org_role = 'main'; t.project = 'Inbox' }
    else if (k < 3) { t.org_role = 'lead'; t.org_leads = r.chance(0.5) ? [r.pick(PROJECTS)] : undefined }
    else if (r.chance(0.7)) t.parent_task_id = out[r.int(out.length)]!.id
    if (k >= 3 && r.chance(0.5)) t.user_status = { state: 'needs', source: r.pick(['session', 'thread', 'choice']), ask: r.pick(ASKS), at: AT }
    else if (k >= 3 && r.chance(0.3)) t.user_status = { state: 'working', source: 'session', at: AT }
    out.push(t as unknown as Task)
  }
  for (const t of out) { if (t.org_leads) Object.freeze(t.org_leads); Object.freeze(t) }
  return out
}

function threadsFor(r: Rng, list: readonly Task[], node: string): OrgThread[] {
  const others = list.filter((t) => t.id !== node)
  // Tasks under the node that ask him: a needs thread of the node names one as the task that asks its decision (askOwner).
  const below = (t: Task): boolean => { let up = t.parent_task_id; for (let h = 0; up && h < 12; h++) { if (up === node) return true; up = list.find((x) => x.id === up)?.parent_task_id } return false }
  const askers = others.filter((t) => t.user_status?.state === 'needs' && (below(t) || r.chance(0.3)))
  return Array.from({ length: 1 + r.int(4) }, (_, k) => {
    const state = r.pick(['needs', 'needs', 'working', 'answered', 'new'] as const)
    const asker = state === 'needs' && askers.length && r.chance(0.8) ? r.pick(askers) : null
    const th: Record<string, unknown> = {
      id: `th-${node}-${k}`, title: `Thread ${k}`, state, ask: state === 'needs' ? (asker?.user_status?.ask ?? r.pick(ASKS)) : undefined,
      tasks: asker ? [asker.id] : others.length ? Array.from({ length: 1 + r.int(3) }, () => r.pick(others).id) : [],
      messages: [{ id: `m-${node}-${k}`, at: AT, text: 'About this.', via: 'chat' }], createdAt: AT, updatedAt: r.chance(0.5) ? LATER : AT,
    }
    if (state === 'needs') th.needsAt = AT
    if (asker) th.askOwner = { task: asker.id, ask: asker.user_status!.ask, at: AT, by: `task:${node}` }
    if (r.chance(0.15)) th.closed = { how: 'acked', at: LATER, by: 'human' }
    return th as unknown as OrgThread
  })
}

const SEEDS = 300

describe('the node view reads the rows around as before', () => {
  it(`${SEEDS} seeded boards: every node's view, with and without carry, the same both ways`, async () => {
    const differences: string[] = []
    let views = 0
    let withAround = 0
    let asked = 0
    for (let seed = 1; seed <= SEEDS; seed++) {
      const r = rng(seed)
      const list = Object.freeze(board(r, seed))
      for (const node of [list[0]!.id, list[1]!.id, r.pick(list).id, r.pick(list).id]) {
        const threads = sortedThreads(threadsFor(r, list, node))
        for (const carry of [true, false]) {
          mode.before = true
          const was = await computeNodeView(node, threads, list, { carry })
          mode.before = false
          const is = await computeNodeView(node, threads, list, { carry })
          views++
          if (is.inputs.around) withAround++
          if (is.view.threads.some((t) => (t as { askedIn?: unknown }).askedIn)) asked++
          const text = (v: typeof was) => JSON.stringify({ view: v.view, around: v.inputs.around?.map((t) => t.id), node: v.inputs.node?.id, keep: v.inputs.keep })
          if (text(is) !== text(was) && differences.length < 10) differences.push(`seed ${seed} ${node} carry=${carry}: ${text(is).slice(0, 300)} was ${text(was).slice(0, 300)}`)
          // The same row objects around, in order.
          if (is.inputs.around && was.inputs.around && is.inputs.around.some((t, k) => t !== was.inputs.around![k]) && differences.length < 10) differences.push(`seed ${seed} ${node}: another row object around`)
        }
      }
    }
    mode.before = false
    expect(differences).toEqual([])
    expect(views).toBe(SEEDS * 8)
    // Most views read the rows around (a needs thread or a held result): the comparison is not empty.
    expect(withAround).toBeGreaterThan(views / 2)
    // And many name the task their ask is asked in, which reads the rows around.
    expect(asked, `views with a thread whose ask is asked in a task around: ${asked} of ${views}`).toBeGreaterThan(views / 10)
  })
})
