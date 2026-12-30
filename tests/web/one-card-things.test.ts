/**
 * The order of the Card view (web/src/components/org/one-card-things.ts with card-queue.ts), one for the web and the phone: a
 * thread that waits on a decision first, with all it has beside it; then what he only reads; each in the List's order. Invented.
 */
import { describe, expect, it, vi } from 'vitest'

vi.mock('@/utils/log', () => ({ log: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} } }))
const { thingsOf } = await import('../../web/src/components/org/one-card-things')
const { openQueue } = await import('../../web/src/components/org/card-queue')
type C = Parameters<typeof thingsOf>[0][number]

const NOW = Date.parse('2026-12-30T09:00:00.000Z')
const thread = (id: string, more: object = {}) => ({ id, title: `Thread ${id}`, state: 'answered', messages: [], ...more }) as unknown as C['t']
const item = (t: C['t'], n: number, { decides = false, read = false } = {}): C => {
  const b = { key: `${t.id}-${n}`, kind: decides ? 'decision' : 'request', asked: `2026-12-30T0${n}:00:00.000Z` }
  return { id: `${t.id}/${n}`, t, b, boxes: [b], at: `2026-12-30T0${n}:30:00.000Z`, read, title: `Request ${n}` } as unknown as C
}
const line = (all: C[], threads: C['t'][], way: 'request' | 'thread', greyed: string[] = []) => openQueue(thingsOf(all, threads, way, (c) => greyed.includes(c.id), NOW).filter((x) => x.needs)).ids

describe('what the Card view shows, and in what order', () => {
  const beds = thread('beds'), bench = thread('bench'), van = thread('van'), later = thread('later', { snoozed: { until: '2026-12-31T09:00:00.000Z', at: '2026-12-30T08:59:00.000Z' }, updatedAt: '2026-12-30T01:00:00.000Z' })
  const all = [item(beds, 4), item(beds, 2), item(bench, 5, { decides: true }), item(bench, 3), item(van, 1), item(van, 6, { read: true }), item(later, 1)]
  const threads = [beds, van, bench, later]
  it('one Request at a time: a decision comes first with all its thread has, the older question before it', () => {
    expect(line(all, threads, 'request')).toEqual(['bench/3', 'bench/5', 'beds/2', 'beds/4', 'van/1'])
  })
  it('one thread at a time: each thread once, those that wait on a decision first', () => {
    expect(line(all, threads, 'thread')).toEqual(['/bench', '/beds', '/van'])
  })
  it('what his press took, what he has read and what is snoozed is not shown; a decided thread stands with the rest', () => {
    expect(line(all, threads, 'request', ['bench/5', 'beds/2'])).toEqual(['beds/4', 'van/1', 'bench/3'])
    expect(line(all, threads, 'thread', ['van/1'])).toEqual(['/bench', '/beds'])
  })
})
