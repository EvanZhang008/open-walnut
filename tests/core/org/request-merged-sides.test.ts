/**
 * Two merged cards drawn as one Request stay one record (src/core/org/request-records.ts byCard): only where two sides or more had
 * a titled Request of their own is it one per titled side, and a side with no title goes with the titled one drawn before it. The
 * shapes of the merged cards on a real install, 2026-12-31: one titled side beside one or two untitled messages (most), one with a
 * tie, none titled at all, and two or three titled sides in one drawn Request. Made-up garden messages.
 */
import { describe, expect, it } from 'vitest'
import { byCard } from '../../../src/core/org/request-records.js'

type M = { id: string; at: string; mergedFrom?: string; req?: number; reqNode?: string; asks?: string; asksAbout?: string; re?: string }
const at = (min: number) => new Date(Date.parse('2026-11-10T09:00:00.000Z') + min * 60_000).toISOString()
const m = (n: number, side: string | undefined, req: number, more: Partial<M> = {}): M => ({ id: `tm-00000000000${n}`, at: at(n), ...(side ? { mergedFrom: side } : {}), req, reqNode: 'bed-a', ...more })
const A = undefined, B = 'th-bbbbbbbbbbbb', C = 'th-cccccccccccc'
const cut = (msgs: M[], drawn = msgs.map((x) => x.id)) => byCard({ ids: drawn, times: 1, n: 3, title: 'Gate' }, new Map(msgs.map((x) => [x.id, x])), msgs as never).map((r) => r.ids)

describe('a Request two merged cards are drawn in', () => {
  it('one titled side beside untitled messages of the other: one record', () => {
    expect(cut([m(1, A, 1, { asks: 'Gate' }), m(2, B, 4), m(3, A, 1)])).toEqual([['tm-000000000001', 'tm-000000000002', 'tm-000000000003']])
    expect(cut([m(1, A, 1, { asks: 'Gate' }), m(2, B, 4), m(3, B, 4), m(4, C, 9)])).toHaveLength(1)
  })

  it('no title on any side: one record', () => {
    expect(cut([m(1, A, 1), m(2, B, 4), m(3, A, 1)])).toHaveLength(1)
  })

  it('a title of a side on a message drawn elsewhere still makes that side titled', () => {
    const msgs = [m(0, B, 4, { asks: 'Fence' }), m(1, A, 1, { asks: 'Gate' }), m(2, B, 4)]
    expect(cut(msgs, ['tm-000000000001', 'tm-000000000002'])).toEqual([['tm-000000000001'], ['tm-000000000002']])
  })

  it('two titled sides: one per side, the first keeping the drawn number, an untitled side with the titled one before it', () => {
    const msgs = [m(1, A, 1, { asks: 'Gate' }), m(2, B, 4, { asks: 'Fence', asksAbout: 'Paint it green' }), m(3, C, 9), m(4, A, 1)]
    const parts = byCard({ ids: msgs.map((x) => x.id), times: 1, n: 3, title: 'Gate' }, new Map(msgs.map((x) => [x.id, x])), msgs as never)
    expect(parts.map((r) => r.ids)).toEqual([['tm-000000000001', 'tm-000000000004'], ['tm-000000000002', 'tm-000000000003']])
    expect(parts.map((r) => [r.n, r.title, r.about])).toEqual([[3, 'Gate', undefined], [0, 'Fence', 'Paint it green']])
  })

  it('three titled sides and untitled ones between them', () => {
    const msgs = [m(1, A, 1, { asks: 'Gate' }), m(2, 'th-dddddddddddd', 12), m(3, B, 4, { asks: 'Fence' }), m(4, C, 9, { asks: 'Shed' }), m(5, 'th-eeeeeeeeeeee', 15)]
    expect(cut(msgs)).toEqual([['tm-000000000001', 'tm-000000000002'], ['tm-000000000003'], ['tm-000000000004', 'tm-000000000005']])
  })
})
