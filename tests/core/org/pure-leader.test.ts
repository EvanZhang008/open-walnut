/**
 * Pure leader (src/core/org/pure-leader.ts; 2026-12-10, the user: "turn a button on, pure leader, so it
 * shoudl only orchedtraer, do task delegation, make decision, plan and for detiala or subtask, acreate
 * the subagtne or usubtask"): which tasks the switch holds for, the block their prompt carries, that a
 * running session hears it turned on and gone, the hand-on hint's words, and the reminder hook the
 * spawn adds from the prompt.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { _resetPureLeaderForTesting, setPureLeaderSwitch } from '../../../src/core/org/pure-leader-switch.js'
import { isPureLeader, pureLeaderBlock, pureLeaderOfPrompt, pureLeaderSetting } from '../../../src/core/org/pure-leader.js'
import { _setOpenParentsForTesting } from '../../../src/core/org/leads-others.js'
import { orgHandOnHint } from '../../../src/core/org/core-instructions.js'
import { defaultInstructions } from '../../../src/core/sessions/session-context.js'
import { instructionNoticeFor } from '../../../src/core/sessions/instruction-notice.js'
import { orgRoleOfPrompt } from '../../../src/core/org/org-prompt-role.js'
import { hintTargetOf } from '../../../src/core/hints/hint-send.js'
import { effectiveHints, hintApplies } from '../../../src/core/hints/hint-registry.js'
import { sessionSettingsHooks } from '../../../src/providers/session-settings-hooks.js'
import { orgWorkReminder } from '../../../src/providers/org-work-guard-hook.js'
import { PROMPT_BLOCKS, charLength } from '../../../src/core/sessions/prompt-blocks.js'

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

describe('Auto, On and Off', () => {
  const SUBTASKS = (n: number, phase = 'IN_PROGRESS') => Array.from({ length: n }, () => ({ parent_task_id: 'pl-1', phase }))
  afterEach(() => _setOpenParentsForTesting([]))

  it('Auto (no value) is on with 3 or more direct subtasks while one is open, and off below', () => {
    setPureLeaderSwitch(true)
    const auto = { ...LEADER, pure_leader: undefined }
    expect(pureLeaderSetting(auto)).toBe('auto')
    _setOpenParentsForTesting(SUBTASKS(2))
    expect(isPureLeader(auto)).toBe(false)
    expect(defaultInstructions(auto as never)).not.toContain(HEAD)
    // A grandchild does not count; another task's subtasks do not either.
    _setOpenParentsForTesting([...SUBTASKS(2), { parent_task_id: 'grandchild-parent', phase: 'TODO' }, { parent_task_id: 'pl-2', phase: 'TODO' }])
    expect(isPureLeader(auto)).toBe(false)
    _setOpenParentsForTesting(SUBTASKS(3))
    expect(isPureLeader(auto)).toBe(true)
    const prompt = defaultInstructions(auto as never)
    expect(prompt).toContain(HEAD)
    expect(prompt).toContain('it is on Auto: your task has 3 or more subtasks, one still open')
    expect(pureLeaderOfPrompt(prompt)).toBe(true)
    // A done subtask still counts, so it stays a leader while it wraps up the rest; none open, it is off.
    _setOpenParentsForTesting([...SUBTASKS(2, 'COMPLETE'), ...SUBTASKS(1)])
    expect(isPureLeader(auto)).toBe(true)
    _setOpenParentsForTesting(SUBTASKS(5, 'COMPLETE'))
    expect(isPureLeader(auto)).toBe(false)
  })

  it('a reviewer subtask never counts: a coding task with a review open is no leader (2026-12-14)', () => {
    setPureLeaderSwitch(true)
    const auto = { ...LEADER, pure_leader: undefined }
    const review = (phase: string, title = 'Review: send hold of a card taller than the chat box') => ({ parent_task_id: 'pl-1', phase, title })
    // The task that showed it: twelve finished reviews, a repro, and one review open.
    _setOpenParentsForTesting([...Array.from({ length: 12 }, () => review('COMPLETE')), { parent_task_id: 'pl-1', phase: 'COMPLETE', title: 'Reproduce late growth' }, review('IN_PROGRESS')])
    expect(isPureLeader(auto)).toBe(false)
    expect(defaultInstructions(auto as never)).not.toContain(HEAD)
    // A big change's four reviewers at once, in either language.
    _setOpenParentsForTesting([review('TODO'), review('TODO', 'Code review: design'), review('TODO', 'Verifier: final build'), review('TODO', '\u8bc4\u5ba1\u7b2c 2 \u8f6e')])
    expect(isPureLeader(auto)).toBe(false)
    // Workers still count beside a review.
    _setOpenParentsForTesting([...SUBTASKS(3), review('TODO')])
    expect(isPureLeader(auto)).toBe(true)
  })

  it('Off (false) is never on, however many; On is on with none; the experiment off holds every one', () => {
    setPureLeaderSwitch(true)
    _setOpenParentsForTesting(SUBTASKS(9))
    expect(pureLeaderSetting({ pure_leader: false })).toBe('off')
    expect(isPureLeader({ ...LEADER, pure_leader: false })).toBe(false)
    _setOpenParentsForTesting([])
    expect(isPureLeader(LEADER)).toBe(true)
    expect(defaultInstructions(LEADER as never)).toContain('(he turned it On)')
    _resetPureLeaderForTesting()
    _setOpenParentsForTesting(SUBTASKS(9))
    expect(isPureLeader({ ...LEADER, pure_leader: undefined })).toBe(false)
  })

  it('a running session on Auto is told when the 3rd subtask opens, and that it is gone when the last open one closes', () => {
    setPureLeaderSwitch(true)
    const auto = { ...LEADER, pure_leader: undefined }
    _setOpenParentsForTesting(SUBTASKS(2))
    const before = defaultInstructions(auto as never)
    _setOpenParentsForTesting(SUBTASKS(3))
    const after = defaultInstructions(auto as never)
    expect(instructionNoticeFor({ appliedAppendSystemPrompt: before, engine: 'claude-code' } as never, auto as never, { ignoreTold: false })).toContain(HEAD)
    // One done: still a leader of three, no notice.
    _setOpenParentsForTesting([...SUBTASKS(2), ...SUBTASKS(1, 'COMPLETE')])
    expect(defaultInstructions(auto as never)).toBe(after)
    _setOpenParentsForTesting(SUBTASKS(3, 'COMPLETE'))
    expect(instructionNoticeFor({ appliedAppendSystemPrompt: after, engine: 'claude-code' } as never, auto as never, { ignoreTold: false })).toContain('is gone; none of its lines apply any more')
  })
})

describe('the prompt block', () => {
  it('stays within its cap in both heads, On and Auto (it rides every turn of a Pure leader)', () => {
    setPureLeaderSwitch(true)
    const cap = PROMPT_BLOCKS.find((b) => b.id === 'pure-leader')!.cap!
    _setOpenParentsForTesting(Array.from({ length: 3 }, () => ({ parent_task_id: 'pl-1', phase: 'TODO' })))
    for (const pure_leader of [true, undefined]) {
      const block = pureLeaderBlock({ ...LEADER, pure_leader })
      expect(block, String(pure_leader)).not.toBe('')
      expect(charLength(block), String(pure_leader)).toBeLessThanOrEqual(cap)
    }
    _setOpenParentsForTesting([])
  })

  it('rides a Pure leader\'s prompt after the work rules it lifts, and no other task\'s', () => {
    expect(defaultInstructions(LEADER as never)).not.toContain(HEAD)
    setPureLeaderSwitch(true)
    const prompt = defaultInstructions(LEADER as never)
    expect(prompt).toContain(HEAD)
    // After every rule it lifts in part (the work rules, the charter's ask before splitting), so "the rules above" names them.
    expect(prompt.indexOf(HEAD)).toBeGreaterThan(prompt.indexOf('Split work with your own tools'))
    expect(prompt.indexOf(HEAD)).toBeGreaterThan(prompt.indexOf('asking the user before splitting'))
    expect(prompt).toContain('host_exec and the browser are')
    expect(prompt).toContain('starting a subagent are not commands')
    expect(prompt).toContain('never stops it')
    // 2026-12-12: no command and no conclusion of its own; a doubt goes back or to a fresh agent.
    expect(prompt).toContain('You take no action yourself: run no command of your own')
    expect(prompt).toContain('You draw no conclusion yourself')
    expect(prompt).toContain('start a fresh agent on it')
    // 2026-12-15, the user: "if anytask that is bigger require writing code for a task, liek issueing a cr, it shoudl be a new task";
    // "the quesiton just need to forward to that task right, why u have tos tart a new subagwent".
    expect(prompt).toContain('Work that writes code or opens a change request (a CR, a PR) is always a new subtask (task_create), never your subagent\'s')
    expect(prompt).toContain('Your subagents (your Agent tool) do two things only: a short lookup no subtask owns, and an independent check of a subtask\'s answer.')
    expect(prompt).toContain('A question he asks about work a subtask did (its CR, its change, its finding) goes to that subtask with his exact words (task_send)')
    expect(prompt).not.toContain('a check, a build) goes to a subagent')
    expect(prompt).toContain('Before you tell him a piece is done, see it verified')
    expect(prompt).not.toContain('reminds you at your first')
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
    expect(orgHandOnHint('leader')).toContain('no command and no conclusion of your own')
    expect(orgHandOnHint('leader')).not.toContain('at most')
    // 2026-12-15, the user: a question goes to the task that did the work; code or a CR is a new task.
    expect(orgHandOnHint('leader')).toContain('task_send to the subtask that owns it (a question about its work too)')
    expect(orgHandOnHint('leader')).toContain('any code or CR is a new subtask')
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
