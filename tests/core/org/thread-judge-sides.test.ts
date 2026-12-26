/**
 * A card that comes back in several pairs of one prompt keeps its side (thread-audit-rules.ts
 * shownPairs). 2026-12-02: the open-time card check paired one new card with every open card; it sat
 * in B beside the node's own cards and in A beside a task's below, and at the first pair where it
 * changed sides the small model read it against its own copy and answered SAME, so two unrelated
 * new cards were read as one far-away card of a task below. Invented garden data.
 */
import { describe, expect, it } from 'vitest'
import { judgeInput, pairRows, shownPairs, type RepeatCandidate, type RepeatSide } from '../../../src/core/org/thread-audit-rules.js'
import { mergeInput, type MergePair } from '../../../src/core/org/organize/merge.action.js'
import type { OrgThread } from '../../../src/core/org/threads-model.js'

const NOW = Date.parse('2026-11-30T12:00:00Z')
const H = 3_600_000
const at = (msAgo: number) => new Date(NOW - msAgo).toISOString()
const card = (id: string, title: string, extra: Partial<OrgThread> = {}): OrgThread => ({
  id, title, state: 'answered', createdAt: at(10 * H), updatedAt: at(H), reply: `${title}: done.`, replyAt: at(H), messages: [], ...extra,
} as OrgThread)
const NODE = 'node-garden'
const side = (t: OrgThread, taskId = NODE): RepeatSide => ({ thread: t, taskId })
const pair = (a: OrgThread, b: OrgThread): RepeatCandidate => ({ key: `repeat:${a.id}+${b.id}`, a: side(a), b: side(b), why: 'words', score: 0 })
/** The rows of a prompt: [A text, B text] per numbered pair. */
const rows = (input: string): Array<[string, string]> => [...input.matchAll(/^\d+\. A: (.*)\n {3}B: (.*)$/gm)].map((m) => [m[1]!, m[2]!])

describe('every pair prompt keeps a card that comes back on its side', () => {
  const [p, q, r, s] = [card('th-c00000000001', 'Hose reel'), card('th-c00000000002', 'Shed door'), card('th-c00000000003', 'Bird feeder'), card('th-c00000000004', 'Gate latch')]

  it('shownPairs turns a pair whose card had the other side', () => {
    const shown = shownPairs([pair(p, q), pair(r, p), pair(q, s)]).map(([a, b]) => [a.id, b.id])
    expect(shown).toEqual([[p.id, q.id], [p.id, r.id], [s.id, q.id]])
  })

  it('the judge\'s prompt and the Organize key\'s merge prompt both do', () => {
    const pairs = [pair(q, p), pair(p, r), pair(p, s)]
    for (const input of [judgeInput(pairs, '<<k>>'), mergeInput(pairs.map((c) => ({ c }) as unknown as MergePair), '<<k>>')]) {
      const shown = rows(input)
      expect(shown.map(([, b]) => b.includes('Hose reel'))).toEqual([true, true, true])
    }
    expect(pairRows(pairs, '<<k>>')).toContain('1. A: Title: Shed door')
  })
})
