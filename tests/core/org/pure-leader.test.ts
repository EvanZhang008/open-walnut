/**
 * Pure leader (src/core/org/pure-leader.ts; 2026-12-10, the user: "turn a button on, pure leader, so it
 * shoudl only orchedtraer, do task delegation, make decision, plan and for detiala or subtask, acreate
 * the subagtne or usubtask"): which tasks the switch holds for, the block their prompt carries, that a
 * running session hears it turned on and gone, the hand-on hint's words, and the reminder hook the
 * spawn adds from the prompt.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { _resetPureLeaderForTesting, setPureLeaderSwitch } from '../../../src/core/org/pure-leader-switch.js'
import { isPureLeader, pureLeaderBlock, pureLeaderOfPrompt } from '../../../src/core/org/pure-leader.js'
import { orgHandOnHint } from '../../../src/core/org/core-instructions.js'
import { defaultInstructions } from '../../../src/core/sessions/session-context.js'
import { instructionNoticeFor } from '../../../src/core/sessions/instruction-notice.js'
import { orgRoleOfPrompt } from '../../../src/core/org/org-prompt-role.js'
import { hintTargetOf } from '../../../src/core/hints/hint-send.js'
import { effectiveHints, hintApplies } from '../../../src/core/hints/hint-registry.js'
import { sessionSettingsHooks } from '../../../src/providers/session-settings-hooks.js'
import { orgWorkReminder } from '../../../src/providers/org-work-guard-hook.js'

const LEADER = { id: 'pl-1', title: 'Fleet cost review', project: 'Orchard', pure_leader: true } as const
const HEAD = "Pure leader, the user's setting for your task ("

afterEach(() => _resetPureLeaderForTesting())

describe('which tasks the switch holds for', () => {
  it('only with the experiment on, the field set, and no org node nor ask', () => {
    expect(isPureLeader(LEADER)).toBe(false)
    setPureLeaderSwitch(true)
    expect(isPureLeader(LEADER)).toBe(true)
    expect(isPureLeader({ ...LEADER, pure_leader: undefined })).toBe(false)
    expect(isPureLeader({ ...LEADER, org_role: 'lead' })).toBe(false)
    expect(isPureLeader({ ...LEADER, org_role: 'main' })).toBe(false)
    expect(isPureLeader({ ...LEADER, walnut_agent: true })).toBe(false)
    expect(isPureLeader({ ...LEADER, project: 'Ask Walnut' })).toBe(false)
    expect(isPureLeader(null)).toBe(false)
  })
})

describe('the prompt block', () => {
  it('rides a Pure leader\'s prompt after the work rules it lifts, and no other task\'s', () => {
    expect(defaultInstructions(LEADER as never)).not.toContain(HEAD)
    setPureLeaderSwitch(true)
    const prompt = defaultInstructions(LEADER as never)
    expect(prompt).toContain(HEAD)
    // After every rule it lifts in part (the work rules, the charter's ask before splitting), so "the rules above" names them.
    expect(prompt.indexOf(HEAD)).toBeGreaterThan(prompt.indexOf('Split work with your own tools'))
    expect(prompt.indexOf(HEAD)).toBeGreaterThan(prompt.indexOf('asking the user before splitting'))
    expect(prompt).toContain('host_exec and the browser do')
    expect(prompt).toContain('starting a subagent do not count')
    expect(prompt).toContain('never stops a command')
    expect(defaultInstructions({ ...LEADER, pure_leader: undefined } as never)).not.toContain(HEAD)
    expect(defaultInstructions({ ...LEADER, org_role: 'lead' } as never)).not.toContain(HEAD)
    expect(pureLeaderBlock({ ...LEADER, walnut_agent: true })).toBe('')
  })

  it('a running session hears it turned on, and that it is gone when turned off', () => {
    setPureLeaderSwitch(true)
    const on = defaultInstructions(LEADER as never)
    const off = defaultInstructions({ ...LEADER, pure_leader: undefined } as never)
    const told = instructionNoticeFor({ appliedAppendSystemPrompt: off, engine: 'claude-code' } as never, LEADER as never, { ignoreTold: false })
    expect(told).toContain(HEAD)
    const gone = instructionNoticeFor({ appliedAppendSystemPrompt: on, engine: 'claude-code' } as never, { ...LEADER, pure_leader: undefined } as never, { ignoreTold: false })
    expect(gone).not.toBeNull()
    expect(gone).toContain('is gone; none of its lines apply any more')
    expect(gone).toContain('You lead this task')
    // Unchanged, nothing is told.
    expect(instructionNoticeFor({ appliedAppendSystemPrompt: on, engine: 'claude-code' } as never, LEADER as never, { ignoreTold: false })).toBeNull()
  })

  it('the spawn reads the role from it: the reminder hook, never an org role', () => {
    setPureLeaderSwitch(true)
    const prompt = defaultInstructions(LEADER as never)
    expect(pureLeaderOfPrompt(prompt)).toBe(true)
    expect(orgRoleOfPrompt(prompt)).toBeUndefined()
    expect(pureLeaderOfPrompt(defaultInstructions({ ...LEADER, pure_leader: undefined } as never))).toBe(false)
    const hooks = JSON.stringify(sessionSettingsHooks({}, { pureLeader: pureLeaderOfPrompt(prompt), prompt }))
    expect(hooks).toContain("ROLE='leader'")
    expect(hooks).toContain(orgWorkReminder('leader').slice(0, 40))
    expect(JSON.stringify(sessionSettingsHooks({}, { prompt: 'x' }))).not.toContain("ROLE='leader'")
  })
})

describe('the hand-on hint', () => {
  it('reaches a Pure leader by its own switch, in its own words, its role unchanged', () => {
    setPureLeaderSwitch(true)
    const target = hintTargetOf('s1', LEADER as never)
    expect(target).toMatchObject({ role: 'other', pureLeader: true })
    // A subtask that leads stays a worker for every other hint.
    expect(hintTargetOf('s1', { ...LEADER, parent_task_id: 'p' } as never)).toMatchObject({ role: 'worker', pureLeader: true })
    const handOn = effectiveHints(null).find((h) => h.kind === 'hand-on')!
    expect(hintApplies(handOn, target)).toBe(true)
    expect(handOn.identity({ config: null, record: null, role: 'other', pureLeader: true } as never)).toBe(orgHandOnHint('leader'))
    expect(orgHandOnHint('leader')).toContain('you lead this task')
    expect(orgHandOnHint('leader')).toContain('Agent tool')
    // A saved audience from before the switch (Main's and the leads' only) still reaches it.
    const saved = effectiveHints({ session: { hints: { 'hand-on': { audience: { roles: ['main', 'lead'] } } } } } as never).find((h) => h.kind === 'hand-on')!
    expect(hintApplies(saved, target)).toBe(true)
    // Only hand-on: another role-limited hint does not reach it by this switch.
    expect(hintApplies({ ...handOn, kind: 'custom-x' }, target)).toBe(false)
    // Off, the same task hears no hand-on hint.
    _resetPureLeaderForTesting()
    const plain = hintTargetOf('s1', LEADER as never)
    expect(plain.pureLeader).toBeUndefined()
    expect(hintApplies(handOn, plain)).toBe(false)
  })
})
