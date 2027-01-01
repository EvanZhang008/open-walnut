/**
 * A card he snoozed and left in view stays grey while he reads it (stay-minute.ts), for hours if he likes. When the
 * time he snoozed it to is over the card needs him again: its grey ends, and its keys work. Invented garden data.
 */
import { describe, expect, it } from 'vitest'
import { NO_STAYS, placeOnly, staySnoozed } from '../../web/src/components/org/ack-stay'
import { settleStays } from '../../web/src/components/org/ack-stay-draw'

const AT = '2026-12-12T08:00:00.000Z', TILL = '2026-12-12T09:00:00.000Z', ID = 'th-kale'
const row = (over: Record<string, unknown> = {}) => ({ id: ID, title: 'The kale row', state: 'answered', createdAt: AT, updatedAt: AT,
  messages: [{ id: 'tm-kale1', at: AT, text: 'Net the kale?', via: 'chat', answer: { text: 'Netted on Monday.', at: '2026-12-12T08:30:00.000Z' } }], ...over }) as never
const t = row(), till = (until: string) => row({ snoozed: { until, at: '2026-12-12T08:31:00.000Z', by: 'human' }, updatedAt: '2026-12-12T08:31:00.000Z' })
const listed = new Set([ID]), none = new Set<string>(), his = () => true, notHis = () => false
const filed = (was = '') => settleStays(staySnoozed(NO_STAYS, t, 1_000, was), [till(TILL)], none, true, none, notHis)

describe('a snoozed card still in view when its time is over', () => {
  it('is grey until then', () => {
    expect(filed().stays.get(ID)).toMatchObject({ whole: true, filed: true })
  })
  it('is live in its place after it', () => {
    const over = settleStays(filed(), [till(TILL)], listed, true, none, his)
    expect(placeOnly(over.stays.get(ID)!)).toBe(true)
    expect(over.stays.get(ID)?.whole).toBe(false)
  })
  it('a read from before his Snooze was stored is no end of it', () => {
    expect(settleStays(filed(), [t], listed, true, none, his).stays.get(ID)?.whole, 'not snoozed yet').toBe(true)
    const old = '2026-12-12T08:20:00.000Z'
    expect(settleStays(filed(old), [till(old)], listed, true, none, his).stays.get(ID)?.whole, 'the time it had before').toBe(true)
  })
})
