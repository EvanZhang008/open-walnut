/**
 * A facts call of whole rows (the emitter's start, read back after a rows send) is cut into batches
 * of at most FACTS_APPLY_ROW_BYTES of their JSON as well as by the estimate of what a row costs
 * (leader-apply.ts applyRecs): a row's write costs by its size, and a batch of a few large rows was
 * 18 to 24 ms of the leader's loop under an estimate by count (2026-12-16, restart/r3/final2.log). A
 * row larger than the cap is a batch of its own. The real-size measure is rows-parts-loop.test.ts.
 */
import { describe, expect, it } from 'vitest'
import { FACTS_APPLY_ROW_BYTES, createLeaderApply } from '../../../src/core/session-channel/leader-apply.js'
import type { AppliedFact } from '../../../src/core/session-channel/channel.js'

const HOST = 'devbox'

/** A whole row (a `resync` row record) of session `n` whose JSON is about `kb` KB. */
function wholeRow(seq: number, kb: number): AppliedFact {
  const sid = `${String(seq).padStart(8, '0')}-1111-4111-8111-111111111111`
  const patch = { claudeSessionId: sid, taskId: 't', host: HOST, judge: 'host', appliedAppendSystemPrompt: 'tide chart '.repeat(Math.round((kb * 1024) / 11)) }
  return { v: 2, seq, opId: `sf-L-${seq}`, rev: 1, at: 1_000 + seq, kind: 'session-fact', sid, sseq: 1, name: 'row', data: { resync: true, patch }, late: false, happenedAt: 1_000 + seq } as AppliedFact
}

function harness() {
  const batches: Array<{ rows: Array<{ sid: string; patch: Record<string, unknown> }> }> = []
  const deps = {
    applyBatch: async (b: { rows: Array<{ sid: string; patch: Record<string, unknown> }> }) => { batches.push(b); return { written: b.rows.map((r) => r.sid), after: 0 } },
    noteHostJudged: () => {}, noteLive: () => {}, noteRename: () => {}, log: () => {}, ownerOf: () => HOST, emit: () => {},
  }
  const apply = createLeaderApply(deps as never, { askResync: () => {}, refuseRevoked: () => {}, isRevoked: () => false, taskOf: () => 'task-1' })
  return { apply, batches }
}

const kbOf = (b: { rows: Array<{ patch: Record<string, unknown> }> }) => b.rows.reduce((n, r) => n + Buffer.byteLength(JSON.stringify(r.patch)), 0) / 1024

describe('a facts batch holds at most FACTS_APPLY_ROW_BYTES of whole rows', () => {
  it('is 256 KB', () => {
    expect(FACTS_APPLY_ROW_BYTES).toBe(256 * 1024)
  })

  it('rows of 150 KB go one a batch, rows of 10 KB more than one; a row of 300 KB is a batch alone; every row once, in order', async () => {
    const h = harness()
    const recs = [wholeRow(1, 150), wholeRow(2, 150), wholeRow(3, 150), wholeRow(4, 10), wholeRow(5, 10), wholeRow(6, 300), wholeRow(7, 10)]
    await h.apply.applyRecs(HOST, recs, { logId: 'L', seq: 7 })
    expect(h.batches.flatMap((b) => b.rows.map((r) => r.sid))).toEqual(recs.map((r) => r.sid))
    for (const b of h.batches) {
      if (b.rows.length > 1) expect(kbOf(b), `a batch of ${b.rows.length} rows`).toBeLessThanOrEqual(256)
    }
    // 150 KB each alone (two are 300 KB), the third with the two of 10 KB (170 KB), 300 KB alone, then the last.
    expect(h.batches.map((b) => b.rows.length)).toEqual([1, 1, 3, 1, 1])
  })
})
