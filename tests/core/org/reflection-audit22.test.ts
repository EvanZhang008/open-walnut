/**
 * The follow-ups of the 2026-12-16 audit of the reflection (src/core/org/reflection/): the step check held a correction that has the session fix its own draft and ask a non-author to review it
 * again, as a review request in the user's name.
 */
import { describe, it, expect } from 'vitest'
import { GATE_SYSTEM, GATE_VERSION } from '../../../src/core/org/reflection/step-gate.js'

describe('a review of the agent\'s own work by another agent', () => {
  it('is no step of the user\'s, unless a person or his account is named', () => {
    expect(GATE_VERSION).toBeGreaterThanOrEqual(18)
    expect(GATE_SYSTEM).toContain('having another AI agent or model review the agent\'s own work')
    expect(GATE_SYSTEM).toContain('unless the instruction names a person to ask or a review request sent through his account')
  })
})
