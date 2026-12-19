/**
 * The reads of one card still out (web/src/components/org/reads-in-flight.ts): the one pending patch
 * the list draws for them holds every reply they read, whichever answers first, and only the ones
 * still out once one ends. Two box reads in one press drew the first box unread again when the second
 * answered first (2026-12-19 review). Made-up ids.
 */
import { describe, expect, it } from 'vitest'
import { readEnded, readGoesOut, readsShown, type ReadsInFlight } from '../../web/src/components/org/reads-in-flight'
import { ackAnswersPatch } from '../../web/src/components/org/thread-card-ack'

const A = ackAnswersPatch([{ id: 'tm-a', at: '2026-01-01T00:00:00.000Z' }])
const B = ackAnswersPatch([{ id: 'tm-b', at: '2026-01-01T00:01:00.000Z' }])
const ids = (p: unknown) => (p as { ack_answers?: Array<{ id: string }> } | null)?.ack_answers?.map((x) => x.id) ?? null

describe('reads of one card still out', () => {
  it('one read alone is drawn as itself, and nothing is left when it ends', () => {
    const r: ReadsInFlight = new Map()
    expect(readGoesOut(r, 'th-1', A)).toBe(A)
    expect(readEnded(r, 'th-1', A)).toEqual({ was: A, rest: null })
    expect(readsShown(r, 'th-1')).toBeUndefined()
  })
  it.each([['the first answers first', A, B, ['tm-b']], ['the second answers first', B, A, ['tm-a']]] as const)('two out: %s, the other stays drawn', (_n, first, then, left) => {
    const r: ReadsInFlight = new Map()
    readGoesOut(r, 'th-1', A)
    expect(ids(readGoesOut(r, 'th-1', B))).toEqual(['tm-a', 'tm-b'])
    const one = readEnded(r, 'th-1', first)!
    expect(ids(one.was)).toEqual(['tm-a', 'tm-b'])
    expect(ids(one.rest)).toEqual(left)
    expect(readEnded(r, 'th-1', then)!.rest).toBeNull()
    expect(r.size).toBe(0)
  })
  it('a write that does more than read is no read: never merged', () => {
    const r: ReadsInFlight = new Map()
    expect(readGoesOut(r, 'th-1', { close: 'acked' })).toBeNull()
    expect(readGoesOut(r, 'th-1', { ...A, close: 'acked' })).toBeNull()
    expect(readEnded(r, 'th-1', A)).toBeNull()
  })
  it('another card keeps its own', () => {
    const r: ReadsInFlight = new Map()
    readGoesOut(r, 'th-1', A)
    expect(readGoesOut(r, 'th-2', B)).toBe(B)
    expect(ids(readsShown(r, 'th-1'))).toEqual(['tm-a'])
  })
})
