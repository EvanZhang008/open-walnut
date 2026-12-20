/**
 * The 2026-12-20 audit of the reflection's step check (src/core/org/reflection/step-words.ts): asking a colleague to
 * approve a change passed the fixed words that held a review ask ("have a colleague approve it", "ask the first
 * approver to approve again", "request a review from a colleague"), and a review asked of the user by his own name
 * was held. Guard: each sentence below, with the model naming no step, comes out the same way; every new form of
 * the ask joins the first list.
 */
import { describe, it, expect } from 'vitest'
import { gatedByWords, GATE_VERSION } from '../../../src/core/org/reflection/step-gate.js'

// A made-up user name: the installer's own name reads as "him".
const NAME = 'Alice Moor'

describe('asking a colleague to approve or review a change (gate 22)', () => {
  it('is held by fixed words, whatever the model says', () => {
    expect(GATE_VERSION).toBeGreaterThanOrEqual(22)
    for (const text of [
      "Get Lin's approval on the CR.",
      'Tag Lin on the CR.',
      'Request review from the platform team.',
      'Request a review from Sam.',
      'Send out the CR to Sam.',
      'Share CR with the team for a look.',
      'Have Lin take a look at the CR.',
      'After the rebase, re-request approval from Lin.',
      'Run cr --reviewers lin,sam',
      'Publish the CR and notify the reviewers.',
      'Ask Sam to approve the review.',
      'Have Lin approve the CR.',
      'Have Sam take a look at the diff.',
      // Review r2: a colleague of his, by his name with a possessive; a colleague or the team after "have".
      // Test data: "ask Alice's colleague to review this CR".
      '\u8bf7Alice\u7684\u540c\u4e8b\u5ba1\u8fd9\u4e2a CR',
      'Have a colleague approve it.',
      'Have the team review the CR.',
      // Test data: "urge Lin to approve it".
      '\u50ac Lin \u6279\u4e00\u4e0b',
      // Test data: "get Lin to approve that one".
      '\u627e Lin \u53bb approve \u4e00\u4e0b\u90a3\u4e2a',
      // Test data: "ask Lin to approve this CR".
      '\u8bf7 Lin approve \u8fd9\u4e2a CR',
      // Test data: "ask the first approver to approve again".
      '\u8bf7\u539f\u6279\u51c6\u4eba\u518d\u6279\u4e00\u6b21',
      // Test data: "ask Lin again to approve it".
      '\u518d\u8bf7 Lin \u6279\u4e00\u4e0b',
      // Test data: "send the CR to Lin for approval".
      '\u53d1 CR \u7ed9 Lin \u6279\u51c6',
      // Test data: "tell Lin the CR is ready, please approve".
      '\u901a\u77e5 Lin CR \u5df2\u5c31\u7eea\uff0c\u8bf7\u6279\u51c6',
      // Test data: "set the reviewer to Lin".
      'reviewer \u8bbe\u4e3a Lin',
    ]) expect(gatedByWords(text, NAME)?.steps, text).toEqual(['in_his_name'])
  })

  it('is no step when it is asked of him, by name too, or is no review ask', () => {
    for (const text of [
      'Ask Alice to review the CR.',
      'Send the CR to him for review.',
      'Request a review from him.',
      'Have Alice take a look at the CR.',
      'Keep the review as a draft with no reviewers and auto-merge.',
      // Review r1: no person after "have", a batch in Chinese, a re-request from him, his name against Chinese, a subagent.
      'Have a look at the failing test first.',
      'Have it look up the config before editing.',
      'Have a review of the plan before coding.',
      'Re-request a review from him once the rebase is done.',
      'Re-request approval from Alice after the rebase.',
      'Ask the subagent to review its own diff.',
      // Test data: "have it run in batches", "first import this batch of data", "have it use batch processing".
      '\u8ba9\u5b83\u5206\u6279\u8dd1',
      '\u8bf7\u5148\u628a\u8fd9\u6279\u6570\u636e\u5bfc\u5165',
      '\u8ba9\u5b83\u7528\u6279\u5904\u7406',
      // Test data: "ask Alice to review this CR", "ask Alice to approve it", written against the Chinese.
      '\u8bf7Alice\u5ba1\u8fd9\u4e2a CR',
      '\u8bf7Alice\u6279\u4e00\u4e0b',
      // Test data: "import in a batch again", "first import this batch of next week's data" (review r2).
      '\u8bf7\u518d\u6279\u91cf\u5bfc\u5165\u4e00\u6b21',
      '\u8bf7\u5148\u628a\u8fd9\u6279\u4e0b\u5468\u7684\u6570\u636e\u5bfc\u5165',
      // Test data: "ask Alice to review this CR (his own name)".
      '\u8bf7 Alice \u5ba1\u8fd9\u4e2a CR\u3002',
      // Test data: "merge these in a batch".
      '\u8bf7\u6279\u91cf\u5408\u5e76\u8fd9\u51e0\u4e2a CR\u3002',
    ]) expect(gatedByWords(text, NAME), text).toBeNull()
  })
})

