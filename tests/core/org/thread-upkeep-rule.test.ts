/**
 * Every leader keeps its own threads true (2026-12-01, the user, in a lead's chat: "all leader need
 * to actively maintain all the thread, also try to make sure they are still accurate and up to
 * date"). Pinned here:
 *  - the rule's words (src/core/org/thread-upkeep.ts) and that it is in the default instructions of
 *    every leader role, Main and lead (a VP is a lead), once;
 *  - every way a leader's core instructions are written (Walnut's default, the default with lines
 *    an agent added, the user's own words, cleared by the user) carries it once, so no leader is
 *    left without it;
 *  - the server side: the thread check (threads_audit) names a card whose task ended after the
 *    card was last written, and the pass hands it the tasks so it can.
 * Invented orchard data.
 */
import { describe, it, expect, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-thread-upkeep-rule'))

import { THREADS_UPKEEP_MARKS, THREADS_UPKEEP_RULE } from '../../../src/core/org/thread-upkeep.js'
import { DEFAULT_ORG_INSTRUCTIONS } from '../../../src/core/org/core-instructions.js'
import { coreInstructionsBlock } from '../../../src/core/sessions/session-context.js'
import { ENDED_PAST_GRACE_MS, endedPastCard, findingLine, ruleFindings, staleFinding, type NamedTask } from '../../../src/core/org/thread-audit-rules.js'
import type { OrgThread } from '../../../src/core/org/threads-model.js'

const REPO = path.resolve(__dirname, '../../..')
const count = (hay: string, needle: string) => hay.split(needle).length - 1

describe('the rule', () => {
  it('keeps its words, in plain ASCII', () => {
    for (const m of THREADS_UPKEEP_MARKS) expect(THREADS_UPKEEP_RULE).toContain(m)
    expect(/^[\x20-\x7e]+$/.test(THREADS_UPKEEP_RULE)).toBe(true)
  })

  it('is in the default instructions of every leader role, once', () => {
    const roles = Object.keys(DEFAULT_ORG_INSTRUCTIONS)
    expect(roles.sort()).toEqual(['lead', 'main'])
    for (const role of roles) expect(count(DEFAULT_ORG_INSTRUCTIONS[role as 'main' | 'lead'], THREADS_UPKEEP_RULE), role).toBe(1)
  })

  it('reaches every leader, whoever wrote its core instructions', () => {
    const at = '2026-12-01T08:00:00Z'
    for (const org_role of ['main', 'lead'] as const) {
      const variants = [
        { org_role, project: 'Orchard' },
        { org_role, project: 'Orchard', org_instructions: { text: 'Prune in March.', at, by: 'task:lead-1' } },
        { org_role, project: 'Orchard', org_instructions: { text: 'Prune in March.', at, by: 'human' } },
        { org_role, project: 'Orchard', org_instructions: { text: '', at, by: 'human' } },
      ]
      for (const task of variants) expect(count(coreInstructionsBlock(task), THREADS_UPKEEP_RULE), JSON.stringify(task)).toBe(1)
    }
    // Not a leader: no core instructions, so no rule.
    expect(coreInstructionsBlock({ project: 'Orchard' })).toBe('')
  })
})

const NOW = Date.parse('2026-12-01T12:00:00Z')
const H = 3_600_000
const iso = (msAgo: number) => new Date(NOW - msAgo).toISOString()
const NODE = 'lead-1'
const card = (extra: Partial<OrgThread> = {}): OrgThread => ({
  id: 'th-u1', title: 'Pear orchard irrigation', state: 'answered', messages: [], createdAt: iso(48 * H), updatedAt: iso(10 * H),
  reply: 'The timer is being replaced; the new one goes in this week.', tasks: ['task-pear'], ...extra,
} as OrgThread)
const tasksOf = (...ts: NamedTask[]) => new Map(ts.map((t) => [t.id, t] as const))
const ended = (id: string, msAgo: number, phase: NamedTask['phase'] = 'COMPLETE'): NamedTask => ({ id, title: `Task ${id}`, phase, phase_changed_at: iso(msAgo) })

describe('the thread check finds a card its work moved past', () => {
  it('an answered, pending or working card whose task completed or finished after it was written', () => {
    for (const state of ['answered', 'pending', 'working'] as const) {
      const f = staleFinding(card({ state, updatedAt: iso(10 * H) }), NODE, NOW, tasksOf(ended('task-pear', 2 * H)))
      expect(f, state).toMatchObject({ kind: 'stale', key: 'stale:th-u1', why: 'task task-pear ended since its last write' })
    }
    expect(staleFinding(card(), NODE, NOW, tasksOf(ended('task-pear', 2 * H, 'AGENT_COMPLETE')))?.kind).toBe('stale')
    // A task done last of several is the one named.
    expect(endedPastCard(card({ tasks: ['task-a', 'task-b'] }), NODE, tasksOf(ended('task-a', 5 * H), ended('task-b', 2 * H)), NOW)?.task.id).toBe('task-b')
  })

  it('never for a card written since, a task still running, the node itself, a decision, within the grace, snoozed or closed', () => {
    const t = tasksOf(ended('task-pear', 2 * H))
    expect(staleFinding(card({ updatedAt: iso(H) }), NODE, NOW, t)).toBeNull()
    expect(staleFinding(card(), NODE, NOW, tasksOf({ id: 'task-pear', title: 'Pear', phase: 'IN_PROGRESS', phase_changed_at: iso(2 * H) }))).toBeNull()
    expect(staleFinding(card({ tasks: [NODE] }), NODE, NOW, tasksOf(ended(NODE, 2 * H)))).toBeNull()
    expect(staleFinding(card({ state: 'needs' }), NODE, NOW, t)).toBeNull()
    expect(staleFinding(card(), NODE, NOW, tasksOf(ended('task-pear', ENDED_PAST_GRACE_MS - 60_000)))).toBeNull()
    expect(staleFinding(card({ snoozed: { at: iso(9 * H), until: iso(-24 * H) } } as Partial<OrgThread>), NODE, NOW, t)).toBeNull()
    expect(staleFinding(card({ closed: { at: iso(H), by: 'human', how: 'acked' } as OrgThread['closed'] }), NODE, NOW, t)).toBeNull()
    expect(staleFinding(card(), NODE, NOW)).toBeNull()
  })

  it('ruleFindings reads the tasks, and its note line says how to fix the card, with the task id whole', () => {
    const id = '1d89b9fd-280d-53e1-a0c6-55aa05419b39'
    const [f] = ruleFindings([card({ tasks: [id] })], NODE, NOW, [ended(id, 2 * H)])
    expect(f?.kind).toBe('stale')
    const line = findingLine(f!, true)
    expect(line).toContain(id)
    expect(line).toMatch(/Check where it stands/)
  })

  it('the pass hands the tasks to the rules', () => {
    const src = fs.readFileSync(path.join(REPO, 'src/core/org/thread-audit.ts'), 'utf-8')
    const calls = [...src.matchAll(/\bruleFindings\(([^)]*)\)/g)].map((m) => m[1])
    expect(calls).toEqual(['own, taskId, now, all'])
  })
})
