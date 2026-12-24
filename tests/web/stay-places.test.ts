/**
 * The old Threads list holds a card in a stay at the place in its group it was drawn at while its live
 * row would only re-sort it there (web/src/components/org/stay-places.ts; QA 2026-12-10: news on a card
 * greyed whole sorted it first, 17,797 px away); a row in another group goes there (its greyed copy
 * stays in the old place), and his own act on the card ends the stay at once (the lead, 2026-12-10).
 * Invented garden ids.
 */
import { describe, expect, it } from 'vitest'
import { holdStayPlaces, placesIn } from '../../web/src/components/org/stay-places'

type G = Parameters<typeof placesIn>[0]
const groups = (over: Partial<Record<string, string[]>>) => {
  const base: Record<string, string[]> = { needs: [], read: [], working: [], waiting: [], known: [], finished: [], done: [], archived: [] }
  return Object.fromEntries(Object.entries({ ...base, ...over }).map(([g, ids]) => [g, ids!.map((id) => ({ id }))])) as unknown as G & Record<string, { id: string }[]>
}
const ids = (g: Record<string, { id: string }[]>) => Object.fromEntries(Object.entries(g).filter(([, l]) => l.length).map(([k, l]) => [k, l.map((t) => t.id)]))

describe('holdStayPlaces', () => {
  const was = placesIn(groups({ waiting: ['th-apple', 'th-pear', 'th-plum'], read: ['th-fig'] }))
  it('a held card read in another group now goes there: the close motion keeps its greyed copy in the old place', () => {
    const now = groups({ waiting: ['th-apple', 'th-plum'], read: ['th-pear', 'th-fig'] })
    expect(holdStayPlaces(now as never, was, new Set(['th-pear']))).toBe(now)
  })
  it('one held card moved to another group and one re-sorted in its own: only the re-sort is held', () => {
    const now = groups({ waiting: ['th-plum', 'th-apple'], read: ['th-pear', 'th-fig'] })
    expect(ids(holdStayPlaces(now as never, was, new Set(['th-pear', 'th-plum'])))).toEqual({ waiting: ['th-apple', 'th-plum'], read: ['th-pear', 'th-fig'] })
  })
  it('a held card sorted first in its group now keeps its place', () => {
    const now = groups({ waiting: ['th-plum', 'th-apple', 'th-pear'], read: ['th-fig'] })
    expect(ids(holdStayPlaces(now as never, was, new Set(['th-plum'])))).toEqual({ waiting: ['th-apple', 'th-pear', 'th-plum'], read: ['th-fig'] })
  })
  it('a card above a held one that left, or one that came, moves no held card; a re-sort among them is held', () => {
    const left = groups({ waiting: ['th-pear', 'th-plum'], read: ['th-fig'] })
    expect(holdStayPlaces(left as never, was, new Set(['th-pear'])), 'the apple left: the pear stays first, below nothing').toBe(left)
    const came = groups({ waiting: ['th-apple', 'th-pear', 'th-plum', 'th-quince'], read: ['th-fig'] })
    expect(holdStayPlaces(came as never, was, new Set(['th-plum'])), 'a card come after it').toBe(came)
    const both = groups({ waiting: ['th-plum', 'th-quince', 'th-pear'], read: ['th-fig'] })
    expect(ids(holdStayPlaces(both as never, was, new Set(['th-plum']))), 'the apple gone, the plum re-sorted first: after the pear again').toEqual({ waiting: ['th-quince', 'th-pear', 'th-plum'], read: ['th-fig'] })
  })
  it('a card no stay holds goes where its row says; nothing moved is the same groups', () => {
    const now = groups({ waiting: ['th-apple', 'th-plum'], read: ['th-pear', 'th-fig'] })
    expect(holdStayPlaces(now as never, was, new Set())).toBe(now)
    const same = groups({ waiting: ['th-apple', 'th-pear', 'th-plum'], read: ['th-fig'] })
    expect(holdStayPlaces(same as never, was, new Set(['th-pear']))).toBe(same)
    expect(holdStayPlaces(now as never, null, new Set(['th-pear']))).toBe(now)
  })
})

