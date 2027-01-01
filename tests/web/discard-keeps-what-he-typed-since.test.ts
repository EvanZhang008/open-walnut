/** Words he discarded go as the page does, and never what he typed in that field since, kept or not yet (web/src/components/org/OneCardFoot.tsx discardStood). */
import { beforeEach, expect, it, vi } from 'vitest'

vi.hoisted(() => {
  const m = new Map<string, string>()
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, writable: true, value: { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, String(v)) }, removeItem: (k: string) => { m.delete(k) }, clear: () => m.clear(), key: (i: number) => [...m.keys()][i] ?? null, get length() { return m.size } } })
})
import { discardStood } from '../../web/src/components/org/OneCardFoot'
import { draftNow, onPageGoing, readDraft, writeDraft } from '../../web/src/utils/drafts'

const BED = 'draft:thread-follow:th-1:decision:bed', HEDGE = 'draft:thread-follow:th-2:decision:hedge'
beforeEach(() => localStorage.clear())

it('takes the words that stood there at his press', () => {
  writeDraft(BED, 'The coarse one')
  discardStood([[BED, draftNow(BED)]])
  expect(readDraft(BED)).toBe('')
})
it('leaves what he typed since, which its box had not kept yet as the page went', () => {
  writeDraft(BED, 'The coarse one'); writeDraft(HEDGE, 'Later')
  const held = [[BED, draftNow(BED)], [HEDGE, draftNow(HEDGE)]] as const
  const off = onPageGoing(() => writeDraft(BED, 'The fine one', { own: true }))
  try { discardStood(held) } finally { off() }
  expect([readDraft(BED), readDraft(HEDGE)]).toEqual(['The fine one', ''])
})
