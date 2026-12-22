/**
 * buildOrgTree picks each project's lead from the board's leads alone (src/core/org/org-tree.ts):
 * pickLead reads no other task, so the tree is the one it was when every project's pick read the
 * whole board (the trunk copy in org-tree-before-lead-pool.ts), field by field, on boards made at
 * random from seeds: leads of several projects (org_leads), projects with no lead, the Inbox under
 * its spellings and as no project at all, VPs and Directors, completed and plugin-only leads,
 * project names that differ only in case or spaces, parents in another project and parent loops;
 * an empty board, and two boards of a real user's size.
 *
 * The lasting guard is the second case (a pick over the leads is the pick over the board): it needs
 * no copy. The first holds the change itself; the copy may go once a change to the tree's rules
 * would otherwise have to be made twice.
 *
 * 2026-12-21: every send into a lead or the main agent built the tree before its row was stored, and
 * the pick per project made the build cost projects x tasks: about 90 ms on a board of 8,930 tasks
 * over 60 projects in the dev container.
 */
import fs from 'node:fs'
import { describe, expect, it } from 'vitest'
import { buildOrgTree, pickLead, type OrgTaskLike } from '../../../src/core/org/org-tree.js'
import { buildOrgTreeBeforeLeadPool } from './org-tree-before-lead-pool.js'
import { rng, TASK_ROWS } from '../../helpers/real-size-home.js'

const NAMES = ['Walnut', 'walnut', ' Walnut ', 'WALNUT', 'Orchard', 'orchard', 'Inbox', 'inbox', '', 'Garden', 'Shed', 'Ask Walnut', 'Pond']
const PHASES = ['TODO', 'IN_PROGRESS', 'AGENT_COMPLETE', 'AWAIT_HUMAN_ACTION', 'NEED_ACTION', 'WAITING', 'COMPLETE'] as const
const STATES = ['needs', 'read', 'working', 'waiting', 'done'] as const
const DIRECTORS = [undefined, undefined, 'yes', 'no'] as const

/** A board from one seed: up to 80 tasks over NAMES, or `count` tasks over `names`. */
function board(seed: number, count?: number, names: readonly string[] = NAMES): OrgTaskLike[] {
  const r = rng(seed)
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(r() * xs.length)]!
  const n = count ?? 1 + Math.floor(r() * 80)
  // Few distinct times, so ties in the lead's age and the work's order are common.
  const at = (): string => `2026-12-0${1 + Math.floor(r() * 3)}T0${Math.floor(r() * 3)}:00:00Z`
  const out: OrgTaskLike[] = []
  for (let i = 0; i < n; i++) {
    const roll = r()
    const role = roll < 0.04 ? 'main' : roll < 0.26 ? 'lead' : roll < 0.29 ? 'router' : undefined
    const t: OrgTaskLike = {
      id: `t${seed}-${i}`, title: r() < 0.03 ? '.metadata note' : `Task ${i}`, project: pick(names), phase: pick(PHASES),
      created_at: at(), updated_at: at(),
      ...(role ? { org_role: role } : {}),
    }
    // No project at all: the tree reads it as the Inbox.
    if (r() < 0.03) delete t.project
    if (role === 'lead') {
      if (r() < 0.5) t.org_leads = Array.from({ length: 1 + Math.floor(r() * 3) }, () => pick(names))
      if (r() < 0.3) t.org_name = pick(['Ops', ' Ops ', 'Garden lead', ''])
    }
    if (role === 'router') { t.router_area_id = `area-${i}`; t.router_links = ['x']; if (r() < 0.5) t.router_paused = false }
    if (!role && r() < 0.05) t.self_router = { links: ['y'], ...(r() < 0.5 ? { name: 'Self' } : {}) }
    if (r() < 0.05) t.plugin_only = 'some-plugin'
    if (r() < 0.04) t.walnut_agent = true
    if (r() < 0.6) t.user_status = { state: pick(STATES), ...(r() < 0.1 ? { snoozed: true } : {}) } as OrgTaskLike['user_status']
    if (r() < 0.3) t.session_id = `s-${i}`
    if (r() < 0.1) t.exec_session_id = `e-${i}`
    const director = pick(DIRECTORS)
    if (director) t.director = director as OrgTaskLike['director']
    if (r() < 0.1) t.completed_at = at()
    out.push(t)
  }
  // Parents: mostly an earlier task (its project or another), sometimes a later one (a loop can form), itself, or one not on the board.
  for (const t of out) {
    const roll = r()
    if (roll < 0.45) t.parent_task_id = out[Math.floor(r() * out.length)]!.id
    else if (roll < 0.48) t.parent_task_id = t.id
    else if (roll < 0.5) t.parent_task_id = 'gone'
  }
  return out
}

/** A real user's size: TASK_ROWS tasks over 60 projects (a lead is drawn for about a fifth of the tasks, as above). */
const REAL_PROJECTS = Array.from({ length: 60 }, (_, i) => `Project ${i}`)

/** The seeds: the same 600 each run, and one from the clock, printed: ORG_TREE_SEED=<it> runs a red one again. */
const CLOCK_SEED = Number(process.env.ORG_TREE_SEED) || Date.now() % 1_000_000_007
const SEEDS = [...Array.from({ length: 600 }, (_, i) => i + 1), CLOCK_SEED]

describe('buildOrgTree picks leads from the leads alone', () => {
  it('builds the tree trunk built, field by field, on 600 random boards, an empty one and two of a real size', () => {
    console.log('org-tree-lead-pool clock seed', CLOCK_SEED)
    let leadsPicked = 0
    let leadOnlyProjects = 0
    const boards: Array<[string, OrgTaskLike[]]> = [
      ...SEEDS.map((seed) => [`seed ${seed}`, board(seed)] as [string, OrgTaskLike[]]),
      ['empty board', []],
      ...[7, 8].map((seed) => [`real size, seed ${seed}`, board(seed, TASK_ROWS, REAL_PROJECTS)] as [string, OrgTaskLike[]]),
    ]
    for (const [name, tasks] of boards) {
      const tree = buildOrgTree(tasks)
      expect(tree, name).toStrictEqual(buildOrgTreeBeforeLeadPool(tasks))
      leadsPicked += tree.projects.filter((p) => p.lead).length
      leadOnlyProjects += tree.projects.filter((p) => p.lead && p.teams.length === 0).length
    }
    // The boards reach both of the tree's lead picks: a project with open work, and one only a lead keeps.
    expect(leadsPicked).toBeGreaterThan(600)
    expect(leadOnlyProjects).toBeGreaterThan(100)
  })

  it('picks the same lead from the leads as from the whole board, for every name a board can ask', () => {
    for (const seed of SEEDS) {
      const tasks = board(seed)
      const leads = tasks.filter((t) => t.org_role === 'lead')
      for (const name of NAMES) {
        expect(pickLead(leads, name), `seed ${seed}, ${JSON.stringify(name)}`).toBe(pickLead(tasks, name))
      }
    }
  })

  it('compares against a reference that still picks from the whole board', () => {
    // The first case is a check only while its reference is trunk's pick: pasting the module's new
    // body over the copy would make it pass for ever.
    const src = fs.readFileSync(new URL('./org-tree-before-lead-pool.ts', import.meta.url), 'utf8').replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '')
    expect(src).toContain('pickLead(tasks, project)')
    expect(src).toContain('pickLead(tasks, name)')
    expect(src).not.toMatch(/\bleads\b/)
  })
})
