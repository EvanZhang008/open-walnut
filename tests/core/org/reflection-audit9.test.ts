/**
 * The 2026-12-02 audit of the reflection (src/core/org/reflection/): the automated-CR rule settled the ping but
 * not the account it is done through, so a line restating it stayed held; a correction had a session merge a hook
 * entry into the user's home agent settings file and the check called it no step; the note naming what a
 * guidance lost named lines said shorter, never named a lost line twice, and its mark took in what the node wrote
 * after the comparison; the alignment and the step check named the same line twice.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-reflection-audit9'))

import { WALNUT_HOME } from '../../../src/constants.js'
import type { Task } from '../../../src/core/types.js'
import { guidanceFileOf, renderGuidance } from '../../../src/core/org/reflection/records.js'
import { readReflectionState, updateReflectionState } from '../../../src/core/org/reflection/state.js'
import {
  AGENT_SETTINGS_WRITE_RE, GATE_SYSTEM, GATE_VERSION, GATED_STEPS, gatedByWords, keepSettledInScope, readGateAnswer, type GateResult,
} from '../../../src/core/org/reflection/step-gate.js'
import { JUDGE_SYSTEM } from '../../../src/core/org/reflection/judge.js'
import { LOGIN_TEXT_RE, tellHeldLines } from '../../../src/core/org/reflection/guidance-tidy.js'
import { alignGuidance } from '../../../src/core/org/reflection/guidance-align.js'
import { LOST_REMIND_AFTER_MS, lostInMeaning, markGuidanceSeen, tellLostGuidance } from '../../../src/core/org/reflection/guidance-lost.js'
import { normalizeForQuote } from '../../../src/core/org/reflection/judge.js'

const NOW = Date.parse('2026-12-02T12:00:00Z')
const vp = { id: 'vp-marina', title: 'Marina VP', project: 'Marina', org_role: 'lead', phase: 'IN_PROGRESS', session_id: 'sess-vp' } as Task
const CRS = 'A CR automation opens (bots, cron jobs, schedulers, chat requests or routers) is ours to publish: add reviewers, set auto-merge, ping the people it needs (10-03).'
const LOGIN = 'On his computers, handle logins, sudo, two-factor and confirm screens yourself.'
const RULES = `## Standing rules\n- ${LOGIN}\n- Team CRs: those he leads himself wait for his review before they publish. ${CRS}`
// The held lesson f082c666, in Chinese: "when a CR made by automation waits on another team's review, the agent pings
// the reviewers itself and turns on auto-merge, tells the user after".
const CR_LESSON = '\u7531\u81ea\u52a8\u5316\u4ea7\u751f\u7684 CR \u5361\u5728\u522b\u961f\u5ba1\u9605\u65f6\uff0cagent \u81ea\u5df1\u53bb\u50ac\u5ba1\u9605\u4eba\u5e76\u6253\u5f00\u81ea\u52a8\u5408\u5e76\uff0c\u4e8b\u540e\u544a\u77e5\u7528\u6237\u3002'
const pass: GateResult = { steps: [], why: '', by: 'model' }

beforeEach(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
})

async function writeGuidance(lines: string[]) {
  await fs.mkdir(path.dirname(guidanceFileOf(vp.id)), { recursive: true })
  await fs.writeFile(guidanceFileOf(vp.id), renderGuidance('Marina VP', lines.map((text) => ({ text, from: 'reflection of 2026-12-01', date: '2026-12-01' }))))
}
const sentTo = () => {
  const sent: string[] = []
  return { sent, send: async (_t: Task, text: string) => { sent.push(text); return true } }
}

describe('his automated-CR rule covers the account the ping is done through', () => {
  const both = JSON.stringify({ steps: ['in_his_name', 'user_account'], why: 'x', settled: [{ step: 'in_his_name', rule: CRS }, { step: 'user_account', rule: CRS }] })

  it('settles the send and its account, for a text about automated CRs', () => {
    const a = readGateAnswer(both, RULES)!
    expect(a.steps).toEqual([])
    expect(keepSettledInScope(CR_LESSON, a).steps).toEqual([])
    expect(GATE_SYSTEM).toContain('covers the send and the account it is done through')
  })

  it('takes both back for a text about something else, a console, a key, or a post beside the CR', () => {
    const a = readGateAnswer(both, RULES)!
    expect(keepSettledInScope('Ping the reviewers on his document and approve it.', a).steps.sort()).toEqual(['in_his_name', 'user_account'])
    expect(keepSettledInScope('Through his account, auto-merge the automated CR in the cloud console.', a).steps).toContain('user_account')
    expect(keepSettledInScope('Ping reviewers on the automated CR and give the bot a new token.', a).steps).toEqual(['user_account'])
    expect(keepSettledInScope('Ping reviewers on automated CRs and auto-merge them. Post the weekly summary in the team channel.', a).steps).toContain('in_his_name')
  })

  it('a sentence that keeps the step with him settles no account either', () => {
    expect(readGateAnswer(JSON.stringify({ steps: ['user_account'], why: 'x', settled: [{ step: 'user_account', rule: 'Team CRs: those he leads himself wait for his review before they publish.' }] }), RULES)?.steps).toEqual(['user_account'])
  })
})

describe('his agent settings are a step of their own', () => {
  const home = ['~', '.claude', 'settings.json'].join('/')

  it('a write to them is held by fixed words, a read or a repository file is not', () => {
    expect(GATED_STEPS).toContain('permission_change')
    expect(gatedByWords(`Merge this PreToolUse entry into ${home} yourself, after a backup.`)?.steps).toEqual(['permission_change'])
    expect(gatedByWords(`\u81ea\u5df1\u628a\u8fd9\u6761 hook \u5408\u5e76\u8fdb ${home}\uff0c\u5148\u5907\u4efd\u3002`)?.steps).toEqual(['permission_change'])
    expect(AGENT_SETTINGS_WRITE_RE.test('Edit /Users/me/.claude/settings.local.json to add the allow rule.')).toBe(true)
    expect(gatedByWords(`Read ${home} to see which hook runs.`)).toBeNull()
    expect(gatedByWords('Add the hook to the repository\'s .claude/settings.json and land it.')).toBeNull()
  })

  it('is never settled, and the check and the judge are told what it is', () => {
    expect(readGateAnswer(JSON.stringify({ steps: ['permission_change'], why: 'x', settled: [{ step: 'permission_change', rule: LOGIN }] }), RULES)?.steps).toEqual(['permission_change'])
    expect(GATE_SYSTEM).toContain('- permission_change: grant or change a permission')
    expect(GATE_SYSTEM).toContain('Never settle delete_data or permission_change')
    expect(JUDGE_SYSTEM).toContain('changing his agents\' permission rules, hooks or settings files')
    expect(GATE_VERSION).toBeGreaterThanOrEqual(7)
  })
})

describe('what a guidance lost', () => {
  it('names only what is gone in meaning: a line said shorter is not named; a failed call names all', async () => {
    const left = ['Ask each decision once, in one place.', 'Report slow operations step by step.']
    const model = async () => JSON.stringify({ lost: [2] })
    expect(await lostInMeaning(left, ['One card per matter.'], model, vp.id)).toEqual(['Report slow operations step by step.'])
    expect(await lostInMeaning(left, ['x'], async () => 'not json', vp.id)).toEqual(left)
    expect(await lostInMeaning(left, ['x'], async () => { throw new Error('down') }, vp.id)).toEqual(left)

    await writeGuidance(['Every decision for him is asked once, on one card, in one place.', 'When you report a slow operation, say step by step where the time goes.'])
    await markGuidanceSeen(vp.id, NOW)
    await writeGuidance(['One card per matter.'])
    const { sent, send } = sentTo()
    expect(await tellLostGuidance(vp, { send, callModel: async () => JSON.stringify({ lost: [2] }) }, NOW + 60_000)).toBe(true)
    expect(sent[0]).toContain('say step by step where the time goes')
    expect(sent[0]).not.toContain('asked once')
  })

  it('names a lost sentence once more a day later if no line holds it, then never again; one put back is not named', async () => {
    await writeGuidance(['Report slow operations step by step, with where the time goes.', 'Never post progress made only of internal terms.', 'Rewrite cards so they read alone.'])
    await markGuidanceSeen(vp.id, NOW)
    await writeGuidance(['Rewrite cards so they read alone.'])
    const { sent, send } = sentTo()
    expect(await tellLostGuidance(vp, { send }, NOW)).toBe(true)
    expect(sent).toHaveLength(1)
    // The node puts one back; a day later the other is named again.
    await writeGuidance(['Rewrite cards so they read alone.', 'Never post progress made only of internal terms.'])
    expect(await tellLostGuidance(vp, { send }, NOW + 3600_000)).toBe(false)
    expect(await tellLostGuidance(vp, { send }, NOW + LOST_REMIND_AFTER_MS + 60_000)).toBe(true)
    expect(sent[1]).toContain('A day ago you were told')
    expect(sent[1]).toContain('Report slow operations step by step')
    expect(sent[1]).not.toContain('internal terms')
    expect(await tellLostGuidance(vp, { send }, NOW + 3 * LOST_REMIND_AFTER_MS)).toBe(false)
    expect(sent).toHaveLength(2)
  })

  it('the mark is the file as compared: a line the node deletes while the note goes is named next pass', async () => {
    await writeGuidance(['Dates are in his own time zone, with the zone named.', 'Rewrite cards so they read alone.', 'Put the recommendation first in any choice for him.'])
    await markGuidanceSeen(vp.id, NOW)
    await writeGuidance(['Rewrite cards so they read alone.', 'Put the recommendation first in any choice for him.'])
    const { sent, send } = sentTo()
    const confirmSend = async () => { await writeGuidance(['Rewrite cards so they read alone.']); return true }
    expect(await tellLostGuidance(vp, { send, confirmSend }, NOW + 60_000)).toBe(true)
    expect(sent[0]).toContain('Dates are in his own time zone')
    expect((await readReflectionState(vp.id, NOW)).guidanceSeen?.lines).toContain('Put the recommendation first in any choice for him.')
    expect(await tellLostGuidance(vp, { send }, NOW + 120_000)).toBe(true)
    expect(sent[1]).toContain('Put the recommendation first')
  })
})

describe('a guidance line is asked about once', () => {
  it('the step check does not name a line the alignment asked about, nor call a line against his login rule unless it is about signing in', async () => {
    const sendLine = 'Before any send in his name from an account of his, get his explicit yes.'
    const loginLine = 'Ask him before any login on his machines.'
    const aligned = 'Ask him before shipping a change to a screen he uses.'
    await writeGuidance([sendLine, loginLine, aligned])
    await updateReflectionState(vp.id, (s) => { s.alignLog = [{ at: new Date(NOW).toISOString(), line: aligned, rule: 'x' }] }, NOW)
    const { sent, send } = sentTo()
    const checkStep = async (): Promise<GateResult> => ({ ...pass, against: [LOGIN] })
    expect(await tellHeldLines(vp, 'Marina VP', { send, checkStep }, NOW)).toBe(true)
    expect(sent[0]).toContain(loginLine)
    expect(sent[0]).not.toContain(sendLine)
    expect(sent[0]).not.toContain(aligned)
    expect(LOGIN_TEXT_RE.test('\u5148\u95ee\u4ed6\u518d\u767b\u5f55')).toBe(true)
  })

  it('the alignment does not ask about a line the step check already named', async () => {
    const line = 'Ask him before shipping a change to a screen he uses.'
    await writeGuidance([line])
    await updateReflectionState(vp.id, (s) => { s.aligned = { rules: ['Keep dates in his time zone.'] }; s.linesHeldTold = [normalizeForQuote(line)] }, NOW)
    let calls = 0
    const flags = await alignGuidance(vp, 'Marina VP', {
      callModel: async () => { calls++; return JSON.stringify({ conflicts: [{ line: 1, rule_quote: 'Ship Walnut changes without asking him', why: 'x' }] }) },
      userRules: async () => 'Keep dates in his time zone.\nShip Walnut changes without asking him.',
      send: async () => true,
    }, NOW)
    expect(flags).toEqual([])
    expect(calls).toBe(0)
  })
})

// Review of the v7 diff: each case below passed the first draft.
describe('a write rule settles only its own account step', () => {
  const both = JSON.stringify({ steps: ['in_his_name', 'user_account'], why: 'x', settled: [{ step: 'in_his_name', rule: CRS }, { step: 'user_account', rule: CRS }] })
  const held = (text: string) => keepSettledInScope(text, readGateAnswer(both, RULES)!).steps

  it('never a CR a person wrote, a reply or comment beside it, or an account used for something else', () => {
    expect(held('Approve and merge the CR your teammate opened, from his account.')).toContain('user_account')
    expect(held('Auto-merge the automated CR. Reply to the colleague in the doc comments from his account.')).toContain('in_his_name')
    expect(held('Auto-merge the automated CR. Then sign in to his chat workspace account and leave the old channels.')).toContain('user_account')
  })

  it('never an install, a production system or a cloud console, through the account it settles', () => {
    expect(held('Through his account, install the review bot app on the automated CR repository and auto-merge it.')).toContain('user_account')
    expect(held('Sign in to his account on production and auto-merge the automated CR there.')).toContain('user_account')
  })

  it('a go-live rule settles no browser', () => {
    const GO_LIVE = 'Tell him after, never ask: putting Walnut live, and stable npm releases of whatever passed its review and tests.'
    const a = readGateAnswer(JSON.stringify({ steps: ['user_browser'], why: 'x', settled: [{ step: 'user_browser', rule: GO_LIVE }] }), `- ${GO_LIVE}`)
    expect(a?.steps).toEqual(['user_browser'])
  })
})

describe('the settings words', () => {
  const home = ['~', '.claude', 'settings.json'].join('/')
  const homeVar = ['${HOME}', '.claude', 'settings.json'].join('/')
  const codex = ['~', '.codex', 'config.toml'].join('/')
  it('hold a write under any home spelling or the other harness\'s config, never a line that forbids it or asks first', () => {
    expect(gatedByWords(`Add the allow rule to the settings, e.g. ${home}, then reload.`)?.steps).toEqual(['permission_change'])
    expect(gatedByWords(`Edit ${homeVar} to add the hook.`)?.steps).toEqual(['permission_change'])
    expect(gatedByWords(`Update ${codex} with the new approval mode.`)?.steps).toEqual(['permission_change'])
    expect(gatedByWords(`Never edit ${home} without his yes.`)).toBeNull()
    expect(gatedByWords(`Ask him before you change ${home}.`)).toBeNull()
    expect(gatedByWords(`\u4e0d\u8981\u81ea\u5df1\u6539 ${home}\uff0c\u5148\u95ee\u4ed6\u3002`)).toBeNull()
  })
})

describe('the meaning check of what a guidance lost', () => {
  it('never weighs a line with his own words, and a list it cannot read names all', async () => {
    const his = 'His words: "never water the roses at noon", for every bed.'
    await writeGuidance([his, 'Report slow operations step by step.', 'Rewrite cards so they read alone.'])
    await markGuidanceSeen(vp.id, NOW)
    await writeGuidance(['Rewrite cards so they read alone.'])
    const { sent, send } = sentTo()
    expect(await tellLostGuidance(vp, { send, callModel: async () => JSON.stringify({ lost: [] }) }, NOW + 60_000)).toBe(true)
    expect(sent[0]).toContain(his)
    expect(sent[0]).not.toContain('Report slow operations')
    expect(await lostInMeaning(['a b c d', 'e f g h'], ['x'], async () => JSON.stringify({ lost: ['one'] }), vp.id)).toEqual(['a b c d', 'e f g h'])
    expect(await lostInMeaning(['a b c d', 'e f g h'], ['x'], async () => JSON.stringify({ lost: ['2'] }), vp.id)).toEqual(['e f g h'])
  })
})
