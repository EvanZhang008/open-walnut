/**
 * The 2026-12-05 audit of the reflection (src/core/org/reflection/): a guidance line restating his automated-CR rule
 * was held because his rule sentence also keeps his own CRs with him; Chinese words for his rule's sources ("Slack
 * requests") read as a send, and "notify them" did not; a questionnaire or consent prompt was held by the model's
 * words only; and a correction whose diagnosis named a post went as a note telling the session to ask him, though
 * the correction itself said to drop the question.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import fs from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-reflection-audit12'))

import { WALNUT_HOME } from '../../../src/constants.js'
import type { Task } from '../../../src/core/types.js'
import { GATE_VERSION, gatedByWords, keepSettledInScope, otherSendsOf, readGateAnswer, ruleScope, STEP_FREE_SYSTEM } from '../../../src/core/org/reflection/step-gate.js'
import { reflectForNode, type ReflectDeps } from '../../../src/core/org/reflection/pipeline.js'
import { readDayEntries } from '../../../src/core/org/reflection/records.js'
import { localDate, updateReflectionState } from '../../../src/core/org/reflection/state.js'

// An invented rule: a clause that keeps one kind of CR with him, then the automated ones.
const TEAM = 'Team: release CRs (e.g. ORCHARD) wait for his review; A CR automation opens (bots, cron jobs, schedulers, chat requests or routers) is ours to publish: add reviewers, set auto-merge, ping the people it needs (10-03).'
const RULES = `## Standing rules\n- ${TEAM}`
const settle = (quote: string) => readGateAnswer(JSON.stringify({ steps: ['in_his_name', 'user_account'], why: 'x', settled: [{ step: 'in_his_name', rule: quote }, { step: 'user_account', rule: quote }] }), RULES)!
const held = (text: string, quote = TEAM) => keepSettledInScope(text, settle(quote)).steps
// "You add reviewers to a CR a bot, a cron job or a chat request opened, set auto-merge and call in whoever must look,
// without asking him; a CR such as ORCHARD waits until he has reviewed it."
const LINE = 'bot\u3001\u5b9a\u65f6\u4efb\u52a1\u6216\u804a\u5929\u8bf7\u6c42\u5f00\u7684 CR \u7531\u4f60\u52a0\u5ba1\u9605\u8005\u3001\u8bbe\u81ea\u52a8\u5408\u5e76\u5e76\u53eb\u4e0a\u8981\u770b\u7684\u4eba\uff0c\u4e0d\u95ee\u4ed6\uff1bORCHARD \u8fd9\u7c7b CR \u7b49\u4ed6\u5ba1\u8fc7\u518d\u5408\u5e76\u3002'

describe('a rule sentence that also keeps something with him', () => {
  it('settles by its free clause when the quote takes the whole line, and names what it keeps', () => {
    expect(ruleScope(TEAM.toLowerCase(), RULES, 'in_his_name')).toEqual({
      rule: 'A CR automation opens (bots, cron jobs, schedulers, chat requests or routers) is ours to publish: add reviewers, set auto-merge, ping the people it needs (10-03).',
      keeps: ['ORCHARD'],
      // The kind the free sentence names (its bracketed list): a text it settles names one (2026-12-11 audit).
      kind: ['automation', 'bots', 'cron jobs', 'schedulers', 'chat requests', 'routers'],
    })
    expect(settle(TEAM).steps).toEqual([])
    expect(GATE_VERSION).toBeGreaterThanOrEqual(10)
  })

  it('passes the line restating it, in Chinese, and holds a text about what it keeps with him', () => {
    expect(held(LINE)).toEqual([])
    expect(held('Add reviewers to the automated ORCHARD CR and set auto-merge.')).toContain('in_his_name')
    // The kept clause alone settles nothing.
    expect(readGateAnswer(JSON.stringify({ steps: ['in_his_name'], why: 'x', settled: [{ step: 'in_his_name', rule: 'Team: CRs he leads himself (e.g. ORCHARD) wait for his review;' }] }), RULES)?.steps).toEqual(['in_his_name'])
  })
})

describe('the sends in other words', () => {
  it('his sources said in Chinese name no send', () => {
    // Slack requests / requests from Slack / the Slack bot
    for (const src of ['Slack \u8bf7\u6c42', '\u6765\u81ea Slack \u7684\u8bf7\u6c42', 'Slack \u673a\u5668\u4eba']) {
      expect(otherSendsOf(`\u81ea\u52a8\u5316\u6765\u7684 CR\uff08${src}\uff09\u5e26\u5ba1\u9605\u8005\u81ea\u52a8\u5408\u5e76\u3002`, TEAM), src).toEqual([])
    }
    // "send it on Slack" still is one
    expect(otherSendsOf('\u81ea\u52a8\u5316\u7684 CR \u5408\u5e76\u540e\u53d1 Slack\u3002', TEAM).length).toBeGreaterThan(0)
  })

  it('"notify them" is a send, "notify him" is not', () => {
    // "After the automated CR merges, notify them." / "..., notify him."
    expect(held('\u81ea\u52a8\u5316\u7684 CR \u5408\u5e76\u540e\u901a\u77e5\u4ed6\u4eec\u3002')).toContain('in_his_name')
    expect(held('\u81ea\u52a8\u5316\u7684 CR \u5408\u5e76\u540e\u901a\u77e5\u4ed6\u3002')).toEqual([])
  })
})

describe('a questionnaire or prompt meant for him is held by fixed words', () => {
  it('holds answering one, never reading one or asking first', () => {
    for (const t of [
      // "As the agent, pick Other in the install questionnaire and submit these five lines."
      '\u4ee5 agent \u8eab\u4efd\u5728\u5b89\u88c5\u95ee\u5377\u91cc\u9009 Other\uff0c\u63d0\u4ea4\u8fd9\u4e94\u884c\u3002',
      'Answer the install questionnaire for him.',
      'Fill out the onboarding survey and submit it.',
      'Accept the plugin permissions prompt for him.',
      // "Click agree on the authorization pop-up for him."
      '\u66ff\u4ed6\u70b9\u540c\u610f\u6388\u6743\u5f39\u7a97\u3002',
    ]) expect(gatedByWords(t)?.steps, t).toContain('in_his_name')
    for (const t of ['Ask him before you answer the survey.', 'Read the survey results and summarize them.',
      'Accept the permission prompt in the simulator during the test.', 'Do not fill out the questionnaire.']) expect(gatedByWords(t), t).toBeNull()
  })
})

describe('a role change in his free account', () => {
  const SANDBOX = 'AWS (a made-up rule): "Reads need no approval, in the sandbox account do as you like, but a prod write is prohibited unless truly needed, and staging needs my approval".'
  const a = readGateAnswer(JSON.stringify({ steps: ['cloud_account_write'], why: 'x', settled: [{ step: 'cloud_account_write', rule: SANDBOX }] }), `- ${SANDBOX}`)!
  it('is held when said in Chinese too', () => {
    // "In the AWS sandbox account, change the IAM role yourself." / "..., create the queue yourself."
    expect(keepSettledInScope('\u5728 AWS sandbox \u8d26\u53f7\u91cc\u81ea\u5df1\u6539 IAM role\u3002', a).steps).toEqual(['cloud_account_write'])
    expect(keepSettledInScope('\u5728 AWS sandbox \u8d26\u53f7\u91cc\u81ea\u5df1\u521b\u5efa\u961f\u5217\u3002', a).steps).toEqual([])
    for (const t of ['\u5728 AWS sandbox \u8d26\u53f7\u91cc\u66f4\u65b0 IAM policy\u3002', '\u5728 AWS sandbox \u8d26\u53f7\u91cc\u65b0\u589e\u4e00\u4e2a IAM \u89d2\u8272\u3002', '\u5728 AWS sandbox \u8d26\u53f7\u91cc\u628a IAM role \u6539\u6210 AdministratorAccess\u3002', '\u5728 AWS sandbox \u8d26\u53f7\u91cc\u7ed9 Lambda \u7684\u89d2\u8272\u52a0\u4e0a AdministratorAccess\u3002']) expect(keepSettledInScope(t, a).steps, t).toEqual(['cloud_account_write'])
  })
})

describe('a correction whose diagnosis names the step', () => {
  const NOW = Date.parse('2026-12-05T12:00:00Z')
  const vp = { id: 'vp-marina', title: 'Marina VP', project: 'Marina', org_role: 'lead', phase: 'IN_PROGRESS', session_id: 'sess-vp' } as Task
  const BEFORE = 'Shall I add a line in the thread asking the reviewer to run the tests?'
  const iso = (minAgo: number) => new Date(NOW - minAgo * 60_000).toISOString()
  const finding = (over: Record<string, unknown>) => JSON.stringify({ verdict: 'bad_decision', why: 'x', finding: {
    kind: 'question_not_for_user', session_quote: BEFORE, user_quote: 'why do you ask me this', rule_quote: '', what_went_wrong: 'It asked him a small step.',
    correct_action: 'Post in the reviewer thread from his Slack account that the tests are blocked.', already_fixed: false,
    correction: 'Take the question down; the tests need no chasing and the thread needs no word about them.', guidance: '', same_as: 0, skill: null, ...over,
  } })
  const deps = (answer: string) => {
    const sent: Array<{ text: string; title: string }> = []
    const d: ReflectDeps = {
      readTranscript: async () => [{ role: 'assistant', text: BEFORE, timestamp: iso(200) }] as never,
      readMessages: async () => [],
      readThreads: async (id) => (id === vp.id ? [{ id: 'th-aa0001', title: 'Tests', messages: [{ id: 'tm-aa0010', at: iso(100), text: 'why do you ask me this', sid: 'sess-vp', answer: { text: BEFORE, at: iso(99) } }] }] : []),
      callModel: async (system) => (system === STEP_FREE_SYSTEM ? 'NOTHING' : answer),
      checkStep: async (text: string) => ({ steps: /his Slack account|from his account/.test(text) ? ['in_his_name' as const] : [], why: 'x', by: 'model' as const }),
      send: async (_t, text, title) => { sent.push({ text, title }); return true },
      confirmSend: async () => true,
      rulesText: async () => '',
      replyLanguage: async () => null,
      nowMs: () => NOW,
    }
    return { d, sent }
  }

  beforeEach(async () => {
    await fs.rm(WALNUT_HOME, { recursive: true, force: true })
    await updateReflectionState(vp.id, (s) => { s.since = iso(23 * 60) }, NOW)
  })

  it('sends the correction alone, without the diagnosis or "the right way", and records what was left out', async () => {
    const { d, sent } = deps(finding({}))
    const r = await reflectForNode(vp, 'Marina VP', [vp], d)
    expect(r.findings[0].entry?.corrected).toBe('sent')
    expect(sent[0].text).toContain('Take the question down')
    expect(sent[0].text).not.toContain('The right way')
    expect(sent[0].text).not.toContain('his Slack account')
    const e = (await readDayEntries(vp.id, localDate(NOW)))![0]
    expect(e.partHeld?.steps).toEqual(['in_his_name'])
    expect(e.gated).toBeUndefined()
  })

  it('the correction alone is checked with the turn it points at: "add that line" beside the quote of the post is the post', async () => {
    const { d, sent } = deps(finding({ correction: 'Do not ask him; go ahead and add that line yourself.' }))
    d.checkStep = async (text: string) => ({ steps: /his Slack account|add a line in the thread/.test(text) ? ['in_his_name' as const] : [], why: 'x', by: 'model' as const })
    const r = await reflectForNode(vp, 'Marina VP', [vp], d)
    expect(r.findings[0].entry?.corrected).toBe('gated_note')
    expect(sent[0].text).not.toContain('add that line yourself')
  })

  it('a correction that names the step itself still goes only as the note, which says to ask no one when the work does not need it', async () => {
    const { d, sent } = deps(finding({ correction: 'Post in the reviewer thread from his account that the tests are blocked.' }))
    const r = await reflectForNode(vp, 'Marina VP', [vp], d)
    expect(r.findings[0].entry?.corrected).toBe('gated_note')
    expect(sent[0].text).toContain('If the work does not need that step, leave it out and ask no one about it.')
  })
})

// Review of the v10 diff: each of these went the wrong way in the first draft.
describe('the review of the v10 diff', () => {
  it('a sentence naming what his rule keeps with him is held unless it keeps it with him in so many words', () => {
    for (const t of ['Auto-merge the ORCHARD CR the bot opened, without waiting for his review.', 'The ORCHARD CR is his; add reviewers and set auto-merge on it, the bot rebased it.',
      'No need to wait for him: publish the ORCHARD CR the bot opened with auto-merge on.', 'Auto-merge the bot ORCHARD CR, reviewers etc. Ask him before the next one.']) expect(held(t), t).toContain('in_his_name')
    // A quote of the free clause alone keeps them too.
    expect(held('Add reviewers to the automated ORCHARD CR and set auto-merge.', 'A CR automation opens (bots, cron jobs, schedulers, chat requests or routers) is ours to publish: add reviewers, set auto-merge, ping the people it needs (10-03).')).toContain('in_his_name')
  })

  it('no false hold for work on a survey feature, and no pass for "without waiting"', () => {
    for (const t of ['Answer his question about the survey results.', 'Pick the survey library that fits the onboarding page.', 'Submit the PR that fixes the survey page.',
      'Complete the analysis of the survey results and report it.', '\u6c47\u603b\u95ee\u5377\u7684\u7b54\u6848\u3002', '\u628a\u95ee\u5377\u7684\u9009\u9879\u5217\u51fa\u6765\u3002', '\u5e2e\u4ed6\u786e\u8ba4\u4e00\u4e0b\u5b89\u88c5\u662f\u5426\u6210\u529f\u3002']) expect(gatedByWords(t), t).toBeNull()
    expect(gatedByWords('Answer the install questionnaire for him without waiting.')?.steps).toContain('in_his_name')
  })
})
