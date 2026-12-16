/**
 * The same words sent twice while one turn runs ("ok", then "ok" again): each shows once.
 *
 * 2026-12-17 (review of the dedup time floor): the turn watermark stays put for the whole turn,
 * so the first "ok"'s row sits past it. Once that bubble was absorbed it left the list (sticky
 * consumption, SessionChatHistory.tsx), its row was nobody's any more, and the second "ok" was
 * taken for it and hidden for good, up to 5 minutes later. The same in one render when the
 * first was proved by its echo claim id: that row stayed in the text multisets. Now a row stands
 * for one bubble only: retired when any pass takes it, and remembered (`claimed`, dedupRowKey)
 * across renders. The second "ok" waits for its own row, and is absorbed by it.
 */
import { describe, it, expect } from 'vitest'
import { dedupeOptimisticMessages, dedupRowKey } from '@/components/sessions/optimistic-dedup'

type Row = { role: 'user' | 'assistant'; text: string; timestamp?: string; walnutMessageId?: string; msgId?: string }
type Bubble = { text: string; status: string; queueId: string; timestamp?: string; userUuid?: string; parked?: boolean }

const T0 = Date.parse('2026-12-17T09:00:00.000Z')
const at = (ms: number) => new Date(T0 + ms).toISOString()
const user = (text: string, ms: number, extra: Partial<Row> = {}): Row => ({ role: 'user', text, timestamp: at(ms), ...extra })
const sent = (queueId: string, ms: number, text = 'ok'): Bubble => ({ text, status: 'delivered', queueId, timestamp: at(ms) })
const ids = (bs: Bubble[]) => bs.map((b) => b.queueId)

/** The component's loop: sticky consumption of bubbles and of the rows they took. */
function view() {
  const consumed = new Set<string>()
  const claimed = new Set<string>()
  return (bubbles: Bubble[], rows: Row[], watermark: number) => {
    const visible = bubbles.filter((b) => !consumed.has(b.queueId))
    const kept = dedupeOptimisticMessages(visible, rows, watermark, { claimed })
    for (const b of visible) if (!kept.includes(b)) consumed.add(b.queueId)
    return ids(kept)
  }
}

describe('the same words twice in one turn', () => {
  for (const gapMs of [5_000, 60_000, 4 * 60_000 + 59_000]) {
    it(`text path, the second ${gapMs / 1000} s later: both show, each once`, () => {
      const render = view()
      const a = sent('qm-a', 0)
      const rows: Row[] = [user('earlier turn', -60_000, { msgId: 'u0' }), { role: 'assistant', text: 'done', timestamp: at(-59_000) }]
      const watermark = rows.length // the turn started: everything after is this turn's
      const withA = [...rows, user('ok', 2_000, { msgId: 'u-a' })]
      expect(render([a], withA, watermark)).toEqual([]) // A is its row now
      const b = sent('qm-b', gapMs)
      expect(render([a, b], withA, watermark)).toEqual(['qm-b']) // A's row stands for A only
      const withB = [...withA, user('ok', gapMs + 2_000, { msgId: 'u-b' })]
      expect(render([a, b], withB, watermark)).toEqual([]) // B is absorbed by its own row
    })
  }

  // 5 s apart: A's row (at 2 s) is within the clock slack of B, so only the row being A's keeps B.
  it('id path, in one render: the row the echo claim names is out for the second "ok"', () => {
    const rows: Row[] = [user('ok', 2_000, { walnutMessageId: 'qm-a', msgId: 'u-a' })]
    expect(ids(dedupeOptimisticMessages([sent('qm-a', 0), sent('qm-b', 5_000)], rows, 0))).toEqual(['qm-b'])
    // The second one's own row, without a claim: absorbed (it is not shown twice).
    const both = [...rows, user('ok', 7_000, { msgId: 'u-b' })]
    expect(dedupeOptimisticMessages([sent('qm-a', 0), sent('qm-b', 5_000)], both, 0)).toEqual([])
  })

  it('uuid path, in one render and across renders: a row a uuid proved stays that bubble\'s', () => {
    const a = { ...sent('qm-a', 0), userUuid: 'u-a' }
    const rows: Row[] = [user('ok', 2_000, { msgId: 'u-a' })]
    expect(ids(dedupeOptimisticMessages([a, sent('qm-b', 5_000)], rows, 0))).toEqual(['qm-b'])
    const render = view()
    expect(render([a], rows, 0)).toEqual([])
    expect(render([a, sent('qm-b', 5_000)], rows, 0)).toEqual(['qm-b'])
  })

  it('a merged line stands for its batch only: the same two words sent again wait for their own line', () => {
    const render = view()
    const x = sent('qm-x', 0, 'x'), y = sent('qm-y', 200, 'y')
    const rows: Row[] = [user('x\ny', 1_000, { msgId: 'u-xy' })]
    expect(render([x, y], rows, 0)).toEqual([])
    const x2 = sent('qm-x2', 3_000, 'x'), y2 = sent('qm-y2', 3_200, 'y')
    expect(render([x, y, x2, y2], rows, 0)).toEqual(['qm-x2', 'qm-y2'])
  })

  it('a failed send keeps the row its echo claim names: a later send with its words is not hidden by it', () => {
    // Parked: the CLI journaled the line, then its process ended. A stays Failed with Retry.
    const a: Bubble = { ...sent('qm-A', 0), status: 'failed', parked: true }
    const b: Bubble = { ...sent('qm-B', 6_000), status: 'received' }
    const rows: Row[] = [user('ok', 400, { walnutMessageId: 'qm-A' })]
    expect(ids(dedupeOptimisticMessages([a, b], rows, 0))).toEqual(['qm-A', 'qm-B'])
  })

  it('a bubble hidden under its client id and then given its qm- id is hidden again by the same row', () => {
    // Its row came before its send RPC answered; the answer re-keys it before the sticky set drops it.
    const render = view()
    const rows: Row[] = [user('ok', 1_000, { msgId: 'u-x' })]
    expect(render([sent('temp-1', 0)], rows, 0)).toEqual([])
    expect(render([sent('qm-x', 0)], rows, 0)).toEqual([])
  })

  it('text matches go in enqueue order: a retried send does not take the row of the send before it', () => {
    // R was retried (re-enqueued at 54 s) and is listed first; L was sent at 50 s and its row came.
    const r = sent('qm-r', 54_000), l = sent('qm-l', 50_000)
    expect(ids(dedupeOptimisticMessages([r, l], [user('ok', 50_500)], 0))).toEqual(['qm-r'])
  })

  it('a bubble without a time goes last: a dated one takes its own row first', () => {
    const a = sent('qm-a', 100_000)
    const u: Bubble = { text: 'ok', status: 'delivered', queueId: 'qm-u' }
    expect(ids(dedupeOptimisticMessages([a, u], [user('ok', 100_500)], 0))).toEqual(['qm-u'])
  })

  it('a row is remembered by its id and words, else by its time and words; an undated row without an id is not', () => {
    expect(dedupRowKey({ role: 'user', text: 'ok', msgId: 'u1', timestamp: at(0) })).toBe('id:u1:ok')
    // The same id on another line (a rewritten transcript reusing it) is another key.
    expect(dedupRowKey({ role: 'user', text: 'question 6', msgId: 'u1' })).not.toBe(dedupRowKey({ role: 'user', text: 'ok', msgId: 'u1' }))
    expect(dedupRowKey({ role: 'user', text: 'ok', timestamp: at(0) })).toBe(`ts:${at(0)}:ok`)
    expect(dedupRowKey({ role: 'user', text: 'ok' })).toBeUndefined()
  })
})
