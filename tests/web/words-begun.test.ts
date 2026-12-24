/** What he had before him as he began a reply (web/src/components/org/words-begun.ts): his send reads that and no more. Invented garden data. */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const kept = new Map<string, unknown>()
vi.mock('@/utils/drafts', () => ({
  readDraftJson: (k: string) => kept.get(k),
  writeDraftJson: (k: string, v: unknown) => { kept.set(k, v) },
  clearDraft: (k: string) => { kept.delete(k) },
}))
const { asBegun, forgetBegun, noteBegun } = await import('../../web/src/components/org/words-begun')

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
  it('sent, or a draft an older version kept: the box as it is drawn', () => {
    noteBegun(D, 'W', box('2026-01-01T10:00'))
    forgetBegun(D)
    expect(kept.size).toBe(0)
    expect(asBegun(D, box('2026-01-01T10:05')).ack?.at).toBe('2026-01-01T10:05')
  })
})
