/**
 * A card held only for its place never disappears before the stay ends (experiment threads_ack_stays;
 * web/src/components/org/ack-stay-draw.ts settleStays, drawStays heldRowOf). On a list that holds every
 * press, news for him on a card he chose or replied on ends its grey but holds its place till his next
 * input elsewhere in a Threads list (ack-stay.ts placeOf, ack-stay-draw.ts letPlacesGo). When a later read no longer lists the card (a thread of a task below no
 * longer listed above a lead once the task works on his reply), it stays drawn as it was last read, and
 * leaves at his next input; before, the stay was dropped with the row and the card vanished under his eyes.
 * Invented garden data.
 */
import { describe, expect, it } from 'vitest'
import { NO_STAYS, placeOnly, stayChose } from '../../web/src/components/org/ack-stay'
import { drawStays, releaseAtTimer, releaseIds, settleStays } from '../../web/src/components/org/ack-stay-draw'
import { REPLIED_WORD } from '../../web/src/components/org/stay-words'
import { withHeldRows } from '../../web/src/components/org/stay-row-read'
import { listedForHim } from '../../src/core/org/thread-view'
import type { OrgThread } from '../../web/src/api/org-threads'

const T0 = Date.parse('2026-12-11T09:00:00.000Z')
const iso = (min: number) => new Date(T0 + min * 60_000).toISOString()
const MINE = { id: 'th-pond00000001', title: 'pond pump', state: 'answered', createdAt: iso(-30), updatedAt: iso(-6), messages: [] } as unknown as OrgThread
/** A decision of a task below waiting on him: which mulch for the roses. */
const ASKS = {
  id: 'th-mulch0000001', title: 'mulch for the roses', state: 'needs', createdAt: iso(-60), updatedAt: iso(-10), needsAt: iso(-10), replyAt: iso(-10), reply: 'Bark or compost?', ask: 'Which mulch?',
  options: [{ id: 'o-bark', label: 'Pine bark' }, { id: 'o-compost', label: 'Leaf compost' }], owner: { id: 'task-mulch-0001', title: 'Mulch the beds' },
  messages: [],
} as unknown as OrgThread
/** The same once his reply is filed and the task answered it: news for him. */
const ANSWERED = {
  ...ASKS, state: 'answered', updatedAt: iso(3), options: undefined,
  messages: [{ id: 'tm-mulch000011', at: iso(1), text: 'Pine bark, a hand from the stems.', via: 'follow-up', answer: { text: 'Done: the bark is down.', at: iso(3) } }],
} as unknown as OrgThread
const listed = (rows: OrgThread[]) => new Set(listedForHim(rows, T0 + 5 * 60_000).map((t) => t.id))

describe('a card held for its place once news ended its grey', () => {
  const held = () => {
    const m = stayChose(NO_STAYS, ASKS, T0, REPLIED_WORD, false)
    const rows = [MINE, ANSWERED]
    return settleStays(m, rows, listed(rows), true)
  }

  it('news ends the grey and holds the place (the existing rule)', () => {
    const m = held()
    const s = m.stays.get(ASKS.id)!
    expect(placeOnly(s), 'only its place held').toBe(true)
    expect(drawStays([MINE, ANSWERED], m)!.find((t) => t.id === ASKS.id), 'drawn live: the answer on it').toBe(ANSWERED)
  })

  it('a read that no longer lists it keeps it drawn as last read, past the timer (his next input lets it go: ack-stay-place-input.test.ts)', () => {
    const m = held()
    const after = settleStays(m, [MINE], listed([MINE]), true)
    expect(after.stays.has(ASKS.id), 'the stay kept').toBe(true)
    const drawn = drawStays([MINE], after)!
    expect(drawn.map((t) => t.id), 'still drawn').toEqual([MINE.id, ASKS.id])
    expect(drawn.find((t) => t.id === ASKS.id), 'as it was last read: the answer on it').toBe(ANSWERED)
    const timer = releaseAtTimer(after)
    expect(timer.ids, 'the timer does not let it go').not.toContain(ASKS.id)
    expect(drawStays([MINE], timer.next)!.find((t) => t.id === ASKS.id), 'still drawn past the timer').toBe(ANSWERED)
  })

  it('a newer read before it leaves the list is what stays drawn', () => {
    const newer = { ...ANSWERED, updatedAt: iso(4), messages: [{ ...ANSWERED.messages[0]!, answer: { text: 'Done: the bark is down, watered in.', at: iso(4) } }] } as unknown as OrgThread
    let m = held()
    m = settleStays(m, [MINE, newer], listed([MINE, newer]), true)
    m = settleStays(m, [MINE], listed([MINE]), true)
    expect(drawStays([MINE], m)!.find((t) => t.id === ASKS.id)).toBe(newer)
  })
})

describe('a held card whose thread merged while the list no longer holds it (review M2)', () => {
  /** The thread his card's thread merged into, listed: the node's read of the old id answers with it. */
  const INTO = { ...ASKS, id: 'th-mulch0000002', title: 'mulch for the beds', state: 'answered', updatedAt: iso(4), options: undefined, merged_from: [ASKS.id] } as unknown as OrgThread

  it('the thread it went into is drawn once, the held card stays as last read till its stay ends, no duplicate key', () => {
    const m = stayChose(NO_STAYS, ASKS, T0, REPLIED_WORD, false)
    // The list lists the thread it went into; the read of the held id answered with that thread.
    const rows = withHeldRows([MINE, INTO], new Map([[ASKS.id, INTO]]), m)!
    expect(rows.map((t) => t.id), 'the merged answer is no row of the held card').toEqual([MINE.id, INTO.id])
    const after = settleStays(m, rows, listed(rows), true)
    expect(after.stays.has(ASKS.id), 'the stay kept').toBe(true)
    const drawn = drawStays(rows, after)!
    const ids = drawn.map((t) => t.id)
    expect(new Set(ids).size, 'no id drawn twice').toBe(ids.length)
    expect(ids.filter((id) => id === INTO.id), 'the thread it went into, once').toHaveLength(1)
    expect(drawn.find((t) => t.id === ASKS.id), 'the held card as last read').toBe(ASKS)
    expect(releaseIds(after), 'it leaves with the timer').toContain(ASKS.id)
    // Not listed: the thread it went into is never drawn for the stay.
    const alone = withHeldRows([MINE], new Map([[ASKS.id, INTO]]), m)!
    expect(drawStays(alone, settleStays(m, alone, listed(alone), true))!.map((t) => t.id)).toEqual([MINE.id, ASKS.id])
  })
})
