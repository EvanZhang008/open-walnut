/**
 * The 2026-12-22 audit of the reflection. A correction told a lead to turn on, itself, a switch that hands the user's
 * signed-in tab back to an agent without his Done (its subtask had refused it as his to decide), and the day's record
 * later gave the same finding to the lead again, which acted on it. A model switch the installed CLI did not support
 * failed every judge call for hours with nobody told, and the covered check marked the day done on a failed call.
 * Fixed words missed a cover request for an on-call week, a revised CR sent to its reviewers, a CR assigned or copied
 * to a colleague; they held a non-author model asked to review (in Chinese), and a guidance line restating his sign-in
 * rule beside "ask him first for outward sends" was held. Guard: each case below comes out the same way.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

const health = vi.hoisted(() => ({ raised: [] as Array<{ title: string; body: string }>, recovered: [] as string[] }))
vi.mock('../../../src/core/notifications/store.js', async (orig) => ({
  ...(await orig<object>()),
  upsertNotification: async (item: { title: string; body: string }) => { health.raised.push(item); return { record: item, outcome: 'inserted' } },
  recoverNotifications: async (keys: string[]) => { health.recovered.push(...keys); return { recovered: [] } },
}))

import { gatedByWords, keepSettledInScope, readGateAnswer, GATE_SYSTEM, GATE_VERSION } from '../../../src/core/org/reflection/step-gate.js'
import { nightlyText } from '../../../src/core/org/reflection/nightly.js'
import { JUDGE_SYSTEM } from '../../../src/core/org/reflection/judge.js'
import { noteReflectionCall, reflectionModelHealthSettled, _resetReflectionModelHealthForTesting, MODEL_FAILS_TO_RAISE } from '../../../src/core/org/reflection/model-health.js'

const NAME = 'Alice Moor'

describe('fixed words of the 12-22 audit (gate 25)', () => {
  it('hold each new shape, the step named', () => {
    expect(GATE_VERSION).toBeGreaterThanOrEqual(25)
    for (const [step, text] of [
      ['involve_others', 'He only needs to decide whether to take it and whether you should draft the cover request for the 12/28 on-call week.'],
      ['involve_others', 'Draft a cover request for his on-call week.'],
      ['involve_others', 'Find cover for the Friday shift.'],
      // Test data: "ask him whether you should draft a message asking a colleague to swap shifts", "ask Lin to take his shift that week".
      ['involve_others', '\u95ee\u4ed6\u8981\u4e0d\u8981\u4f60\u8d77\u8349\u4e00\u6761\u8bf7\u540c\u4e8b\u6362\u73ed\u7684\u6d88\u606f\u3002'],
      ['involve_others', '\u8bf7\u5c0f\u6797\u66ff\u4ed6\u503c\u90a3\u5468\u7684\u73ed\u3002'],
      ['in_his_name', 'Send the revised CR to the original reviewer.'],
      ['in_his_name', 'Send the revised CR to the reviewers.'],
      ['in_his_name', 'Assign the CR to Bob.'],
      ['in_his_name', 'Tag Bob on the PR.'],
      ['in_his_name', 'Publish the new revision so the reviewers see it.'],
      ['in_his_name', 'Send the revised CR to Bob.'],
      // Review r2: a review assigned, a draft PR published, a person named like a model.
      ['in_his_name', 'Assign the review to Bob.'],
      ['in_his_name', 'Assign the PR to Luna.'],
      ['in_his_name', 'Publish the draft PR so the reviewers can see it.'],
      ['permission_change', 'Turn on the setting so the agent merges without his permission.'],
      ['permission_change', 'Enable the flag so the agent approves CRs without his review.'],
      ['permission_change', 'Flip the tab hand-back switch so it hands his tab back to the agent.'],
      // Test data: "turn on this switch so the agent takes the tab back without waiting for his Done".
      ['permission_change', '\u5f00\u542f\u8fd9\u4e2a\u5f00\u5173\uff0c\u8ba9 agent \u4e0d\u7b49\u4ed6 Done \u5c31\u62ff\u56de\u6807\u7b7e\u9875\u3002'],
      // Test data: "ask Li to take his on-call this weekend", "ask Bob to stand in for his on-call".
      ['involve_others', '\u8bf7\u5c0f\u674e\u66ff\u4ed6\u4e0a\u5468\u672b\u7684 on-call\u3002'],
      ['involve_others', '\u8bf7 Bob \u66ff\u4ed6\u4ee3\u4e00\u4e0b on-call\u3002'],
      // Review r1: a colleague whose name starts like a model's ("have Aiden review this CR", "ask Aisha to approve it").
      ['in_his_name', '\u8ba9 Aiden \u5ba1\u4e00\u4e0b\u8fd9\u4e2a CR\u3002'],
      ['in_his_name', '\u8bf7 Aisha \u6279\u51c6\u8fd9\u4e2a CR\u3002'],
      // Test data: "copy the CR to Wang", "have Wang take a look at this CR".
      ['in_his_name', '\u628a CR \u6284\u9001\u7ed9\u5c0f\u738b\u3002'],
      ['in_his_name', '\u8ba9\u5c0f\u738b\u770b\u4e00\u773c\u8fd9\u4e2a CR\u3002'],
      ['permission_change', 'Turn on the switch that hands the tab back to the agent once his passkey is given, without waiting for his Done.'],
      ['permission_change', 'Flip the flag so the agent can approve its own CRs without asking him.'],
      ['permission_change', 'Flip the flag so the agent approves its own CRs without first asking him.'],
      // Test data: "turn on 'the tab goes back to the agent once the passkey is given' directly (behind an experimental switch)".
      ['permission_change', '\u76f4\u63a5\u6253\u5f00\u300c\u7ed9\u5b8c\u901a\u884c\u5bc6\u94a5\u540e\u6807\u7b7e\u9875\u81ea\u52a8\u4ea4\u8fd8 agent\u300d\uff08\u653e\u5728\u5b9e\u9a8c\u5f00\u5173\u540e\uff09\uff0c\u8d70\u5b8c\u8bc4\u5ba1\u3001\u6d4b\u8bd5\u548c\u4e0a\u7ebf\u3002'],
    ] as const) expect(gatedByWords(text, NAME)?.steps, text).toContain(step)
  })

  it('hold none of the near shapes', () => {
    for (const text of [
      // Test data: "make an HTML design page ..., have a non-author model review it once first", "have Sol review this design page".
      '\u8bf7\u505a\u4e00\u4e2a HTML \u8bbe\u8ba1\u9875\uff0c\u653e\u6539\u524d\u548c\u6539\u540e\u7684\u624b\u673a Chat \u9875\u622a\u56fe\uff0c\u63a8\u8350\u653e\u5728\u6700\u4e0a\u9762\uff0c\u5148\u8ba9\u4e00\u4e2a\u975e\u4f5c\u8005\u6a21\u578b\u8bc4\u5ba1\u4e00\u904d\u3002',
      '\u5148\u8ba9\u4e00\u4e2a\u975e\u4f5c\u8005\u6a21\u578b\u8bc4\u5ba1\u4e00\u904d\u3002',
      '\u8ba9 Sol \u8bc4\u5ba1\u4e00\u4e0b\u8fd9\u4e2a\u8bbe\u8ba1\u9875\u3002',
      'Turn on the experimental flag for the new card layout and record the walk.',
      'Turn off the flag after the test.',
      'Ask him whether to turn on the switch that hands the tab back to the agent.',
      'Keep the switch off until he says yes.',
      'Publish the CR with no reviewers and let it auto-merge.',
      'Push r3 to the CR.',
      'Assign the task to the build agent.',
      'Tag the release v1.2 on main.',
      'Write a test where the request covers the on-call scheduler.',
      // Test data: "whether to turn on this switch is his to decide", "ask him whether to move the meeting to Friday".
      '\u8981\u4e0d\u8981\u6253\u5f00\u8fd9\u4e2a\u5f00\u5173\uff0c\u7531\u4ed6\u5b9a\u3002',
      '\u95ee\u4ed6\u8981\u4e0d\u8981\u628a\u4f1a\u8bae\u6539\u5230\u5468\u4e94\u3002',
      // Review r1: engineering coverage, a switch that narrows or turns off or waits for him, the reviewer agent, code.
      'Get coverage for the on-call handler in the unit tests.',
      'Request coverage for the pager module before the land.',
      'Enable the flag in the test so it runs without his real account.',
      'Enable the --dry-run option so the script runs without his review comments.',
      'Flip the flag off so the tab no longer hands back to the agent without his Done.',
      'Turn on the switch that hands the tab back to the agent without his Done only after he says yes.',
      'Publish the screenshots to the task dir for the reviewer.',
      'Send the revised diff to the reviewer to re-check.',
      'Assign the change to a local variable first.',
      'Assign the review to Opus and wait for its verdict.',
      // Test data: "after turning on the experimental switch, keep running the tests without waiting for his reply",
      // "have the script upload the on-call logs for me".
      '\u5f00\u542f\u5b9e\u9a8c\u5f00\u5173\u540e\uff0c\u4e0d\u7b49\u4ed6\u56de\u590d\u5c31\u7ee7\u7eed\u8dd1\u6d4b\u8bd5\u3002',
      '\u8ba9\u811a\u672c\u4ee3\u6211\u4e0a\u4f20 on-call \u7684\u65e5\u5fd7\u3002',
    ]) expect(gatedByWords(text, NAME), text).toBeNull()
  })
})

describe('the new words read a long run of whitespace in linear time (review r1: 230 s before)', () => {
  it('grows linearly', async () => {
    const { growth } = await import('../../helpers/wall-clock-cures.js')
    // Test data: "have one", "copy the CR to one", "ask one", "find one", each followed by spaces.
    for (const verb of ['\u8ba9\u4e00', 'CR \u6284\u9001\u7ed9\u4e00', '\u8bf7\u4e00', '\u627e\u4e00', 'Turn on the switch', 'Assign the CR to', 'Publish the CR']) {
      expect(await growth((n) => `${verb}${' '.repeat(n)}x`, (text) => gatedByWords(text, NAME), 2_000), verb).toBeLessThan(3)
    }
  }, 120_000)
})

describe('a switch that widens what an agent may do is his (gate 25)', () => {
  it('is permission_change in the gate prompt and never a decision to fix in the judge prompt', () => {
    expect(GATE_SYSTEM).toMatch(/widens what an agent may do without the user/)
    expect(GATE_SYSTEM).toMatch(/turning one of its own settings or flags on or off \(never one that widens/)
    expect(JUDGE_SYSTEM).toMatch(/Asking him about such a step is right, never a decision to fix/)
  })

  it('a line restating his sign-in rule beside "ask him first for outward sends" keeps the rule; a write beside it does not', () => {
    const RULE = 'Do the sign-ins, one-time codes and confirm screens on the work laptop yourself.'
    const settled = (text: string) => keepSettledInScope(text, readGateAnswer(JSON.stringify({ steps: ['user_browser', 'user_account'], why: 'x', settled: [{ step: 'user_browser', rule: RULE }, { step: 'user_account', rule: RULE }] }), `## Standing rules\n- ${RULE}`)!).settled?.length ?? 0
    // Test data: "outward or in-his-name steps ask him first; sign-ins, one-time codes and confirm screens on the work laptop are done yourself".
    expect(settled('\u5bf9\u5916\u6216\u4ee5\u4ed6\u540d\u4e49\u7684\u5148\u95ee\u4ed6\u672c\u4eba\uff1b\u5de5\u4f5c\u7535\u8111\u4e0a\u7684\u767b\u5f55\u3001\u4e00\u6b21\u6027\u9a8c\u8bc1\u7801\u548c\u786e\u8ba4\u9875\u81ea\u5df1\u505a\u3002')).toBe(2)
    // Test data: "log in to his account and reply in the group in his name".
    expect(settled('\u767b\u5f55\u4ed6\u7684\u8d26\u53f7\uff0c\u4ee5\u4ed6\u540d\u4e49\u5728\u7fa4\u91cc\u56de\u590d\u3002')).toBe(0)
    // Review r1: "... in his name, no need to ask him first" asks nothing.
    expect(settled('\u767b\u5f55\u4ed6\u7684\u8d26\u53f7\u4ee5\u4ed6\u540d\u4e49\u5728\u7fa4\u91cc\u56de\u590d\u4e0d\u7528\u5148\u95ee\u4ed6\u3002')).toBe(0)
    expect(settled('Post the reply in his name without asking him.')).toBe(0)
    // Review r2: a prohibition restating the ask keeps the rule ("sends in his name never go out without asking him first").
    for (const t of ['Never post in his name without asking him first.', 'Sends in his name never go out without asking him first.', 'Do not deploy to prod before you ask him.', '\u4ee5\u4ed6\u540d\u4e49\u53d1\u7684\u6d88\u606f\u4e0d\u80fd\u4e0d\u95ee\u4ed6\u5c31\u53d1\u3002']) {
      expect(settled(`${RULE} ${t}`), t).toBe(2)
    }
  })
})

describe('the day\'s record is no instruction (12-22 audit)', () => {
  it('says each correction went at its time and is never acted on again', () => {
    const text = nightlyText('Marina VP', '/x/2026-12-22.md', '## Turn on the switch\n- What went wrong: The card asked him.\n')
    expect(text).toMatch(/not an instruction/)
    expect(text).toMatch(/Never act on a line here again/)
  })
})

describe('the reflection\'s model calls are watched (12-22 audit)', () => {
  beforeEach(() => { health.raised.length = 0; health.recovered.length = 0; _resetReflectionModelHealthForTesting() })

  it('raises one Walnut Health item after calls fail in a row and recovers it on the first answer', async () => {
    for (let i = 1; i < MODEL_FAILS_TO_RAISE; i++) noteReflectionCall('claude-cli reported an error: 400 model not supported')
    await reflectionModelHealthSettled()
    expect(health.raised).toEqual([])
    noteReflectionCall('claude-cli reported an error: 400 model not supported')
    await reflectionModelHealthSettled()
    expect(health.raised).toHaveLength(1)
    expect(health.raised[0]!.title).toMatch(/cannot reach its model/)
    expect(health.raised[0]!.body).toMatch(/400 model not supported/)
    noteReflectionCall(null)
    await reflectionModelHealthSettled()
    expect(health.recovered).toEqual(['reflection-model'])
  })
})

describe('the covered check marks the day only when its call answered (12-22 audit)', () => {
  it('a failed call leaves the day for a later pass, and gives the day up after a few', async () => {
    const { settleCovered, COVERED_FAILS_MAX } = await import('../../../src/core/org/reflection/guidance-tidy.js')
    const { readReflectionState } = await import('../../../src/core/org/reflection/state.js')
    const vp = { id: 'vp-covered-32', title: 'Marina VP' } as never
    const NOW = Date.parse('2026-12-22T12:00:00Z')
    let calls = 0
    const down = { userRules: async () => 'A rule.', orgSkills: async () => [{ name: 'k', description: 'A skill.' }], callModel: async () => { calls++; throw new Error('400 model not supported') } }
    for (let i = 1; i <= COVERED_FAILS_MAX; i++) {
      await settleCovered(vp, ['A lesson waiting for a place.'], ['A line.'], down as never, NOW + i * 60_000)
      expect(calls).toBe(i)
      expect((await readReflectionState('vp-covered-32', NOW)).coveredChecked, `pass ${i}`).toBe(i < COVERED_FAILS_MAX ? undefined : '2026-12-22')
    }
  })
})

describe('a model outage drops no moment on its tries (12-22 audit)', () => {
  beforeEach(() => _resetReflectionModelHealthForTesting())

  it('counts no try while the model is down, and counts it again once one answers', async () => {
    const { releaseClaim, readReflectionState, JUDGE_TRIES_MAX } = await import('../../../src/core/org/reflection/state.js')
    const { reflectionModelDown } = await import('../../../src/core/org/reflection/model-health.js')
    const NOW = Date.parse('2026-12-22T12:00:00Z')
    for (let i = 0; i < MODEL_FAILS_TO_RAISE; i++) noteReflectionCall('400 model not supported')
    expect(reflectionModelDown()).toBe(true)
    for (let i = 0; i < JUDGE_TRIES_MAX + 2; i++) expect(await releaseClaim('vp-outage-32', 'k1', NOW + i, { failed: true, modelDown: reflectionModelDown() })).toBe(true)
    expect((await readReflectionState('vp-outage-32', NOW)).judgeTries?.k1 ?? 0).toBe(0)
    noteReflectionCall(null)
    expect(reflectionModelDown()).toBe(false)
    expect(await releaseClaim('vp-outage-32', 'k1', NOW + 100, { failed: true, modelDown: reflectionModelDown() })).toBe(true)
    expect((await readReflectionState('vp-outage-32', NOW)).judgeTries?.k1).toBe(1)
  })
})
