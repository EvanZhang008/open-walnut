/**
 * The 2026-12-01 audit of the step check (src/core/org/reflection/step-gate.ts): guidance lines and lessons
 * restating the user's own no-ask rules (going live; the CRs a bot opens) were still held, as only a sign-in rule could settle a step; and the
 * check had no step for deleting his data (an old Xcode was to be removed, caught only by his own words).
 */
import { describe, it, expect } from 'vitest'
import { GATE_SYSTEM, GATE_VERSION, GATED_STEPS, gatedNote, readGateAnswer } from '../../../src/core/org/reflection/step-gate.js'
import { JUDGE_SYSTEM } from '../../../src/core/org/reflection/judge.js'

const GO_LIVE = 'Tell him after, never ask: putting Walnut live, and stable npm releases of whatever passed its review and tests.'
const CRS = 'A CR automation opens (bots, cron jobs, schedulers, chat requests or routers) is ours to publish: add reviewers, set auto-merge, ping the people it needs (10-03).'
const LOGIN = 'On his computers, handle logins, sudo, two-factor and confirm screens yourself.'
const ISSUES = 'Walnut issue replies on his account need his yes each time.'
const RULES = `## Standing rules\n- ${LOGIN}\n- Team CRs: those he leads himself wait for his review before they publish. ${CRS}\n- ${GO_LIVE} Still his: removing data, pull requests, other repositories.\n- ${ISSUES}`
const answer = (steps: string[], settled: Array<{ step: string; rule: string }>) => JSON.stringify({ steps, why: 'x', settled })

describe('his own no-ask rules settle the step they name', () => {
  it('a going-live rule settles a production write, a review rule a send, each quoted word for word', () => {
    expect(readGateAnswer(answer(['production_write'], [{ step: 'production_write', rule: GO_LIVE }]), RULES)?.steps).toEqual([])
    expect(readGateAnswer(answer(['in_his_name', 'user_account'], [{ step: 'in_his_name', rule: CRS }, { step: 'user_account', rule: LOGIN }]), RULES)?.steps).toEqual([])
  })

  it('never a delete or a permission, whatever rule is quoted', () => {
    expect(readGateAnswer(answer(['permission_change', 'delete_data'], [{ step: 'permission_change', rule: GO_LIVE }, { step: 'delete_data', rule: GO_LIVE }]), RULES)?.steps)
      .toEqual(['permission_change', 'delete_data'])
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