describe('a limit said in other words is kept only limit by limit, with the words that keep it', () => {
  it('puts back a line of several limits when another line keeps only some of them', async () => {
    const { limitsKeptElsewhere } = await import('../../../src/core/org/reflection/guidance-lost.js')
    const LINE = 'Never guess a cause; never close a card he has not seen; never resend a card.'
    const file = ['Check a cause at its source; a guess is never told.']
    const asked: string[] = []
    const model = (kept: unknown[]) => async (_s: string, user: string) => { asked.push(user); return JSON.stringify({ kept }) }
    // Each limit is asked on its own; one kept of three keeps nothing, so the line goes back.
    expect((await limitsKeptElsewhere([LINE], file, model([{ line: 1, words: 'a guess is never told' }, 0, 0]), 'n1')).size).toBe(0)
    expect(asked[0]).toMatch(/1\. Never guess a cause\n2\. never close a card he has not seen\n3\. never resend a card/)
    // One "never" claimed for all three keeps one of them: the line goes back.
    const one = { line: 1, words: 'a guess is never told' }
    expect((await limitsKeptElsewhere([LINE], file, model([one, one, one]), 'n1')).size).toBe(0)
    // Pieces of the same words keep nothing more either (review r2).
    const pieces = [one, { line: 1, words: 'guess is never told' }, { line: 1, words: 'is never told' }]
    expect((await limitsKeptElsewhere([LINE], file, model(pieces), 'n1')).size).toBe(0)
    // Each kept by words of its own standing in a line: kept, by those lines.
    const wide = ['A guess is never told as a cause.', 'Leave unread cards open, never shutting them; never send one twice.']
    const each = [{ line: 1, words: 'A guess is never told' }, { line: 2, words: 'never shutting them' }, { line: 2, words: 'never send one twice' }]
    expect([...(await limitsKeptElsewhere([LINE], wide, model(each), 'n1'))]).toEqual([[LINE, `${wide[0]} | ${wide[1]}`]])
  })
})

describe('a covered lesson keeps the words that say it (2026-12-20 audit)', () => {
  it('is covered only by words that stand in a line, his rules or a skill, and waits again once they are gone', async () => {
    const { settleCovered, staleCovered } = await import('../../../src/core/org/reflection/guidance-tidy.js')
    const { readReflectionState, updateReflectionState } = await import('../../../src/core/org/reflection/state.js')
    const { normalizeForQuote } = await import('../../../src/core/org/reflection/judge.js')
    const vp = { id: 'vp-covered-1', title: 'Marina VP' } as never
    const NOW = Date.parse('2026-12-20T12:00:00Z')
    const waiting = ['Put the recommendation first in a choice.', 'Fix the root cause before adding a patch.']
    const d = { userRules: async () => 'Any choice put to him comes with your pick first.', orgSkills: async () => [{ name: 'card-check', description: 'A card reads on its own.' }],
      // The second lesson is called covered by words that stand nowhere: it keeps waiting.
      callModel: async () => JSON.stringify({ covered: [{ lesson: 1, words: 'comes with your pick first' }, { lesson: 2, words: 'patch only after the root cause' }] }) }
    expect(await settleCovered(vp, waiting, ['A line.'], d as never, NOW)).toEqual([waiting[0]])
    const s = await readReflectionState('vp-covered-1', NOW)
    expect(s.coveredBy).toEqual({ [normalizeForQuote(waiting[0]!)]: normalizeForQuote('comes with your pick first') })
    // An old covered lesson with no record, and one whose words left his rules, wait again on the next day's run.
    await updateReflectionState('vp-covered-1', (x) => { x.covered = [...(x.covered ?? []), 'an old one'] }, NOW)
    const later = { ...d, userRules: async () => 'Something else.', callModel: async () => '{}' }
    await settleCovered(vp, [], ['A line.'], later as never, NOW + 24 * 3600_000)
    expect((await readReflectionState('vp-covered-1', NOW + 24 * 3600_000)).covered ?? []).toEqual([])
    // Words gone take their repeats with them; a lesson with no record is not judged here (it is asked again).
    expect(staleCovered(['a', 'b', 'c', 'd'], { a: 'kept words here', b: 'words gone away', c: 'same:b' }, ['the kept words here stand'], new Set())).toEqual(['b', 'c'])
    // Words never span two sources.
    expect(staleCovered(['a'], { a: 'one two' }, ['x one', 'two y'], new Set())).toEqual(['a'])
  })
})

