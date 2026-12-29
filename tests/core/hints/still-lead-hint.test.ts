/**
 * The `still-lead` hint (hint-registry.ts): a lead reads one sentence every 5 messages that it still
 * leads, never a worker or Main, and never beside its hand-on note or its rules after a compaction
 * (since 2026-12-23: the lead must go on acting as one, and the reminder must not fill its context).
 */
import { describe, expect, it } from 'vitest'
import { STILL_LEAD_TEXT, effectiveHints, findHint } from '../../../src/core/hints/hint-registry.js'
import { advanceHintState, planHints } from '../../../src/core/hints/hint-send.js'
import type { SessionHintState } from '../../../src/core/types.js'

type Rec = { claudeSessionId: string; hintState?: SessionHintState; lastCompactUuid?: string }
const KINDS = ['still-lead', 'hand-on', 'role-rules']
function run(role: 'lead' | 'main' | 'worker', n: number, opts: { pureLeader?: boolean; rulesAt?: number } = {}): string[][] {
  const rec: Rec = { claudeSessionId: `s-${role}` }
  const out: string[][] = []
  for (let i = 1; i <= n; i++) {
    if (opts.rulesAt === i) rec.lastCompactUuid = 'c1'
    const plan = planHints({
      hints: effectiveHints(null).filter((h) => KINDS.includes(h.kind)), target: { sessionId: rec.claudeSessionId, role, ...(opts.pureLeader ? { pureLeader: true } : {}) },
      record: rec, config: null, ...(rec.lastCompactUuid ? { roleRules: 'Your role after the compaction: you lead.' } : {}),
    })
    rec.hintState = advanceHintState(rec.hintState, rec, plan.told, { now: 1_800_000_000_000 + i })
    out.push(plan.carried.map((c) => c.kind))
  }
  return out
}

describe('the still-lead hint', () => {
  it('is one short sentence with its reason, every 5 messages', () => {
    const h = findHint(null, 'still-lead')!
    expect(h).toMatchObject({ enabled: true, everyTurns: 5, triggers: ['every_n_turns'] })
    // About 40 tokens at most.
    expect(STILL_LEAD_TEXT.length).toBeLessThanOrEqual(160)
    expect(STILL_LEAD_TEXT).toContain('because')
  })

  it('a lead reads it on every 5th message, and not on the first, which carries the hand-on note', () => {
    const sent = run('lead', 16)
    expect(sent[0]).toEqual(['hand-on'])
    expect(sent.map((k, i) => (k.includes('still-lead') ? i + 1 : 0)).filter(Boolean)).toEqual([6, 11, 16])
  })

  it('a message that carries the rules after a compaction counts as it: the next one is 5 messages later', () => {
    const sent = run('lead', 12, { rulesAt: 6 })
    expect(sent[5]).toEqual(['role-rules'])
    expect(sent.map((k, i) => (k.includes('still-lead') ? i + 1 : 0)).filter(Boolean)).toEqual([11])
  })

  it('never to Main or a worker; to a Pure leader whatever its role', () => {
    expect(run('main', 12).flat()).not.toContain('still-lead')
    expect(run('worker', 12).flat()).not.toContain('still-lead')
    expect(run('worker', 12, { pureLeader: true }).flat()).toContain('still-lead')
  })
})
