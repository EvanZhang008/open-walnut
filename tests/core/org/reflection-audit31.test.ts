/**
 * 2026-12-21, the user, on a task that asked him whether to swap his on-call week with a colleague: "I did not tell
 * it to do this, why ask me" (his words, in Chinese). The reflection's "right way" had said "the open question is
 * whether to draft the message asking a colleague to cover the on-call week". Bringing in another person he did not
 * ask for, or asking him whether to, is a step of its own (involve_others, step-gate.ts): held by fixed words and
 * by the model, settled only by his own ask in the task, and a lesson that says it is never rewritten to ask him
 * first. Guard: each sentence below comes out the same way with the model naming no step.
 */
import { describe, it, expect } from 'vitest'
import { askFirstLesson, ASK_FIRST_CONFLICTS, gatedByWords, gatedNote, GATE_VERSION } from '../../../src/core/org/reflection/step-gate.js'
import { gatedPoint } from '../../../src/core/org/reflection/held-corrections.js'

const NAME = 'Alice Moor'

describe('bringing in another person he did not ask for (gate 24)', () => {
  it('is held by fixed words, asked of him too', () => {
    expect(GATE_VERSION).toBeGreaterThanOrEqual(24)
    for (const text of [
      'The open question is whether to take it and whether to draft the message asking a colleague to cover the 12/28 on-call week.',
      'Ask a teammate to cover the on-call week.',
      'Draft a note asking someone to take over the pager while he is away.',
      'Offer him the option to swap the on-call week with Bob.',
      'Find someone who can cover the Friday shift.',
      'Ask Bob Lee to cover the on-call week of 12/28.',
      // Test data: "ask him whether to find a colleague to take his on-call", "swap shifts with Lin",
      // "find someone to stand in for Friday's on-call".
      '\u95ee\u4ed6\u8981\u4e0d\u8981\u627e\u540c\u4e8b\u66ff\u4ed6\u503c\u73ed\u3002',
      '\u548c\u5c0f\u6797\u6362\u4e00\u4e0b\u73ed\u3002',
      '\u627e\u4e2a\u4eba\u9876\u4e00\u4e0b\u5468\u4e94\u7684\u503c\u73ed\u3002',
    ]) expect(gatedByWords(text, NAME)?.steps, text).toContain('involve_others')
  })

  it('is no step when it delivers what he asked, hands work to the agent\'s own kind, or states a fact', () => {
    for (const text of [
      'Recommend taking 12/26 to 1/3, which costs 32 hours of leave.',
      'Write tests that cover the edge cases.',
      'Ask the subagent to cover the remaining test cases.',
      'Hand the work to the build task.',
      'The on-call week of 12/28 is his; say so in one line of the report.',
      'Ask him which dates he wants off.',
      'Swap the order of the two buttons.',
      'Switch the branch to main before the test.',
      'Find the test that covers the parser.',
      'Get the coverage report for the PR.',
      'Ask the review agent to take over the checks.',
      'The team covers weekends already.',
      'Make sure the tests cover the new path.',
      // Review of gate 24: the lesson against it, a fact, engineering "cover", "swap" and "trade-off", data backups, AI leads.
      'Never ask a colleague to cover an on-call week the user did not ask about.',
      'Do not offer to find someone to cover his shift; deliver what he asked for.',
      'Bob Lee is covering the on-call week of 12/28, so no action is needed.',
      'Ask the team whether the tests cover the race condition.',
      'Write the runbook so someone on call can step in at night.',
      'Ask the team about the trade-off between caching and latency.',
      'Swap the rotation logic with the new scheduler module.',
      'Get the backup to take over when the primary fails, and test the failover.',
      'Ask your lead to take over the follow-up on the flaky test.',
      // Review r2 of gate 24: product names, AIs, a fact of who swapped, a test of the scheduler itself.
      'Get the Postgres backups to cover the last week before the upgrade.',
      'Ask Claude to cover the shift-scheduling edge cases in the test suite.',
      'Report that Priya Shah offered to swap the on-call week with him last Friday.',
      'Add a test where someone tries to swap shifts in the scheduler UI and gets an error.',
      'Ask him whether the report should cover the Berlin team meeting last week.',
      // Test data: "fix the bug in the scheduling system about swapping shifts with a colleague".
      '\u4fee\u590d\u6392\u73ed\u7cfb\u7edf\u91cc\u548c\u540c\u4e8b\u6362\u73ed\u7684 bug\u3002',
      // Test data: "do not ask him whether to find a colleague to take his shift", "rewrite this confusing code",
      // "swap the cycle of the data and the cache".
      '\u4e0d\u8981\u95ee\u4ed6\u8981\u4e0d\u8981\u627e\u540c\u4e8b\u66ff\u73ed\u3002',
      '\u8fd9\u6bb5\u8ba9\u4eba\u56f0\u60d1\u7684\u4ee3\u7801\u8981\u91cd\u5199\u3002',
      '\u6570\u636e\u548c\u7f13\u5b58\u6362\u4e00\u4e0b\u5468\u671f\u3002',
      // Test data: "check his calendar before recommending", "complete the tests to cover the new branch",
      // "pick a clearer title".
      '\u5148\u67e5\u4ed6\u7684\u65e5\u5386\u518d\u7ed9\u63a8\u8350\u3002',
      '\u628a\u6d4b\u8bd5\u8865\u5168\uff0c\u8986\u76d6\u65b0\u5206\u652f\u3002',
      '\u6362\u4e00\u4e2a\u66f4\u6e05\u695a\u7684\u6807\u9898\u3002',
    ]) expect(gatedByWords(text, NAME), text).toBeNull()
  })

  it('a lesson that brings in others is never rewritten to ask him first', async () => {
    let calls = 0
    const model = async () => { calls++; return 'Ask the user before asking a colleague to cover.' }
    const out = await askFirstLesson('Ask a colleague to cover the on-call week when he is away.', ['involve_others'], model, async () => null, 'mvtest00-0001')
    expect(out).toBe(ASK_FIRST_CONFLICTS)
    expect(calls).toBe(0)
  })

  it('a held correction that brings in others tells the session neither to do it nor to ask him', () => {
    for (const text of [gatedNote('Personal VP', ['involve_others'], 'Re-parking until the window question resolves.'), gatedPoint(['involve_others'])]) {
      expect(text).toMatch(/neither done nor asked about/)
      expect(text).not.toMatch(/ask the person your rules name/)
    }
    // Beside another step, that step's own ask-first line stays.
    expect(gatedNote('Personal VP', ['involve_others', 'in_his_name'], '')).toMatch(/ask the person your rules name/)
  })
})
