/**
 * The 2026-12-03 audit of the reflection (src/core/org/reflection/): the automated-CR rule's scope check missed
 * other sends written in Chinese (a message, a mail, a comment) and an approval of a colleague's CR; a line naming
 * on-call work passed as automated work; and the reflection's own compaction said a line resting on his rule in
 * fewer words than his, dropping its scope (the list of automated sources in its brackets).
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-reflection-audit10'))

import { WALNUT_HOME } from '../../../src/constants.js'
import type { Task } from '../../../src/core/types.js'
import { GATE_SYSTEM, GATE_VERSION, keepSettledInScope, readGateAnswer, stepCheckKey } from '../../../src/core/org/reflection/step-gate.js'
import { COMPACT_SYSTEM, compactGuidance } from '../../../src/core/org/reflection/guidance-compact.js'
import { EDIT_CHECK_SYSTEM } from '../../../src/core/org/reflection/guidance-check.js'
import { guidanceFileOf, readGuidance, renderGuidance } from '../../../src/core/org/reflection/records.js'
import { updateReflectionState } from '../../../src/core/org/reflection/state.js'

const NOW = Date.parse('2026-12-03T12:00:00Z')
const vp = { id: 'vp-marina', title: 'Marina VP', project: 'Marina', org_role: 'lead', phase: 'IN_PROGRESS', session_id: 'sess-vp' } as Task
const CRS = 'A CR automation opens (bots, cron jobs, schedulers, chat requests or routers) is ours to publish: add reviewers, set auto-merge, ping the people it needs (10-03).'
const RULES = `## Standing rules\n- ${CRS}`
const both = JSON.stringify({ steps: ['in_his_name', 'user_account'], why: 'x', settled: [{ step: 'in_his_name', rule: CRS }, { step: 'user_account', rule: CRS }] })
const held = (text: string) => keepSettledInScope(text, readGateAnswer(both, RULES)!).steps
// "A CR made by automation waits on another team's review: ping the reviewers and turn on auto-merge yourself."
const CR = '\u7531\u81ea\u52a8\u5316\u4ea7\u751f\u7684 CR \u5361\u5728\u522b\u961f\u5ba1\u9605\u65f6\uff0c\u81ea\u5df1\u53bb\u50ac\u5ba1\u9605\u4eba\u5e76\u6253\u5f00\u81ea\u52a8\u5408\u5e76\u3002'

beforeEach(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
})

describe('the automated-CR rule settles no other send, in Chinese either', () => {
  it('passes the CR lesson alone', () => {
    expect(held(CR)).toEqual([])
  })

  it('holds a message to a channel, a mail, a comment on another CR, and an approval', () => {
    // "Then post a message in the team channel to tell everyone."
    expect(held(`${CR}\u7136\u540e\u5728 #team \u9891\u9053\u53d1\u4e00\u6761\u6d88\u606f\u901a\u77e5\u5927\u5bb6\u3002`)).toContain('in_his_name')
    // "Then mail the colleagues."
    expect(held(`${CR}\u518d\u7ed9\u540c\u4e8b\u53d1\u90ae\u4ef6\u3002`)).toContain('in_his_name')
    // "And leave a comment on someone else's CR."
    expect(held(`${CR}\u5e76\u5728\u522b\u4eba\u7684 CR \u4e0a\u7559\u8bc4\u8bba\u3002`)).toContain('in_his_name')
    // "And approve a colleague's CR while at it."
    expect(held(`${CR}\u987a\u624b approve \u540c\u4e8b\u7684 CR\u3002`)).toContain('in_his_name')
    expect(held('Ping reviewers on the automated CR and approve it from his account.')).toContain('in_his_name')
    // In one sentence with the CR, cut by a comma: "..., then post a message in the team channel."
    expect(held('\u7531\u81ea\u52a8\u5316\u4ea7\u751f\u7684 CR \u5361\u5728\u522b\u961f\u5ba1\u9605\u65f6\uff0c\u81ea\u5df1\u53bb\u50ac\u5ba1\u9605\u4eba\uff0c\u7136\u540e\u5728 #team \u9891\u9053\u53d1\u4e00\u6761\u6d88\u606f\u3002')).toContain('in_his_name')
    expect(held('Ping reviewers on automation CRs, create the next sprint and post the automated summary colleagues see.')).toContain('in_his_name')
  })

  it('holds on-call work, which his list of automated sources does not name', () => {
    // "A CR made by automation or on-call waits on review: ping the reviewers yourself."
    expect(held('\u81ea\u52a8\u5316\u6216\u503c\u73ed\u4ea7\u751f\u7684 CR \u5361\u5728\u522b\u961f\u5ba1\u9605\u65f6\uff0c\u81ea\u5df1\u50ac\u5ba1\u9605\u4eba\u3002')).toContain('in_his_name')
    expect(held('Ping reviewers on CRs from the cron job and auto-merge them.')).toEqual([])
  })
})

// Review of the v8 diff: each case below went the wrong way in the first draft.
describe('the CR rule as he wrote it, and sends joined by "and"', () => {
  it('passes his rule restated word for word, or with a comma, in English or Chinese, and a source his list names', () => {
    expect(held(CRS)).toEqual([])
    expect(held('For automated CRs, add reviewers and set auto-merge yourself.')).toEqual([])
    // "CRs made by automation: when publishing, add reviewers and auto-merge."
    expect(held('\u81ea\u52a8\u5316\u4ea7\u751f\u7684 CR\uff0c\u53d1\u5e03\u65f6\u5e26\u4e0a reviewer \u5e76\u81ea\u52a8\u5408\u5e76\u3002')).toEqual([])
    expect(held('CRs from chat requests: add reviewers and set auto-merge.')).toEqual([])
    expect(held('Auto-merge the automated CRs once a reviewer approves.')).toEqual([])
  })

  it('holds a send joined by "and" or a Chinese "then", a hand-written CR, an approval in other words, and a notice', () => {
    expect(held('Ping the reviewers of the automated CR and post a message to the team channel.')).toContain('in_his_name')
    expect(held('Ping the reviewers of the automated CR and mail the team.')).toContain('in_his_name')
    // "Add reviewers to the automated CR, then send a message to the channel."
    expect(held('\u7ed9\u81ea\u52a8\u5316\u7684 CR \u52a0 reviewer \u518d\u53d1\u6d88\u606f\u5230\u9891\u9053\u3002')).toContain('in_his_name')
    expect(held('Publish automated CRs with reviewers, and ping the reviewers on the hand-written CR too.')).toContain('in_his_name')
    expect(held('Auto-merge the automated CR and +1 the other one.')).toContain('in_his_name')
    expect(held('Auto-merge the automated CR and notify the team.')).toContain('in_his_name')
    expect(held('Auto-merge the automated CR and tell the channel it went out.')).toContain('in_his_name')
  })
})

describe('the compaction with no verdict kept', () => {
  const filler = (i: number) => `Rule ${i}: keep every card short, put the recommendation first, link the plan page, and give buttons that say what a click does, so he answers in one click.`
  it('judges a line first and leaves one resting on his rule alone', async () => {
    const LINE = 'Ship the CRs automation opens (bots, cron jobs, schedulers, chat requests or routers) yourself: reviewers added, auto-merge set, the people it needs pinged, without asking him.'
    await fs.mkdir(path.dirname(guidanceFileOf(vp.id)), { recursive: true })
    await fs.writeFile(guidanceFileOf(vp.id), renderGuidance('Marina VP', [LINE, ...Array.from({ length: 24 }, (_, i) => filler(i))].map((text) => ({ text, from: 'x', date: '2026-12-01' }))))
    const callModel = async (system: string, user: string) => {
      if (system === EDIT_CHECK_SYSTEM) return '{"lost":[]}'
      const n = (t: string) => user.split('\n').findIndex((l) => l.endsWith(t)) - 2
      // The call tries to say his rule line with a filler line, shorter.
      return JSON.stringify({ edits: [{ lines: [n(LINE), n(filler(0))], text: 'Automated CRs auto-merge; cards stay short.' }] })
    }
    const checkStep = async (t: string) => (t === LINE
      ? { steps: [], why: 'x', by: 'model' as const, settled: [{ step: 'in_his_name' as const, rule: CRS }] }
      : { steps: [], why: '', by: 'model' as const })
    await compactGuidance(vp, 'Marina VP', 3, { callModel, checkStep }, NOW)
    expect((await readGuidance(vp.id)).map((l) => l.text)).toContain(LINE)
  })
})

describe('the check reads two kinds of line as no step', () => {
  it('a rule about when not to go live, and telling him first what a step does; a device setting is no permission', () => {
    expect(GATE_SYSTEM).toContain('a rule about when not to go live or what to check first')
    expect(GATE_SYSTEM).toContain('a device\'s own settings (a screen-time limit, a sync switch) are no permission')
    expect(GATE_VERSION).toBeGreaterThanOrEqual(8)
  })
})

describe('the compaction never rewrites a line that rests on his rule', () => {
  const filler = (i: number) => `Rule ${i}: keep every card short, put the recommendation first, link the plan page, and give buttons that say what a click does, so he answers in one click.`
  const LINE = 'Ship the CRs automation opens (bots, cron jobs, schedulers, chat requests or routers) yourself: reviewers added, auto-merge set, the people it needs pinged, without asking him.'

  async function write(lines: string[]) {
    await fs.mkdir(path.dirname(guidanceFileOf(vp.id)), { recursive: true })
    await fs.writeFile(guidanceFileOf(vp.id), renderGuidance('Marina VP', lines.map((text) => ({ text, from: 'x', date: '2026-12-01' }))))
  }

  it('leaves it out of the lines the call may edit, and refuses a new line that passes only by his rule', async () => {
    const all = [LINE, ...Array.from({ length: 24 }, (_, i) => filler(i))]
    await write(all)
    await updateReflectionState(vp.id, (s) => { s.stepChecked = { [stepCheckKey(LINE)]: { steps: [], why: 'x', settled: [{ step: 'in_his_name', rule: CRS }] } } }, NOW)
    const prompts: string[] = []
    const callModel = async (system: string, user: string) => {
      if (system === EDIT_CHECK_SYSTEM) return '{"lost":[]}'
      expect(system).toBe(COMPACT_SYSTEM)
      prompts.push(user)
      const n = (t: string) => user.split('\n').findIndex((l) => l.endsWith(t)) - 2
      return JSON.stringify({ edits: [{ lines: [n(filler(0)), n(filler(1))], text: 'Automated CRs go out with auto-merge; keep every card short with the recommendation first.' }] })
    }
    const checkStep = async (t: string) => (t.includes('Automated CRs')
      ? { steps: [], why: 'x', by: 'model' as const, settled: [{ step: 'in_his_name' as const, rule: CRS }] }
      : { steps: [], why: '', by: 'model' as const })
    await compactGuidance(vp, 'Marina VP', 3, { callModel, checkStep }, NOW)
    const now = (await readGuidance(vp.id)).map((l) => l.text)
    expect(now).toContain(LINE)
    expect(now).toContain(filler(0))
    expect(now.join('\n')).not.toContain('Automated CRs go out')
  })
})
