/** What he had before him as he began a reply (web/src/components/org/words-begun.ts): his send reads that and no more. Invented garden data. */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const kept = new Map<string, unknown>()
vi.mock('@/utils/drafts', () => ({
  readDraftJson: (k: string) => kept.get(k),
  writeDraftJson: (k: string, v: unknown) => { kept.set(k, v) },
  clearDraft: (k: string) => { kept.delete(k) },
}))
const { asBegun, cardAsBegun, forgetBegun, moveBegun, noteBegun } = await import('../../web/src/components/org/words-begun')

const D = 'thread-reply:th-pond:tm-1'
const box = (at: string | null, key = 'k1') => ({ key, ack: at === null ? null : { id: 'description', at } })
beforeEach(() => kept.clear())

describe('a reply reads what he had before him at its first letter', () => {
  it('the box changed as he typed: the time is the one he saw', () => {
    noteBegun(D, 'W', box('2026-01-01T10:00'))
    noteBegun(D, 'Which', box('2026-01-01T10:05'))
    expect(asBegun(D, box('2026-01-01T10:05')).ack).toEqual({ id: 'description', at: '2026-01-01T10:00' })
  })
  it('nothing was unread as he began: words that came since stay unread', () => {
    noteBegun(D, 'W', box(null))
    expect(asBegun(D, box('2026-01-01T10:05')).ack).toBeNull()
  })
  it('his words go to another box than the one before him: nothing there is read', () => {
    noteBegun(D, 'W', box('2026-01-01T10:00'))
    expect(asBegun(D, box('2026-01-01T09:00', 'k2')).ack).toBeNull()
  })
  it('emptied and begun again: the box as it is now', () => {
    noteBegun(D, 'W', box('2026-01-01T10:00'))
    noteBegun(D, '  ', box('2026-01-01T10:05'))
    noteBegun(D, 'A', box('2026-01-01T10:05'))
    expect(asBegun(D, box('2026-01-01T10:05')).ack?.at).toBe('2026-01-01T10:05')
  })
  it('his words move to the card\'s field as the decision leaves: what he had before him goes with them', () => {
    noteBegun(D, 'W', box('2026-01-01T10:00', 'decision'))
    moveBegun(D, 'card')
    noteBegun('card', 'Which wall?', box('2026-01-01T10:05'))
    expect(asBegun('card', box('2026-01-01T10:05')).ack, 'the update that came is not read').toBeNull()
    expect([...kept.keys()]).toEqual(['card:seen'])
  })
  it('sent, or a draft an older version kept: the box as it is drawn', () => {
    noteBegun(D, 'W', box('2026-01-01T10:00'))
    forgetBegun(D)
    expect(kept.size).toBe(0)
    expect(asBegun(D, box('2026-01-01T10:05')).ack?.at).toBe('2026-01-01T10:05')
  })
  it('his answer to the decision reads what stood on the card as he began it, as it stood', () => {
    const was = [{ id: 'tm-1', at: '10:00' }, { id: 'tm-2', at: '10:01' }]
    noteBegun(D, 'S', box(null, 'decision'), was)
    const now = [{ id: 'tm-1', at: '10:00' }, { id: 'tm-2', at: '10:09' }, { id: 'tm-3', at: '10:08' }]
    expect(cardAsBegun(D, now)).toEqual([{ id: 'tm-1', at: '10:00' }])
    expect(cardAsBegun(undefined, now), 'a click on an option: all he sees').toEqual(now)
    forgetBegun(D)
    expect(cardAsBegun(D, now), 'a draft with no record').toEqual(now)
  })
})
