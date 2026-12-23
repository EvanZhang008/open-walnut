/**
 * Main and every VP never do the work themselves (2026-11-03, the user: "U never never nver do it
 * urslef unless it is under 3 command run ... this si the most improt rule, for a VP or CEO"). After a
 * compaction the Walnut VP's start was refused for a full slot, the refusal said "or do this part with
 * your own tools", and it investigated with host_exec itself.
 *
 * Pinned here: the rule is the FIRST line of both default core instructions, it still holds under the
 * user's own words, the prompt an org node reads carries no line that tells it to do the work itself
 * (a class guard: any new such phrase in Main's or a VP's default instructions fails), and the spawn
 * reads the role from every prompt variant Walnut writes, the oldest included, so the guard hook
 * (org-work-guard-hook.ts) reaches every org node.
 */
import { describe, it, expect, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-org-self-work-rule'))

import { DEFAULT_ORG_INSTRUCTIONS, ORG_SELF_COMMAND_LIMIT, SOURCE_CHECK_RULE, orgSelfWorkRule } from '../../../src/core/org/core-instructions.js'
import { WORD_TO_USER_RULE } from '../../../src/core/org/thread-rules.js'
import { coreInstructionsBlock, defaultInstructions } from '../../../src/core/sessions/session-context.js'
import { orgRoleOfPrompt } from '../../../src/core/org/org-prompt-role.js'
import { orgWorkReminder } from '../../../src/providers/org-work-guard-hook.js'
import { ORG_HAND_ON_HINT } from '../../../src/core/org/core-instructions.js'
import { LEAD_ORDER, LEAD_WHY } from '../../../src/core/org/source-check.js'

/** Words that tell the reader to do the work itself. An org node must read none of them. */
const DO_IT_YOURSELF = [
  /do (the|this|that) (work|part) (here )?with your own tools/i,
  /do this part (here )?with your own tools/i,
  /with your own tools/i,
  /beyond a quick look/i,
  /Do only quick things yourself/i,
  /Walnut is not your toolbox/i,
  /follow-ups you find are yours to do here/i,
]

const ORG_TASKS = [
  { org_role: 'main' as const, project: 'Main' },
  { org_role: 'lead' as const, project: 'Walnut' },
  { org_role: 'lead' as const, project: 'Walnut', org_leads: ['Walnut-Idea'] },
  { org_role: 'lead' as const, project: 'Home', org_vp_only: true, org_leads: ['A', 'B'] },
  { org_role: 'lead' as const, project: 'Home', org_vp_only: true },
  { org_role: 'lead' as const, project: 'Walnut', org_name: 'Walnut' },
]

describe('Main and a VP never do the work themselves', () => {
  it('the rule is the first line of both defaults, with the limit Walnut enforces', () => {
    expect(ORG_SELF_COMMAND_LIMIT).toBe(3)
    for (const role of ['main', 'lead'] as const) {
      expect(DEFAULT_ORG_INSTRUCTIONS[role].split('\n')[0]).toBe(orgSelfWorkRule(role))
      expect(orgSelfWorkRule(role)).toMatch(/^Never do the work yourself(, an investigation, script, build, review or test included)?: your team does it/)
      // 2026-12-22, the user: say why, and what to do when it lacks a fact.
      expect(orgSelfWorkRule(role)).toContain(`${LEAD_WHY} ${LEAD_ORDER}`)
      expect(orgSelfWorkRule(role)).toMatch(/waits for a free slot/)
      expect(orgSelfWorkRule(role)).toMatch(/Do not retry it/)
      expect(orgSelfWorkRule(role)).toMatch(/Explicit host or folder constraints still fail with 409 hosts_full/)
      expect(orgSelfWorkRule(role)).toMatch(/task_create/)
    }
    expect(orgSelfWorkRule('main')).toMatch(/org_send/)
  })

  it('both defaults say a team\'s conclusion is no fact until checked at its source, with who a risk hits', () => {
    // 2026-11-17: four VPs passed a worker's or an adviser's word to the user as fact on one day.
    for (const role of ['main', 'lead'] as const) {
      expect(DEFAULT_ORG_INSTRUCTIONS[role].split('\n')).toContain(SOURCE_CHECK_RULE)
    }
    expect(SOURCE_CHECK_RULE).toMatch(/only what you, or a read-only subagent of yours, read at its source/)
    // 2026-12-16: told in the node's own words with one closing line on the source, never a label on each sentence.
    expect(SOURCE_CHECK_RULE).toMatch(/tell its conclusion in your own words, and end with one line naming its source \(which task, the file path or link\) and that you have not checked it/)
    expect(SOURCE_CHECK_RULE).toMatch(/Label no sentence as someone's word/)
    expect(SOURCE_CHECK_RULE).not.toMatch(/whose word it is|each source's own words/)
    expect(WORD_TO_USER_RULE).toMatch(/use your own words, end with one line on the source of what you did not check/)
    expect(SOURCE_CHECK_RULE).toMatch(/a risk says who it hits and how much/)
    // 2026-11-19: the kinds of claim the 11-18 misses were made of, and every surface the user reads.
    for (const kind of ['a status label (it can lag the task)', 'a test result', 'your own memory of how something works', 'never merge two sources',
      '"ask them to confirm"', 'names the commit', 'a Brief, a thread summary or a letter']) expect(SOURCE_CHECK_RULE).toContain(kind)
  })

  it('every tool that writes what the user reads says the source-check rule at the moment of writing', async () => {
    const { listOps } = await import('../../../src/ops/index.js')
    const ops = new Map(listOps().map((op) => [op.name, op]))
    for (const name of ['brief_write', 'thread_update', 'thread_create', 'human_inbox_send']) {
      expect(ops.get(name)?.description, name).toContain(WORD_TO_USER_RULE)
    }
  })

  it('an org node reads no line telling it to do the work itself, in every role variant', () => {
    for (const task of ORG_TASKS) {
      const prompt = defaultInstructions(task)
      expect(prompt).toContain(orgSelfWorkRule(task.org_role))
      for (const bad of DO_IT_YOURSELF) expect(prompt, `${JSON.stringify(task)} reads ${bad}`).not.toMatch(bad)
    }
  })

  it('a worker is still told to do its own work (the rule is the org node\'s alone)', () => {
    const prompt = defaultInstructions({ project: 'Walnut' })
    expect(prompt).toMatch(/Walnut is not your toolbox: do the work with your own tools/)
    expect(prompt).not.toContain(orgSelfWorkRule('lead'))
  })

  it('the user\'s own words replace the default, and Walnut\'s rule for the role still holds under them', () => {
    const task = { org_role: 'lead' as const, project: 'Walnut', org_instructions: { text: 'Ship fast.', at: '2026-11-03T08:00:00Z', by: 'human' } }
    const block = coreInstructionsBlock(task)
    expect(block).toMatch(/your user's own instructions for your role/)
    expect(block).toContain('Ship fast.')
    expect(block).toContain(`Walnut's rule for your role still holds: ${orgSelfWorkRule('lead')}`)
    expect(coreInstructionsBlock({ project: 'Walnut' })).toBe('')
  })

  it('the mid-turn reminder names the hand-on and the hint says hand it to the team, never "do it here"', () => {
    for (const role of ['main', 'lead'] as const) {
      for (const text of [orgWorkReminder(role), ORG_HAND_ON_HINT]) {
        for (const bad of DO_IT_YOURSELF) expect(text).not.toMatch(bad)
      }
      expect(orgWorkReminder(role)).toMatch(/task_create/)
      // The hint is one short line; the ops it names are in the prompt (orgSelfWorkRule).
      expect(ORG_HAND_ON_HINT).toMatch(/^you lead\. To know or check something, ask the task that owns it/)
      expect(ORG_HAND_ON_HINT).toContain('a look of your own is the rare exception')
      // Short: they ride a tool result or a message.
      expect(orgWorkReminder(role).length).toBeLessThan(330)
      expect(ORG_HAND_ON_HINT.length).toBeLessThan(550)
    }
    // The rule says Walnut reminds, and never that it refuses (2026-11-04: "remove this shodln;'t do this at all").
    for (const role of ['main', 'lead'] as const) {
      expect(orgSelfWorkRule(role)).toMatch(/Walnut reminds you at your 3rd command in a turn, never stops one/)
      for (const text of [orgSelfWorkRule(role), orgWorkReminder(role), ORG_HAND_ON_HINT, defaultInstructions({ org_role: role, project: 'Walnut' })]) {
        expect(text).not.toMatch(/Walnut refuses (your|the) (next|4th)|refuses? (your|the) 4th/)
      }
    }
  })
})

describe('the spawn reads the org role from the prompt Walnut wrote', () => {
  it('every role variant is read, and a worker or an ask is not', () => {
    for (const task of ORG_TASKS) expect(orgRoleOfPrompt(defaultInstructions(task)), JSON.stringify(task)).toBe(task.org_role)
    expect(orgRoleOfPrompt(defaultInstructions({ project: 'Walnut' }))).toBeUndefined()
    expect(orgRoleOfPrompt(defaultInstructions({ project: 'Walnut', parent_task_id: 'p1' }))).toBeUndefined()
    expect(orgRoleOfPrompt(undefined)).toBeUndefined()
    expect(orgRoleOfPrompt('')).toBeUndefined()
  })

  it('the oldest prompt still in use is read too (the Walnut VP spawned as "Walnut lead")', () => {
    const old = 'You are working on the task "Walnut lead" (id mvm0n3bu-6910, project "Walnut").\n\n'
      + 'Your task is the lead of project "Walnut": its open top-level tasks (its teams) report to you, and you report to the user\'s main agent.'
    expect(orgRoleOfPrompt(old)).toBe('lead')
  })

  it('a worker that only names its VP or Main is not read as one', () => {
    expect(orgRoleOfPrompt('Your task reports to "Walnut VP" (id x), the VP that leads its project. You are the user\'s main agent is what Main reads.')).toBeUndefined()
    expect(orgRoleOfPrompt('Your task is a subtask of "Walnut VP" (id mvm0n3bu-6910), your leader.')).toBeUndefined()
  })
})
