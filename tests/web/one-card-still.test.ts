import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { OrgThread } from '../../web/src/api/org-threads'
import { asksStill, newestAll, questionKey } from '../../web/src/components/org/one-card-still'
import { keepNames, type Shown } from '../../web/src/components/org/one-card-things'
import { draftHolds, moveDraft, shownDraft, writeDraft } from '../../web/src/utils/drafts'
import { KEPT_ATTACHMENTS_PREFIX, sendingKept } from '../../web/src/utils/kept-attachments-key'

const shown = (id: string, o: { needsAt?: string; asks?: boolean; needs?: boolean; thread?: string } = {}): Shown => ({
  id, t: { id: o.thread ?? 'th-1', needsAt: o.needsAt ?? '2026-12-30T10:00:00Z' }, asks: o.asks ?? true, needs: o.needs ?? true,
} as unknown as Shown)

describe('a question on show keeps its name (keepNames)', () => {
  it('one renamed by a line more is the same thing, for as long as it goes by its new name', () => {
    const names = new Map<string, string>(), was = [shown('th-1/decision')]
    const now = keepNames([shown('th-1/opener')], was, names)
    expect(now.map((x) => x.id)).toEqual(['th-1/decision'])
    expect(keepNames([shown('th-1/opener')], now, names).map((x) => x.id)).toEqual(['th-1/decision'])
  })
  it('another question of the thread, or another thread, is a thing of its own', () => {
    const was = [shown('th-1/decision')]
    expect(keepNames([shown('th-1/opener', { needsAt: '2026-12-30T11:00:00Z' })], was, new Map()).map((x) => x.id)).toEqual(['th-1/opener'])
    expect(keepNames([shown('th-2/opener', { thread: 'th-2' })], was, new Map()).map((x) => x.id)).toEqual(['th-2/opener'])
  })
  it('its own name back, it goes by that', () => {
    const names = new Map([['th-1/opener', 'th-1/decision']])
    expect(keepNames([shown('th-1/decision'), shown('th-1/opener', { asks: false })], [], names).map((x) => x.id)).toEqual(['th-1/decision', 'th-1/opener'])
  })
})

describe('a draft moved to another field (moveDraft)', () => {
  const values = new Map<string, string>()
  beforeEach(() => {
    values.clear()
    vi.stubGlobal('localStorage', { getItem: (k: string) => values.get(k) ?? null, setItem: (k: string, v: string) => values.set(k, v), removeItem: (k: string) => values.delete(k), clear: () => values.clear(), key: (i: number) => [...values.keys()][i] ?? null, get length() { return values.size } })
  })
  afterAll(() => vi.unstubAllGlobals())
  it('takes its words and its pictures along, after those that were there', () => {
    writeDraft('draft:a', 'half a thought'); localStorage.setItem(`${KEPT_ATTACHMENTS_PREFIX}draft:a`, '[{"id":"one"}]')
    writeDraft('draft:b', 'the first half'); localStorage.setItem(`${KEPT_ATTACHMENTS_PREFIX}draft:b`, '[{"id":"zero"}]')
    expect(moveDraft('draft:a', 'draft:b')).toBe(true)
    expect(shownDraft('draft:b')).toBe('the first half\nhalf a thought')
    expect(JSON.parse(localStorage.getItem(`${KEPT_ATTACHMENTS_PREFIX}draft:b`)!)).toEqual([{ id: 'zero' }, { id: 'one' }])
    expect(draftHolds('draft:a')).toBe(false)
  })
  it('a picture with no words goes too', () => {
    localStorage.setItem(`${KEPT_ATTACHMENTS_PREFIX}draft:a`, '[{"id":"one"}]')
    moveDraft('draft:a', 'draft:b')
    expect(draftHolds('draft:b')).toBe(true)
    expect(draftHolds('draft:a')).toBe(false)
  })
  it('with no room for its words there, it stays where it is, and what was there too', () => {
    writeDraft('draft:a', 'half a thought'); localStorage.setItem(`${KEPT_ATTACHMENTS_PREFIX}draft:a`, '[{"id":"one"}]')
    const keep = localStorage.setItem
    localStorage.setItem = (k: string, v: string) => { if (k === 'draft:b') throw new Error('QuotaExceededError'); keep(k, v) }
    expect(moveDraft('draft:a', 'draft:b')).toBe(false)
    expect([shownDraft('draft:a'), draftHolds('draft:b')]).toEqual(['half a thought', false])
    expect(localStorage.getItem(`${KEPT_ATTACHMENTS_PREFIX}draft:a`)).toBe('[{"id":"one"}]')
  })
  it('a picture on its way is no words left, and is not moved', () => {
    localStorage.setItem(`${KEPT_ATTACHMENTS_PREFIX}draft:a`, '[{"id":"one"}]')
    sendingKept.set('draft:a', new Set(['one']))
    try {
      expect(draftHolds('draft:a')).toBe(false)
      expect(moveDraft('draft:a', 'draft:b')).toBe(false)
    } finally { sendingKept.delete('draft:a') }
    expect(draftHolds('draft:a')).toBe(true)
  })
})

it('a question goes by one line, whatever its words: the foot keeps a row of each by such names', () => {
  expect(questionKey({ ask: 'One line\nand another', needsAt: '2026-12-30T10:00:00Z' })).toBe('One line and another 2026-12-30T10:00:00Z')
})

it('what has passed is no news again, whichever time of a record says it is', () => {
  const on = (o: object) => newestAll({ messages: [o] } as unknown as OrgThread, null)
  expect(on({ answer: { at: '2026-12-30T10:00:00Z' } }), 'an answer on the message itself').toBe('2026-12-30T10:00:00Z')
  expect(on({ replies: [{ at: '2026-12-30T10:00:00Z', filedAt: '2026-12-30T10:00:01Z', wordedAt: '2026-12-30T11:00:00Z' }] }), 'a question in other words since').toBe('2026-12-30T11:00:00Z')
  expect(newestAll({ messages: [] } as unknown as OrgThread, null, ['a@2026-12-30T10:00:00Z b@2026-12-30T12:00:00Z'])).toBe('2026-12-30T12:00:00Z')
})

it('one dealt with here that asks still a minute after all of it was filed is his again, and not while any of it is on its way (asksStill)', () => {
  const was: { idle?: number } = {}
  expect(asksStill(was, false, 60_000, 1_000)).toBe(false)
  expect(asksStill(was, false, 60_000, 60_999)).toBe(false)
  expect(asksStill(was, true, 60_000, 61_000), 'he wrote on it again').toBe(false)
  expect(asksStill(was, false, 60_000, 62_000), 'the minute begins anew').toBe(false)
  expect(asksStill(was, false, 60_000, 122_000)).toBe(true)
})
