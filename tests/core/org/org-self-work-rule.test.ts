/**
 * Main and every VP never do the work themselves (2026-11-03, the user: "U never never nver do it
 * urslef unless it is under 3 command run ... this si the most improt rule, for a VP or CEO"). After a
 * compaction the Walnut VP's start was refused for a full slot, the refusal said "or do this part with
 * your own tools", and it investigated with host_exec itself.
 *
 * Pinned here: the rule is the FIRST line of both default core instructions, it still holds under the
 * user's own words, the prompt an org node reads carries no line that tells it to do the work itself
 * (a class guard: any new such phrase in Main's or a VP's default instructions fails), nothing refuses
 * Main's or a VP's own command, and the spawn reads the role from every prompt variant Walnut writes, the
 * oldest included, so the readback hook (own-readback-hook.ts) reaches every org node.
 */
import { describe, it, expect, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-org-self-work-rule'))

import { DEFAULT_ORG_INSTRUCTIONS, orgSelfWorkRule } from '../../../src/core/org/core-instructions.js'
import { TELL_AND_ASK_RULE } from '../../../src/core/tell-and-ask-rule.js'
import { coreInstructionsBlock, defaultInstructions } from '../../../src/core/sessions/session-context.js'
import { orgRoleOfPrompt } from '../../../src/core/org/org-prompt-role.js'
import { sessionSettingsHooks } from '../../../src/providers/session-settings-hooks.js'
import { OWN_READBACK_MARK } from '../../../src/core/sessions/own-readback-mark.js'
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
  it('the rule is the first line of both defaults', () => {
    for (const role of ['main', 'lead'] as const) {
      expect(DEFAULT_ORG_INSTRUCTIONS[role].split('\n')[0]).toBe(orgSelfWorkRule(role))
      expect(orgSelfWorkRule(role)).toMatch(/^You orchestrate, your team does the work(, an investigation, script, build, review or test included)?: what lasts or writes code goes to a task/)
      // 2026-12-22, the user: say why, and what to do when it lacks a fact.
      expect(orgSelfWorkRule(role)).toContain(`${LEAD_WHY} ${LEAD_ORDER}`)
      expect(orgSelfWorkRule(role)).toMatch(/A start with no free slot waits and starts by itself: do not retry it/)
      expect(orgSelfWorkRule(role)).toMatch(/task_create/)
    }
    expect(orgSelfWorkRule('main')).toMatch(/org_send/)
  })

  it('what may be told as fact is said in one place, the charter, and in no copy', async () => {
    // 2026-12-23, the user: one paragraph in the prompt that gives the reason, no program that scans replies
    // for words, and no copy of the rule in each role's instructions or in the ops that write to him.
    expect(TELL_AND_ASK_RULE).toMatch(/only what you, or an agent you sent, read at its source/)
    for (const role of ['main', 'lead'] as const) {
      expect(DEFAULT_ORG_INSTRUCTIONS[role]).not.toMatch(/read at its source/)
      expect(defaultInstructions({ org_role: role, project: 'Walnut' }).split('read at its source')).toHaveLength(2)
    }
    const { listOps } = await import('../../../src/ops/index.js')
    for (const op of listOps()) expect(op.description, op.name).not.toMatch(/source of what you did not|read at its source/)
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

  it('the hint says hand it to the team, never "do it here", and no text says a command is refused', () => {
    for (const bad of DO_IT_YOURSELF) expect(ORG_HAND_ON_HINT).not.toMatch(bad)
    // The hint is one short line; the ops it names are in the prompt (orgSelfWorkRule).
    expect(ORG_HAND_ON_HINT).toMatch(/^you lead\. To know or check something, ask the task that owns it/)
    expect(ORG_HAND_ON_HINT).toContain('a look of your own is the rare exception')
    // Short: it rides a message.
    expect(ORG_HAND_ON_HINT.length).toBeLessThan(550)
    // 2026-11-04: "remove this shodln;'t do this at all".
    for (const role of ['main', 'lead'] as const) {
      for (const text of [orgSelfWorkRule(role), ORG_HAND_ON_HINT, defaultInstructions({ org_role: role, project: 'Walnut' })]) {
        expect(text).not.toMatch(/Walnut refuses (your|the) (next|4th)|refuses? (your|the) 4th/)
      }
    }
  })
})

/**
 * The class: no path refuses Main's or a VP's own command (2026-11-03, the user: "walnut probally shoudo't
 * stoop it"; 2026-11-04, of a switch that refused the 4th: "remove this shodln;'t do this at all"). An org
 * role adds no hook that runs before a tool, no hook it adds prints a permission decision, and no source
 * file may tie a deny to an org role, except the ones listed here with why.
 */
const ORG_DENY_EXEMPT: Record<string, string> = {
  'src/providers/claude-code-session.ts': 'the permission prompt answers the user\'s own allow or deny, for every session alike; the org role only picks the readback hook',
}

describe('nothing refuses Main\'s or a VP\'s own command', () => {
  it.each(['main', 'lead'] as const)('no hook only an org node gets (%s) can refuse a call', (role) => {
    type Hooks = Record<string, Array<{ hooks: Array<{ command: string }> }>>
    const commandsOf = (h: Hooks, events = Object.keys(h)) => events.flatMap((e) => (h[e] ?? []).flatMap((g) => g.hooks.map((x) => x.command)))
    const worker = new Set(commandsOf(sessionSettingsHooks({}) as Hooks))
    const org = sessionSettingsHooks({}, { orgRole: role, prompt: OWN_READBACK_MARK }) as Hooks
    const orgOnly = commandsOf(org).filter((c) => !worker.has(c))
    expect(orgOnly.length).toBeGreaterThan(0)
    for (const command of orgOnly) expect(command).not.toContain('permissionDecision')
    expect(commandsOf(org, ['PreToolUse']).filter((c) => !worker.has(c))).toEqual([])
  })

  it('no source file ties a deny to an org role', () => {
    const SRC = path.resolve(__dirname, '../../../src')
    const walk = (d: string, out: string[] = []): string[] => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const p = path.join(d, e.name)
        if (e.isDirectory()) walk(p, out); else if (/\.(ts|tsx|mjs|cjs)$/.test(e.name)) out.push(p)
      }
      return out
    }
    const DENY = /permissionDecision|behavior:\s*'deny'|"deny"/
    // A Pure leader is never refused either (core/org/pure-leader.ts).
    const ORG = /orgRole|org_role|block_own_commands|blockOwnCommands|pureLeader|pure_leader/
    const hits = walk(SRC).filter((f) => { const t = fs.readFileSync(f, 'utf8'); return DENY.test(t) && ORG.test(t) })
      .map((f) => path.relative(path.resolve(SRC, '..'), f))
    expect(hits.filter((f) => !ORG_DENY_EXEMPT[f]), 'A path that may refuse Main\'s or a VP\'s own command: the user asked for reminders only').toEqual([])
    for (const f of Object.keys(ORG_DENY_EXEMPT)) expect(hits, `${f} is listed but no longer matches: drop it`).toContain(f)
    // The retired switch is read nowhere (org-settings.ts only drops an older Walnut's value).
    const readers = walk(SRC).filter((f) => /block_own_commands|blockOwnCommands/.test(fs.readFileSync(f, 'utf8')))
      .map((f) => path.relative(path.resolve(SRC, '..'), f))
    expect(readers).toEqual(['src/core/org/org-settings.ts'])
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
