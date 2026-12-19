/**
 * Every leader keeps its own threads true (2026-12-01, the user, in a lead's chat: "all leader need
 * to actively maintain all the thread, also try to make sure they are still accurate and up to
 * date"). Pinned here:
 *  - the rule's words (src/core/org/thread-upkeep.ts) and that it is in the default instructions of
 *    every leader role, Main and lead (a VP is a lead), once;
 *  - every way a leader's core instructions are written (Walnut's default, the default with lines
 *    an agent added, the user's own words, cleared by the user) carries it once, so no leader is
 *    left without it.
 * Invented orchard data.
 */
import { describe, it, expect, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-thread-upkeep-rule'))

import { THREADS_UPKEEP_MARKS, THREADS_UPKEEP_RULE } from '../../../src/core/org/thread-upkeep.js'
import { DEFAULT_ORG_INSTRUCTIONS } from '../../../src/core/org/core-instructions.js'
import { coreInstructionsBlock } from '../../../src/core/sessions/session-context.js'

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
