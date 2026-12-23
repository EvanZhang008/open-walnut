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

import { GATE_SYSTEM } from '../../../src/core/org/reflection/step-gate.js'
import { nightlyText } from '../../../src/core/org/reflection/nightly.js'
import { JUDGE_SYSTEM } from '../../../src/core/org/reflection/judge.js'
import { noteReflectionCall, reflectionModelHealthSettled, _resetReflectionModelHealthForTesting, MODEL_FAILS_TO_RAISE } from '../../../src/core/org/reflection/model-health.js'

describe('a switch that widens what an agent may do is his (gate 25)', () => {
  it('is permission_change in the gate prompt and never a decision to fix in the judge prompt', () => {
    expect(GATE_SYSTEM).toMatch(/widens what an agent may do without the user/)
    expect(GATE_SYSTEM).toMatch(/turning one of its own settings or flags on or off \(never one that widens/)
    expect(JUDGE_SYSTEM).toMatch(/Asking him about such a step is right, never a decision to fix/)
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
