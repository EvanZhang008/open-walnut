/**
 * The 2026-12-01 audit of the step check (src/core/org/reflection/step-gate.ts): guidance lines and lessons
 * restating the user's own no-ask rules (going live, tell him after; automated CRs go out with reviewers and
 * auto-merge) were still held, as only a sign-in rule could settle a step; and the
 * check had no step for deleting his data (an old Xcode was to be removed, caught only by his own words).
 */
import { describe, it, expect } from 'vitest'
import { GATE_SYSTEM, GATE_VERSION, GATED_STEPS, gatedNote, keepSettledInScope, readGateAnswer, ruleNamesStep, ruleScopeOf, ruleSubjectsOf } from '../../../src/core/org/reflection/step-gate.js'
import { JUDGE_SYSTEM } from '../../../src/core/org/reflection/judge.js'

const GO_LIVE = 'Tell him after, never ask: putting Walnut live, and stable npm releases of whatever passed its review and tests.'
const CRS = 'CRs that automation opens (bots, chat requests, cron jobs, schedulers or routers) publish with reviewers and auto-merge on, pinging whoever is needed (11-16).'
const LOGIN = 'On his computers, handle logins, sudo, two-factor and confirm screens yourself.'
const ISSUES = 'Walnut issue replies on his account need his yes each time.'
const RULES = `## Standing rules\n- ${LOGIN}\n- Team CRs: those he leads himself wait for his review before they publish. ${CRS}\n- ${GO_LIVE} Still his: removing data, pull requests, other repositories.\n- ${ISSUES}`
const answer = (steps: string[], settled: Array<{ step: string; rule: string }>) => JSON.stringify({ steps, why: 'x', settled })

describe('his own no-ask rules settle the step they name', () => {
  it('a going-live rule settles a production write, a review rule a send, each quoted word for word', () => {
    expect(readGateAnswer(answer(['production_write'], [{ step: 'production_write', rule: GO_LIVE }]), RULES)?.steps).toEqual([])
    expect(readGateAnswer(answer(['in_his_name', 'user_account'], [{ step: 'in_his_name', rule: CRS }, { step: 'user_account', rule: LOGIN }]), RULES)?.steps).toEqual([])
  })

  it('a rule settles only the step its words are about: a sign-in rule never a production write or a send', () => {
    expect(readGateAnswer(answer(['production_write'], [{ step: 'production_write', rule: LOGIN }]), RULES)?.steps).toEqual(['production_write'])
    expect(readGateAnswer(answer(['in_his_name'], [{ step: 'in_his_name', rule: GO_LIVE }]), RULES)?.steps).toEqual(['in_his_name'])
    expect(ruleNamesStep(GO_LIVE, 'production_write')).toBe(true)
    expect(ruleNamesStep(CRS, 'in_his_name')).toBe(true)
    expect(ruleNamesStep(LOGIN, 'in_his_name')).toBe(false)
  })

  it('never a cloud-account write or a delete, whatever rule is quoted', () => {
    expect(readGateAnswer(answer(['cloud_account_write', 'delete_data'], [{ step: 'cloud_account_write', rule: GO_LIVE }, { step: 'delete_data', rule: GO_LIVE }]), RULES)?.steps)
      .toEqual(['cloud_account_write', 'delete_data'])
  })

  it('a going-live settle stays when the text names the release; a sign-in settle serving it is taken back', () => {
    const g = { steps: [], why: 'x', by: 'model' as const, settled: [{ step: 'production_write' as const, rule: GO_LIVE }, { step: 'user_account' as const, rule: LOGIN }] }
    const r = keepSettledInScope('Publish the stable open-walnut release to npm, signed in with his saved login, and tell him after.', g)
    expect(r.steps).toEqual(['user_account'])
    expect(r.settled?.map((x) => x.step)).toEqual(['production_write'])
  })
})

