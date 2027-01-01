/**
 * Whose team a project's tasks are is one rule (src/core/inbox-project.ts ledProjectKeys).
 *
 * A VP was given the Inbox (Task.org_leads). The Org page and the status line named it the lead of
 * the Inbox's tasks, while a Brief's team, written with a project key of its own, held that the
 * Inbox is no one's: answers_ask and the not-done settle refused the VP as "not above" a task and
 * named that same VP as the lead who may settle it. The cases below hold every reader of a lead's
 * projects to one answer, whichever way the project is spelled, and the ratchet keeps a new reader
 * from bringing a key of its own.
 */
import { beforeAll, describe, it, expect, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-lead-projects'))

import { briefTeam } from '../../src/core/brief-team.js'
import { boardFactsOf } from '../../src/core/board-status-facts.js'
import { ledProjectKeys, leadsProject, projectKey } from '../../src/core/inbox-project.js'
import { directionLeadOf } from '../../src/core/org/direction-notice.js'
import { pickLead } from '../../src/core/org/org-tree.js'
import { teamOf } from '../../src/core/org/team-asks.js'
import { standsAbove } from '../../src/core/sessions/ask-answer.js'
import { followContext, statusFollowersOf } from '../../src/core/sessions/status-push.js'
import { leadsOver } from '../../src/core/task-tree-index.js'
import type { Task } from '../../src/core/types.js'
import { loadSources, type SourceSet } from '../helpers/source-files.js'

const task = (id: string, over: Partial<Task> = {}): Task => ({
  id, title: id, project: 'Garden', phase: 'IN_PROGRESS', status: 'in_progress', created_at: '2026-11-01T00:00:00.000Z', ...over,
} as Task)

/** [what the lead leads it as, the lead's own project, its org_leads, the task's project] */
const LED: Array<[string, string, string[], string]> = [
  ['its own project', 'Garden', [], 'Garden'],
  ['a project put under it', 'Orchard', ['Garden'], 'Garden'],
  ['a project put under it, in another case', 'Orchard', ['garden '], 'GARDEN'],
  ['the Inbox put under it', 'Orchard', ['Meadow', 'Inbox'], 'Inbox'],
  ['the Inbox put under it, in another case', 'Orchard', ['inbox'], 'Inbox'],
  ['the Inbox put under it, a task an older build filed with no project', 'Orchard', ['Inbox'], ''],
  ['the Inbox as its own project', 'Inbox', [], 'Inbox'],
]
const NOT_LED: Array<[string, string, string[], string]> = [
  ['another project', 'Orchard', ['Meadow'], 'Garden'],
  ['the Inbox, led by nobody', 'Orchard', ['Meadow'], 'Inbox'],
  ['a task with no project, the Inbox led by nobody', 'Orchard', [], ''],
]

/** Every reader that says whether `lead` leads `t` by its project. */
async function readers(lead: Task, t: Task, all: Task[]): Promise<Record<string, boolean>> {
  const { byId, vpOf, main } = await followContext(all)
  return {
    leadsProject: leadsProject(lead, t.project),
    'the Org page (pickLead)': pickLead(all, t.project ?? '')?.id === lead.id,
    'the Org team (teamOf)': teamOf(all, t)?.lead.id === lead.id,
    'the status line (statusFollowersOf)': statusFollowersOf(t, byId, vpOf, main).some((f) => f.id === lead.id),
    'the Brief (briefTeam)': briefTeam(lead, all).some((m) => m.id === t.id),
    'answers in the user\'s place (standsAbove)': standsAbove(lead, t, all),
    'the task tree (leadsOver)': leadsOver(t, all, new Map(all.map((x) => [x.id, x]))).some((l) => l.id === lead.id),
    'a failure\'s lead (projectLeads)': boardFactsOf(all, true, false).projectLeads.has(projectKey(t.project)),
  }
}

describe('a lead and the projects it leads: every reader agrees', () => {
  for (const [cases, want] of [[LED, true], [NOT_LED, false]] as const) {
    for (const [name, own, also, project] of cases) {
      it(`${want ? 'leads' : 'does not lead'} ${name}`, async () => {
        const lead = task('vp', { project: own, org_role: 'lead', ...(also.length ? { org_leads: also } : {}) })
        const t = task('t', { project })
        const all = [task('main', { org_role: 'main', project: 'Ask' }), lead, t]
        const said = await readers(lead, t, all)
        expect(said).toEqual(Object.fromEntries(Object.keys(said).map((k) => [k, want])))
      })
    }
  }

  it('leading a project puts nobody but a lead above its tasks, and never the task itself or Main', () => {
    const lead = task('vp', { project: 'Orchard', org_role: 'lead', org_leads: ['Inbox'] })
    const main = task('main', { org_role: 'main', project: 'Inbox' })
    const [a, b] = [task('a', { project: 'Inbox' }), task('b', { project: 'Inbox' })]
    const plugin = task('p', { project: 'Inbox', plugin_only: 'practice' })
    const router = task('router', { project: 'Inbox', org_role: 'router' })
    const all = [main, lead, a, b, plugin, router]
    expect(standsAbove(lead, router, all), 'a router stands beside the VPs').toBe(false)
    expect(standsAbove(a, b, all), 'a peer in the Inbox').toBe(false)
    expect(standsAbove(a, lead, all), 'a worker over its lead').toBe(false)
    expect(standsAbove(lead, lead, all)).toBe(false)
    expect(standsAbove(lead, main, all)).toBe(false)
    expect(standsAbove(lead, plugin, all), 'a plugin\'s own task is no one\'s team').toBe(false)
    expect(standsAbove(task('other', { project: 'Meadow', org_role: 'lead' }), a, all), 'another VP').toBe(false)
  })

  it('a closed lead stands above none of its projects\' tasks, whichever way it led them', () => {
    const t = task('t', { project: 'Inbox' })
    for (const led of [{ project: 'Inbox' }, { project: 'Orchard', org_leads: ['Inbox'] }]) {
      const lead = task('vp', { ...led, org_role: 'lead' })
      const closed = { ...lead, phase: 'COMPLETE', status: 'done' } as Task
      expect(standsAbove(lead, t, [lead, t])).toBe(true)
      expect(standsAbove(closed, t, [closed, t])).toBe(false)
    }
  })

  it('an org role nobody decided on is no lead\'s team', () => {
    const lead = task('vp', { project: 'Inbox', org_role: 'lead' })
    const t = task('t', { project: 'Inbox', org_role: 'some-new-role' as never })
    expect(standsAbove(lead, t, [lead, t])).toBe(false)
  })

  it('a blank project on a lead is no project, and a task that is no lead leads none', () => {
    expect([...ledProjectKeys({ project: '', org_role: 'lead', org_leads: ['Seeds', ' '] })]).toEqual(['seeds'])
    expect([...ledProjectKeys({ project: 'Garden', org_leads: ['Seeds'] })]).toEqual([])
  })

  it('a note between two tasks of one VP is its team at work, in the Inbox too', () => {
    const lead = task('vp', { project: 'Orchard', org_role: 'lead', org_leads: ['Inbox'] })
    const [from, to] = [task('from', { project: '' }), task('to', { project: 'Inbox', parent_task_id: 'vp' })]
    const all = [lead, from, to, task('sub', { project: 'Inbox', parent_task_id: 'from' })]
    expect(directionLeadOf(all, from, to)).toBeNull()
    expect(directionLeadOf(all, { ...from, project: 'Meadow' }, to)?.id).toBe('vp')
  })
})

describe('ratchet: a lead\'s projects are read through the one rule', () => {
  /** Files that read `org_leads` themselves, each with why it is no question of whose task it is. */
  const READS: Record<string, string> = {
    'src/core/inbox-project.ts': 'THE rule: ledProjectKeys',
    'src/core/types.ts': 'the field',
    'src/core/brief-team.ts': 'the field of the rows it takes',
    'src/core/private-tasks/sync-task-fields.ts': 'names every field of a task a sync plugin is handed or not: whose project it is, it never asks',
    'src/core/org/org-tree.ts': 'leadsAlso: led for ANOTHER project (its own left out), and the names the Org page draws',
    'src/core/org/org-store.ts': 'writes the list, as the user moves projects between VPs',
    'src/core/org/org-node-edit.ts': 'edits the list and shows its names',
    'src/core/org/org-pins.ts': 'the row a project shows under when ANOTHER project\'s VP leads it',
    'src/core/org/direction-notice.ts': 'the field of the rows it takes',
    'src/core/org/thread-follow.ts': 'the field of the rows it takes, and a key that changes when the list does',
    'src/core/org/thread-where.ts': 'whether a lead leads ANOTHER project at all, so is a VP: no project is asked of it',
    'src/core/sessions/brief-rules.ts': 'shows the names',
    'src/core/sessions/import-project-vp.ts': 'which import projects are led already: a list of names',
    'src/core/sessions/caller-placement.ts': 'carries the list to the caller\'s row',
    'src/core/sessions/session-context.ts': 'shows the names in the lead\'s prompt',
    'src/core/task-projection.ts': 'copies the list to a replica',
    'src/core/task-tree-index.ts': 'the tree\'s shape: whether the list changed',
    'src/core/test-run-sweep.ts': 'whether a test run\'s row names a real project',
    'web/src/components/org/org-channels-model.ts': 'the names of the projects a VP took over',
    'web/src/hooks/task-list-merge.ts': 'whether the list changed',
  }
  let src: SourceSet
  beforeAll(async () => { src = await loadSources(process.cwd(), ['src', 'web/src']) }, 60_000)

  it('sees the source', () => {
    expect(src.files.length).toBeGreaterThan(500)
  })

  it('no file outside the list reads org_leads: ask leadsProject or ledProjectKeys', () => {
    const readers = src.filesWith(/\borg_leads\b/)
    expect(readers.filter((f) => !READS[f])).toEqual([])
    expect(Object.keys(READS).filter((f) => !readers.includes(f)), 'listed, but reads it no more: take it off').toEqual([])
  })

  /** Files that put a lead's own project beside its org_leads, each with why it is no question of whose task it is. */
  const JOINS: Record<string, string> = {
    'src/core/inbox-project.ts': 'THE rule: ledProjectKeys',
    'src/core/org/org-tree.ts': 'draws a row for each project a lead leads; pickLead says whose it is',
    'src/core/org/org-store.ts': 'the names in the text a VP reads as it takes a project over',
    'src/core/org/org-node-edit.ts': 'whether a new VP name is a project a VP leads already',
    'src/core/sessions/brief-rules.ts': 'shows the names',
  }
  it('no file outside the list joins a lead\'s own project with its org_leads', () => {
    const joins = /\[[^\[\];]*\bproject\b[^;]{0,40}?\.\.\.\(?[\w.!]*\borg_leads\b/
    // The copies that were here before: a match, a set and a loop.
    expect('![parent.project, ...(parent.org_leads ?? [])].some((p) => same(p, x))').toMatch(joins)
    expect('new Set([l.project, ...(l.org_leads ?? [])].map(key).filter(Boolean))').toMatch(joins)
    expect('for (const p of [t.project, ...(t.org_leads ?? [])]) {').toMatch(joins)
    const found = src.filesWith(joins)
    expect(found.filter((f) => !JOINS[f])).toEqual([])
    expect(Object.keys(JOINS).filter((f) => !found.includes(f)), 'listed, but joins them no more: take it off').toEqual([])
  })
})
