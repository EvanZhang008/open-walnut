/** What he had before him as he began a reply (web/src/components/org/words-begun.ts): his send reads that and no more. Invented garden data. */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const kept = new Map<string, unknown>()
vi.mock('@/utils/drafts', () => ({
  draftKey: (field: string, id: string) => `${field}:${id}`,
  readDraftJson: (k: string) => kept.get(k),
  writeDraftJson: (k: string, v: unknown) => { kept.set(k, v) },
  clearDraft: (k: string) => { kept.delete(k) },
}))
const { asBegun, begunWith, forgetBegun, moveBegun, noteBegun } = await import('../../web/src/components/org/words-begun')

const D = 'thread-reply:th-pond:tm-1'
const box = (at: string | null, key = 'k1') => ({ key, ack: at === null ? null : { id: 'description', at } })
beforeEach(() => kept.clear())

describe('a reply reads what he had before him at its first letter', () => {
  it('the box changed as he typed: the time is the one he saw', () => {
    noteBegun(D, 'W', box('2026-01-01T10:00'))
    noteBegun(D, 'Which', box('2026-01-01T10:05'))
    expect(asBegun(D, box('2026-01-01T10:05')).ack).toEqual({ id: 'description', at: '2026-01-01T10:00' })
  })
  it('the last message he had before him is the one his reply is on, whatever the box draws at his send', () => {
    const drew = (at: string | null, own: string, ...more: string[]) => ({ ...box(at), at: own, more: more.map((x) => ({ at: x })) })
    noteBegun(D, 'W', drew('2026-01-01T10:00', '2026-01-01T09:00', '2026-01-01T10:00'))
    expect(asBegun(D, drew('2026-01-01T10:05', '2026-01-01T09:00', '2026-01-01T10:00', '2026-01-01T10:05')).upTo).toBe('2026-01-01T10:00')
    forgetBegun(D)
    noteBegun(D, 'W', drew(null, '2026-01-01T09:00'))
    expect(asBegun(D, drew('2026-01-01T10:05', '2026-01-01T09:00', '2026-01-01T10:05')).upTo, 'one he had read already').toBe('2026-01-01T09:00')
    expect(asBegun(D, { ...drew('2026-01-01T10:05', '2026-01-01T10:05'), key: 'k2' }).upTo, 'none of another box').toBeNull()
    forgetBegun(D)
    expect(asBegun(D, drew('2026-01-01T10:05', '2026-01-01T10:05')).upTo, 'no record: the box as it is drawn').toBeUndefined()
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
  it('what stood over the field at his first letter is kept with his words, goes with them, and ends with them', () => {
    noteBegun(D, 'W', box(null), undefined, undefined, ['rp-1'])
    noteBegun(D, 'Which', box(null), undefined, undefined, ['rp-2'])
    expect(begunWith(D)?.over).toEqual(['rp-1'])
    moveBegun(D, 'card')
    expect([begunWith(D), begunWith('card')?.over]).toEqual([null, ['rp-1']])
    noteBegun('card', '', null)
    noteBegun('card', 'A', null, undefined, undefined, [])
    expect(begunWith('card')?.over, 'nothing stood').toEqual([])
    noteBegun('card', 'As', null, undefined, undefined, ['rp-3'])
    expect(begunWith('card')?.over, 'nothing stood, and it stays so').toEqual([])
  })
  it('words kept with nothing on what stood over them take what does as he goes on', () => {
    noteBegun(D, 'W', box('2026-01-01T10:00'))
    noteBegun(D, 'Wh', box('2026-01-01T10:05'), undefined, undefined, ['rp-1'])
    expect(begunWith(D)).toMatchObject({ at: '2026-01-01T10:00', over: ['rp-1'] })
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
})
