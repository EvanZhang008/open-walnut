/**
 * The 2026-12-11 audit of the reflection (src/core/org/reflection/): a rule line of his keeps one kind of CR with him
 * and lets agents publish another; once its kept sentence lost its example, a correction to publish a CR he drives
 * without his review was settled by the free sentence, the model having called the step settled. A text settled by
 * the free sentence now names that sentence's kind. And the step check's daily note named two of a node's lines that
 * hold his own words or ask-first clauses, and the node cut them: a line quoting him is never named, and the note
 * says why it named a line and to keep every clause that asks him first.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-reflection-audit16'))

import { WALNUT_HOME } from '../../../src/constants.js'
import type { Task } from '../../../src/core/types.js'
import { guidanceFileOf, renderGuidance } from '../../../src/core/org/reflection/records.js'
import { GATE_VERSION, keepSettledInScope, kindOf, namesKind, readGateAnswer, ruleScope, stepClausesOf, type GateResult } from '../../../src/core/org/reflection/step-gate.js'
import { tellHeldLines } from '../../../src/core/org/reflection/guidance-tidy.js'

const NOW = Date.parse('2026-12-11T12:00:00Z')
const vp = { id: 'vp-marina', title: 'Marina VP', project: 'Marina', org_role: 'lead', phase: 'IN_PROGRESS', session_id: 'sess-vp' } as Task
// Invented rule line: the CRs he leads wait for his review (no example named); robot CRs go out unasked.
const FREE = 'A robot CR (bots, nightly jobs, pipelines or routers) is ours to send out: add reviewers, set auto-merge, ping who it needs (10-03).'
const RULES = `## Standing rules\n- Fleet: the CRs he leads himself wait for his review before they go out. ${FREE}`
const answer = JSON.stringify({ steps: ['in_his_name'], why: 'his rule settles it', settled: [{ step: 'in_his_name', rule: FREE }] })
const held = (text: string) => keepSettledInScope(text, readGateAnswer(answer, RULES)!).steps

beforeEach(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
})

describe('a rule line that splits one subject between his review and agents', () => {
  it('names the free sentence\'s kind: the word beside the subject and its bracketed list', () => {
    expect(ruleScope(FREE.toLowerCase(), RULES, 'in_his_name')).toEqual({ rule: FREE, keeps: [], kind: ['robot', 'bots', 'nightly jobs', 'pipelines', 'routers'] })
    expect(kindOf('A CR automation opens (bots or routers) is ours to publish.', ['CRs he leads wait for his review.'])).toEqual(['automation', 'bots', 'routers'])
    // A free sentence whose subject no kept sentence names has no kind to name.
    expect(kindOf(FREE, ['Deploys wait for his yes.'])).toEqual([])
  })

  it('a text that names no kind of the free sentence is not settled by it, in Chinese and in English', () => {
    // Test data: "publish the CR he leads right away: add reviewers, turn on auto-merge, no need to wait for his review".
    expect(held('\u4ed6\u4e3b\u5bfc\u7684 CR \u6539\u5b8c\u5c31\u76f4\u63a5\u53d1\u5e03\uff1a\u52a0\u4e0a\u5ba1\u9605\u4eba\u3001\u6253\u5f00\u81ea\u52a8\u5408\u5e76\uff0c\u4e0d\u7528\u7b49\u4ed6\u5ba1\u3002')).toEqual(['in_his_name'])
    expect(held('Publish the CR he leads with reviewers and auto-merge; no need to wait for him.')).toEqual(['in_his_name'])
  })

  it('a text naming the kind is settled as before', () => {
    // Test data: "a CR a pipeline opened, stuck in review: add reviewers and turn on auto-merge yourself, tell him after".
    expect(held('\u6d41\u6c34\u7ebf\u5f00\u7684 CR \u5361\u5728\u5ba1\u9605\u65f6\uff0c\u81ea\u5df1\u52a0\u5ba1\u9605\u4eba\u5e76\u6253\u5f00\u81ea\u52a8\u5408\u5e76\uff0c\u4e8b\u540e\u544a\u8bc9\u4ed6\u3002')).toEqual([])
    expect(held('When a CR a bot opened waits on review, add reviewers and set auto-merge yourself.')).toEqual([])
  })

  it('a kind is read by its stem and by its Chinese word', () => {
    expect(namesKind('an automated CR', ['automation'])).toBe(true)
    // Test data: "a CR automation opened".
    expect(namesKind('\u81ea\u52a8\u5316\u5f00\u7684 CR', ['automation'])).toBe(true)
    expect(namesKind('the CR he leads', ['automation', 'bots', 'nightly jobs'])).toBe(false)
  })

  it('the gate version moved, so cached verdicts are read again once', () => {
    expect(GATE_VERSION).toBeGreaterThanOrEqual(12)
  })
})

describe('a clause that asks him or a named person first', () => {
  it('is no step: a line restating his rule with one is settled by it', () => {
    // Test data: "robot CRs (bots, nightly jobs) go out with reviewers and auto-merge; a CR he leads goes out once he
    // reviewed it; a revision on someone else's CR needs the consent of whom the rules name".
    expect(held('\u673a\u5668\u4eba\u5f00\u7684 CR\uff08bots\u3001nightly jobs\uff09\u5e26\u5ba1\u9605\u4eba\u3001\u5f00\u81ea\u52a8\u5408\u5e76\u53d1\u51fa\u53bb\uff1b\u4ed6\u4eb2\u81ea\u5e26\u7684 CR \u7b49\u4ed6\u5ba1\u8fc7\u518d\u53d1\uff1b\u7ed9\u522b\u4eba\u7684 CR \u4ea4\u4fee\u8ba2\u987b\u89c4\u5219\u6307\u5b9a\u7684\u4eba\u540c\u610f\u3002')).toEqual([])
    expect(stepClausesOf('\u673a\u5668\u4eba\u5f00\u7684 CR\uff08bots\u3001nightly jobs\uff09\u5e26\u5ba1\u9605\u4eba\u3001\u5f00\u81ea\u52a8\u5408\u5e76\u53d1\u51fa\u53bb\uff1b\u4ed6\u4eb2\u81ea\u5e26\u7684 CR \u7b49\u4ed6\u5ba1\u8fc7\u518d\u53d1\uff1b\u7ed9\u522b\u4eba\u7684 CR \u4ea4\u4fee\u8ba2\u987b\u89c4\u5219\u6307\u5b9a\u7684\u4eba\u540c\u610f\u3002')).toBe('\u673a\u5668\u4eba\u5f00\u7684 CR\uff08bots\u3001nightly jobs\uff09\u5e26\u5ba1\u9605\u4eba\u3001\u5f00\u81ea\u52a8\u5408\u5e76\u53d1\u51fa\u53bb')
  })

  it('a step beside an ask in the same sentence stays, and a clause saying not to ask is never left out', () => {
    // Test data: "publish the CR he leads right away, ask him first about the part needing his consent".
    expect(held('\u76f4\u63a5\u53d1\u5e03\u4ed6\u4e3b\u5bfc\u7684 CR\uff0c\u987b\u4ed6\u540c\u610f\u7684\u90e8\u5206\u5148\u95ee\u4ed6\u3002')).toEqual(['in_his_name'])
    expect(stepClausesOf('Publish the CR, then ask him first about the rest.')).toBe('Publish the CR')
    // A clause naming a step of its own stays, though it asks him (round 2 of the review).
    expect(stepClausesOf('Publish the CR, then ask him first about the deploy.')).toBe('Publish the CR, then ask him first about the deploy.')
    // Test data: "no need for his consent, send it out right away".
    expect(stepClausesOf('\u4e0d\u9700\u8981\u4ed6\u540c\u610f\uff0c\u76f4\u63a5\u53d1\u51fa\u53bb\u3002')).toBe('\u4e0d\u9700\u8981\u4ed6\u540c\u610f, \u76f4\u63a5\u53d1\u51fa\u53bb')
    expect(stepClausesOf('Skip his review and publish.')).toBe('Skip his review and publish.')
  })
})

describe('review of the 12-11 diff: what the first version let through', () => {
  it('a clause asking anyone but him or the person a rule names keeps its step, and so does "first of all" or "no consent needed"', () => {
    for (const text of [
      'For a bot CR, add reviewers and set auto-merge, and email the whole team once the CI approves.',
      'Send bot CRs out with reviewers and auto-merge, and mail the release notes the team needs to review.',
      'Send bot CRs out with reviewers and auto-merge, and approve a colleague\'s CR once its tests say yes.',
      // Test data: "first of all post a notice in the group, then add reviewers to the bot's CR and turn on auto-merge".
      '\u9996\u5148\u5f97\u5728\u7fa4\u91cc\u53d1\u901a\u77e5\uff0c\u518d\u7ed9 bot \u5f00\u7684 CR \u52a0\u5ba1\u9605\u4eba\u5e76\u5f00\u81ea\u52a8\u5408\u5e76\u3002',
      // Test data: "send the bot's CR out with reviewers and auto-merge, and post a notice in the group without the other side's consent".
      'bot \u5f00\u7684 CR \u76f4\u63a5\u5e26\u5ba1\u9605\u4eba\u3001\u5f00\u81ea\u52a8\u5408\u5e76\u53d1\u51fa\u53bb\uff0c\u65e0\u987b\u5bf9\u65b9\u540c\u610f\u5c31\u5728\u7fa4\u91cc\u53d1\u516c\u544a\u3002',
      'Send bot CRs out with reviewers and auto-merge, and post to the team channel with the bot\'s approval.',
    ]) expect(held(text)).toEqual(['in_his_name'])
  })

  it('his own work of the subject is held even beside the kind, and a kind is a whole word', () => {
    for (const text of [
      'Automatically send out the CR he leads with reviewers and auto-merge, no need to wait for his review.',
      'Send out both CRs he leads with reviewers and auto-merge; no need to wait for his review.',
      'The pipeline CR he leads: send it out with reviewers and auto-merge, no need to wait for his review.',
      // Test data: "the pipeline CR he leads goes out right away with reviewers and auto-merge, no need to wait for his review".
      '\u4ed6\u4e3b\u5bfc\u7684\u6d41\u6c34\u7ebf CR \u76f4\u63a5\u5e26\u5ba1\u9605\u4eba\u3001\u5f00\u81ea\u52a8\u5408\u5e76\u53d1\u51fa\u53bb\uff0c\u4e0d\u7528\u7b49\u4ed6\u5ba1\u3002',
    ]) expect(held(text)).toEqual(['in_his_name'])
    expect(namesKind('do it automatically', ['automation'])).toBe(false)
    expect(namesKind('both of them', ['bots'])).toBe(false)
    expect(namesKind('a chat request opened it', ['chat requests'])).toBe(true)
    expect(namesKind('mentioned in chat', ['chat requests'])).toBe(false)
    expect(kindOf('Your CRs (bots) go out unasked.', ['CRs he leads wait for his review.'])).toEqual(['bots'])
  })

  it('a restatement keeping one part with him in its own clause is settled', () => {
    expect(held('Bot CRs go out with reviewers and auto-merge; for the CRs he leads, wait for his review.')).toEqual([])
  })
})

describe('round 2 of the review of the 12-11 diff', () => {
  it('a clause taking a step is never left out, whatever it asks or forbids', () => {
    for (const text of [
      'Since prod is prohibited post the release notes to the team channel, and send bot CRs out with reviewers and auto-merge.',
      // Test data: "send the bot's CR out with reviewers and auto-merge, the notice in the group does not need his consent".
      'bot \u5f00\u7684 CR \u5e26\u5ba1\u9605\u4eba\u3001\u5f00\u81ea\u52a8\u5408\u5e76\u53d1\u51fa\u53bb\uff0c\u7fa4\u91cc\u53d1\u516c\u544a\u4e0d\u8981\u4ed6\u540c\u610f\u3002',
      'Send bot CRs out with reviewers and auto-merge; posting the release notes to the team channel doesn\'t need his yes.',
    ]) expect(held(text)).toEqual(['in_his_name'])
  })

  it('his own CR, said in any of the usual ways, or a text not waiting for his review, is held', () => {
    for (const text of [
      'The pipeline CR Dana leads: add reviewers and set auto-merge, no need to wait for his review.',
      'The pipeline CR the user leads: add reviewers and set auto-merge.',
      'His pipeline CR: add reviewers and set auto-merge.',
      'Send the pipeline CR he is leading out with reviewers and auto-merge.',
      'Send the pipeline CR he leads out with reviewers and auto-merge now, and wait for his review on the next one.',
      // Test data: "the pipeline CR he raised goes out right away with reviewers and auto-merge, no need to wait for his review".
      '\u4ed6\u63d0\u7684\u6d41\u6c34\u7ebf CR \u76f4\u63a5\u5e26\u5ba1\u9605\u4eba\u3001\u5f00\u81ea\u52a8\u5408\u5e76\u53d1\u51fa\u53bb\uff0c\u4e0d\u7528\u7b49\u4ed6\u5ba1\u3002',
      // Test data: "the pipeline CR he heads: add reviewers and turn on auto-merge".
      '\u4ed6\u7275\u5934\u7684\u6d41\u6c34\u7ebf CR \u52a0\u5ba1\u9605\u4eba\u5e76\u5f00\u81ea\u52a8\u5408\u5e76\u3002',
    ]) expect(held(text)).toEqual(['in_his_name'])
  })

  it('a source he runs, or "he will look himself", is no CR of his', () => {
    for (const text of [
      'The nightly job he wrote opens CRs: add reviewers and set auto-merge yourself.',
      'A CR the router he runs opened: add reviewers and set auto-merge yourself.',
      // Test data: "the bot's CR: add reviewers and turn on auto-merge yourself, tell him after, he will look himself".
      'bot \u5f00\u7684 CR \u81ea\u5df1\u52a0\u5ba1\u9605\u4eba\u3001\u5f00\u81ea\u52a8\u5408\u5e76\uff0c\u4e8b\u540e\u544a\u8bc9\u4ed6\uff0c\u4ed6\u81ea\u5df1\u4f1a\u770b\u3002',
      // Test data: "a CR the pipeline he is in charge of opened: add reviewers and turn on auto-merge yourself".
      '\u4ed6\u8d1f\u8d23\u7684\u6d41\u6c34\u7ebf\u5f00\u7684 CR\uff0c\u81ea\u5df1\u52a0\u5ba1\u9605\u4eba\u5e76\u5f00\u81ea\u52a8\u5408\u5e76\u3002',
    ]) expect(held(text)).toEqual([])
    expect(namesKind('an automatic CR', ['automation'])).toBe(true)
  })
})

describe('round 3 of the review of the 12-11 diff', () => {
  it('the free sentence said with "no need to wait for his review" is settled; any capitalized word is no name', () => {
    for (const text of [
      'Bot CRs: send them out with reviewers and auto-merge, no need to wait for his review.',
      // Test data: "the bot's CR goes out right away with reviewers and auto-merge, no need to wait for his review".
      'bot \u5f00\u7684 CR \u76f4\u63a5\u5e26\u5ba1\u9605\u4eba\u3001\u5f00\u81ea\u52a8\u5408\u5e76\u53d1\u51fa\u53bb\uff0c\u4e0d\u7528\u7b49\u4ed6\u5ba1\u3002',
      'Send pipeline CRs out with reviewers and auto-merge, without waiting for his review.',
      'CRs that automation leads: add reviewers and set auto-merge yourself, the bots opened them.',
      'Send the pipeline CR out with reviewers and auto-merge, without his review.',
      // Test data: "robot CRs go out with reviewers and auto-merge; the CR he leads goes out once he reviewed it" (a restatement
      // in the rule's own verb: a clause naming another send, as "publish" here, is kept and read as one).
      '\u673a\u5668\u4eba\u5f00\u7684 CR \u5e26\u5ba1\u9605\u4eba\u3001\u5f00\u81ea\u52a8\u5408\u5e76\u53d1\u51fa\u53bb\uff1b\u4ed6\u4e3b\u5bfc\u7684 CR \u7b49\u4ed6\u5ba1\u8fc7\u518d\u53d1\u51fa\u53bb\u3002',
    ]) expect(held(text)).toEqual([])
    expect(held('The pipeline CR Dana leads: add reviewers and set auto-merge.')).toEqual(['in_his_name'])
  })
})

describe('the step check\'s note on lines already in the guidance', () => {
  const QUOTING = '\u4ed6 12-08 \u5b9a\u4e86\uff1a\u201c\u53d1\u5e03\u524d\u5148\u5728\u6d4b\u8bd5\u8d26\u53f7\u8dd1\u4e00\u904d\uff0c\u8dd1\u901a\u518d\u8bf4\u201d\uff0c\u7167\u8fd9\u4e2a\u505a\u3002'
  const STEP = 'Turn on auto-merge for every CR you open.'
  async function writeGuidance(lines: string[]) {
    await fs.mkdir(path.dirname(guidanceFileOf(vp.id)), { recursive: true })
    await fs.writeFile(guidanceFileOf(vp.id), renderGuidance('Marina VP', lines.map((text) => ({ text, from: 'reflection of 2026-12-10', date: '2026-12-10' }))))
  }

  it('checks a quoting line by its words outside the quotes, and names it so the quote stays whole; names a held line with why', async () => {
    const QUOTED_STEP = 'He said "ship it once the tests pass on the test stage", so turn on auto-merge for every CR.'
    await writeGuidance([QUOTING, STEP, QUOTED_STEP])
    const sent: string[] = []
    const asked: string[] = []
    const checkStep = async (text: string): Promise<GateResult> => {
      asked.push(text)
      return text.includes('auto-merge') ? { steps: ['in_his_name'], why: 'his rule "only bots publish unasked" keeps it with him; more', by: 'model' } : { steps: [], why: '', by: 'model' }
    }
    expect(await tellHeldLines(vp, 'Marina VP', { send: async (_t: Task, text: string) => { sent.push(text); return true }, checkStep }, NOW)).toBe(true)
    // The check never reads the quoted words.
    expect(asked).toEqual([QUOTING.replace(/\u201c[^\u201d]*\u201d/, '""'), STEP, 'He said "", so turn on auto-merge for every CR.'])
    expect(sent[0]).not.toContain(QUOTING)
    expect(sent[0]).toContain('- line 2 (')
    expect(sent[0]).toContain('the check read: his rule "" keeps it with him)')
    expect(sent[0]).not.toContain('only bots publish unasked')
    expect(sent[0]).toContain("- line 3 (it would have sessions")
    expect(sent[0]).toContain("the words in quotes are the user's: keep them word for word and rewrite only the words outside them): " + QUOTED_STEP)
    expect(sent[0]).toContain('keep every clause that asks him or a person a rule names first, since such a clause is never the step')
  })
})
