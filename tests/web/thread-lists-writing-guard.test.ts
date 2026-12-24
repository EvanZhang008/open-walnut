/**
 * A card being written moves in a Threads list only from "in progress, out of sight" to the ones
 * listed for him (useThreadLists.ts listedNow); every other list it is drawn in keeps it.
 * 2026-12-12, the nightly thread-room-lets-go spec: a card the agent had not placed yet left Pending
 * triage for a folded Working at its first live words, its word still saying Pending triage, so the
 * group head he had opened was gone.
 *
 * The lists are read from threadLists' own result (every array it returns), so a list added there
 * later is checked by the same rule without touching this file. Invented garden data.
 */
import { describe, expect, it } from 'vitest'
import { threadLists, type ThreadLists } from '../../web/src/components/org/useThreadLists'
import { repliedIn } from '../../web/src/components/org/thread-reply-held'
import { inPendingTriage } from '../../web/src/components/org/thread-triage'
import type { OrgThread } from '../../web/src/api/org-threads'

const at = (min: number) => new Date(Date.UTC(2026, 11, 4, 9, min)).toISOString()
const NOW = Date.parse(at(12))
const asked = (id: string, min: number) => ({ id: `tm-${id}`, at: at(min), text: 'How deep should the bed be?', via: 'chat' as const })
const thread = (id: string, extra: Partial<OrgThread> & Record<string, unknown> = {}) => ({
  id, title: `Garden bed ${id}`, state: 'working', createdAt: at(0), updatedAt: at(1), messages: [asked(id, 1)], ...extra,
}) as unknown as OrgThread

// One card in each place a list draws it.
const CARDS = {
  // His chat message opened it a moment ago and the agent has not placed it: Pending triage.
  triage: thread('th-triage00001', { state: 'new', forNow: at(11), messages: [asked('th-triage00001', 11)] }),
  // It waits on him: listed for him.
  needs: thread('th-needs000001', { state: 'needs', updatedAt: at(5) }),
  // The node's move after his follow-up: in progress, out of sight while nothing is written.
  working: thread('th-working0001', { state: 'working', updatedAt: at(10) }),
  // Put aside until later.
  snoozed: thread('th-snoozed0001', { state: 'needs', snoozed: { until: at(60) } }),
} as const
const ALL = Object.values(CARDS)

/** The name of every list (an array of threads) `lists` holds `id` in. */
const placesOf = (lists: ThreadLists, id: string) =>
  Object.entries(lists).filter(([, v]) => Array.isArray(v) && (v as OrgThread[]).some((t) => t.id === id)).map(([k]) => k).sort()

describe('a card being written keeps the list it is drawn in, except in progress, which it leaves to be listed', () => {
  it('each fixture card stands where its name says while nothing is written', () => {
    const lists = threadLists(ALL, NOW, new Set())
    expect(inPendingTriage(CARDS.triage, ALL, NOW)).toBe(true)
    expect(placesOf(lists, CARDS.triage.id)).toEqual(['triage'])
    expect(placesOf(lists, CARDS.needs.id)).toEqual(['open'])
    expect(placesOf(lists, CARDS.working.id)).toEqual(['hidden'])
    expect(placesOf(lists, CARDS.snoozed.id)).toEqual(['snoozed'])
  })

  for (const [name, card] of Object.entries(CARDS)) {
    it(`${name}: its words being written move it only from in progress to the listed ones`, () => {
      const still = threadLists(ALL, NOW, new Set())
      const written = threadLists(ALL, NOW, new Set([card.id]))
      const before = placesOf(still, card.id)
      expect(placesOf(written, card.id)).toEqual(before.includes('hidden') ? ['open'] : before)
      // Nothing else moves.
      for (const other of ALL.filter((t) => t !== card)) expect(placesOf(written, other.id)).toEqual(placesOf(still, other.id))
    })
  }

  it('the card the agent has not placed is still in Pending triage and counted there, not among the listed ones', () => {
    const written = threadLists(ALL, NOW, new Set([CARDS.triage.id]))
    expect([...written.triageIds]).toEqual([CARDS.triage.id])
    expect(written.listedIds.has(CARDS.triage.id)).toBe(false)
    expect(written.forHimIds.has(CARDS.triage.id)).toBe(false)
  })

  // 2026-12-24: a press in the reply field of a card in progress listed the card for him, so it was drawn anew in the
  // list above and his keys went nowhere. A card he replies on keeps the list it is drawn in, whatever comes on it.
  for (const [name, card] of Object.entries(CARDS)) {
    it(`${name}: his caret in its reply field moves it to no other list, with news on it or none`, () => {
      const still = threadLists(ALL, NOW, new Set())
      const before = placesOf(still, card.id)
      const { listed, below } = repliedIn([card], still.hidden)
      const ids = (key: string) => new Set(key ? key.split(' ') : [])
      const held = threadLists(ALL, NOW, ids(listed), ids(below))
      expect(placesOf(held, card.id)).toEqual(before)
      for (const other of ALL.filter((t) => t !== card)) expect(placesOf(held, other.id)).toEqual(placesOf(still, other.id))
      if (!before.includes('hidden') && !before.includes('open')) return
      // Its answer comes, or the node works on: in the plain list only where he stands in it is held, never what it says.
      for (const state of ['needs', 'working'] as const) {
        const rows = ALL.map((t) => (t === card ? { ...t, state } as OrgThread : t))
        const news = threadLists(rows, NOW, ids(listed), ids(below))
        expect(placesOf(news, card.id), `then ${state}`).toEqual(before)
        if (state === 'needs') expect(news.listedIds.has(card.id), 'counted as his all the same').toBe(true)
      }
    })
  }
})