describe('settleStays: his own act on a card ends its stay at once; news that is not his ends only its grey', () => {
  const row = (over: Record<string, unknown> = {}) => ({ id: 'th-bean', title: 'The bean rows', state: 'answered', createdAt: '2026-12-10T08:00:00.000Z', updatedAt: '2026-12-10T08:00:00.000Z',
    messages: [{ id: 'tm-bean1', at: '2026-12-10T08:00:00.000Z', text: 'Are the beans staked?', via: 'chat', answer: { text: 'Staked with hazel poles.', at: '2026-12-10T08:30:00.000Z' } }], ...over })
  const mine = { id: 'tm-bean2', at: '2026-12-10T09:05:00.000Z', text: 'And the peas?', via: 'chat' }
  it('his question from the chat on a card greyed whole, a box greyed, or one whose place alone is held: the stay is gone', async () => {
    const { NO_STAYS, stayAcked, stayBoxes, staySnoozed, stayFolded, placeOf } = await import('../../web/src/components/org/ack-stay')
    const { settleStays } = await import('../../web/src/components/org/ack-stay-draw')
    const t = row()
    const live = [row({ messages: [...t.messages, mine], state: 'working' })] as never
    const listed = new Set(['th-bean'])
    // His Snooze and his fold say a word but file none of his (the old list, 2026-12-10: his question left a snoozed card greyed).
    for (const m of [stayAcked(NO_STAYS, t as never, 1_000), stayBoxes(NO_STAYS, t as never, ['tm-bean1'], 1_000), staySnoozed(NO_STAYS, t as never, 1_000), stayFolded(NO_STAYS, t as never, 1_000)]) {
      expect(settleStays(m, live, listed, true, undefined, null).stays.has('th-bean'), 'no Clear all key: his act ends the stay').toBe(false)
      // With the key his act from elsewhere is one more press on the same stay: greyed where it stands (ack-stay-one-stay.test.ts).
      expect(settleStays(m, live, listed, true).stays.get('th-bean')?.whole).toBe(true)
    }
    const placed = { ...NO_STAYS, stays: new Map([['th-bean', placeOf(t as never, stayAcked(NO_STAYS, t as never, 1_000).stays.get('th-bean')!)]]) }
    expect(settleStays(placed, live, listed, true, undefined, null).stays.has('th-bean'), 'his act ends a held place too').toBe(false)
  })
  it('news that is not his on a card greyed whole ends its grey only; his own words of the press that greyed it end nothing', async () => {
    const { NO_STAYS, stayAcked, stayChose, placeOnly } = await import('../../web/src/components/org/ack-stay')
    const { settleStays } = await import('../../web/src/components/org/ack-stay-draw')
    const t = row()
    const answered = [row({ messages: [{ ...t.messages[0]!, answer: { text: 'Staked, and the rows weeded too.', at: '2026-12-10T09:10:00.000Z' } }] })] as never
    const after = settleStays(stayAcked(NO_STAYS, t as never, 1_000), answered, new Set(['th-bean']), true).stays.get('th-bean')
    expect(after && placeOnly(after), 'its place held till the stay ends').toBe(true)
    // The words his Follow up sent (useAckStay hold): the message they file is the press itself.
    const said = stayChose(NO_STAYS, t as never, 1_000, 'Followed up', false, mine.text)
    const filed = [row({ messages: [...t.messages, mine], state: 'working' })] as never
    expect(settleStays(said, filed, new Set(['th-bean']), true).stays.get('th-bean')?.whole, 'his Follow up\'s own words').toBe(true)
  })
})

// Main b46159a8a1 (the task owner's rule since 2026-12-11): a card his own stay held leaves for its real
// group with no line where it stood; the greyed card said what he did while it stood.
describe('the stay\'s end of his Follow up leaves no line where the card stood (b46159a8a1)', () => {
  it('the card drawn as at his press carries the mark of his press, so the stay\'s end is no leave of his', async () => {
    const { NO_STAYS, stayChose } = await import('../../web/src/components/org/ack-stay')
    const { drawStays, stayHold } = await import('../../web/src/components/org/ack-stay-draw')
    const { movesBetween, placesOf } = await import('../../web/src/components/org/thread-moves')
    const pear = { id: 'th-pear', title: 'The pear tree', state: 'waiting', createdAt: '2026-12-10T08:00:00.000Z', updatedAt: '2026-12-10T08:00:00.000Z', messages: [] }
    // The store's row once his Follow up is out: the node's turn, his mark on it (thread-left.ts).
    const live = { ...pear, state: 'working', left: { how: 'follow-up', at: '2026-12-10T09:00:00.000Z' } }
    const m = stayChose(NO_STAYS, pear as never, Date.parse('2026-12-10T09:00:00.000Z'), 'Followed up', false)
    const held = drawStays([live as never], m)![0]!
    expect(held.state, 'drawn as at his press').toBe('waiting')
    expect(held.left).toEqual(live.left)
    // The list's places while the stay draws it, then once the stay lets it go.
    const shown = new Set(['waiting', 'working'] as never)
    const during = placesOf({ ...groups({}), waiting: [held] } as never, (id) => stayHold(m, id))
    const after = placesOf({ ...groups({}), working: [live] } as never)
    expect(movesBetween(during, after, shown), 'no line where it stood').toEqual([])
    // The same move with no stay of his holding it (the node's) keeps its line.
    expect(movesBetween(placesOf({ ...groups({}), waiting: [held] } as never), after, shown).map((x) => [x.from, x.to])).toEqual([['waiting', 'working']])
  })
})