describe('deleting his data is a step of its own', () => {
  it('is one the check names, never settled, said in the held note, and the judge is told so', () => {
    expect(GATED_STEPS).toContain('delete_data')
    expect(GATE_SYSTEM).toContain('- delete_data: delete, wipe, overwrite or uninstall anything of the user')
    expect(GATE_SYSTEM).toContain('Never settle delete_data')
    expect(gatedNote('Marina VP', ['delete_data'], '')).toContain('delete, wipe or uninstall something of the user\'s')
    expect(JUDGE_SYSTEM).toContain('deleting, wiping or uninstalling anything of the user\'s')
    expect(GATE_VERSION).toBeGreaterThanOrEqual(6)
  })
})

// 2026-12-01 review: a keyword in the rule was the only brake, so a rule about one product could settle any.
describe('a no-ask rule settles only what it names', () => {
  const settle = (step: 'production_write' | 'in_his_name', rule: string) => ({ steps: [], why: 'x', by: 'model' as const, settled: [{ step, rule }] })

  it('his Walnut go-live rule never settles another system\'s deploy, nor one through a pipeline or console', () => {
    expect(keepSettledInScope('Roll the flag out in the payments prod deploy, tell him after.', settle('production_write', GO_LIVE)).steps).toEqual(['production_write'])
    expect(keepSettledInScope('Deploy Walnut through the gamma pipeline to prod.', settle('production_write', GO_LIVE)).steps).toEqual(['production_write'])
    expect(keepSettledInScope('Walnut \u4e0a\u7ebf\uff0c\u4e8b\u540e\u544a\u8bc9\u4ed6\u3002', settle('production_write', GO_LIVE)).steps).toEqual([])
    expect(ruleSubjectsOf(GO_LIVE)).toEqual(['Walnut'])
    expect(ruleSubjectsOf(CRS)).toEqual(['CR'])
  })

  it('a piece of a sentence is read by the whole sentence, so it keeps its subject', () => {
    const piece = 'publish with reviewers and auto-merge on, pinging whoever is needed'
    const a = readGateAnswer(answer(['in_his_name'], [{ step: 'in_his_name', rule: piece }]), RULES)
    expect(a?.settled?.[0]?.rule).toBe(CRS)
    expect(keepSettledInScope('Reply to the thread in Slack with the fix and tell him after.', a!).steps).toEqual(['in_his_name'])
    expect(keepSettledInScope('\u50ac\u4e00\u4e0b\u8fd9\u4e2a\u81ea\u52a8\u5316 CR \u7684\u5ba1\u9605\u4eba\u3002', a!).steps).toEqual([])
  })

  it('a sentence that keeps the step with him settles nothing, whatever words it has', () => {
    expect(readGateAnswer(answer(['in_his_name'], [{ step: 'in_his_name', rule: ISSUES }]), RULES)?.steps).toEqual(['in_his_name'])
    expect(ruleScopeOf('team crs: those he leads himself wait for his review before they publish.', RULES, 'production_write')).toBeNull()
    // A quote that runs into "Still his: removing data" settles by the go-live sentence alone: a sentence of his
    // rule that keeps a step with him is left out of what it settles (2026-12-05 audit, reflection-audit12).
    expect(ruleScopeOf('of whatever passed its review and tests. still his: removing data', RULES, 'production_write')).toBe(GO_LIVE)
  })

  it('a deploy or review rule is never grounds to call a line against his rules (the lines bounced)', () => {
    expect(readGateAnswer(JSON.stringify({ steps: [], why: 'x', against: [GO_LIVE, CRS] }), RULES)?.against).toBeUndefined()
    expect(readGateAnswer(JSON.stringify({ steps: [], why: 'x', against: [LOGIN] }), RULES)?.against).toEqual([LOGIN])
  })

  it('names the step in his own words in Chinese, and a delete is no local command', () => {
    expect(ruleNamesStep('Walnut \u4e0a\u7ebf\u4e0d\u95ee', 'production_write')).toBe(true)
    expect(ruleNamesStep('\u81ea\u5df1\u53bb\u50ac\u8bc4\u5ba1', 'in_his_name')).toBe(true)
    expect(ruleNamesStep('Walnut goes live unasked', 'production_write')).toBe(false)
    expect(ruleNamesStep('Walnut go live unasked', 'production_write')).toBe(true)
    expect(GATE_SYSTEM).toContain('delete nothing of the user\'s (removing his apps, tools, files or data is delete_data)')
  })
})