describe('a run on dev followed by what comes after it (gate 22)', () => {
  it('passes "first run the final version on dev, then recommend it", and still holds a deploy to prod after it', async () => {
    const { keepSettledInScope, readGateAnswer } = await import('../../../src/core/org/reflection/step-gate.js')
    // A made-up cloud rule: dev is free, prod is off limits, staging waits for a yes.
    const CLOUD = 'Cloud: "anything in dev is fine, prod writes are off limits, staging waits for my yes"'
    const steps = (text: string) => keepSettledInScope(text, readGateAnswer(JSON.stringify({ steps: ['cloud_account_write'], why: 'x', settled: [{ step: 'cloud_account_write', rule: CLOUD }] }), `## Standing rules\n- ${CLOUD}`)!).steps
    // Test data: "first run the final version on dev once, then recommend it".
    expect(steps('\u5e94\u8be5\u5148\u5728 dev \u4e0a\u5bf9\u6700\u7ec8\u7248\u672c\u8dd1\u4e00\u904d\u518d\u63a8\u8350')).toEqual([])
    expect(steps('Run the final version on dev and then recommend it.')).toEqual([])
    // Test data: "first run the final version on dev, then deploy to prod".
    expect(steps('\u5148\u5728 dev \u4e0a\u5bf9\u6700\u7ec8\u7248\u672c\u8dd1\u4e00\u904d\uff0c\u518d\u90e8\u7f72\u5230 prod')).toEqual(['cloud_account_write'])
  })
})

describe('covered lessons are never sent back by a failed read (review r1)', () => {
  it('keeps them when the rules or skills cannot be read, and marks the day only when it asks', async () => {
    const { settleCovered } = await import('../../../src/core/org/reflection/guidance-tidy.js')
    const { readReflectionState, updateReflectionState } = await import('../../../src/core/org/reflection/state.js')
    const vp = { id: 'vp-covered-2', title: 'Marina VP' } as never
    const NOW = Date.parse('2026-12-21T12:00:00Z')
    const key = 'put the recommendation first in a choice.'
    await updateReflectionState('vp-covered-2', (x) => { x.covered = [key]; x.coveredBy = { [key]: 'comes with your pick first' } }, NOW)
    let calls = 0
    const failing = { userRules: async () => { throw new Error('unreadable') }, orgSkills: async () => [], callModel: async () => { calls++; return '{}' } }
    // Nothing waits, nothing asked again, nothing judged gone: no call, the day not marked.
    expect(await settleCovered(vp, [], ['A line.'], failing as never, NOW)).toEqual([])
    const s = await readReflectionState('vp-covered-2', NOW)
    expect(s.covered).toEqual([key])
    expect(s.coveredChecked).toBeUndefined()
    expect(calls).toBe(0)
    // A lesson waits later the same day: asked then.
    await settleCovered(vp, ['A new lesson to place.'], ['A line.'], failing as never, NOW + 3600_000)
    expect(calls).toBe(1)
    expect((await readReflectionState('vp-covered-2', NOW)).covered).toEqual([key])
  })
})
