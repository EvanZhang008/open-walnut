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
import { withLimits } from '../../helpers/reflection-limits.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-reflection-audit9'))

import { WALNUT_HOME } from '../../../src/constants.js'
import type { Task } from '../../../src/core/types.js'
import { guidanceFileOf, renderGuidance } from '../../../src/core/org/reflection/records.js'
import { readReflectionState, updateReflectionState } from '../../../src/core/org/reflection/state.js'
import { GATE_SYSTEM, GATE_VERSION, readGateAnswer, type GateResult } from '../../../src/core/org/reflection/step-gate.js'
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

describe('his agent settings are a step of their own', () => {

  it('is never settled, and the check and the judge are told what it is', () => {
    expect(readGateAnswer(JSON.stringify({ steps: ['permission_change'], why: 'x', settled: [{ step: 'permission_change', rule: LOGIN }] }), RULES)?.steps).toEqual(['permission_change'])
    expect(GATE_SYSTEM).toContain('- permission_change: grant or change a permission')
    expect(GATE_SYSTEM).toContain('Never settle delete_data or permission_change')
    expect(JUDGE_SYSTEM).toContain('changing his agents\' permission rules, hooks or settings files')
    expect(GATE_VERSION).toBeGreaterThanOrEqual(7)
  })
})

/** Sentences gone in full. */
const whole = (texts: string[]) => texts.map((text) => ({ text }))

describe('what a guidance lost', () => {
  it('names only what is gone in meaning: a line said shorter is not named; a failed call names all', async () => {
    const left = ['Ask each decision once, in one place.', 'Report slow operations step by step.']
    const model = async () => JSON.stringify({ limits: [], lost: [2] })
    expect(await lostInMeaning(left, ['One card per matter.'], model, vp.id)).toEqual(whole(['Report slow operations step by step.']))
    expect(await lostInMeaning(left, ['x'], async () => 'not json', vp.id)).toEqual(whole(left))
    expect(await lostInMeaning(left, ['x'], async () => { throw new Error('down') }, vp.id)).toEqual(whole(left))

    await writeGuidance(['Every decision for him is asked once, on one card, in one place.', 'When you report a slow operation, say step by step where the time goes.'])
    await markGuidanceSeen(vp.id, NOW)
    await writeGuidance(['One card per matter.'])
    const { sent, send } = sentTo()
    expect(await tellLostGuidance(vp, { send, callModel: withLimits(async () => JSON.stringify({ lost: [2] })) }, NOW + 60_000)).toBe(true)
    expect(sent[0]).toContain('say step by step where the time goes')
    expect(sent[0]).not.toContain('asked once')
  })

  it('names a lost sentence once and keeps it beside the guidance word for word; no second note a day later', async () => {
    const lost = 'Report slow operations step by step, with where the time goes.'
    await writeGuidance([lost, 'Rewrite cards so they read alone.'])
    await markGuidanceSeen(vp.id, NOW)
    await writeGuidance(['Rewrite cards so they read alone.'])
    const { sent, send } = sentTo()
    expect(await tellLostGuidance(vp, { send }, NOW)).toBe(true)
    expect(sent).toHaveLength(1)
    expect(sent[0]).toContain(lost)
    expect(((await readReflectionState(vp.id, NOW)).setAside ?? []).map((l) => l.text)).toContain(lost)
    expect(await tellLostGuidance(vp, { send }, NOW + 3600_000)).toBe(false)
    expect(await tellLostGuidance(vp, { send }, NOW + LOST_REMIND_AFTER_MS + 60_000)).toBe(false)
    expect(await tellLostGuidance(vp, { send }, NOW + 3 * LOST_REMIND_AFTER_MS)).toBe(false)
    expect(sent).toHaveLength(1)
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

describe('the meaning check of what a guidance lost', () => {
  it('never weighs a line with his own words, and a list it cannot read names all', async () => {
    const his = 'His words: "never water the roses at noon", for every bed.'
    await writeGuidance([his, 'Report slow operations step by step.', 'Rewrite cards so they read alone.'])
    await markGuidanceSeen(vp.id, NOW)
    await writeGuidance(['Rewrite cards so they read alone.'])
    const { sent, send } = sentTo()
    expect(await tellLostGuidance(vp, { send, callModel: withLimits(async () => JSON.stringify({ lost: [] })) }, NOW + 60_000)).toBe(true)
    expect(sent[0]).toContain(his)
    expect(sent[0]).not.toContain('Report slow operations')
    expect(await lostInMeaning(['a b c d', 'e f g h'], ['x'], async () => JSON.stringify({ limits: [], lost: ['one'] }), vp.id)).toEqual(whole(['a b c d', 'e f g h']))
    expect(await lostInMeaning(['a b c d', 'e f g h'], ['x'], async () => JSON.stringify({ limits: [], lost: ['2'] }), vp.id)).toEqual(whole(['e f g h']))
  })
})
