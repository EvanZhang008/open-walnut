/**
 * A chat's history keeps the rows it holds when a read brings them again (useSessionHistory.ts
 * routes every setMessages through keepEqual, web/src/utils/keep-equal.ts).
 *
 * 2026-12-09: on Home to /org the check of the node's cached copy came back the same and every
 * message row drew again, 136 row draws for 26 rows shown. History rows name themselves by
 * `msgId` (not `key` or `id`), so they are matched by it: a page of older rows above, or a gap
 * filled, moves every index, and rows matched by index would share nothing.
 */
import { describe, expect, it } from 'vitest'
import { keepEqual } from '../../web/src/utils/keep-equal'

const row = (n: number, text = `reply ${n}`) => ({ msgId: `m-${n}`, role: n % 2 ? 'assistant' : 'user', timestamp: `2026-12-09T10:00:${String(n).padStart(2, '0')}Z`, content: [{ type: 'text', text }] })
const rows = (from: number, to: number) => Array.from({ length: to - from }, (_, i) => row(from + i))

describe('history rows kept across reads', () => {
  it('a read that changed nothing keeps the held array itself', () => {
    const held = rows(0, 30)
    expect(keepEqual(held, rows(0, 30))).toBe(held)
  })

  it('a page of older rows above keeps every held row object', () => {
    const held = rows(10, 30)
    const next = keepEqual(held, [...rows(0, 10), ...rows(10, 30)])
    expect(next).toHaveLength(30)
    for (let i = 0; i < 20; i++) expect(next[10 + i]).toBe(held[i])
  })

  it('a changed row is the new one and the rest stay', () => {
    const held = rows(0, 5)
    const fresh = rows(0, 5)
    fresh[3] = row(3, 'reply 3, grown while it streamed')
    const next = keepEqual(held, fresh)
    expect(next).not.toBe(held)
    expect(next[3]!.content[0]!.text).toBe('reply 3, grown while it streamed')
    for (const i of [0, 1, 2, 4]) expect(next[i]).toBe(held[i])
  })
})
